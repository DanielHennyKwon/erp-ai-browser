'use strict';
// 북마크·비밀번호 보관함: ERP에 로그인한 사람마다 따로, 이 PC에만, 암호화해서 둔다.
// AI 옆 창·맡기기는 이 모듈을 부르지 않는다(탭 글만 읽는다). 비밀번호는 서버로 보내지 않는다.

const fs = require('node:fs');
const B = require('./bookmarks');
const L = require('./logins');
const U = require('./usage'); // 보관함 사용 기록(2.0.1)
const { ProfileStore, profileKey, hashPin, checkPin, pinProblem } = require('./store');
const { VaultLock } = require('./lock');
const { findBrowserProfiles } = require('./browsers');
const { jwtSub } = require('../erp-session');

class VaultService {
  constructor({ baseDir, config, cipher, getSession, fetchImpl = fetch, platform = process.platform, browserOpts = {}, now = Date.now }) {
    this.baseDir = baseDir;
    this.config = config;
    this.cipher = cipher;
    this.getSession = getSession; // () => ERP 세션 { accessToken, userId } (메모리에서만)
    this.fetchImpl = fetchImpl;
    this.platform = platform;
    this.browserOpts = browserOpts;
    this.now = now;
    this.lock = new VaultLock({ now });
    this.user = null;
    this.listeners = new Set();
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
      usage: U.sanitize(store.read('usage', U.emptyLog), this.now()),
    };
    this._emit('user');
  }

  // ERP 없이 쓸 때(1.0): Windows 본인 확인을 마친 '이 PC 사용자' 프로필로 연다. null이면 닫는다.
  // profile: { id, label, base } (base는 profileKey 앞부분, 기본 'local')
  setLocalUser(profile) {
    if (!profile || !profile.id) {
      if (!this.user) return;
      this.lock.reset();
      this.user = null;
      this._emit('user');
      return;
    }
    if (this.user && this.user.id === profile.id) return;
    this.lock.reset();
    const store = new ProfileStore({ baseDir: this.baseDir, key: profileKey(profile.base || 'local', profile.id), cipher: this.cipher });
    this.user = {
      id: profile.id,
      local: true,
      label: profile.label || '이 PC 사용자',
      store,
      bookmarks: B.sanitizeTree(store.read('bookmarks', B.emptyTree)),
      logins: L.sanitizeList(store.read('logins', L.emptyList)),
      lockFile: store.read('lock', () => ({})),
      usage: U.sanitize(store.read('usage', U.emptyLog), this.now()),
    };
    this._emit('user');
  }

  status() {
    if (!this.cipher.available()) return { ready: false, reason: 'crypto', message: '이 PC에서는 암호화 저장을 쓸 수 없어 보관함을 열지 않아요.' };
    if (!this.user) return { ready: false, reason: 'login', message: this.loginHint || 'ERP에 로그인하면 내 북마크와 비밀번호 보관함을 쓸 수 있어요.' };
    return { ready: true, user: this.user.label, crypto: this.cipher.describe() };
  }

  _need() {
    if (!this.cipher.available()) throw new Error('이 PC에서는 암호화 저장을 쓸 수 없어요');
    if (!this.user) throw new Error(this.loginHint || 'ERP에 로그인한 뒤 써 주세요');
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

  // 보관함 사용 기록(2.0.1): 사이트·하는 일·시각만. 못 남겨도 하던 일은 그대로 한다.
  _log(action, origin) {
    const u = this.user;
    if (!u || !u.usage || !this.cipher.available()) return;
    if (!U.add(u.usage, { action, origin }, this.now())) return;
    try {
      u.store.write('usage', u.usage);
    } catch {
      /* 기록은 못 남겨도 됨 */
    }
  }

  async usageList() {
    await this._requireView();
    return { items: U.view(this.user.usage || U.emptyLog()), keepDays: U.KEEP_DAYS, max: U.MAX_ITEMS };
  }

  async usageClear() {
    await this._requireView();
    this.user.usage = U.emptyLog();
    this.user.store.write('usage', this.user.usage);
    return true;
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

  // 탭 위 북마크 줄(로그인 전이면 null)
  barItems() {
    if (!this.user || !this.cipher.available()) return null;
    return B.barItems(this.user.bookmarks);
  }

  // 폴더 하나(북마크 줄의 폴더 단추 메뉴용)
  folderNode(id) {
    if (!this.user) return null;
    const n = B.find(this.user.bookmarks, String(id));
    return n && n.node && n.node.type === 'folder' ? n.node : null;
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
    const r = B.mergeImportedWithBar(u.bookmarks, parsed.folder, { title: `가져온 북마크 (${sourceName}, ${today(this.now())})` });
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
    const r = B.mergeImportedWithBar(u.bookmarks, parsed.folder, { title: `가져온 북마크 (${p.label}, ${today(this.now())})` });
    if (r.added) this._saveBookmarks();
    return { ...r, skipped: parsed.skipped, label: p.label };
  }

  exportBookmarkHtml() {
    return B.toBookmarkHtml(this._need().bookmarks);
  }

  // ---------- 잠금 ----------

  // ---------- 잠금 방식(0.6.3) ----------
  // 'login': ERP 로그인으로 사용자가 확인되면 보관함이 바로 열린다(기본).
  // 'pin'  : 로그인 뒤에도 보관함 비밀번호를 넣어야 열린다(사용자가 고름). 한 번 열면 5분, 무언가 할 때마다 연장.
  //          자동 채우기는 이번 실행에서 한 번 열면 앱을 끄거나 ERP에서 로그아웃할 때까지.
  // 0.6.2까지 보관함 비밀번호를 정해 둔 사람은 'pin'으로 이어 간다.
  lockMode() {
    const u = this.user;
    if (!u) return 'login';
    if (u.lockFile.mode === 'login') return 'login';
    return u.lockFile.mode === 'pin' || u.lockFile.pin ? 'pin' : 'login';
  }

  _canView() {
    return this.lockMode() === 'login' ? !!this.user : this.lock._fresh(this.lock.pcAt);
  }

  _canFill() {
    return this.lockMode() === 'login' ? !!this.user : this.lock.canFill();
  }

  // 화면에 보여 줄 잠금 상태(비밀번호·아이디는 넣지 않는다)
  async lockState() {
    const u = this._need();
    return {
      mode: this.lockMode(),
      unlocked: this._canView(),
      hasPin: !!u.lockFile.pin,
      pinWait: this.lock.pinWaitSeconds(),
      canFill: this._canFill(),
      count: u.logins.entries.length,
    };
  }

  // 잠금 방식 바꾸기. 'pin'으로: 새 비밀번호(바꿀 때는 지금 비밀번호도). 'login'으로: 지금 비밀번호 확인.
  async setLockMode({ mode, pin, current }) {
    const u = this._need();
    const now = this.lockMode();
    const wait = this.lock.pinWaitSeconds();
    const checkCurrent = () => {
      if (wait) return `여러 번 틀려서 ${wait}초 뒤에 다시 해 주세요`;
      if (!checkPin(String(current || ''), u.lockFile.pin)) {
        this.lock.pinFailed();
        return '지금 보관함 비밀번호가 맞지 않아요';
      }
      return null;
    };
    if (mode === 'pin') {
      const bad = pinProblem(pin);
      if (bad) return { ok: false, message: bad };
      if (now === 'pin' && u.lockFile.pin) {
        const err = checkCurrent();
        if (err) return { ok: false, message: err };
      }
      u.lockFile.pin = hashPin(pin);
      u.lockFile.mode = 'pin';
    } else if (mode === 'login') {
      if (now === 'pin' && u.lockFile.pin) {
        const err = checkCurrent();
        if (err) return { ok: false, message: err };
      }
      delete u.lockFile.pin;
      u.lockFile.mode = 'login';
    } else {
      return { ok: false, message: '잠금 방식이 올바르지 않아요' };
    }
    u.store.write('lock', u.lockFile);
    this.lock.markPc();
    this._emit('lock');
    return { ok: true, mode: u.lockFile.mode };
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

  // 0.5.0 화면과의 호환: 보관함 비밀번호 정하기·바꾸기 = 'pin' 방식으로
  async setPin({ pin, current }) {
    return this.setLockMode({ mode: 'pin', pin, current });
  }

  lockNow() {
    this.lock.lockNow();
    this._emit('lock');
  }

  async _requireView() {
    this._need();
    if (!this._canView()) throw Object.assign(new Error('보관함이 잠겨 있어요. 본인 확인을 다시 해 주세요'), { code: 'locked' });
    this.lock.touch();
  }

  // ---------- 편하게 쓰기 설정(0.8.1) ----------
  // autoFill: 저장된 사이트의 로그인 화면이 뜨면 아이디·비밀번호를 바로 채움(계정이 하나일 때). 기본 켬.
  // logoutMin: 보관함으로 로그인한 사이트를 이 시간(분)이 지나면 로그아웃(그 사이트 로그인 정보 지우기). 0이면 끔. 기본 30분.
  // keepGoogle(0.9.1): 구글은 자동 로그아웃하지 않고 크롬처럼 로그인을 유지. 기본 켬.
  prefs() {
    const f = (this.user && this.user.lockFile) || {};
    return { autoFill: f.autoFill !== false, logoutMin: LOGOUT_CHOICES.includes(f.logoutMin) ? f.logoutMin : 30, keepGoogle: f.keepGoogle !== false };
  }

  setPrefs({ autoFill, logoutMin, keepGoogle }) {
    const u = this._need();
    if (autoFill !== undefined) u.lockFile.autoFill = !!autoFill;
    if (keepGoogle !== undefined) u.lockFile.keepGoogle = !!keepGoogle;
    if (logoutMin !== undefined) {
      const m = Number(logoutMin);
      if (!LOGOUT_CHOICES.includes(m)) throw new Error('자동 로그아웃 시간을 목록에서 골라 주세요');
      u.lockFile.logoutMin = m;
    }
    u.store.write('lock', u.lockFile);
    this._emit('prefs');
    return this.prefs();
  }

  // 사이트를 열 때 바로 채울 계정(자동 채우기가 켜져 있고, 이 사이트 계정이 하나이고, 채울 수 있을 때)
  autoFillId(url) {
    if (!this.prefs().autoFill) return null;
    const plan = this.focusPlan(url);
    return plan && plan.action === 'fill' ? plan.id : null;
  }

  // 이 사이트에 저장된 로그인이 있는가(자동 로그아웃 대상인지)
  hasSite(url) {
    if (!this.user) return false;
    const origin = L.originOf(url, { allowHttp: true });
    return !!origin && L.forOrigin(this.user.logins, origin).length > 0;
  }

  // 보관함 목록에서 [열고 로그인]: 열 주소와 사이트(비밀번호는 넘기지 않는다)
  async loginTarget(id) {
    await this._requireView();
    const e = this.user.logins.entries.find((x) => x.id === String(id));
    if (!e) throw new Error('항목을 찾지 못했어요');
    if (!/^https:/.test(e.origin)) throw new Error('https 사이트만 자동 로그인할 수 있어요');
    this._log('login', e.origin);
    return { id: e.id, origin: e.origin, host: L.hostLabel(e.origin), url: e.loginUrl || e.origin };
  }

  // ---------- 비밀번호 목록 (잠금 풀린 뒤만) ----------

  async loginList() {
    await this._requireView();
    return { entries: L.unlockedView(this.user.logins), never: this.user.logins.never.map(L.hostLabel) };
  }

  async reveal(id, why = 'reveal') {
    await this._requireView();
    const e = this.user.logins.entries.find((x) => x.id === id);
    if (!e) throw new Error('항목을 찾지 못했어요');
    this._log(why === 'copy' ? 'copy' : 'reveal', e.origin);
    return e.password;
  }

  async loginOp(op, args = {}) {
    await this._requireView();
    const d = this.user.logins;
    let result = true;
    const before = op === 'edit' || op === 'remove' ? d.entries.find((x) => x.id === String(args.id)) : null;
    if (op === 'add') result = L.upsert(d, args, this.now()).action;
    else if (op === 'edit') L.edit(d, String(args.id), args, this.now());
    else if (op === 'remove') result = L.removeEntry(d, String(args.id));
    else if (op === 'unnever') d.never = d.never.filter((o) => L.hostLabel(o) !== String(args.host));
    else throw new Error('알 수 없는 요청');
    this._saveLogins();
    if (op === 'add') this._log('save', L.originOf(args.origin, { allowHttp: true }) || '');
    else if (op === 'edit' || op === 'remove') this._log(op, before ? before.origin : '');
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
    this._log('import', '');
    return { added, updated, same, skipped };
  }

  async exportPasswordCsv() {
    await this._requireView();
    this._log('export', '');
    return L.toPasswordCsv(this.user.logins);
  }

  // ---------- 로그인 폼: 저장 묻기·채우기 ----------

  // 탭에서 로그인 폼을 보냈을 때. 저장을 물을지 정한다. (아직 저장하지 않는다)
  captured({ url, username, password }) {
    // 반환: null(묻지 않음) / { kind:'same', origin, host }(이미 저장됨 = 저장된 계정으로 로그인) / { kind:'new'|'update', ... }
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
        const lu = L.cleanLoginUrl(url, e.origin);
        if (lu && !e.loginUrl) e.loginUrl = lu;
        try {
          this.user.store.write('logins', d);
        } catch {
          /* 사용 시각은 못 남겨도 됨 */
        }
      }
      return { kind: 'same', origin, host: L.hostLabel(origin) };
    }
    return { kind: c.kind, origin, host: L.hostLabel(origin), username: String(username || '').slice(0, 300), password, loginUrl: L.cleanLoginUrl(url, origin) };
  }

  // 0.6.3부터 저장 전에 따로 정할 것이 없다(ERP 로그인으로 확인된 사람의 보관함, 원하면 보관함 비밀번호).
  async saveBlocker() {
    this._need();
    return null;
  }

  async saveCaptured(p) {
    const u = this._need();
    const blocked = await this.saveBlocker();
    if (blocked) throw Object.assign(new Error(blocked), { code: 'need-pin' });
    const r = L.upsert(u.logins, { origin: p.origin, username: p.username, password: p.password, loginUrl: p.loginUrl }, this.now());
    r.entry.lastUsed = this.now();
    this._saveLogins();
    this._log('save', p.origin);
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
      mode: this.lockMode(),
      canFill: this._canFill(),
      accounts: this._canFill() ? list.slice(0, 5).map((e) => ({ id: e.id, username: e.username || '(아이디 없음)' })) : [],
    };
  }

  // 아이디·비밀번호 칸을 눌렀을 때(0.6.3) 무엇을 할지.
  //  - 'fill'  : 이 사이트 계정이 하나이고 채울 수 있음 → 빈 칸에 바로 채움
  //  - 'choose': 계정이 여럿 → 고르는 줄을 띄움
  //  - 'unlock': 보관함 비밀번호 방식이라 아직 잠김 → [보관함 열기] 줄
  //  - null    : 이 사이트에 저장된 계정 없음
  focusPlan(url) {
    const offer = this.fillOffer(url);
    if (!offer) return null;
    if (!offer.canFill) return { action: 'unlock', offer };
    if (offer.count === 1) return { action: 'fill', id: offer.accounts[0].id, offer };
    return { action: 'choose', offer };
  }

  // 지금 탭의 사이트(관리 창에서 [이 사이트 로그인 추가]를 누를 때 미리 채움)
  siteOf(url) {
    const origin = L.originOf(url);
    return origin ? { origin, host: L.hostLabel(origin) } : null;
  }

  // 채울 값. 그 사이트에 저장된 항목이고, 이번 실행에서 본인 확인을 한 뒤일 때만.
  fillValue(id, url, how = 'fill') {
    if (!this.user || !this._canFill()) return null;
    const origin = L.originOf(url);
    const e = this.user.logins.entries.find((x) => x.id === id);
    if (!e || !origin || !L.sameSite(e.origin, origin)) return null;
    e.lastUsed = this.now();
    try {
      this.user.store.write('logins', this.user.logins);
    } catch {
      /* 무시 */
    }
    this._log(how === 'auto' ? 'auto' : 'fill', e.origin);
    return { username: e.username, password: e.password };
  }
}

const LOGOUT_CHOICES = [0, 10, 30, 60, 120, 240];

function today(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

module.exports = { VaultService, LOGOUT_CHOICES };
