'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const B = require('../src/main/vault/bookmarks');
const L = require('../src/main/vault/logins');
const { ProfileStore, profileKey, hashPin, checkPin, pinProblem, makeSafeStorageCipher } = require('../src/main/vault/store');
const { VaultLock } = require('../src/main/vault/lock');
const reauth = require('../src/main/vault/reauth');
const { findBrowserProfiles } = require('../src/main/vault/browsers');
const { VaultService } = require('../src/main/vault');

// 시험용 암호화: 뒤집기 + 표시(진짜 암호는 Electron safeStorage가 맡음)
const fakeCipher = {
  available: () => true,
  describe: () => '시험',
  encrypt: (t) => Buffer.concat([Buffer.from('EAV1'), Buffer.from(t, 'utf8').reverse()]),
  decrypt: (b) => Buffer.from(b.subarray(4)).reverse().toString('utf8'),
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'erpai-vault-'));

const CHROME_HTML = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">북마크바</H3>
    <DL><p>
        <DT><A HREF="https://www.hometax.go.kr/" ADD_DATE="1700000001">홈택스 &amp; 세금</A>
        <DT><H3>은행</H3>
        <DL><p>
            <DT><A HREF="https://bank.example.com/">은행 A</A>
            <DT><A HREF="javascript:alert(1)">나쁜 것</A>
        </DL><p>
    </DL><p>
    <DT><A HREF="https://naver.com/">네이버</A>
</DL><p>`;

test('북마크 HTML 읽기: 폴더 구조, 글자 풀기, 위험한 주소 버리기', () => {
  const r = B.parseBookmarkHtml(CHROME_HTML);
  assert.equal(r.urls, 3);
  assert.equal(r.skipped, 1);
  const bar = r.folder.children[0];
  assert.equal(bar.type, 'folder');
  assert.equal(bar.title, '북마크바');
  assert.equal(bar.children[0].title, '홈택스 & 세금');
  assert.equal(bar.children[0].addDate, 1700000001000);
  assert.equal(bar.children[1].title, '은행');
  assert.equal(bar.children[1].children.length, 1);
  assert.equal(r.folder.children[1].url, 'https://naver.com/');
  assert.throws(() => B.parseBookmarkHtml('<html>그냥 글</html>'));
});

test('북마크 HTML 쓰기 → 다시 읽기가 같다', () => {
  const tree = B.emptyTree();
  const r = B.parseBookmarkHtml(CHROME_HTML);
  B.mergeImported(tree, r.folder, { title: '가져옴 <시험>' });
  B.addBookmark(tree, { title: '"따옴표" & <꺾쇠>', url: 'https://a.example/?q=1&x=2' });
  const html = B.toBookmarkHtml(tree);
  assert.match(html, /^<!DOCTYPE NETSCAPE-Bookmark-file-1>/);
  assert.match(html, /&quot;따옴표&quot; &amp; &lt;꺾쇠&gt;/);
  const back = B.parseBookmarkHtml(html);
  assert.deepEqual(
    B.flatten({ root: back.folder }).map((x) => [x.type, x.title, x.url, x.depth]),
    B.flatten(tree).map((x) => [x.type, x.title, x.url, x.depth]),
  );
});

test('크롬 Bookmarks(JSON) 읽기와 시각 변환', () => {
  const json = JSON.stringify({
    roots: {
      bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: [{ type: 'url', name: '구글', url: 'https://google.com/', date_added: '13345000000000000' }, { type: 'url', name: 'x', url: 'chrome://settings' }] },
      other: { type: 'folder', name: 'Other', children: [{ type: 'folder', name: '업무', children: [{ type: 'url', name: 'ERP', url: 'https://erp.example/' }] }] },
      synced: { type: 'folder', name: 'Mobile', children: [] },
    },
  });
  const r = B.parseChromeBookmarks(json, '크롬 · 기본');
  assert.equal(r.urls, 2);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.folder.children.map((c) => c.title), ['북마크바', '기타 북마크']);
  assert.ok(B.chromeTimeToMs('13345000000000000') > Date.UTC(2023, 0, 1));
});

test('가져오기 합치기: 이미 있는 주소는 빼고 날짜 폴더에 넣기', () => {
  const tree = B.emptyTree();
  B.addBookmark(tree, { title: '네이버', url: 'https://naver.com/' });
  const r = B.mergeImported(tree, B.parseBookmarkHtml(CHROME_HTML).folder, { title: '가져온 북마크' });
  assert.equal(r.added, 2);
  assert.equal(r.dup, 1);
  const again = B.mergeImported(tree, B.parseBookmarkHtml(CHROME_HTML).folder, { title: '또' });
  assert.equal(again.added, 0);
  assert.equal(tree.root.children.length, 2);
});

test('북마크 고치기·옮기기·지우기', () => {
  const tree = B.emptyTree();
  const f = B.addFolder(tree, { title: '업무' });
  const a = B.addBookmark(tree, { title: 'A', url: 'https://a.example/' });
  B.addBookmark(tree, { title: 'B', url: 'https://b.example/' });
  assert.equal(B.move(tree, a.id, { toFolderId: f.id }), true);
  assert.equal(B.move(tree, f.id, { toFolderId: f.id }), false); // 제 안으로는 못 옮김
  B.update(tree, a.id, { title: '에이', url: 'https://a2.example/' });
  assert.throws(() => B.update(tree, a.id, { url: 'javascript:alert(1)' }));
  assert.equal(B.findByUrl(tree, 'https://a2.example/').length, 1);
  assert.equal(B.remove(tree, f.id), true);
  assert.equal(B.count(tree.root).urls, 1);
});

test('로그인: 사이트 원점, www 같게 보기, 저장 판단', () => {
  assert.equal(L.originOf('https://www.example.com:443/login?x=1'), 'https://www.example.com');
  assert.equal(L.originOf('http://example.com/'), null);
  assert.equal(L.originOf('http://example.com/', { allowHttp: true }), 'http://example.com');
  assert.equal(L.sameSite('https://www.a.com', 'https://a.com'), true);
  assert.equal(L.sameSite('https://a.com', 'https://evil-a.com'), false);
  assert.equal(L.sameSite('https://a.com', 'http://a.com'), false);
  const d = L.emptyList();
  assert.equal(L.classify(d, { origin: 'https://a.com', username: 'kim', password: 'p1' }).kind, 'new');
  assert.equal(L.upsert(d, { origin: 'https://a.com', username: 'kim', password: 'p1' }).action, 'added');
  assert.equal(L.classify(d, { origin: 'https://www.a.com', username: 'kim', password: 'p1' }).kind, 'same');
  assert.equal(L.classify(d, { origin: 'https://a.com', username: 'kim', password: 'p2' }).kind, 'update');
  assert.equal(L.upsert(d, { origin: 'https://a.com', username: 'kim', password: 'p2' }).action, 'updated');
  assert.equal(d.entries.length, 1);
  // 잠긴 화면에는 개수만, 풀린 화면에도 비밀번호는 없음
  assert.deepEqual(L.lockedView(d), { count: 1 });
  assert.equal(JSON.stringify(L.unlockedView(d)).includes('p2'), false);
});

test('비밀번호 CSV: 크롬·파이어폭스 형식 읽기, 따옴표, 쓰기 후 다시 읽기', () => {
  const chrome = 'name,url,username,password,note\r\na.com,https://a.com/,kim,"p,1""x",메모\r\nbad,ftp://x,u,p,\r\n';
  const r = L.parsePasswordCsv(chrome);
  assert.equal(r.items.length, 1);
  assert.equal(r.skipped, 1);
  assert.equal(r.items[0].password, 'p,1"x');
  const ff = '"url","username","password","httpRealm"\n"https://b.com","lee","pw2",""\n';
  assert.equal(L.parsePasswordCsv(ff).items[0].username, 'lee');
  assert.throws(() => L.parsePasswordCsv('a,b\n1,2'));
  const d = L.emptyList();
  for (const it of r.items) L.upsert(d, it);
  const back = L.parsePasswordCsv(L.toPasswordCsv(d));
  assert.equal(back.items[0].password, 'p,1"x');
  assert.equal(back.items[0].origin, 'https://a.com');
});

test('보관 파일: 암호화해 쓰고 읽기, 다른 열쇠면 풀지 않고 옆에 남기기', () => {
  const dir = tmp();
  const key = profileKey('https://x.supabase.co/', 'user-1');
  assert.equal(key, profileKey('https://x.supabase.co', 'user-1'));
  assert.notEqual(key, profileKey('https://x.supabase.co', 'user-2'));
  const st = new ProfileStore({ baseDir: dir, key, cipher: fakeCipher });
  st.write('logins', { secret: '비밀123' });
  const raw = fs.readFileSync(path.join(dir, 'profiles', key, 'logins.enc'));
  assert.equal(raw.includes(Buffer.from('비밀123')), false);
  assert.deepEqual(st.read('logins', () => null), { secret: '비밀123' });
  const other = new ProfileStore({ baseDir: dir, key, cipher: { ...fakeCipher, decrypt: () => { throw new Error('x'); } } });
  assert.deepEqual(other.read('logins', () => ({ empty: true })), { empty: true });
  assert.ok(fs.readdirSync(path.join(dir, 'profiles', key)).some((f) => f.includes('unreadable')));
  const off = new ProfileStore({ baseDir: dir, key, cipher: { ...fakeCipher, available: () => false } });
  assert.throws(() => off.write('logins', {}));
});

test('safeStorage 감싸기: 리눅스 basic_text는 못 쓰는 것으로', () => {
  const ss = (backend) => ({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => backend, encryptString: (t) => Buffer.from(t), decryptString: (b) => b.toString() });
  assert.equal(makeSafeStorageCipher(ss('basic_text'), { platform: 'linux' }).available(), false);
  assert.equal(makeSafeStorageCipher(ss('basic_text'), { platform: 'linux', allowWeak: true }).available(), true);
  assert.equal(makeSafeStorageCipher(ss('gnome_libsecret'), { platform: 'linux' }).available(), true);
  const c = makeSafeStorageCipher(ss('x'), { platform: 'win32' });
  assert.equal(c.decrypt(c.encrypt('안녕')), '안녕');
});

test('보관함 비밀번호: scrypt 확인과 쉬운 비밀번호 거절', () => {
  const rec = hashPin('mango-77');
  assert.equal(checkPin('mango-77', rec), true);
  assert.equal(checkPin('mango-78', rec), false);
  assert.ok(pinProblem('12345'));
  assert.ok(pinProblem('111111'));
  assert.ok(pinProblem('1234567890'));
  assert.equal(pinProblem('mango-77'), null);
});

test('잠금 규칙: 시험용 휴대폰이면 PC 확인도, 5분 지나면 다시 잠김', () => {
  let t = 1000000;
  const lk = new VaultLock({ now: () => t });
  const test1 = { phoneProvider: 'test', hasPhone: true };
  const real = { phoneProvider: 'portone', hasPhone: true };
  const nophone = { phoneProvider: 'portone', hasPhone: false };
  assert.deepEqual(lk.requirements(test1), { phone: true, pc: true, phoneIsTest: true });
  assert.deepEqual(lk.requirements(real), { phone: true, pc: false, phoneIsTest: false });
  assert.deepEqual(lk.requirements(nophone), { phone: false, pc: true, phoneIsTest: false });
  assert.equal(lk.canFill(), false);
  lk.markPhone();
  assert.equal(lk.canView(test1), false); // 시험용은 휴대폰만으로 안 열림
  assert.equal(lk.canView(real), true);
  lk.markPc();
  assert.equal(lk.canView(test1), true);
  assert.equal(lk.canFill(), true);
  t += 4 * 60 * 1000;
  lk.touch();
  t += 4 * 60 * 1000;
  assert.equal(lk.canView(test1), true); // 쓰는 동안은 연장
  t += 6 * 60 * 1000;
  assert.equal(lk.canView(test1), false);
  assert.equal(lk.canFill(), true); // 채우기는 앱을 끌 때까지
  lk.reset();
  assert.equal(lk.canFill(), false);
  for (let i = 0; i < 5; i++) lk.pinFailed();
  assert.equal(lk.pinWaitSeconds(), 60);
});

test('Windows Hello 결과 읽기와 윈도가 아닐 때', async () => {
  assert.deepEqual(reauth.parseHello('...\nRESULT:Verified'), { status: 'verified', detail: 'Verified' });
  assert.equal(reauth.parseHello('RESULT:Canceled').status, 'canceled');
  assert.equal(reauth.parseHello('AVAIL:NotConfiguredForUser').status, 'unavailable');
  assert.equal(reauth.parseHello('AVAIL:Available').status, 'available');
  assert.equal(reauth.parseHello('').status, 'error');
  assert.equal((await reauth.windowsHello({ platform: 'linux' })).status, 'unavailable');
  // 윈도에서는 PowerShell을 정해진 경로로, 창 없이 부른다
  let called = null;
  const r = await reauth.windowsHello({ platform: 'win32', execFileImpl: (exe, args, opts, cb) => { called = { exe, args, opts }; cb(null, 'RESULT:Verified\n'); } });
  assert.equal(r.status, 'verified');
  assert.match(called.exe, /System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
  assert.equal(called.opts.windowsHide, true);
  assert.ok(called.args.includes('-EncodedCommand'));
  assert.equal(reauth.maskPhone('01012345678'), '010-****-5678');
});

test('설치된 브라우저 북마크 찾기(크롬·엣지·웨일)', () => {
  const home = tmp();
  const local = path.join(home, 'Local');
  const chrome = path.join(local, 'Google', 'Chrome', 'User Data');
  fs.mkdirSync(path.join(chrome, 'Default'), { recursive: true });
  fs.mkdirSync(path.join(chrome, 'Profile 2'), { recursive: true });
  fs.writeFileSync(path.join(chrome, 'Default', 'Bookmarks'), '{}');
  fs.writeFileSync(path.join(chrome, 'Profile 2', 'Bookmarks'), '{}');
  fs.writeFileSync(path.join(chrome, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 2': { name: '회사' } } } }));
  const whale = path.join(local, 'Naver', 'Naver Whale', 'User Data', 'Default');
  fs.mkdirSync(whale, { recursive: true });
  fs.writeFileSync(path.join(whale, 'Bookmarks'), '{}');
  const found = findBrowserProfiles({ platform: 'win32', env: { LOCALAPPDATA: local }, home });
  assert.deepEqual(found.map((f) => f.label), ['크롬 · 기본', '크롬 · 회사', '웨일 · 기본']);
});

// ---------- 보관함 전체 흐름(가짜 ERP 서버) ----------
function fakeErp({ provider = 'test', phone = '01012345678' } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts });
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (url.includes('/rest/v1/profiles')) return json([{ name: '권회계사', phone, identity_verified_at: '2026-12-01' }]);
    if (url.endsWith('/functions/v1/identity')) {
      const b = JSON.parse(opts.body);
      if (b.action === 'config') return json({ provider });
      if (b.action === 'start') return json({ check_id: 'c1', provider, test_code: '123456', expires_in: 300 });
      if (b.action === 'confirm') return b.code === '123456' ? json({ ok: true, check_id: 'c1', name: '권회계사', phone: b.code === '123456' ? phone : '01099999999', provider }) : json({ error: '인증번호가 맞지 않아요' }, 400);
    }
    return json({ error: 'no' }, 404);
  };
  return { fetchImpl, calls };
}

function service({ provider, platform = 'linux', helloStatus = 'unavailable', phone } = {}) {
  const erp = fakeErp({ provider, phone });
  const session = { loggedIn: true, accessToken: 'h.' + Buffer.from(JSON.stringify({ sub: 'u1' })).toString('base64') + '.s', userId: 'u1' };
  const v = new VaultService({
    baseDir: tmp(),
    config: { erpSupabaseUrl: 'https://x.supabase.co', erpPublishableKey: 'pk' },
    cipher: fakeCipher,
    getSession: () => session,
    fetchImpl: erp.fetchImpl,
    platform,
    hello: async ({ mode }) => ({ status: mode === 'check' ? (helloStatus === 'verified' ? 'available' : helloStatus) : helloStatus }),
    browserOpts: { platform: 'win32', env: { LOCALAPPDATA: '/nonexistent' }, home: '/nonexistent' },
  });
  return { v, session, erp };
}

test('보관함: ERP 로그인 확인 전에는 닫혀 있고, 사람마다 따로', () => {
  const { v, session } = service();
  assert.equal(v.status().ready, false);
  v.setUser(session, null); // 서버 확인 전
  assert.equal(v.status().ready, false);
  v.setUser(session, { ok: true, userName: '권회계사' });
  assert.equal(v.status().ready, true);
  v.toggleBookmark({ url: 'https://a.example/', title: 'A' });
  assert.equal(v.isBookmarked('https://a.example/'), true);
  v.setUser({ loggedIn: true, userId: 'u2', accessToken: 'x' }, { ok: true, userName: '직원' });
  assert.equal(v.isBookmarked('https://a.example/'), false);
  v.setUser(session, { ok: true });
  assert.equal(v.isBookmarked('https://a.example/'), true);
  v.setUser({ loggedIn: false }, null);
  assert.equal(v.status().ready, false);
});

test('보관함(0.6.3): ERP 로그인만으로 열림, 저장 묻기·바로 저장, 비밀번호는 서버로 안 보냄', async () => {
  const { v, session, erp } = service();
  v.setUser(session, { ok: true });
  let st = await v.lockState();
  assert.equal(st.mode, 'login');
  assert.equal(st.unlocked, true);
  assert.equal(st.canFill, true);
  const p = v.captured({ url: 'https://shop.example/login', username: 'kim', password: 's3cret!' });
  assert.equal(p.kind, 'new');
  assert.equal(await v.saveCaptured(p), 'added'); // 보관함 비밀번호 없이도 저장
  assert.equal(v.captured({ url: 'https://shop.example/x', username: 'kim', password: 's3cret!' }).kind, 'same'); // 같으면 안 묻고 로그인만 알림(0.8.1)
  assert.equal(v.captured({ url: 'https://shop.example/x', username: 'kim', password: 'new-pw' }).kind, 'update');
  assert.equal(v.captured({ url: 'http://shop.example/x', username: 'kim', password: 'zz' }), null); // http는 안 받음
  const list = await v.loginList();
  assert.equal(list.entries.length, 1);
  assert.equal(JSON.stringify(list).includes('s3cret!'), false);
  assert.equal(await v.reveal(list.entries[0].id), 's3cret!');
  // 직접 추가·고치기
  assert.equal(await v.loginOp('add', { origin: 'https://bank.example', username: 'lee', password: 'pw-1' }), 'added');
  const id = (await v.loginList()).entries.find((e) => e.username === 'lee').id;
  await v.loginOp('edit', { id, username: 'lee2', password: 'pw-2' });
  assert.equal(await v.reveal(id), 'pw-2');
  // 로그아웃하면 닫힘
  v.setUser({ loggedIn: false }, null);
  await assert.rejects(v.loginList(), /로그인/);
  assert.equal(v.fillOffer('https://shop.example/login'), null);
  assert.equal(erp.calls.some((c) => String(c.opts.body || '').includes('s3cret!')), false);
});

test('보관함(0.6.3): 고르면 보관함 비밀번호로 잠금, 바꾸기·없애기는 지금 비밀번호 확인', async () => {
  const { v, session } = service();
  v.setUser(session, { ok: true });
  assert.equal((await v.setLockMode({ mode: 'pin', pin: '123' })).ok, false); // 너무 짧음
  assert.equal((await v.setLockMode({ mode: 'pin', pin: 'mango-77' })).ok, true);
  let st = await v.lockState();
  assert.equal(st.mode, 'pin');
  assert.equal(st.unlocked, true); // 방금 정했으니 열린 채
  v.lockNow();
  st = await v.lockState();
  assert.equal(st.unlocked, false);
  await assert.rejects(v.loginList(), /잠겨/);
  await assert.rejects(v.importPasswordCsv('name,url,username,password\na,https://a.com,u,p'), /잠겨/);
  assert.equal(v.pcPin('wrong-pin').ok, false);
  assert.equal(v.pcPin('mango-77').ok, true);
  assert.equal((await v.lockState()).unlocked, true);
  // 바꾸기: 지금 비밀번호가 틀리면 안 됨
  assert.equal((await v.setLockMode({ mode: 'pin', pin: 'peach-88', current: 'nope-nope' })).ok, false);
  assert.equal((await v.setLockMode({ mode: 'pin', pin: 'peach-88', current: 'mango-77' })).ok, true);
  // 다시 켜도(새 실행) 보관함 비밀번호 방식이 이어짐
  v.setUser({ loggedIn: false }, null);
  v.setUser(session, { ok: true });
  st = await v.lockState();
  assert.equal(st.mode, 'pin');
  assert.equal(st.unlocked, false);
  assert.equal(st.canFill, false);
  // 없애기
  assert.equal((await v.setLockMode({ mode: 'login', current: 'mango-77' })).ok, false);
  assert.equal((await v.setLockMode({ mode: 'login', current: 'peach-88' })).ok, true);
  st = await v.lockState();
  assert.equal(st.mode, 'login');
  assert.equal(st.hasPin, false);
  assert.equal(st.unlocked, true);
});

test('보관함(0.6.3): 0.6.2까지 정해 둔 보관함 비밀번호는 그대로 이어 감', () => {
  const { v, session } = service();
  v.setUser(session, { ok: true });
  v.user.lockFile = { pin: hashPin('mango-77') }; // 예전 파일(mode 없음)
  assert.equal(v.lockMode(), 'pin');
  v.user.lockFile = {};
  assert.equal(v.lockMode(), 'login');
});

test('보관함: 채우기는 본인 확인 뒤, 같은 사이트에만', async () => {
  const { v, session } = service({ provider: 'test' });
  v.setUser(session, { ok: true });
  await v.setPin({ pin: 'mango-77' });
  v.lock.reset();
  v.user.logins = L.sanitizeList({ entries: [{ origin: 'https://www.shop.example', username: 'kim', password: 'pw1' }] });
  let offer = v.fillOffer('https://shop.example/login');
  assert.equal(offer.count, 1);
  assert.equal(offer.canFill, false);
  assert.deepEqual(offer.accounts, []); // 확인 전에는 아이디도 안 보여 줌
  const id = v.user.logins.entries[0].id;
  assert.equal(v.fillValue(id, 'https://shop.example/login'), null);
  v.pcPin('mango-77');
  offer = v.fillOffer('https://shop.example/login');
  assert.equal(offer.accounts[0].username, 'kim');
  assert.deepEqual(v.fillValue(id, 'https://shop.example/login'), { username: 'kim', password: 'pw1' });
  assert.equal(v.fillValue(id, 'https://evil.example/login'), null);
  assert.equal(v.fillOffer('https://other.example/'), null);
});

test('보관함(0.6.3): 아이디 칸을 누르면 하나면 바로 채움, 여럿이면 고르기, 잠겼으면 열기', async () => {
  const { v, session } = service();
  v.setUser(session, { ok: true });
  assert.equal(v.focusPlan('https://shop.example/login'), null);
  await v.loginOp('add', { origin: 'https://shop.example', username: 'kim', password: 'pw1' });
  let plan = v.focusPlan('https://www.shop.example/login');
  assert.equal(plan.action, 'fill');
  assert.deepEqual(v.fillValue(plan.id, 'https://shop.example/login'), { username: 'kim', password: 'pw1' });
  await v.loginOp('add', { origin: 'https://shop.example', username: 'park', password: 'pw2' });
  plan = v.focusPlan('https://shop.example/login');
  assert.equal(plan.action, 'choose');
  assert.equal(plan.offer.accounts.length, 2);
  await v.setLockMode({ mode: 'pin', pin: 'mango-77' });
  v.lock.reset(); // 새로 켠 것처럼
  plan = v.focusPlan('https://shop.example/login');
  assert.equal(plan.action, 'unlock');
  assert.deepEqual(plan.offer.accounts, []); // 열기 전에는 아이디도 안 보여 줌
  assert.deepEqual(v.siteOf('https://www.shop.example/a?b=1'), { origin: 'https://www.shop.example', host: 'www.shop.example' });
  assert.equal(v.siteOf('http://shop.example/'), null);
});

test('보관함: CSV 가져오기·내보내기는 로그인 뒤, 저장 안 할 사이트', async () => {
  const { v, session } = service();
  await assert.rejects(v.importPasswordCsv('name,url,username,password\na,https://a.com,u,p'), /로그인/);
  v.setUser(session, { ok: true });
  const r = await v.importPasswordCsv('name,url,username,password\na,https://a.com,u,p\nb,https://b.com,v,q');
  assert.deepEqual(r, { added: 2, updated: 0, same: 0, skipped: 0 });
  assert.match(await v.exportPasswordCsv(), /https:\/\/b\.com\/,v,q/);
  v.neverFor('https://c.com');
  assert.equal(v.captured({ url: 'https://c.com/login', username: 'x', password: 'y' }), null);
});

test('북마크(0.6.3): 가져온 북마크바는 탭 위 북마크 줄로, 나머지는 날짜 폴더로', () => {
  const tree = B.emptyTree();
  tree.root.children.push({ id: 'x1', type: 'url', title: '이미', url: 'https://dup.example/' });
  const imported = {
    type: 'folder',
    title: '크롬',
    children: [
      { type: 'folder', title: '북마크바', children: [
        { type: 'url', title: '홈택스', url: 'https://www.hometax.go.kr/' },
        { type: 'url', title: '중복', url: 'https://dup.example/' },
        { type: 'folder', title: '업무', children: [{ type: 'url', title: '위택스', url: 'https://www.wetax.go.kr/' }] },
      ] },
      { type: 'folder', title: '기타 북마크', children: [{ type: 'url', title: '뉴스', url: 'https://news.example/' }] },
    ],
  };
  const r = B.mergeImportedWithBar(tree, imported, { title: '가져온 북마크 (크롬, 2026-12-13)' });
  assert.equal(r.bar, 2); // 홈택스 + 업무 폴더 안 위택스
  assert.equal(r.dup, 1);
  assert.equal(r.added, 3);
  const bar = B.barItems(tree);
  assert.deepEqual(bar.map((b) => b.title), ['이미', '홈택스', '업무', '가져온 북마크 (크롬, 2026-12-13)']);
  assert.equal(bar.find((b) => b.title === '업무').count, 1);
  assert.equal(bar[1].url, 'https://www.hometax.go.kr/');
  // 다시 가져와도 북마크 줄에 겹쳐 쌓이지 않음
  const r2 = B.mergeImportedWithBar(tree, imported, { title: '또' });
  assert.equal(r2.bar, 0);
  assert.equal(B.barItems(tree).filter((b) => b.title === '홈택스').length, 1);
});

test('북마크(0.6.3): 크롬 JSON·HTML 가져오기도 북마크바를 북마크 줄로', () => {
  const { v, session } = service();
  v.setUser(session, { ok: true });
  const r = v.importBookmarkHtml(CHROME_HTML, 'bookmarks.html');
  assert.ok(r.added > 0);
  const items = v.barItems();
  assert.ok(items.length >= 1);
  assert.ok(B.BAR_RE.test('북마크바') && B.BAR_RE.test('Bookmarks bar') && B.BAR_RE.test('즐겨찾기 모음') && !B.BAR_RE.test('업무'));
  v.setUser({ loggedIn: false }, null);
  assert.equal(v.barItems(), null);
});

test('시작 탭(0.6.3, 2026-12-19부터 고전·보안·구글): 기본 탭, 설정, 이미 열린 탭 찾기', () => {
  const ST = require('../src/main/start-tabs');
  assert.deepEqual(ST.startTabsFrom({}).map((p) => p.name), ['고전', '보안', '구글'], 'ERP 탭 다음 순서');
  assert.deepEqual(ST.startTabsFrom({}).map((p) => p.url), ['https://gojeon.wonmundang.com/', 'https://security.wonmundang.com/', 'https://www.google.com/']);
  // 보안 탭이 vercel.com 로그인 화면으로 옮겨 가 있어도 같은 탭으로 찾는다(두 번 열지 않게)
  const sec = { kind: 'web', url: 'https://vercel.com/login?next=x', startTab: 'https://security.wonmundang.com/' };
  assert.equal(ST.findTabFor([sec], 'https://security.wonmundang.com/'), sec);
  assert.equal(ST.findTabFor([sec], 'https://gojeon.wonmundang.com/'), null, '고전과 보안은 다른 탭');
});

test('시작 탭 로그인 표시(2026-12-19): 쿠키가 있는지만 보고, 못 읽으면 표시 안 함', async () => {
  const ST = require('../src/main/start-tabs');
  const asked = [];
  const st = await ST.loginStates(ST.DEFAULT_START_TABS, async (url, name) => {
    asked.push(`${url} ${name}`);
    if (name === 'gj_rt') return [{ name, value: 'x' }];
    if (name === '_vercel_jwt') throw new Error('읽기 실패');
    return [];
  });
  assert.equal(st['https://gojeon.wonmundang.com/'], true);
  assert.equal(st['https://security.wonmundang.com/'], null, '못 읽으면 모름');
  assert.equal(st['https://www.google.com/'], null, '구글은 볼 쿠키 없음');
  assert.deepEqual(asked, ['https://gojeon.wonmundang.com/api/session gj_rt', 'https://security.wonmundang.com/ _vercel_jwt']);
  assert.equal(ST.loginLabel(true), ' · 로그인됨');
  assert.equal(ST.loginLabel(false), ' · 로그인 필요');
  assert.equal(ST.loginLabel(null), '');
  assert.deepEqual(ST.startTabsFrom({ startTabs: [{ name: 'A', url: 'http://a' }] }), ST.DEFAULT_START_TABS, 'https만');
  assert.deepEqual(ST.startTabsFrom({ portalPanes: [{ name: 'B', url: 'https://b.example/' }] }).map((p) => p.url), ['https://b.example/'], '0.6.2 설정 이어 쓰기');
  const tabs = [
    { kind: 'erp', url: 'https://erp.example/' },
    { kind: 'web', url: 'https://m.naver.com/news' },
    { kind: 'web', url: 'https://www.google.com/search?q=x' },
  ];
  assert.equal(ST.findTabFor(tabs, 'https://www.google.com/'), tabs[2]);
  assert.equal(ST.findTabFor(tabs, 'https://www.naver.com/'), tabs[1]);
  assert.equal(ST.findTabFor(tabs, 'https://www.daum.net/'), null);
});


test('보관함(0.8.1): 자동 채우기·자동 로그아웃 설정, 로그인 화면 주소, 열고 로그인', async () => {
  const { v, session } = service();
  v.setUser(session, { ok: true });
  assert.deepEqual(v.prefs(), { autoFill: true, logoutMin: 30, keepGoogle: true }); // 기본: 자동 채우기 켬, 30분 뒤 로그아웃, 구글은 로그인 유지
  v.setPrefs({ keepGoogle: false }); assert.equal(v.prefs().keepGoogle, false); v.setPrefs({ keepGoogle: true });
  const p = v.captured({ url: 'https://shop.example/member/login?token=abc#x', username: 'kim', password: 'pw!' });
  await v.saveCaptured(p);
  const e = (await v.loginList()).entries[0];
  assert.equal(e.loginUrl, 'https://shop.example/member/login'); // 물음표 뒤(토큰)는 남기지 않음
  assert.equal(v.autoFillId('https://shop.example/member/login'), e.id);
  assert.equal(v.hasSite('https://www.shop.example/'), true);
  assert.deepEqual(await v.loginTarget(e.id), { id: e.id, origin: 'https://shop.example', host: 'shop.example', url: 'https://shop.example/member/login' });
  v.setPrefs({ autoFill: false, logoutMin: 60 });
  assert.equal(v.autoFillId('https://shop.example/member/login'), null);
  assert.equal(v.prefs().logoutMin, 60);
  assert.throws(() => v.setPrefs({ logoutMin: 7 }));
  // 계정이 둘이면 자동으로 채우지 않고 고르게 함
  v.setPrefs({ autoFill: true });
  await v.loginOp('add', { origin: 'https://shop.example', username: 'lee', password: 'q' });
  assert.equal(v.autoFillId('https://shop.example/member/login'), null);
  // 다른 사이트 주소는 로그인 화면 주소로 남기지 않음
  assert.equal(L.cleanLoginUrl('https://evil.example/login', 'https://shop.example'), '');
});

test('자동 로그아웃(0.8.1): 그 사이트와 상위 도메인 쿠키만 지움', async () => {
  const { hostMatches, siteKey, clearSiteLogin } = require('../src/main/vault-ui.js');
  assert.equal(siteKey('https://www.naver.com/x'), 'naver.com');
  assert.equal(hostMatches('.naver.com', 'nid.naver.com'), true);
  assert.equal(hostMatches('nid.naver.com', 'naver.com'), true);
  assert.equal(hostMatches('.google.com', 'naver.com'), false);
  assert.equal(hostMatches('.com', 'naver.com'), false);
  const removed = [];
  const cleared = [];
  const ses = {
    cookies: {
      get: async () => [{ domain: '.naver.com', name: 'NID_AUT', path: '/', secure: true }, { domain: '.google.com', name: 'SID', path: '/', secure: true }],
      remove: async (url, name) => removed.push(`${url} ${name}`),
    },
    clearStorageData: async (o) => cleared.push(o.origin),
  };
  assert.equal(await clearSiteLogin(ses, 'nid.naver.com'), 1);
  assert.deepEqual(removed, ['https://naver.com/ NID_AUT']);
  assert.deepEqual(cleared, ['https://nid.naver.com', 'https://www.nid.naver.com']);
});

test('0.9.1: 크롬과 같은 사용자 에이전트, 구글은 자동 로그아웃 빼기', () => {
  const { chromeLikeUA } = require('../src/main/user-agent');
  const ua = chromeLikeUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ERP AI Browser/0.9.1 Chrome/134.0.6998.44 Electron/35.0.0 Safari/537.36');
  assert.equal(ua, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36');
  assert.ok(!/Electron|ERP AI/.test(ua));
  const { VaultUi, isGoogleHost } = require('../src/main/vault-ui');
  assert.ok(isGoogleHost('accounts.google.com') && isGoogleHost('google.com') && isGoogleHost('mail.google.com'));
  assert.ok(!isGoogleHost('google.com.evil.example') && !isGoogleHost('notgoogle.com'));
  const fake = (keepGoogle, shared = false) => ({ vault: { prefs: () => ({ logoutMin: 30, keepGoogle }) }, webSession: () => ({}), sharedPc: () => shared, logoutTimers: new Map(), now: () => 0, logoutSite: async () => {} });
  const a = fake(true);
  VaultUi.prototype.startLogoutTimer.call(a, 'https://accounts.google.com/signin');
  VaultUi.prototype.startLogoutTimer.call(a, 'https://shop.example/login');
  assert.deepEqual([...a.logoutTimers.keys()], ['shop.example']);
  const b = fake(false);
  VaultUi.prototype.startLogoutTimer.call(b, 'https://accounts.google.com/signin');
  assert.deepEqual([...b.logoutTimers.keys()], ['accounts.google.com']);
  // 여러 사람이 쓰는 PC면 '구글 로그인 유지'를 켜 둬도 구글도 자동 로그아웃
  const c = fake(true, true);
  VaultUi.prototype.startLogoutTimer.call(c, 'https://accounts.google.com/signin');
  assert.deepEqual([...c.logoutTimers.keys()], ['accounts.google.com']);
  for (const x of [a, b, c]) for (const t of x.logoutTimers.values()) clearTimeout(t.timer);
});
