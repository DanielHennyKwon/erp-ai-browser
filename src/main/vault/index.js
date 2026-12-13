'use strict';
// 북마크·비밀번호 보관함: ERP에 로그인한 사람마다 따로, 이 PC에만, 암호화해서 둔다.
// AI 옆 창·맡기기는 이 모듈을 부르지 않는다(탭 글만 읽는다). 비밀번호는 서버로 보내지 않는다.

const fs = require('node:fs');
const B = require('./bookmarks');
const L = require('./logins');
const { ProfileStore, profileKey, hashPin, checkPin, pinProblem } = require('./store');
const { VaultLock } = require('./lock');
const reauth = require('./reauth');
const { findBrowserProfiles } = require('./browsers');
const { jwtSub } = require('../erp-session');

const PROVIDER_TTL_MS = 10 * 60 * 1000;

class VaultService {
  constructor({ baseDir, config, cipher, getSession, fetchImpl = fetch, platform = process.platform, hello = reauth.windowsHello, browserOpts = {}, now = Date.now }) {
    this.baseDir = baseDir;
    this.config = config;
    this.cipher = cipher;
    this.getSession = getSession; // () => ERP 세션 { accessToken, userId } (메모리에서만)
    this.fetchImpl = fetchImpl;
    this.platform = platform;
    this.hello = hello;
    this.browserOpts = browserOpts;
    this.now = now;
    this.lock = new VaultLock({ now });
    this.user = null;
    this.listeners = new Set();
    this.provider = { value: null, at: 0 };
    this.helloAvail = null;
    this.phoneCheck = null;
    this.contact = null;
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit(what) {
    for (const fn of this.listeners) {
      try {
        fn(what);
      } catch {
        /* 화면 쪽 오류는 무시 */
      }
    }
  }

  // ---------- 누구의 보관함인가 ----------

  // ERP 로그인 확인이 끝났을 때(서버가 토큰을 받아 준 뒤)만 보관함을 연다.
  setUser(session, identity) {
    const sessionUid = session && session.loggedIn ? session.userId || jwtSub(session.accessToken) : null;
    const confirmed = !!(identity && identity.ok);
    // 같은 사람이 회사만 바꾸거나 다시 확인하는 중이면 그대로 둔다(잠금도 유지)
    if (sessionUid && this.user && this.user.id === sessionUid && !(identity && identity.reason === 'expired')) {
      if (confirmed && identity.userName) this.user.label = identity.userName;
      return;
    }
    // 아직 서버 확인 전이면 기다린다
    if (sessionUid && !confirmed && !(identity && identity.reason === 'expired') && !this.user) return;
    const uid = sessionUid && confirmed ? sessionUid : null;
    if (!uid && !this.user) return;
    this.lock.reset();
    this.phoneCheck = null;
    this.contact = null;
    if (!uid) {
      this.user = null;
      this._emit('user');
      return;
    }
    const store = new ProfileStore({ baseDir: this.baseDir, key: profileKey(this.config.erpSupabaseUrl || this.config.erpUrl, uid), cipher: this.cipher });
    this.user = {
      id: uid,
      label: identity.userName || '',
      store,
      bookmarks: B.sanitizeTree(store.read('bookmarks', B.emptyTree)),
      logins: L.sanitizeList(store.read('logins', L.emptyList)),
      lockFile: store.read('lock', () => ({})),
    };
    this._emit('user');
  }

  status() {
    if (!this.cipher.available()) return { ready: false, reason: 'crypto', message: '이 PC에서는 암호화 저장을 쓸 수 없어 보관함을 열지 않아요.' };
    if (!this.user) return { ready: false, reason: 'login', message: 'ERP에 로그인하면 내 북마크와 비밀번호 보관함을 쓸 수 있어요.' };
    return { ready: true, user: this.user.label, crypto: this.cipher.describe() };
  }

  _need() {
    if (!this.cipher.available()) throw new Error('이 PC에서는 암호화 저장을 쓸 수 없어요');
    if (!this.user) throw new Error('ERP에 로그인한 뒤 써 주세요');
    return this.user;
  }

  _saveBookmarks() {
    const u = this._need();
    u.store.write('bookmarks', u.bookmarks);
    this._emit('bookmarks');
  }

  _saveLogins() {
    const u = this._need();
    u.store.write('logins', u.logins);
    this._emit('logins');
  }

  // ---------- 북마크 ----------

  bookmarkTree() {
    const u = this._need();
    return u.bookmarks;
  }

  bookmarkList() {
    const u = this._need();
    return { items: B.flatten(u.bookmarks), ...B.count(u.bookmarks.root) };
  }

  isBookmarked(url) {
    if (!this.user) return false;
    return B.findByUrl(this.user.bookmarks, url).length > 0;
  }

  // ☆ 단추: 없으면 넣고, 있으면 뺀다.
  toggleBookmark({ url, title }) {
    const u = this._need();
    const hits = B.findByUrl(u.bookmarks, url);
    if (hits.length) {
      for (const h of hits) B.remove(u.bookmarks, h.id);
      this._saveBookmarks();
      return { added: false };
    }
    B.addBookmark(u.bookmarks, { url, title });
    this._saveBookmarks();
    return { added: true };
  }

  bookmarkOp(op, args = {}) {
    const u = this._need();
    let result = true;
    if (op === 'add') result = B.addBookmark(u.bookmarks, args);
    else if (op === 'folder') result = B.addFolder(u.bookmarks, args);
    else if (op === 'update') result = B.update(u.bookmarks, String(args.id), args);
    else if (op === 'remove') result = B.remove(u.bookmarks, String(args.id));
    else if (op === 'move') result = B.move(u.bookmarks, String(args.id), args);
    else throw new Error('알 수 없는 요청');
    this._saveBookmarks();
    return result;
  }

  importBookmarkHtml(html, sourceName = 'HTML 파일') {
    const u = this._need();
    const parsed = B.parseBookmarkHtml(html);
    const r = B.mergeImported(u.bookmarks, parsed.folder, { title: `가져온 북마크 (${sourceName}, ${today(this.now())})` });
    if (r.added) this._saveBookmarks();
    return { ...r, skipped: parsed.skipped };
  }

  browserProfiles() {
    return findBrowserProfiles(this.browserOpts).map(({ id, label }) => ({ id, label }));
  }

  importFromBrowser(id) {
    const u = this._need();
    const p = findBrowserProfiles(this.browserOpts).find((x) => x.id === id);
    if (!p) throw new Error('그 브라우저의 북마크를 찾지 못했어요');
    const parsed = B.parseChromeBookmarks(fs.readFileSync(p.file, 'utf8'), p.label);
    const r = B.mergeImported(u.bookmarks, parsed.folder, { title: `가져온 북마크 (${p.label}, ${today(this.now())})` });
    if (r.added) this._saveBookmarks();
    return { ...r, skipped: parsed.skipped, label: p.label };
  }

  exportBookmarkHtml() {
    return B.toBookmarkHtml(this._need().bookmarks);
  }

  // ---------- 잠금 ----------

  async _providerNow() {
    if (this.provider.value && this.now() - this.provider.at < PROVIDER_TTL_MS) return this.provider.value;
    const v = await reauth.identityProvider(this.config, this.fetchImpl);
    if (v) this.provider = { value: v, at: this.now() };
    return v || 'test'; // 모르면 시험용으로 보고 PC 확인까지 받는다
  }

  async _contactNow() {
    if (this.contact) return this.contact;
    const s = this.getSession();
    if (!s || !s.loggedIn) throw new Error('ERP에 로그인해 주세요');
    const c = await reauth.fetchMyContact(this.config, s, this.fetchImpl);
    if (!c.ok) throw new Error(c.message);
    this.contact = c;
    return c;
  }

  async _cfg() {
    const [phoneProvider, contact] = await Promise.all([this._providerNow(), this._contactNow().catch(() => null)]);
    return { phoneProvider, hasPhone: !!(contact && contact.phone), contact };
  }

  async _pcMethod() {
    if (this.platform === 'win32') {
      if (this.helloAvail === null) {
        const r = await this.hello({ mode: 'check' });
        this.helloAvail = r.status === 'available';
      }
      if (this.helloAvail) return 'hello';
    }
    return this.user && this.user.lockFile.pin ? 'pin' : 'pin-setup';
  }

  // 화면에 보여 줄 잠금 상태(비밀번호·아이디는 넣지 않는다)
  async lockState() {
    const u = this._need();
    const cfg = await this._cfg();
    const missing = this.lock.missing(cfg);
    return {
      unlocked: this.lock.canView(cfg),
      needPhone: missing.phone,
      needPc: missing.pc,
      phoneIsTest: missing.phoneIsTest,
      phoneProvider: cfg.phoneProvider,
      phoneMasked: cfg.contact ? reauth.maskPhone(cfg.contact.phone) : '',
      hasPhone: cfg.hasPhone,
      pcMethod: await this._pcMethod(),
      pinWait: this.lock.pinWaitSeconds(),
      canFill: this.lock.canFill(),
      count: u.logins.entries.length,
    };
  }

  async phoneStart() {
    this._need();
    const c = await this._contactNow();
    this.phoneCheck = new reauth.PhoneCheck({ config: this.config, contact: c, fetchImpl: this.fetchImpl });
    const r = await this.phoneCheck.start();
    this.provider = { value: r.provider, at: this.now() };
    return r;
  }

  async phoneConfirm(code) {
    this._need();
    if (!this.phoneCheck) throw new Error('인증을 먼저 시작해 주세요');
    await this.phoneCheck.confirm(code);
    this.phoneCheck = null;
    this.lock.markPhone();
    this._emit('lock');
    return this.lockState();
  }

  async pcHello() {
    this._need();
    const r = await this.hello({ mode: 'verify' });
    if (r.status === 'verified') {
      this.lock.markPc();
      this._emit('lock');
      return { ok: true };
    }
    if (r.status === 'unavailable') this.helloAvail = false;
    return { ok: false, status: r.status, message: r.status === 'canceled' ? '확인을 취소했어요' : r.status === 'unavailable' ? 'Windows Hello를 쓸 수 없어요. 보관함 비밀번호로 확인해 주세요' : 'Windows 확인을 마치지 못했어요' };
  }

  pcPin(pin) {
    const u = this._need();
    const wait = this.lock.pinWaitSeconds();
    if (wait) return { ok: false, message: `여러 번 틀려서 ${wait}초 뒤에 다시 해 주세요` };
    if (!u.lockFile.pin) return { ok: false, message: '보관함 비밀번호를 먼저 정해 주세요' };
    if (!checkPin(pin, u.lockFile.pin)) {
      this.lock.pinFailed();
      return { ok: false, message: '보관함 비밀번호가 맞지 않아요' };
    }
    this.lock.markPc();
    this._emit('lock');
    return { ok: true };
  }

  // 처음 정할 때는 휴대폰 인증(시험용이 아닌 경우)이나 Windows 확인을 먼저 받는다. 바꿀 때는 지금 비밀번호도 받는다.
  async setPin({ pin, current }) {
    const u = this._need();
    const bad = pinProblem(pin);
    if (bad) return { ok: false, message: bad };
    if (u.lockFile.pin) {
      if (!this.lock.canView(await this._cfg())) return { ok: false, message: '잠금을 먼저 풀어 주세요' };
      if (!checkPin(current, u.lockFile.pin)) return { ok: false, message: '지금 보관함 비밀번호가 맞지 않아요' };
    } else if (u.logins.entries.length) {
      // 이미 저장한 비밀번호가 있는데 보관함 비밀번호를 새로 정하는 경우(Windows Hello를 쓰다가 끈 경우 등):
      // 시험용 휴대폰 인증으로는 정할 수 없다(아무나 통과할 수 있으므로).
      const cfg = await this._cfg();
      if (cfg.phoneProvider !== 'portone' || !this.lock._fresh(this.lock.phoneAt)) {
        return { ok: false, message: '이미 저장한 비밀번호가 있어요. Windows Hello를 다시 켜거나, 실제 휴대폰 본인인증이 열린 뒤에 정할 수 있어요' };
      }
    }
    u.lockFile.pin = hashPin(pin);
    u.store.write('lock', u.lockFile);
    this.lock.markPc();
    this._emit('lock');
    return { ok: true };
  }

  lockNow() {
    this.lock.lockNow();
    this._emit('lock');
  }

  async _requireView() {
    this._need();
    if (!this.lock.canView(await this._cfg())) throw Object.assign(new Error('보관함이 잠겨 있어요. 본인 확인을 다시 해 주세요'), { code: 'locked' });
    this.lock.touch();
  }

  // ---------- 비밀번호 목록 (잠금 풀린 뒤만) ----------

  async loginList() {
    await this._requireView();
    return { entries: L.unlockedView(this.user.logins), never: this.user.logins.never.map(L.hostLabel) };
  }

  async reveal(id) {
    await this._requireView();
    const e = this.user.logins.entries.find((x) => x.id === id);
    if (!e) throw new Error('항목을 찾지 못했어요');
    return e.password;
  }

  async loginOp(op, args = {}) {
    await this._requireView();
    const d = this.user.logins;
    let result = true;
    if (op === 'add') result = L.upsert(d, args, this.now()).action;
    else if (op === 'edit') L.edit(d, String(args.id), args, this.now());
    else if (op === 'remove') result = L.removeEntry(d, String(args.id));
    else if (op === 'unnever') d.never = d.never.filter((o) => L.hostLabel(o) !== String(args.host));
    else throw new Error('알 수 없는 요청');
    this._saveLogins();
    return result;
  }

  async importPasswordCsv(text) {
    await this._requireView();
    const { items, skipped } = L.parsePasswordCsv(text);
    let added = 0;
    let updated = 0;
    let same = 0;
    for (const it of items) {
      const r = L.upsert(this.user.logins, it, this.now());
      if (r.action === 'added') added++;
      else if (r.action === 'updated') updated++;
      else same++;
    }
    if (added || updated) this._saveLogins();
    return { added, updated, same, skipped };
  }

  async exportPasswordCsv() {
    await this._requireView();
    return L.toPasswordCsv(this.user.logins);
  }

  // ---------- 로그인 폼: 저장 묻기·채우기 ----------

  // 탭에서 로그인 폼을 보냈을 때. 저장을 물을지 정한다. (아직 저장하지 않는다)
  captured({ url, username, password }) {
    if (!this.user || !this.cipher.available()) return null;
    const origin = L.originOf(url); // https만
    if (!origin || !password) return null;
    const d = this.user.logins;
    if (d.never.some((n) => L.sameSite(n, origin))) return null;
    const c = L.classify(d, { origin, username, password });
    if (c.kind === 'same') {
      const e = d.entries.find((x) => x.id === c.id);
      if (e) {
        e.lastUsed = this.now();
        try {
          this.user.store.write('logins', d);
        } catch {
          /* 사용 시각은 못 남겨도 됨 */
        }
      }
      return null;
    }
    return { kind: c.kind, origin, host: L.hostLabel(origin), username: String(username || '').slice(0, 300), password };
  }

  // 처음 저장하기 전에 잠글 방법이 있어야 한다: Windows Hello, 보관함 비밀번호, 또는 실제 휴대폰 인증.
  async saveBlocker() {
    this._need();
    if ((await this._pcMethod()) !== 'pin-setup') return null;
    const cfg = await this._cfg();
    if (cfg.phoneProvider === 'portone' && cfg.hasPhone) return null;
    return '비밀번호를 저장하기 전에 보관함 비밀번호를 정해 주세요. 보관함을 열 때 본인 확인에 써요.';
  }

  async saveCaptured(p) {
    const u = this._need();
    const blocked = await this.saveBlocker();
    if (blocked) throw Object.assign(new Error(blocked), { code: 'need-pin' });
    const r = L.upsert(u.logins, { origin: p.origin, username: p.username, password: p.password }, this.now());
    r.entry.lastUsed = this.now();
    this._saveLogins();
    return r.action;
  }

  neverFor(origin) {
    const u = this._need();
    const o = L.originOf(origin, { allowHttp: true });
    if (o && !u.logins.never.some((n) => L.sameSite(n, o))) u.logins.never.push(o);
    this._saveLogins();
  }

  // 이 사이트에 저장된 로그인이 몇 개인지(아이디는 PC 확인 뒤에만 보여 준다)
  fillOffer(url) {
    if (!this.user) return null;
    const origin = L.originOf(url);
    if (!origin) return null;
    const list = L.forOrigin(this.user.logins, origin);
    if (!list.length) return null;
    return {
      origin,
      host: L.hostLabel(origin),
      count: list.length,
      canFill: this.lock.canFill(),
      accounts: this.lock.canFill() ? list.slice(0, 5).map((e) => ({ id: e.id, username: e.username || '(아이디 없음)' })) : [],
    };
  }

  // 채울 값. 그 사이트에 저장된 항목이고, 이번 실행에서 본인 확인을 한 뒤일 때만.
  fillValue(id, url) {
    if (!this.user || !this.lock.canFill()) return null;
    const origin = L.originOf(url);
    const e = this.user.logins.entries.find((x) => x.id === id);
    if (!e || !origin || !L.sameSite(e.origin, origin)) return null;
    e.lastUsed = this.now();
    try {
      this.user.store.write('logins', this.user.logins);
    } catch {
      /* 무시 */
    }
    return { username: e.username, password: e.password };
  }
}

function today(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

module.exports = { VaultService };
