'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../src/main/guard');
const { GuardService } = require('../src/main/guard-service');

test('역할 고르기와 기본값', () => {
  assert.equal(G.roleOf(null), null);
  assert.equal(G.roleOf({ ok: false }), null);
  assert.equal(G.roleOf({ ok: true, operator: true }), 'operator');
  assert.equal(G.roleOf({ ok: true, role: 'owner' }), 'owner');
  assert.equal(G.roleOf({ ok: true, role: 'manager' }), 'manager');
  assert.equal(G.roleOf({ ok: true, role: null }), 'staff', '모르면 직원 기준');
  assert.equal(G.DEFAULTS.owner.idleMinutes, 5);
  assert.equal(G.DEFAULTS.staff.idleMinutes, 10);
  assert.ok(G.canEdit('owner') && G.canEdit('manager') && G.canEdit('operator'));
  assert.ok(!G.canEdit('staff') && !G.canEdit(null));
});

test('설정 정리: 모르는 값은 역할 기본값', () => {
  const p = G.normalizePolicy({ idleMinutes: 7, idleAction: 'explode', onSystemLock: 'yes', unlock: 'face', relogin: 'keep' }, 'manager');
  assert.deepEqual(p, { idleMinutes: 5, idleAction: 'lock', onSystemLock: true, unlock: 'hello', relogin: 'keep' });
  const s = G.normalizeSettings({ roles: { staff: { idleMinutes: 30 } }, lastUser: 'abc' });
  assert.equal(s.roles.staff.idleMinutes, 30);
  assert.equal(s.roles.owner.idleMinutes, 5);
  assert.equal(s.lastUser, null, '해시가 아닌 값은 버림');
  assert.equal(G.userKey('u-1').length, 64);
  assert.notEqual(G.userKey('u-1'), G.userKey('u-2'));
  assert.equal(G.userKey(null), null);
});

test('자리 비움 판정', () => {
  const p = G.normalizePolicy({ idleMinutes: 5, idleAction: 'lock', onSystemLock: true }, 'owner');
  assert.equal(G.decideAway(p, { trigger: 'idle', idleSec: 299 }), null);
  assert.equal(G.decideAway(p, { trigger: 'idle', idleSec: 300 }), 'lock');
  assert.equal(G.decideAway(p, { trigger: 'idle', idleSec: 900, alreadyLocked: true }), null);
  assert.equal(G.decideAway(p, { trigger: 'system' }), 'lock');
  assert.equal(G.decideAway({ ...p, onSystemLock: false }, { trigger: 'system' }), null);
  assert.equal(G.decideAway({ ...p, idleMinutes: 0 }, { trigger: 'idle', idleSec: 99999 }), null);
  assert.equal(G.decideAway({ ...p, idleAction: 'none' }, { trigger: 'system' }), null);
  assert.equal(G.decideAway({ ...p, idleAction: 'logout_all' }, { trigger: 'idle', idleSec: 600, alreadyLocked: true }), 'logout_all');
});

test('다시 로그인 판정', () => {
  const p = G.normalizePolicy({}, 'staff');
  const a = G.userKey('a');
  const b = G.userKey('b');
  assert.equal(G.decideRelogin(p, a, b), 'clear');
  assert.equal(G.decideRelogin(p, a, a), 'keep');
  assert.equal(G.decideRelogin(p, null, a), 'keep', '처음 쓰는 PC');
  assert.equal(G.decideRelogin({ ...p, relogin: 'keep' }, a, b), 'keep');
  assert.match(G.summary(p), /10분/);
  assert.match(G.summary(G.DEFAULTS.operator), /ERP 로그아웃/);
});

function fakeDeps(over = {}) {
  const log = [];
  const st = { role: 'owner', user: 'u-1', idle: 0, hello: 'verified', pin: false };
  const d = {
    file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-')), 'guard.json'),
    idleSeconds: () => st.idle,
    currentRole: () => st.role,
    currentUserId: () => st.user,
    setLockMode: (m) => log.push(`mode:${m}`),
    clearErp: async () => log.push('clearErp'),
    clearWeb: async () => log.push('clearWeb'),
    stopAgent: () => log.push('stopAgent'),
    hello: async () => ({ status: st.hello }),
    hasPin: () => st.pin,
    pinCheck: (pin) => (pin === '1234' ? { ok: true } : { ok: false, message: '틀림' }),
    emit: () => {},
    toast: (t) => log.push(`toast:${t}`),
    ...over,
  };
  return { d, log, st };
}

test('자리 비움 → 잠금 → Windows Hello로 풀기', async () => {
  const { d, log, st } = fakeDeps();
  const g = new GuardService(d);
  st.idle = 299;
  await g.tick();
  assert.equal(g.locked, false);
  st.idle = 301;
  await g.tick();
  assert.equal(g.locked, true);
  assert.ok(log.includes('mode:all') && log.includes('stopAgent'));
  assert.match(g.state().reason, /5분/);
  const r = await g.unlock('hello');
  assert.equal(r.ok, true);
  assert.equal(g.locked, false);
});

test('Windows Hello가 없으면 보관함 비밀번호, 그것도 없으면 ERP 다시 로그인', async () => {
  const { d, st, log } = fakeDeps();
  const g = new GuardService(d);
  st.hello = 'unavailable';
  st.pin = true;
  g.lock();
  let r = await g.unlock('hello');
  assert.equal(r.fallback, 'pin');
  assert.equal((await g.unlock('pin', '0000')).ok, false);
  assert.equal((await g.unlock('pin', '1234')).ok, true);
  st.pin = false;
  g.lock();
  r = await g.unlock('hello');
  assert.equal(r.fallback, 'erp');
  r = await g.unlock('erp');
  assert.equal(r.mode, 'erp');
  assert.ok(log.includes('mode:erp') && log.includes('clearErp'));
  assert.equal(g.locked, true, 'ERP에 다시 로그인해야 풀림');
  // 같은 사람이 다시 로그인 → 풀리고 일반 탭 로그인은 그대로
  await g.onLogin('u-1');
  assert.equal(g.locked, false);
  assert.ok(!log.includes('clearWeb'));
});

test('잠긴 뒤 다른 사람이 ERP에 로그인하면 앞 사람의 일반 탭 로그인을 지움', async () => {
  const { d, log, st } = fakeDeps();
  const g = new GuardService(d);
  await g.onLogin('u-1'); // 처음 → 기억만
  assert.ok(!log.includes('clearWeb'));
  g.lock();
  await g.unlock('erp');
  st.user = 'u-2';
  st.role = 'staff';
  await g.onLogin('u-2');
  assert.ok(log.includes('clearWeb'));
  assert.equal(g.locked, false);
  // 기억은 파일에 해시로만
  const saved = JSON.parse(fs.readFileSync(d.file, 'utf8'));
  assert.equal(saved.lastUser, G.userKey('u-2'));
  assert.ok(!JSON.stringify(saved).includes('u-2'));
});

test('설정 저장은 대표·관리자·운영자만', () => {
  const { d, st } = fakeDeps();
  const g = new GuardService(d);
  st.role = 'staff';
  assert.equal(g.save('staff', { idleMinutes: 60 }).ok, false);
  st.role = 'manager';
  const r = g.save('staff', { idleMinutes: 3, idleAction: 'logout_all' });
  assert.equal(r.ok, true);
  assert.equal(g.settings.roles.staff.idleMinutes, 3);
  assert.equal(new GuardService(d).settings.roles.staff.idleAction, 'logout_all', '파일에서 다시 읽힘');
  assert.equal(g.reset('staff').policy.idleMinutes, 10);
});

test('자리 비움 로그아웃은 한 번만', async () => {
  const { d, log, st } = fakeDeps();
  const g = new GuardService(d);
  st.role = 'operator';
  st.idle = 400;
  await g.tick();
  await g.tick();
  assert.equal(log.filter((x) => x === 'clearErp').length, 1);
  st.idle = 5;
  await g.tick();
  st.idle = 400;
  await g.tick();
  assert.equal(log.filter((x) => x === 'clearErp').length, 2, '다시 쓰다가 또 비우면 다시');
});

test('브라우저를 켤 때 ERP 로그인 지우기(0.6.4): 기본 켬, 저장값 따름', () => {
  assert.equal(G.normalizeSettings({}).startFresh, true);
  assert.equal(G.normalizeSettings({ startFresh: false }).startFresh, false);
  assert.equal(G.normalizeSettings({ startFresh: 'x' }).startFresh, true);
});

// ---------- 여러 사람이 쓰는 PC(0.9.1) ----------
test('0.9.1 여러 사람이 쓰는 PC: 설정값·정책·바꾸기 권한', () => {
  assert.equal(G.normalizeSettings({}).sharedPc, null, '처음엔 안 고름');
  assert.equal(G.normalizeSettings({ sharedPc: true }).sharedPc, true);
  assert.equal(G.normalizeSettings({ sharedPc: 'yes' }).sharedPc, null);
  // 보호를 꺼 둬도 여러 사람이 쓰면 켜짐
  const off = { idleMinutes: 0, idleAction: 'none', onSystemLock: false, unlock: 'hello', relogin: 'keep' };
  assert.deepEqual(G.effectivePolicy(off, false, 'staff'), off, '혼자 쓰면 그대로');
  const e = G.effectivePolicy(off, true, 'staff');
  assert.equal(e.idleMinutes, 10);
  assert.equal(e.idleAction, 'lock');
  assert.equal(e.onSystemLock, true);
  // 할 일
  assert.equal(G.awayStep('lock', false, 'idle'), 'lock');
  assert.equal(G.awayStep('lock', true, 'idle'), 'confirm_away');
  assert.equal(G.awayStep('logout_erp', true, 'idle'), 'confirm_away');
  assert.equal(G.awayStep('lock', true, 'system'), 'logout_all');
  assert.equal(G.awayStep(null, true, 'idle'), null);
  // 권한: 여러 사람으로·처음 고르기는 누구나, 혼자 씀으로 돌리기는 대표·관리자·운영자
  assert.ok(G.canSetShared('staff', null, false));
  assert.ok(G.canSetShared(null, false, true));
  assert.ok(!G.canSetShared('staff', true, false));
  assert.ok(G.canSetShared('manager', true, false));
  assert.equal(G.describeOptions().sharedRisk.length, 3);
});

test('0.9.1 여러 사람이 쓰는 PC: 자리 비움 → 확인 화면 → 답이 없으면 모두 로그아웃', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { d, log, st } = fakeDeps({ now: () => Date.now() });
  const g = new GuardService(d);
  st.role = 'staff';
  assert.equal(g.state().askShared, true);
  assert.equal(g.setSharedPc(true).ok, true);
  assert.equal(g.state().askShared, false);
  assert.equal(new GuardService(d).sharedPc, true, '파일에 저장됨');
  st.idle = 601;
  await g.tick();
  assert.equal(g.locked, true);
  assert.ok(g.state().awayDeadline > Date.now(), '남은 시간 표시');
  assert.ok(!log.includes('clearWeb'), '바로 지우지 않고 먼저 확인');
  t.mock.timers.tick(G.SHARED_GRACE_SEC * 1000);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.ok(log.includes('clearErp') && log.includes('clearWeb'), '모두 지움');
  assert.equal(g.locked, false, '지운 뒤엔 ERP 로그인 화면');
  assert.equal(g.state().awayDeadline, null);
  assert.ok(log.some((x) => /구글 등 모든 로그인을 지웠어요/.test(x)));
});

test('0.9.1 여러 사람이 쓰는 PC: 본인 확인하면 로그인 그대로, [모두 로그아웃]은 바로 지움', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { d, log, st } = fakeDeps();
  const g = new GuardService(d);
  g.setSharedPc(true);
  st.idle = 400; // 대표 5분
  await g.tick();
  assert.equal(g.locked, true);
  const r = await g.unlock('hello');
  assert.equal(r.ok, true);
  assert.equal(g.state().awayDeadline, null);
  t.mock.timers.tick(G.SHARED_GRACE_SEC * 1000 + 1000);
  await new Promise((res) => setImmediate(res));
  assert.ok(!log.includes('clearWeb'), '본인 확인 뒤에는 지우지 않음');
  // 다시 자리 비움 → 이번엔 [네, 모두 로그아웃]
  st.idle = 5;
  await g.tick();
  st.idle = 400;
  await g.tick();
  await g.logoutEverything('자리를 뜬다고 해서');
  assert.ok(log.includes('clearErp') && log.includes('clearWeb'));
  assert.equal(g.locked, false);
});

test('0.9.1 여러 사람이 쓰는 PC: Windows 잠금·절전이면 묻지 않고 모두 지움, 혼자 쓰면 지금처럼', async () => {
  {
    const { d, log } = fakeDeps();
    const g = new GuardService(d);
    g.setSharedPc(true);
    await g.onSystemLock();
    assert.ok(log.includes('clearErp') && log.includes('clearWeb'));
    assert.equal(g.locked, false);
  }
  {
    const { d, log } = fakeDeps();
    const g = new GuardService(d);
    g.setSharedPc(false);
    await g.onSystemLock();
    assert.equal(g.locked, true, '혼자 쓰면 화면 잠금만');
    assert.ok(!log.includes('clearWeb'), '구글 로그인은 남김');
  }
  {
    const { d, st } = fakeDeps();
    const g = new GuardService(d);
    g.setSharedPc(true);
    st.role = 'staff';
    const r = g.setSharedPc(false);
    assert.equal(r.ok, false, '직원은 혼자 씀으로 못 돌림');
    st.role = 'owner';
    assert.equal(g.setSharedPc(false).ok, true);
  }
});
