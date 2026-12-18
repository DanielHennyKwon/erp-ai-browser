'use strict';
// 투자·운용 업종 묶음(2026-12-18 초안): 업종이 투자·자산운용이고 회사 ERP에 그 메뉴가 있을 때만 보이고, 아니면 흔적 없이 숨김
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/main/fund');
const M = require('../src/main/modules');
const EG = require('../src/main/erp-guide');
const { ErpWatcher } = require('../src/main/erp-session');

// ERP 화면 흉내: 왼쪽 메뉴(.nav)와 그 안 단추, window.__erp(indProf·myCo)
function fakeDom({ nav = true, fundBtn = false, ind = null, tab = null, erp = true, clicks = [] } = {}) {
  const btn = (sel) => ({ click: () => clicks.push(sel), getAttribute: () => tab });
  const document = {
    querySelector: (sel) => {
      if (sel === '.nav') return nav ? {} : null;
      if (sel === '.nav [data-view="fund"]') return nav && fundBtn ? btn(sel) : null;
      if (sel === '[data-fdtab].pri') return tab ? btn(sel) : null;
      if (sel === '[data-fdtab]') return clicks.length ? {} : null;
      if (sel.startsWith('[data-fdtab="')) return btn(sel);
      return null;
    },
  };
  const window = erp ? { __erp: { myCo: () => ({ id: 'co1' }), indProf: () => ind } } : {};
  return { document, window };
}
const run = (script, dom) => new Function('document', 'window', `return ${script};`)(dom.document, dom.window);

test('ERP 탭 읽기: 메뉴가 있는지와 ERP가 정한 업종만 읽는다', () => {
  assert.deepEqual(F.normalizeRead(run(F.READ_PART, fakeDom({ fundBtn: true, ind: 'fund', tab: 'fee' }))), { nav: true, ind: 'fund', tab: 'fee' });
  assert.deepEqual(F.normalizeRead(run(F.READ_PART, fakeDom({ fundBtn: false, ind: 'cons' }))), { nav: false, ind: 'cons', tab: null });
  // 메뉴가 안 그려진 화면(로그인 등)은 모름(null)
  assert.deepEqual(F.normalizeRead(run(F.READ_PART, fakeDom({ nav: false, ind: 'fund' }))), { nav: null, ind: 'fund', tab: null });
  // #35가 없는 옛 ERP: window.__erp에 indProf가 없어도 깨지지 않음
  assert.deepEqual(F.normalizeRead(run(F.READ_PART, fakeDom({ erp: false }))), { nav: false, ind: null, tab: null });
  // 이상한 값은 버림
  assert.deepEqual(F.normalizeRead({ nav: 'yes', ind: '<script>', tab: 'evil' }), { nav: null, ind: null, tab: null });
  assert.deepEqual(F.normalizeRead(null), { nav: null, ind: null, tab: null });
});

test('보일지: ERP 메뉴가 있고 업종이 투자·자산운용일 때만, 모르면 숨김', () => {
  const ok = { erpOn: true, confirmed: true, operator: false, nav: true, ind: 'fund' };
  assert.equal(F.visible(ok), true);
  assert.equal(F.visible({ ...ok, nav: false }), false, '#35 없는 ERP·쉬운 화면·권한 꺼짐');
  assert.equal(F.visible({ ...ok, nav: null }), false, '메뉴를 아직 못 읽음');
  for (const ind of ['gen', 'cons', 'mfg', 'trade', null]) assert.equal(F.visible({ ...ok, ind }), false, `업종 ${ind}`);
  assert.equal(F.visible({ ...ok, confirmed: false }), false, '서버가 확인한 로그인 전');
  assert.equal(F.visible({ ...ok, operator: true }), false, '운영자');
  assert.equal(F.visible({ ...ok, erpOn: false }), false, 'ERP 없이 쓰는 중');
  assert.equal(F.visible({ ...ok, moduleOn: false }), false, '사용자가 모듈을 끔');
  assert.equal(F.applicable({ ...ok, moduleOn: false }), true, '꺼도 모듈 목록에는 보여 다시 켤 수 있음');
  assert.equal(F.visible(), false);
});

test('모듈: 투자·운용은 업종이 맞을 때만 목록에 나오고, 다른 업종 PC 설정 파일에는 남지 않음', () => {
  assert.deepEqual(M.IDS, ['core', 'erp', 'docs', 'tax'], '기본 모듈 목록은 그대로');
  assert.equal('fund' in M.defaults(), false);
  assert.equal(M.publicState(M.defaults()).some((m) => m.id === 'fund'), false);
  const st = M.publicState(M.defaults(), ['fund']);
  const f = st.find((m) => m.id === 'fund');
  assert.equal(f.on, true);
  assert.equal(f.industry, true);
  assert.equal(M.enabled(M.defaults(), 'fund'), true, '기본은 켬');
  assert.equal(M.enabled({ erp: false }, 'fund'), false, 'ERP·회계 모듈이 꺼지면 함께 꺼짐');
  const r = M.toggle(M.defaults(), 'fund', false);
  assert.equal(r.changed, true);
  assert.equal(r.restart, false);
  assert.equal(M.enabled(r.mods, 'fund'), false);
  assert.deepEqual(M.normalize(r.mods), { core: true, erp: true, docs: true, tax: true, fund: false });
  assert.equal(M.toggle(M.defaults(), 'fund', true).changed, false, '이미 켜짐');
  assert.equal(M.moduleOfRequest({ module: 'fund', mode: 'chat' }), 'fund');
  assert.equal(M.requestAllowed(r.mods, { module: 'fund' }).ok, false);
  assert.match(M.requestAllowed(r.mods, { module: 'fund' }).message, /투자·운용 모듈이 꺼져/);
});

test('화면 알아내기: 투자·운용 화면만, 다른 ERP 화면은 아님', () => {
  const fundText = '투자·운용 펀드·조합 대장 출자자 관리보수 미수 보수 투자자산 기준액 보수율 보수 전표 만들기';
  assert.equal(F.isFundScreen(fundText), true);
  for (const t of ['급여대장 지급액계 차인지급액', '재무상태표 손익계산서 단기매매증권', '부가가치세 과세표준', '']) assert.equal(F.isFundScreen(t), false, t);
  assert.equal(F.tabOf(fundText, 'hold'), 'hold', 'ERP에서 읽은 탭이 먼저');
  assert.equal(F.tabOf(fundText, null), 'fee');
  assert.equal(F.tabOf('펀드·조합 대장 약정총액 출자잔액', null), 'funds');
});

test('AI 도움말: 투자·운용 점검은 F 규칙만, 한도 안, 계산은 ERP 값 그대로', () => {
  const q = F.reconcileQuestion('펀드·조합 대장 관리보수 투자자산 보수 전표 만들기', '이번 분기', '2026년 · 제5기', 'fee');
  assert.match(q, /F1 관리보수 계산 = 보수 전표/);
  assert.match(q, /F5 /);
  assert.doesNotMatch(q, /\bR\d+\b/, 'ERP 공통 R 규칙과 섞지 않음');
  assert.match(q, /확인 필요/);
  assert.match(q, /회계연도: 2026년/);
  assert.ok(q.length < 4000);
  const h = F.explainHint('', 'ar');
  assert.match(h, /미수 보수/);
  assert.match(h, /다시 계산하지 말고/);
  // 각 탭은 규칙이 있음
  for (const t of F.TAB_IDS) assert.ok(F.TAB_RULES[t].length >= 1 && F.TAB_RULES[t].every((r) => F.RULES[r]), t);
});

test('다른 업종 화면의 설명·점검 질문에는 투자·운용 흔적이 없음', () => {
  const text = '급여대장 지급액계 차인지급액 4대보험';
  const all = EG.explainHint(text, null) + EG.reconcileQuestion(text, '', null);
  assert.doesNotMatch(all, /투자|펀드|관리보수|F\d/);
});

test('ERP에서 투자·운용 열기: 메뉴 단추를 누르고, 없으면 아무것도 안 함', () => {
  const clicks = [];
  const r = run(F.openScript('lps'), fakeDom({ fundBtn: true, ind: 'fund', clicks }));
  assert.equal(r.ok, true);
  assert.deepEqual(clicks, ['.nav [data-view="fund"]', '[data-fdtab="lps"]']);
  const c2 = [];
  assert.equal(run(F.openScript('lps'), fakeDom({ fundBtn: false, clicks: c2 })).ok, false);
  assert.deepEqual(c2, [], '다른 업종이면 누르지 않음');
  assert.doesNotMatch(F.openScript('"];alert(1)//'), /alert/, '모르는 탭 이름은 넣지 않음');
});

test('ErpWatcher: 같은 회사에서 메뉴가 잠깐 안 보이면 지난 값, 회사를 바꾸면 처음부터', async () => {
  const fakeJwt = (sub) => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.y`;
  const store = { 'smb-tax-erp-auth': JSON.stringify({ access_token: fakeJwt('u1'), user: { id: 'u1' } }), 'smbtax-curbiz': 'co1' };
  let dom = fakeDom({ fundBtn: true, ind: 'fund' });
  const tab = {
    isDestroyed: () => false,
    executeJavaScript: async (script) => {
      const localStorage = { getItem: (k) => (k in store ? store[k] : null), key: (i) => Object.keys(store)[i], get length() { return Object.keys(store).length; } };
      return new Function('localStorage', 'document', 'window', `return ${script};`)(localStorage, dom.document, dom.window);
    },
  };
  const fetchImpl = async (url) => ({
    ok: true,
    status: 200,
    json: async () => (url.includes('profiles?') ? [{ name: '대표', is_operator: false }] : url.includes('companies?') ? [{ id: 'co1', name: '가', status: '이용중' }, { id: 'co2', name: '나', status: '이용중' }] : [{ role: 'owner', company_id: 'co1' }, { role: 'owner', company_id: 'co2' }]),
  });
  const events = [];
  const w = new ErpWatcher({ config: { erpSupabaseUrl: 'https://x.supabase.co', erpPublishableKey: 'k' }, getErpWebContents: () => tab, onChange: (e) => events.push(e), fetchImpl });
  await w.check();
  assert.deepEqual(w.fund(), { nav: true, ind: 'fund', tab: null });
  dom = fakeDom({ nav: false }); // 화면을 다시 그리는 순간
  await w.check();
  assert.deepEqual(w.fund(), { nav: true, ind: 'fund', tab: null }, '같은 사람·회사면 지난 값');
  dom = fakeDom({ fundBtn: true, ind: 'fund', tab: 'hold' });
  const before = events.length;
  await w.check();
  assert.equal(w.fund().tab, 'hold');
  assert.ok(events.length > before, '탭이 바뀌면 알림');
  store['smbtax-curbiz'] = 'co2';
  dom = fakeDom({ nav: false });
  await w.check();
  assert.deepEqual(w.fund(), { nav: null, ind: null, tab: null }, '회사가 바뀌면 지난 값을 쓰지 않음');
  delete store['smb-tax-erp-auth'];
  await w.check();
  assert.equal(w.fund(), null, '로그아웃하면 없음');
});
