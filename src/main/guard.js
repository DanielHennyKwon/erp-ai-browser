'use strict';
// 로그인 상태 보호: 자리를 비울 때와 다시 로그인할 때 대표·관리자·직원(·운영자)의 로그인을 어떻게 지킬지 역할별로 고른다.
// - 자리 비움: 키보드·마우스를 몇 분 안 쓰면(또는 Windows 잠금·절전 때) 브라우저 화면 잠금 / ERP 로그아웃 / 모든 로그인 지우기.
// - 다시 열기: Windows Hello(없으면 보관함 비밀번호) 또는 ERP 다시 로그인.
// - 다시 로그인: 다른 사람이 ERP에 로그인하면 앞 사람의 일반 탭 로그인(구글·네이버 등)을 지우고 일반 탭을 닫는다.
// - 설정은 이 PC에만(앱 데이터 폴더 guard.json). 바꾸기는 대표·관리자·운영자만. 비밀번호는 다루지 않는다.
// - 여러 사람이 쓰는 PC(0.9.1): 고르면 자리를 뜰 때 구글 등 일반 탭 로그인까지 지울지 확인하고, 답이 없으면 모두 지운다.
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

// 여러 사람이 쓰는 PC(0.9.1)
// 자리를 뜬 것 같을 때 이 시간 안에 본인 확인(잠금 풀기)이 없으면 ERP와 구글 등 모든 로그인을 지운다.
const SHARED_GRACE_SEC = 60;
const SHARED_RISK = [
  '구글·네이버 같은 사이트 로그인은 ERP와 따로 이 PC에 남아요. 다음 사람이 이 브라우저를 켜면 앞 사람의 메일·드라이브·캘린더가 그대로 보일 수 있어요.',
  '보관함에 저장한 사이트에 자동으로 로그인된 채로 남을 수 있어요.',
  '맡기기(AI)가 앞 사람의 로그인으로 사이트를 다룰 수 있어요.',
];
const SHARED_CHOICES = {
  shared: '여러 사람이 써요: 자리를 뜰 때·창을 닫을 때·ERP 로그아웃할 때 구글 등 모든 로그인을 지울지 확인하고, 답이 없으면 모두 지움',
  solo: '나 혼자 써요: 구글 로그인은 크롬처럼 남김(지금처럼)',
};

// 저장 파일 전체를 정리한다: { roles: {owner:{…}, …}, lastUser: 'sha256…' | null, startFresh: boolean, sharedPc: true|false|null }
// startFresh(0.6.4, 기본 켬): 브라우저를 켤 때마다 앞 사람이 남긴 ERP 로그인을 지워, 켠 사람이 새로 로그인하게 한다.
function normalizeSettings(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  const roles = {};
  for (const r of ROLES) roles[r] = normalizePolicy(v.roles && v.roles[r], r);
  const lastUser = typeof v.lastUser === 'string' && /^[0-9a-f]{64}$/.test(v.lastUser) ? v.lastUser : null;
  const startFresh = typeof v.startFresh === 'boolean' ? v.startFresh : true;
  const sharedPc = typeof v.sharedPc === 'boolean' ? v.sharedPc : null; // null = 아직 안 고름
  return { roles, lastUser, startFresh, sharedPc };
}

// 여러 사람이 쓰는 PC이면 자리 비움 보호를 끌 수 없다: 감지 시간이 꺼져 있으면 역할 기본값, Windows 잠금·절전 때도 늘 처리.
function effectivePolicy(policy, sharedPc, role) {
  if (!sharedPc || !policy) return policy;
  const d = DEFAULTS[role] || DEFAULTS.staff;
  return {
    ...policy,
    idleMinutes: policy.idleMinutes || d.idleMinutes,
    idleAction: policy.idleAction === 'none' ? 'lock' : policy.idleAction,
    onSystemLock: true,
  };
}

// ERP·회계 모듈을 끄고 쓸 때(1.0): ERP 로그아웃·ERP 다시 로그인이 없으니
// 자리 비움 'ERP 로그아웃'은 '화면 잠금'으로, 잠금 풀기 'ERP 다시 로그인'은 'Windows Hello'로 바꾼다.
function noErpPolicy(policy) {
  if (!policy) return policy;
  return {
    ...policy,
    idleAction: policy.idleAction === 'logout_erp' ? 'lock' : policy.idleAction,
    unlock: policy.unlock === 'erp_relogin' ? 'hello' : policy.unlock,
  };
}

// 자리 비움 때 실제로 할 일. 여러 사람이 쓰는 PC이면:
// - Windows 잠금·절전: 물어볼 사람이 없으니 바로 모두 로그아웃('logout_all')
// - 입력 없음: 화면을 가리고 모두 로그아웃할지 확인('confirm_away'), 정한 시간 안에 본인 확인이 없으면 모두 로그아웃
function awayStep(action, sharedPc, trigger) {
  if (!action || !sharedPc) return action;
  if (trigger === 'system' || action === 'logout_all') return 'logout_all';
  return 'confirm_away';
}

// 여러 사람이 씀 ↔ 나 혼자 씀 바꾸기. 더 안전한 쪽(여러 사람)과 처음 고르기는 누구나, 혼자 씀으로 돌리기는 대표·관리자·운영자만.
function canSetShared(role, current, next) {
  if (next === true) return true;
  if (current === null || current === undefined) return true;
  if (current === false) return true;
  return canEdit(role);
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
    sharedRisk: SHARED_RISK,
    sharedChoices: Object.entries(SHARED_CHOICES).map(([id, name]) => ({ id, name })),
    sharedGraceSec: SHARED_GRACE_SEC,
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
  noErpPolicy,
  ROLES,
  ROLE_NAME,
  IDLE_MINUTES,
  IDLE_ACTIONS,
  UNLOCK_METHODS,
  RELOGIN,
  DEFAULTS,
  SHARED_GRACE_SEC,
  SHARED_RISK,
  SHARED_CHOICES,
  effectivePolicy,
  awayStep,
  canSetShared,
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
