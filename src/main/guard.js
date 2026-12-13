'use strict';
// 로그인 상태 보호: 자리를 비울 때와 다시 로그인할 때 대표·관리자·직원(·운영자)의 로그인을 어떻게 지킬지 역할별로 고른다.
// - 자리 비움: 키보드·마우스를 몇 분 안 쓰면(또는 Windows 잠금·절전 때) 브라우저 화면 잠금 / ERP 로그아웃 / 모든 로그인 지우기.
// - 다시 열기: Windows Hello(없으면 보관함 비밀번호) 또는 ERP 다시 로그인.
// - 다시 로그인: 다른 사람이 ERP에 로그인하면 앞 사람의 일반 탭 로그인(구글·네이버 등)을 지우고 일반 탭을 닫는다.
// - 설정은 이 PC에만(앱 데이터 폴더 guard.json). 바꾸기는 대표·관리자·운영자만. 비밀번호는 다루지 않는다.
// 이 파일의 정책 함수는 Electron 없이 시험한다(test/guard.test.js).

const crypto = require('node:crypto');

const ROLES = ['owner', 'manager', 'staff', 'operator'];
const ROLE_NAME = { owner: '대표', manager: '관리자', staff: '직원', operator: '운영자' };

const IDLE_MINUTES = [0, 3, 5, 10, 15, 30, 60]; // 0 = 자리 비움 감지 끔
const IDLE_ACTIONS = {
  lock: '브라우저 화면 잠금 (로그인은 그대로, 다시 열 때 본인 확인)',
  logout_erp: 'ERP 로그아웃 (일반 탭 로그인은 그대로)',
  logout_all: 'ERP와 일반 탭 로그인 모두 지우기 (일반 탭 닫음)',
  none: '아무것도 안 함',
};
const UNLOCK_METHODS = {
  hello: 'Windows Hello (지문·얼굴·PIN). 없으면 보관함 비밀번호',
  erp_relogin: 'ERP 다시 로그인 (잠금 풀 때 ERP 로그인을 지움)',
};
const RELOGIN = {
  clear_if_other: '다른 사람이 로그인하면 앞 사람의 일반 탭 로그인 지우기',
  keep: '그대로 두기',
};

// 역할별 기본값. 대표·관리자는 급여·주민번호 같은 자료를 보므로 더 짧게.
const DEFAULTS = {
  owner: { idleMinutes: 5, idleAction: 'lock', onSystemLock: true, unlock: 'hello', relogin: 'clear_if_other' },
  manager: { idleMinutes: 5, idleAction: 'lock', onSystemLock: true, unlock: 'hello', relogin: 'clear_if_other' },
  staff: { idleMinutes: 10, idleAction: 'lock', onSystemLock: true, unlock: 'hello', relogin: 'clear_if_other' },
  operator: { idleMinutes: 5, idleAction: 'logout_erp', onSystemLock: true, unlock: 'erp_relogin', relogin: 'clear_if_other' },
};

// ERP 로그인 정보에서 역할을 고른다. 모르면 직원 기준(로그인 전이면 null).
function roleOf(identity) {
  if (!identity || !identity.ok) return null;
  if (identity.operator) return 'operator';
  return ROLES.includes(identity.role) ? identity.role : 'staff';
}

function normalizePolicy(p, role) {
  const d = DEFAULTS[role] || DEFAULTS.staff;
  const v = p && typeof p === 'object' ? p : {};
  return {
    idleMinutes: IDLE_MINUTES.includes(Number(v.idleMinutes)) ? Number(v.idleMinutes) : d.idleMinutes,
    idleAction: Object.hasOwn(IDLE_ACTIONS, v.idleAction) ? v.idleAction : d.idleAction,
    onSystemLock: typeof v.onSystemLock === 'boolean' ? v.onSystemLock : d.onSystemLock,
    unlock: Object.hasOwn(UNLOCK_METHODS, v.unlock) ? v.unlock : d.unlock,
    relogin: Object.hasOwn(RELOGIN, v.relogin) ? v.relogin : d.relogin,
  };
}

// 저장 파일 전체를 정리한다: { roles: {owner:{…}, …}, lastUser: 'sha256…' | null, startFresh: boolean }
// startFresh(0.6.4, 기본 켬): 브라우저를 켤 때마다 앞 사람이 남긴 ERP 로그인을 지워, 켠 사람이 새로 로그인하게 한다.
function normalizeSettings(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  const roles = {};
  for (const r of ROLES) roles[r] = normalizePolicy(v.roles && v.roles[r], r);
  const lastUser = typeof v.lastUser === 'string' && /^[0-9a-f]{64}$/.test(v.lastUser) ? v.lastUser : null;
  const startFresh = typeof v.startFresh === 'boolean' ? v.startFresh : true;
  return { roles, lastUser, startFresh };
}

function policyFor(settings, role) {
  return normalizePolicy(settings && settings.roles && settings.roles[role], role || 'staff');
}

// 설정을 바꿀 수 있는 역할
function canEdit(role) {
  return role === 'owner' || role === 'manager' || role === 'operator';
}

// 사용자 id는 원문 대신 해시로만 기억한다.
function userKey(userId) {
  if (!userId) return null;
  return crypto.createHash('sha256').update(`erp-ai-browser:${userId}`).digest('hex');
}

// 자리 비움 판정: 할 일('lock'|'logout_erp'|'logout_all') 또는 null
// trigger: 'idle'(입력 없음, idleSec 함께) | 'system'(Windows 잠금·절전)
function decideAway(policy, { trigger, idleSec = 0, alreadyLocked = false }) {
  if (!policy || policy.idleAction === 'none') return null;
  if (alreadyLocked && policy.idleAction === 'lock') return null;
  if (trigger === 'system') return policy.onSystemLock ? policy.idleAction : null;
  if (!policy.idleMinutes) return null;
  return idleSec >= policy.idleMinutes * 60 ? policy.idleAction : null;
}

// 다시 로그인 판정: 'clear' | 'keep'
function decideRelogin(policy, lastKey, currentKey) {
  if (!policy || policy.relogin !== 'clear_if_other') return 'keep';
  if (!lastKey || !currentKey) return 'keep'; // 처음 쓰는 PC이거나 아직 모르면 지우지 않음
  return lastKey === currentKey ? 'keep' : 'clear';
}

// 설정 화면에 보낼 것(선택지 글자 포함)
function describeOptions() {
  return {
    roles: ROLES.map((r) => ({ id: r, name: ROLE_NAME[r] })),
    idleMinutes: IDLE_MINUTES,
    idleActions: Object.entries(IDLE_ACTIONS).map(([id, name]) => ({ id, name })),
    unlockMethods: Object.entries(UNLOCK_METHODS).map(([id, name]) => ({ id, name })),
    relogin: Object.entries(RELOGIN).map(([id, name]) => ({ id, name })),
    defaults: DEFAULTS,
  };
}

// 사람이 읽는 한 줄 요약
function summary(policy) {
  const p = policy;
  const idle = p.idleAction === 'none' || (!p.idleMinutes && !p.onSystemLock) ? '자리 비움 보호 끔' : `${p.idleMinutes ? `${p.idleMinutes}분 동안 안 쓰면` : ''}${p.idleMinutes && p.onSystemLock ? '·' : ''}${p.onSystemLock ? 'Windows 잠금·절전 때' : ''} ${p.idleAction === 'lock' ? '화면 잠금' : p.idleAction === 'logout_erp' ? 'ERP 로그아웃' : '모든 로그인 지우기'}`;
  const unlock = p.idleAction === 'lock' ? (p.unlock === 'hello' ? ', Windows Hello로 다시 열기' : ', ERP 다시 로그인으로 다시 열기') : '';
  const re = p.relogin === 'clear_if_other' ? ' · 다른 사람이 로그인하면 일반 탭 로그인 지움' : '';
  return idle + unlock + re;
}

module.exports = {
  ROLES,
  ROLE_NAME,
  IDLE_MINUTES,
  IDLE_ACTIONS,
  UNLOCK_METHODS,
  RELOGIN,
  DEFAULTS,
  roleOf,
  normalizePolicy,
  normalizeSettings,
  policyFor,
  canEdit,
  userKey,
  decideAway,
  decideRelogin,
  describeOptions,
  summary,
};
