'use strict';
// 코어와 모듈(1.0): ERP 없이 시작, 모듈 켜고 끄기, 이 PC 사용자 프로필, ERP 없을 때의 보호 설정
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const M = require('../src/main/modules');
const G = require('../src/main/guard');
const { GuardService } = require('../src/main/guard-service');
const { VaultService } = require('../src/main/vault');

const fakeCipher = {
  available: () => true,
  describe: () => '시험',
  encrypt: (t) => Buffer.concat([Buffer.from('EAV1'), Buffer.from(t, 'utf8').reverse()]),
  decrypt: (b) => Buffer.from(b.subarray(4)).reverse().toString('utf8'),
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'erpai-mod-'));

test('모듈 목록: 코어는 늘 켜짐, 나머지는 기본 켬', () => {
  assert.deepEqual(M.IDS, ['core', 'erp', 'docs', 'tax']);
  assert.deepEqual(M.defaults(), { core: true, erp: true, docs: true, tax: true });
  const n = M.normalize({ core: false, erp: false, docs: 'yes', evil: true });
  assert.deepEqual(n, { core: true, erp: false, docs: true, tax: true }, '코어는 못 끄고, 모르는 키·잘못된 값은 버림');
});

test('모듈 설정 저장·읽기(이 PC의 modules.json)', () => {
  const dir = tmp();
  assert.deepEqual(M.load(dir), M.defaults(), '파일이 없으면 기본값');
  M.save(dir, { erp: false, tax: false });
  assert.deepEqual(M.load(dir), { core: true, erp: false, docs: true, tax: false });
  fs.writeFileSync(path.join(dir, M.FILE), '{깨진');
  assert.deepEqual(M.load(dir), M.defaults(), '깨진 파일이면 기본값');
});

test('ERP·회계 모듈을 바꾸면 다시 시작, 다른 모듈은 바로', () => {
  let r = M.toggle(M.defaults(), 'erp', false);
  assert.equal(r.changed, true);
  assert.equal(r.restart, true);
  assert.equal(r.mods.erp, false);
  r = M.toggle(r.mods, 'docs', false);
  assert.equal(r.restart, false);
  assert.equal(r.mods.docs, false);
  r = M.toggle(r.mods, 'core', false);
  assert.equal(r.changed, false, '코어는 끌 수 없음');
  assert.equal(M.toggle(M.defaults(), 'erp', true).changed, false, '같은 값이면 바뀐 것 없음');
  assert.throws(() => M.toggle(M.defaults(), 'nope', true), /모르는 모듈/);
});

test('AI 요청이 어느 모듈 것인지, 꺼진 모듈이면 막음', () => {
  assert.equal(M.moduleOfRequest({ mode: 'explain_erp' }), 'erp');
  assert.equal(M.moduleOfRequest({ mode: 'chat', tabKind: 'erp' }), 'erp');
  assert.equal(M.moduleOfRequest({ mode: 'compare', erpPage: {} }), 'erp');
  assert.equal(M.moduleOfRequest({ mode: 'chat', tabKind: 'web' }), 'core');
  assert.equal(M.moduleOfRequest({ module: 'docs', mode: 'summarize' }), 'docs');
  assert.equal(M.moduleOfRequest({ module: 'tax', mode: 'chat' }), 'tax');
  const off = M.normalize({ docs: false });
  assert.equal(M.requestAllowed(off, { module: 'docs' }).ok, false);
  assert.match(M.requestAllowed(off, { module: 'docs' }).message, /일반 업무/);
  assert.equal(M.requestAllowed(off, { module: 'tax' }).ok, true);
  assert.equal(M.requestAllowed(off, { mode: 'chat' }).ok, true, '코어는 늘 됨');
});

test('셸 화면에 보낼 목록에는 이름·설명·켜짐만', () => {
  const list = M.publicState({ erp: false });
  assert.equal(list.length, 4);
  const erp = list.find((m) => m.id === 'erp');
  assert.equal(erp.on, false);
  assert.equal(erp.restart, true);
  assert.equal(list.find((m) => m.id === 'core').always, true);
});

test('이 PC 사용자 프로필 ID: 같은 사람이면 같고, 원래 이름은 남기지 않음', () => {
  const a = M.localProfileId({ username: 'Kim', hostname: 'PC-1' });
  assert.equal(a, M.localProfileId({ username: 'kim', hostname: 'pc-1' }), '대소문자 무시');
  assert.notEqual(a, M.localProfileId({ username: 'lee', hostname: 'pc-1' }));
  assert.notEqual(a, M.localProfileId({ username: 'kim', hostname: 'pc-2' }));
  assert.match(a, /^local-[0-9a-f]{24}$/);
  assert.ok(!a.includes('kim') && !a.includes('pc-1'));
});

test('ERP 없이 쓸 때 보호 설정: ERP 로그아웃→잠금, ERP 다시 로그인→Windows Hello', () => {
  const op = G.noErpPolicy(G.DEFAULTS.operator);
  assert.equal(op.idleAction, 'lock');
  assert.equal(op.unlock, 'hello');
  assert.deepEqual(G.noErpPolicy(G.DEFAULTS.staff), G.DEFAULTS.staff, '다른 값은 그대로');
});

function guardDeps(over = {}) {
  const log = [];
  const st = { idle: 0, hello: 'verified', pin: false };
  const d = {
    file: path.join(tmp(), 'guard.json'),
    idleSeconds: () => st.idle,
    currentRole: () => null, // ERP 없으면 역할을 모름 → 직원 기준
    currentUserId: () => null,
    setLockMode: (m) => log.push(`mode:${m}`),
    clearErp: async () => log.push('clearErp'),
    clearWeb: async () => log.push('clearWeb'),
    stopAgent: () => log.push('stopAgent'),
    hello: async () => ({ status: st.hello }),
    hasPin: () => st.pin,
    pinCheck: () => ({ ok: false }),
    emit: () => {},
    toast: (t) => log.push(`toast:${t}`),
    erpEnabled: () => false,
    ...over,
  };
  return { d, log, st };
}

test('ERP 없이 쓸 때: 직원 기준 10분 잠금, 설정은 못 바꿈(ERP 끄기로 보호를 약하게 못 함)', async () => {
  const { d, st } = guardDeps();
  const g = new GuardService(d);
  assert.equal(g.state().erpOff, true);
  assert.equal(g.state().canEdit, false);
  st.idle = 599;
  await g.tick();
  assert.equal(g.locked, false);
  st.idle = 601;
  await g.tick();
  assert.equal(g.locked, true);
});

test('ERP 없이 쓸 때: Windows Hello도 보관함 비밀번호도 없으면 로그인을 지우고 연다', async () => {
  const { d, st, log } = guardDeps();
  const g = new GuardService(d);
  st.hello = 'unavailable';
  g.lock();
  const r = await g.unlock('hello');
  assert.equal(r.fallback, 'erp');
  assert.match(r.message, /로그인 지우고 열기/);
  const r2 = await g.unlock('erp');
  assert.equal(r2.ok, true);
  assert.equal(g.locked, false);
  assert.ok(log.includes('clearErp') && log.includes('clearWeb'), '이 PC 사용자 프로필(clearErp 자리)과 일반 탭 로그인을 닫음');
  assert.ok(!log.includes('mode:erp'), 'ERP 다시 로그인 화면으로 가지 않음');
});

test('ERP를 켜고 쓸 때 보호 동작은 그대로(erpEnabled가 true)', async () => {
  const { d } = guardDeps({ erpEnabled: () => true, currentRole: () => 'operator', currentUserId: () => 'u-1' });
  const g = new GuardService(d);
  assert.equal(g.state().erpOff, false);
  assert.equal(g.policy().unlock, 'erp_relogin');
});

test('보관함: 이 PC 사용자 프로필로 열고 닫기, ERP 사용자 보관함과 섞이지 않음', () => {
  const dir = tmp();
  const v = new VaultService({ baseDir: dir, config: { erpUrl: 'https://erp.example' }, cipher: fakeCipher, getSession: () => null });
  v.loginHint = '본인 확인 뒤';
  assert.equal(v.status().ready, false);
  assert.match(v.status().message, /본인 확인/);
  assert.throws(() => v.bookmarkTree(), /본인 확인/);
  v.setLocalUser({ id: 'local-abc', label: '이 PC 사용자', base: 'local' });
  assert.equal(v.status().ready, true);
  v.toggleBookmark({ url: 'https://example.com/', title: '예시' });
  assert.equal(v.isBookmarked('https://example.com/'), true);
  v.setLocalUser(null);
  assert.equal(v.status().ready, false);
  // 같은 사람이 다시 열면 그대로
  v.setLocalUser({ id: 'local-abc' });
  assert.equal(v.isBookmarked('https://example.com/'), true);
  // ERP 사용자 'local-abc'가 같은 ID여도 다른 파일(앞부분이 다름)
  const v2 = new VaultService({ baseDir: dir, config: { erpUrl: 'https://erp.example' }, cipher: fakeCipher, getSession: () => ({ loggedIn: true, userId: 'local-abc' }) });
  v2.setUser({ loggedIn: true, userId: 'local-abc' }, { ok: true, userName: '김' });
  assert.equal(v2.isBookmarked('https://example.com/'), false);
});
