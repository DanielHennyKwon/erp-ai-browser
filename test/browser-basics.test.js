'use strict';
// 2.0.1 시범 전 작은 개선: 크롬 같은 기본 동작(오른쪽 단추 메뉴·찾기·확대·인쇄·닫은 탭·단축키·탭 아이콘·연결 실패 안내·주소창 AI)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BB = require('../src/main/browser-basics');
const { isSearchInput, normalizeInput } = require('../src/main/policy');
const U = require('../src/main/vault/usage');
const { VaultService } = require('../src/main/vault');

const ids = (plan) => plan.filter((x) => x.id).map((x) => x.id);

test('오른쪽 단추 메뉴: 빈 곳은 뒤로·앞으로·새로고침·찾기·인쇄', () => {
  const p = BB.contextMenuPlan({}, { canGoBack: true, canGoForward: false, aiOn: true });
  assert.deepEqual(ids(p), ['back', 'forward', 'reload', 'find', 'print']);
  assert.equal(p.find((x) => x.id === 'forward').enabled, false);
  assert.equal(p.find((x) => x.id === 'back').enabled, true);
});

test('오른쪽 단추 메뉴: 링크·이미지·글 고르기·입력 칸', () => {
  assert.deepEqual(ids(BB.contextMenuPlan({ linkURL: 'https://a.example/x' }, {})).slice(0, 2), ['link-new-tab', 'link-copy']);
  assert.equal(ids(BB.contextMenuPlan({ linkURL: 'javascript:alert(1)' }, {})).includes('link-new-tab'), false, 'http(s)가 아닌 링크는 열지 않음');
  const img = ids(BB.contextMenuPlan({ mediaType: 'image', srcURL: 'https://a.example/i.png' }, {}));
  assert.deepEqual(img.slice(0, 3), ['image-new-tab', 'image-save', 'image-copy']);
  const sel = BB.contextMenuPlan({ selectionText: '  부가가치세 신고 기한  ' }, { aiOn: true });
  assert.deepEqual(ids(sel), ['copy', 'ask-ai', 'find', 'print']);
  assert.match(sel.find((x) => x.id === 'ask-ai').label, /부가가치세 신고 기한/);
  assert.equal(ids(BB.contextMenuPlan({ selectionText: '글' }, { aiOn: false })).includes('ask-ai'), false, 'AI 연결 전이면 AI 줄 없음');
  const edit = BB.contextMenuPlan({ isEditable: true, editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canUndo: false } }, {});
  assert.deepEqual(ids(edit), ['undo', 'cut', 'copy', 'paste', 'select-all', 'find', 'print']);
  assert.equal(edit.find((x) => x.id === 'undo').enabled, false);
});

test('오른쪽 단추 메뉴: 비밀번호 칸은 복사·AI 없음, 잠금 중에는 메뉴 없음', () => {
  const pw = BB.contextMenuPlan({ isEditable: true, inputFieldType: 'password', selectionText: 'secret', editFlags: { canCopy: true, canPaste: true } }, { aiOn: true });
  assert.equal(pw.find((x) => x.id === 'copy').enabled, false);
  assert.equal(ids(pw).includes('ask-ai'), false);
  assert.deepEqual(BB.contextMenuPlan({ selectionText: 'x' }, { locked: true, aiOn: true }), []);
  const p = BB.contextMenuPlan({ linkURL: 'https://a.example', selectionText: 'a' }, { aiOn: true });
  assert.notEqual(p[0].type, 'separator');
  assert.notEqual(p[p.length - 1].type, 'separator');
  for (let i = 1; i < p.length; i++) assert.ok(!(p[i].type === 'separator' && p[i - 1].type === 'separator'), '구분선이 겹치지 않음');
});

test('선택한 글을 AI에게: 질문 칸에 넣을 글(길면 자름)', () => {
  assert.equal(BB.askAiText('   '), '');
  assert.match(BB.askAiText('원천세'), /^다음 글을 쉽게 설명해 줘:\n"원천세"$/);
  assert.ok(BB.askAiText('가'.repeat(5000)).length < 2100);
});

test('닫은 탭 다시 열기: 최근 10개, 빈 탭은 기억 안 함, 비우기', () => {
  const c = new BB.ClosedTabs(10);
  assert.equal(c.push({ url: 'about:blank' }), false);
  assert.equal(c.push({ url: 'file:///C:/x' }), false);
  for (let i = 1; i <= 12; i++) c.push({ url: `https://s${i}.example/`, title: `S${i}` });
  assert.equal(c.size, 10);
  assert.equal(c.pop().url, 'https://s12.example/');
  assert.equal(c.pop().title, 'S11');
  c.clear();
  assert.equal(c.pop(), null);
});

test('크롬 단축키: Ctrl+1~8은 그 순서 탭, Ctrl+9는 마지막, Ctrl+Tab은 돈다', () => {
  const order = [1, 4, 7, 9]; // ERP → 고전 → 보안 → 구글
  assert.equal(BB.tabIdForNumber(1, order), 1);
  assert.equal(BB.tabIdForNumber(2, order), 4);
  assert.equal(BB.tabIdForNumber(5, order), null);
  assert.equal(BB.tabIdForNumber(9, order), 9);
  assert.equal(BB.tabIdForNumber(0, order), null);
  assert.equal(BB.nextTabId(order, 9, 1), 1);
  assert.equal(BB.nextTabId(order, 1, -1), 9);
  assert.equal(BB.nextTabId(order, 4, 1), 7);
  assert.equal(BB.nextTabId([], 1, 1), null);
});

test('확대·축소: 크롬과 같은 단계, 끝에서 멈춤, 0이면 100%', () => {
  assert.equal(BB.zoomNext(1, 1), 1.1);
  assert.equal(BB.zoomNext(1, -1), 0.9);
  assert.equal(BB.zoomNext(1.1, 1), 1.25);
  assert.equal(BB.zoomNext(5, 1), 5);
  assert.equal(BB.zoomNext(0.25, -1), 0.25);
  assert.equal(BB.zoomNext(1.75, 0), 1);
  assert.equal(BB.zoomNext(1.04, 1), 1.1, '사이 값이면 다음 단계로');
});

test('탭 아이콘: https·data 그림만, 작은 것만 data: 주소로', () => {
  assert.equal(BB.pickFavicon(['https://a.example/f.svg', 'https://a.example/f.png']), 'https://a.example/f.png');
  assert.equal(BB.pickFavicon(['http://a.example/f.ico']), 'http://a.example/f.ico');
  assert.equal(BB.pickFavicon(['file:///C:/x.ico', 'chrome://x']), null);
  assert.equal(BB.pickFavicon(['javascript:1']), null);
  assert.equal(BB.pickFavicon(null), null);
  assert.match(BB.faviconDataUrl('image/png; charset=x', Buffer.from([1, 2, 3])), /^data:image\/png;base64,/);
  assert.equal(BB.faviconDataUrl('text/html', Buffer.from('x')), null);
  assert.equal(BB.faviconDataUrl('image/png', Buffer.alloc(BB.FAVICON_MAX + 1)), null);
  assert.equal(BB.faviconDataUrl('image/png', Buffer.alloc(0)), null);
});

test('연결 실패 안내: 쉬운 말, 인증서 오류는 넘어가기 없음, 멈춤(-3)은 실패 아님', () => {
  const a = BB.netErrorInfo(-106, 'https://www.hometax.go.kr/x');
  assert.equal(a.title, '인터넷에 연결되어 있지 않아요');
  assert.equal(a.host, 'www.hometax.go.kr');
  assert.equal(a.retry, true);
  assert.equal(BB.netErrorInfo(-105, 'https://nope.example').title, '사이트 주소를 찾지 못했어요');
  const c = BB.netErrorInfo(-202, 'https://bad.example');
  assert.equal(c.cert, true);
  assert.equal('proceed' in c, false);
  assert.equal(BB.netErrorInfo(-999, '').title, '페이지를 열지 못했어요');
  assert.equal(BB.isShowableFailure(-3, true), false);
  assert.equal(BB.isShowableFailure(-105, false), false, '안쪽 틀(iframe) 실패는 안내하지 않음');
  assert.equal(BB.isShowableFailure(-105, true), true);
  for (const code of [-106, -105, -102, -7, -118, -100, -21, -109, -130, -310, -20, -202, -1]) {
    const t = BB.netErrorInfo(code, 'https://a.example');
    assert.ok(!/ERR_|net::/.test(t.title + t.detail), '오류 글을 그대로 보이지 않음');
  }
});

test('주소창 AI: 주소가 아닌 글만 묻기 대상(검색은 지금처럼)', () => {
  assert.equal(isSearchInput('부가세 신고 기한 언제야'), true);
  assert.equal(isSearchInput('원천세'), true);
  assert.equal(isSearchInput('https://www.hometax.go.kr'), false);
  assert.equal(isSearchInput('hometax.go.kr'), false);
  assert.equal(isSearchInput('localhost:3000'), false);
  assert.equal(isSearchInput('about:blank'), false);
  assert.equal(isSearchInput('mailto:a@b.c'), false);
  assert.equal(isSearchInput(''), false);
  // 검색어로 보는 글은 normalizeInput도 검색 주소로 만든다(두 규칙이 어긋나지 않음)
  for (const q of ['부가세 신고 기한 언제야', '원천세', '3.3% 원천징수']) assert.ok(normalizeInput(q, 'https://www.google.com/search?q=').startsWith('https://www.google.com/search?q='));
});

test('주소창 AI: 셸 화면의 isSearchText가 policy와 같은 규칙', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'shell.js'), 'utf8');
  const m = /function isSearchText\(input\) \{[\s\S]*?\n\}/.exec(src);
  assert.ok(m, 'shell.js에 isSearchText가 있음');
  const isSearchText = new Function(`${m[0]}; return isSearchText;`)();
  for (const q of ['부가세 신고 기한', 'hometax.go.kr', 'https://a.b', 'localhost', 'a b.com', 'note:x', '']) assert.equal(isSearchText(q), isSearchInput(q), q);
});

// ---------- 보관함 사용 기록 ----------
const fakeCipher = {
  available: () => true,
  describe: () => '시험',
  encrypt: (t) => Buffer.concat([Buffer.from('EAV1'), Buffer.from(t, 'utf8').reverse()]),
  decrypt: (b) => Buffer.from(b.subarray(4)).reverse().toString('utf8'),
};

test('보관함 사용 기록: 사이트·일·시각만, 겹치면 하나, 90일·300개', () => {
  const log = U.emptyLog();
  const day = 24 * 3600 * 1000;
  U.add(log, { action: 'fill', origin: 'https://www.shop.example' }, 1000);
  U.add(log, { action: 'fill', origin: 'https://www.shop.example' }, 2000); // 3초 안에 같은 일
  assert.equal(log.items.length, 1);
  assert.deepEqual(log.items[0], { at: 2000, action: 'fill', host: 'shop.example' });
  assert.equal(U.add(log, { action: 'steal', origin: 'https://x' }, 3000), false);
  U.add(log, { action: 'copy', origin: 'https://bank.example' }, 100 * day);
  assert.equal(log.items.length, 1, '90일 지난 기록은 지움');
  for (let i = 0; i < 350; i++) U.add(log, { action: 'reveal', origin: `https://s${i}.example` }, 100 * day + i * 5000);
  assert.equal(log.items.length, U.MAX_ITEMS);
  const v = U.view(log);
  assert.equal(v[0].host, 's349.example');
  assert.equal(v[0].label, '비밀번호 보기');
  const s = U.sanitize({ items: [{ at: 'x', action: 'fill' }, { at: 5, action: 'nope' }, { at: 9, action: 'save', host: 'a.b', password: 'pw' }] }, 10);
  assert.deepEqual(s.items, [{ at: 9, action: 'save', host: 'a.b' }], '모르는 칸(비밀번호 등)은 버림');
});

test('보관함 사용 기록: 채우기·보기·복사·저장이 남고, 값은 안 남고, 잠기면 못 봄', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'erpai-usage-'));
  let now = 1_800_000_000_000;
  const session = { loggedIn: true, userId: 'u1', accessToken: 'x' };
  const v = new VaultService({ baseDir: base, config: { erpSupabaseUrl: 'https://x.supabase.co' }, cipher: fakeCipher, getSession: () => session, now: () => now });
  v.setUser(session, { ok: true, userName: '권회계사' });
  assert.equal(await v.loginOp('add', { origin: 'https://www.shop.example', username: 'kim', password: 'p@ss-1' }), 'added');
  const id = (await v.loginList()).entries[0].id;
  now += 10000;
  assert.ok(v.fillValue(id, 'https://www.shop.example/login'));
  now += 10000;
  assert.ok(v.fillValue(id, 'https://www.shop.example/login', 'auto'));
  now += 10000;
  await v.reveal(id);
  now += 10000;
  await v.reveal(id, 'copy');
  assert.equal(v.fillValue(id, 'https://evil.example/login'), null, '다른 사이트에는 안 채움(기록도 안 남음)');
  const list = (await v.usageList()).items;
  assert.deepEqual(list.map((x) => x.action), ['copy', 'reveal', 'auto', 'fill', 'save']);
  assert.ok(list.every((x) => x.host === 'shop.example'));
  const raw = fs.readFileSync(path.join(base, 'profiles', fs.readdirSync(path.join(base, 'profiles'))[0], 'usage.enc'));
  assert.equal(fakeCipher.decrypt(raw).includes('p@ss-1'), false);
  assert.equal(fakeCipher.decrypt(raw).includes('kim'), false);
  // 다시 열어도 남아 있음
  const v2 = new VaultService({ baseDir: base, config: { erpSupabaseUrl: 'https://x.supabase.co' }, cipher: fakeCipher, getSession: () => session, now: () => now });
  v2.setUser(session, { ok: true });
  assert.equal((await v2.usageList()).items.length, 5);
  // 보관함 비밀번호로 잠그면 기록도 잠김
  assert.equal((await v2.setLockMode({ mode: 'pin', pin: 'mango-77' })).ok, true);
  v2.lockNow();
  await assert.rejects(v2.usageList(), /잠겨/);
  v2.pcPin('mango-77');
  assert.equal(await v2.usageClear(), true);
  assert.equal((await v2.usageList()).items.length, 0);
});
