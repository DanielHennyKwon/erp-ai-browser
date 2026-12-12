'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ErpWatcher, fetchIdentity, pickCompany, describe, jwtSub } = require('../src/main/erp-session');
const { askAI, errorMessage } = require('../src/main/ai');

const config = {
  erpSupabaseUrl: 'https://example.supabase.co',
  erpPublishableKey: 'sb_publishable_test',
  aiEndpoint: 'https://example.supabase.co/functions/v1/ai-browser',
};
const fakeJwt = (sub) => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.y`;

// ERP 탭 흉내: executeJavaScript가 ERP의 실제 localStorage 모양으로 읽기 스크립트를 실행한다.
function fakeErpTab(store) {
  return {
    isDestroyed: () => false,
    executeJavaScript: async (script) => {
      const localStorage = {
        getItem: (k) => (k in store ? store[k] : null),
        key: (i) => Object.keys(store)[i],
        get length() { return Object.keys(store).length; },
      };
      return new Function('localStorage', `return ${script};`)(localStorage);
    },
  };
}

function fakeFetch(routes, calls = []) {
  return async (url, opts) => {
    calls.push({ url, opts });
    for (const [part, body, status = 200] of routes) {
      if (url.includes(part)) return { ok: status < 300, status, json: async () => body };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

test('jwtSub reads the user id from a token', () => {
  assert.equal(jwtSub(fakeJwt('u-1')), 'u-1');
  assert.equal(jwtSub('garbage'), null);
});

test('pickCompany follows the ERP rule: saved company, then primary, then first active', () => {
  const cos = [
    { id: 'a', name: 'A', status: '이용중', is_primary: false },
    { id: 'b', name: 'B', status: '이용중', is_primary: true },
    { id: 'c', name: 'C', status: '승인대기', is_primary: true },
  ];
  assert.equal(pickCompany(cos, 'a').id, 'a');
  assert.equal(pickCompany(cos, 'c').id, 'b'); // 승인 전 회사는 저장돼 있어도 고르지 않음
  assert.equal(pickCompany(cos, null).id, 'b');
  assert.equal(pickCompany([{ id: 'c', status: '승인대기' }], null).id, 'c');
  assert.equal(pickCompany([], null), null);
});

test('fetchIdentity asks only for my profile and companies, with my token', async () => {
  const calls = [];
  const f = fakeFetch(
    [
      ['profiles?', [{ name: '권회계사', is_operator: false }]],
      ['companies?', [{ id: 'co1', name: '청현상사', status: '이용중', is_primary: true }]],
    ],
    calls,
  );
  const r = await fetchIdentity(config, { accessToken: fakeJwt('u-1'), company: null }, f);
  assert.deepEqual(r.company, { id: 'co1', name: '청현상사', active: true });
  assert.equal(r.userName, '권회계사');
  assert.ok(calls.every((c) => c.opts.headers.Authorization === `Bearer ${fakeJwt('u-1')}`));
  assert.ok(calls.some((c) => c.url.includes('id=eq.u-1')));
});

test('fetchIdentity reports an expired login', async () => {
  const r = await fetchIdentity(config, { accessToken: fakeJwt('u'), company: null }, fakeFetch([['rest/v1', {}, 401]]));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'expired');
  assert.equal(describe({ loggedIn: true }, r).state, 'expired');
});

test('describe labels', () => {
  assert.equal(describe({ loggedIn: false }, null).label, 'ERP 로그인 전');
  assert.equal(describe({ loggedIn: true }, { ok: true, operator: true, userName: '운영자' }).label, '운영자 · 운영자');
  assert.equal(
    describe({ loggedIn: true }, { ok: true, userName: '홍길동', company: { name: '가나상사', active: true } }).label,
    '가나상사 · 홍길동',
  );
});

test('ErpWatcher reads the ERP session key, follows company switches and notices ERP logout', async () => {
  const store = {
    'smb-tax-erp-auth': JSON.stringify({ access_token: fakeJwt('u-1'), expires_at: 9e9, user: { id: 'u-1' } }),
    'smbtax-curbiz': 'co2',
  };
  const tab = fakeErpTab(store);
  const events = [];
  const f = fakeFetch([
    ['profiles?', [{ name: '홍길동', is_operator: false }]],
    [
      'companies?',
      [
        { id: 'co1', name: '첫회사', status: '이용중', is_primary: true },
        { id: 'co2', name: '둘째회사', status: '이용중', is_primary: false },
      ],
    ],
  ]);
  const w = new ErpWatcher({ config, getErpWebContents: () => tab, onChange: (e) => events.push(e), fetchImpl: f });
  await w.check();
  assert.equal(events.at(-1).label, '둘째회사 · 홍길동');
  assert.equal(w.companyId(), 'co2');

  store['smbtax-curbiz'] = 'co1'; // ERP 화면에서 회사를 바꿈
  await w.check();
  assert.equal(events.at(-1).label, '첫회사 · 홍길동');

  const before = events.length;
  await w.check(); // 바뀐 게 없으면 알리지 않음
  assert.equal(events.length, before);

  delete store['smb-tax-erp-auth']; // ERP 화면에서 로그아웃
  await w.check();
  assert.equal(events.at(-1).state, 'out');
  assert.equal(events.at(-1).note, 'ERP에서 로그아웃했습니다.');
});

test('askAI sends the ERP token and the chosen company, never an AI key', async () => {
  const tab = fakeErpTab({ 'smb-tax-erp-auth': JSON.stringify({ access_token: 'tok-123', user: { id: 'u' } }), 'smbtax-curbiz': 'co9' });
  const sentReqs = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    sentReqs.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ answer: '안녕하세요' }) };
  };
  try {
    const r = await askAI(config, { mode: 'chat', question: '요약', page: null, tabKind: null }, tab, 'co1');
    assert.equal(r.ok, true);
    assert.equal(r.answer, '안녕하세요');
    const body = JSON.parse(sentReqs[0].opts.body);
    assert.equal(sentReqs[0].opts.headers.Authorization, 'Bearer tok-123');
    assert.equal(sentReqs[0].opts.headers.apikey, 'sb_publishable_test');
    assert.equal(body.company_id, 'co1');
  } finally {
    global.fetch = realFetch;
  }
});

test('askAI asks to log in when the ERP tab has no session', async () => {
  const r = await askAI(config, { mode: 'chat', question: 'q' }, fakeErpTab({}), null);
  assert.equal(r.ok, false);
  assert.match(r.message, /로그인/);
});

test('errorMessage explains a missing server function', () => {
  assert.match(errorMessage(404, {}), /배포되지 않았습니다/);
  assert.equal(errorMessage(403, { error: '이 회사 자료에 접근할 수 없어요' }), '이 회사 자료에 접근할 수 없어요');
});

test('askAI compare sends the web tab as page and the ERP screen as erp_page', async () => {
  const tab = fakeErpTab({ 'smb-tax-erp-auth': JSON.stringify({ access_token: 'tok-1', user: { id: 'u' } }) });
  const sentReqs = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    sentReqs.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ answer: '| 항목 | 차이 |\n|---|---|\n| 잔액 | 0 |' }) };
  };
  try {
    const r = await askAI(config, {
      mode: 'compare', question: '거래처 잔액',
      page: { url: 'https://bank.example/list', title: '은행', text: '누리출판 1,000' },
      erpPage: { url: 'https://smb-tax-erp.vercel.app/', title: 'ERP', text: '누리출판 900' },
      tabKind: 'web',
    }, tab, 'co1');
    assert.equal(r.ok, true);
    const body = JSON.parse(sentReqs[0].opts.body);
    assert.equal(body.mode, 'compare');
    assert.equal(body.page.text, '누리출판 1,000');
    assert.equal(body.erp_page.text, '누리출판 900');
    assert.equal(body.question, '거래처 잔액');
    assert.equal(r.sent.chars, '누리출판 1,000'.length + '누리출판 900'.length);
  } finally {
    global.fetch = realFetch;
  }
});
