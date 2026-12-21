'use strict';
// 보관함과 화면을 잇는 곳(메인 프로세스):
//  - 셸: ☆ 단추, [북마크] 메뉴, 탭 위 북마크 줄(0.6.3), [🔑 보관함] 단추, 탭 위 알림 줄(저장할까요? / 채우기)
//  - 탭: 로그인 폼 감지·저장 요청을 받고, [채우기]를 누르거나 아이디·비밀번호 칸을 누르면 그 프레임에만 값을 보냄
//  - 관리 창: 북마크·비밀번호 보관함(별도 창. AI 옆 창·맡기기는 이 창을 읽지 못한다)

const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, Menu, ipcMain, dialog, clipboard } = require('electron');
const { isWebUrl } = require('./policy');

const BAR_HEIGHT = 40;
const MENU_LIMIT = 300;

class VaultUi {
  constructor({ getWindow, tabs, vault, sendToShell, relayout, openUrl, webSession = null, now = Date.now, sharedPc = () => false }) {
    this.sharedPc = sharedPc; // 여러 사람이 쓰는 PC면 구글도 자동 로그아웃(0.9.1)
    this.getWindow = getWindow;
    this.tabs = tabs;
    this.vault = vault;
    this.sendToShell = sendToShell;
    this.relayout = relayout;
    this.openUrl = openUrl; // (url, { newTab }) => void
    this.bars = new Map(); // tabId → { kind, ... } (비밀번호는 셸로 보내지 않는다)
    this.pending = new Map(); // tabId → 저장 대기(비밀번호 포함, 메모리에만)
    this.formFrames = new Map(); // tabId → 비밀번호 칸이 보인 프레임
    this.win = null; // 관리 창
    this.barShown = null;
    this.lastActiveUrl = null;
    this.webSession = webSession; // () => 일반 탭 저장소(자동 로그아웃 때 그 사이트 로그인 정보를 지움)
    this.now = now;
    this.autoLogin = new Map(); // tabId → { id, origin, until, tries } 보관함 목록에서 [열고 로그인]
    this.autoFilled = new Map(); // tabId → 이미 자동으로 채운 사이트(같은 화면에서 거듭 채우지 않게)
    this.logoutTimers = new Map(); // 사이트(호스트) → { timer, at, host }

    vault.onChange((what) => {
      if (what === 'user') {
        this.bars.clear();
        this.pending.clear();
        this.autoLogin.clear();
        this.autoFilled.clear();
        this.clearLogoutTimers();
        if (!vault.user && this.win && !this.win.isDestroyed()) this.win.close();
      }
      if (what === 'lock') this._refreshFillBars();
      this._sendBm();
      this._showActiveBar();
      if (this.win && !this.win.isDestroyed()) this.win.webContents.send('v:changed', what);
    });
  }

  barHeight() {
    return this.barShown ? BAR_HEIGHT : 0;
  }

  // 탭 상태가 바뀔 때마다(main.js에서 부름)
  onTabs() {
    const t = this.tabs.active();
    const url = t ? t.url : null;
    if (url !== this.lastActiveUrl) {
      this.lastActiveUrl = url;
      this._sendBm();
      // 다른 사이트로 옮겼으면 [채우기] 줄을 내린다
      const bar = t && this.bars.get(t.id);
      if (bar && bar.kind === 'fill') {
        const frame = this.formFrames.get(t.id);
        if (!frameAlive(frame) || !this.vault.fillOffer(frame.url)) this.bars.delete(t.id);
      }
    }
    this._showActiveBar();
  }

  onTabClosed(id) {
    this.autoLogin.delete(id);
    this.autoFilled.delete(id);
    this.bars.delete(id);
    this.pending.delete(id);
    this.formFrames.delete(id);
  }

  // ---------- 셸: ☆ 상태 ----------
  _sendBm() {
    const t = this.tabs.active();
    const st = this.vault.status();
    const can = st.ready && t && t.kind === 'web' && isWebUrl(t.url || '');
    this.sendToShell('bm-state', { ready: st.ready, can: !!can, bookmarked: !!(can && this.vault.isBookmarked(t.url)), message: st.ready ? '' : st.message });
    const items = this.vault.barItems();
    const key = JSON.stringify(items);
    if (key !== this.lastBarKey) {
      this.lastBarKey = key;
      this.sendToShell('bm-bar', { ready: !!items, items: items || [], message: st.ready ? '' : st.message });
    }
  }

  // 북마크 줄에서 하나를 열 때. 기본은 지금 탭(ERP 탭이면 새 탭), Ctrl·가운데 단추는 새 탭.
  _openBookmark(node, newTab) {
    if (!node || node.type !== 'url' || !isWebUrl(node.url)) return;
    this.openUrl(node.url, { newTab: !!newTab });
  }

  _folderMenu(folder) {
    let shown = 0;
    const build = (node) => {
      const out = [];
      for (const c of node.children) {
        if (shown >= MENU_LIMIT) {
          out.push({ label: '… 더 보기는 [북마크 관리]에서', click: () => this.openManager('bookmarks') });
          break;
        }
        shown++;
        if (c.type === 'folder') out.push({ label: menuLabel(c.title), submenu: c.children.length ? build(c) : [{ label: '(비어 있음)', enabled: false }] });
        else out.push({ label: menuLabel(c.title), toolTip: c.url, click: (_m, _w, ev) => this._openBookmark(c, ev && (ev.ctrlKey || ev.metaKey)) });
      }
      return out;
    };
    const items = build(folder);
    if (!items.length) items.push({ label: '(비어 있음)', enabled: false });
    if (folder.children.length) {
      items.push({ type: 'separator' });
      items.push({
        label: '모두 새 탭으로 열기',
        click: () => {
          let n = 0;
          for (const c of folder.children) if (c.type === 'url' && n < 20 && isWebUrl(c.url)) (this.openUrl(c.url, { newTab: true }), n++);
        },
      });
    }
    return items;
  }

  // 아이디·비밀번호 칸을 눌렀을 때, 또는 [🔑 보관함]을 눌렀을 때 계정 고르기 메뉴
  _accountMenu(frame, offer, pos) {
    const win = this.getWindow();
    if (!win || !offer || !offer.accounts.length) return false;
    const items = offer.accounts.map((a) => ({
      label: menuLabel(`${a.username}  ·  ${offer.host}`),
      click: () => this._fillFrame(frame, a.id, { onlyEmpty: false }),
    }));
    items.push({ type: 'separator' }, { label: '보관함 관리…', click: () => this.openManager('passwords') });
    Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(Number(pos?.x) || 0), y: Math.round(Number(pos?.y) || 0) });
    return true;
  }

  _fillFrame(frame, id, opts = {}) {
    if (!frameAlive(frame)) return false;
    const v = this.vault.fillValue(String(id || ''), frame.url, opts.onlyEmpty ? 'auto' : 'fill');
    if (!v) return false;
    frame.send('vault:fill', v, { onlyEmpty: !!opts.onlyEmpty, submit: !!opts.submit });
    const t = this.tabs.active();
    if (t && this.bars.get(t.id)?.kind === 'fill') this._setBar(t.id, null);
    return true;
  }

  // ---------- 알림 줄 ----------
  _setBar(tabId, bar) {
    if (bar) this.bars.set(tabId, bar);
    else this.bars.delete(tabId);
    this._showActiveBar();
  }

  _showActiveBar() {
    const t = this.tabs.active();
    const bar = t ? this.bars.get(t.id) || null : null;
    const key = bar ? JSON.stringify(bar) : null;
    if (key === (this.barShown ? JSON.stringify(this.barShown) : null)) return;
    const changedHeight = !!bar !== !!this.barShown;
    this.barShown = bar;
    this.sendToShell('infobar', bar);
    if (changedHeight) this.relayout();
  }

  _refreshFillBars() {
    for (const [tabId, frame] of this.formFrames) {
      const cur = this.bars.get(tabId);
      if (cur && cur.kind !== 'fill') continue;
      const offer = frameAlive(frame) ? this.vault.fillOffer(frame.url) : null;
      this.bars.set(tabId, offer ? { kind: 'fill', ...offer } : null);
      if (!offer) this.bars.delete(tabId);
    }
  }

  // ---------- 탭에서 오는 신호 ----------
  _webTabOf(event) {
    const t = this.tabs.byWebContents(event.sender);
    return t && t.kind === 'web' ? t : null;
  }

  // ---------- 자동 로그아웃(0.8.1) ----------
  // 보관함에 저장된 사이트에 로그인하면(저장된 계정으로 보내거나 새로 저장하면) 정한 시간 뒤 그 사이트 로그인 정보를 지우고 탭을 새로 고친다.
  startLogoutTimer(url) {
    const p = this.vault.prefs();
    const min = p.logoutMin;
    const host = siteKey(url);
    if (!min || !host || !this.webSession) return;
    if (p.keepGoogle && !this.sharedPc() && isGoogleHost(host)) return; // 구글은 크롬처럼 로그인 유지(0.9.1). 여러 사람이 쓰는 PC면 구글도 자동 로그아웃
    const old = this.logoutTimers.get(host);
    if (old) clearTimeout(old.timer);
    const at = this.now() + min * 60000;
    const timer = setTimeout(() => this.logoutSite(host).catch(() => {}), min * 60000);
    if (timer.unref) timer.unref();
    this.logoutTimers.set(host, { timer, at, host });
  }

  clearLogoutTimers() {
    for (const v of this.logoutTimers.values()) clearTimeout(v.timer);
    this.logoutTimers.clear();
  }

  logoutTimerList() {
    return [...this.logoutTimers.values()].map((v) => ({ host: v.host, at: v.at })).sort((a, b) => a.at - b.at);
  }

  async logoutSite(host) {
    const v = this.logoutTimers.get(host);
    if (v) clearTimeout(v.timer);
    this.logoutTimers.delete(host);
    const ses = this.webSession && this.webSession();
    if (!ses) return false;
    const n = await clearSiteLogin(ses, host);
    for (const t of this.tabs.tabs.values()) {
      if (t.kind !== 'web') continue;
      if (siteKey(t.view.webContents.getURL()) === host || hostMatches(hostOf(t.view.webContents.getURL()), host)) t.view.webContents.reload();
    }
    this.sendToShell('toast', `${host} 자동 로그아웃했어요 (정한 시간이 지나서)`);
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('v:changed', 'logout');
    return n;
  }

  setupTabIpc() {
    ipcMain.on('vault:form-seen', (event) => {
      const t = this._webTabOf(event);
      const frame = event.senderFrame;
      if (!t || !frameAlive(frame)) return;
      this.formFrames.set(t.id, frame); // 저장된 계정이 없어도 기억([🔑 보관함]으로 직접 넣을 때 씀)
      // 보관함 목록에서 [열고 로그인]을 누른 탭: 그 사이트면 채우고 로그인 단추까지 누른다(아이디·비밀번호를 두 화면에 나눠 받는 사이트는 두 번까지)
      const al = this.autoLogin.get(t.id);
      if (al) {
        if (this.now() > al.until || al.tries >= 2) this.autoLogin.delete(t.id);
        else if (this.vault.siteOf(frame.url) && sameHost(this.vault.siteOf(frame.url).origin, al.origin)) {
          al.tries++;
          if (this._fillFrame(frame, al.id, { onlyEmpty: false, submit: true })) {
            this.sendToShell('toast', `${hostOf(al.origin)}에 보관함 계정으로 로그인하는 중이에요`);
            this.startLogoutTimer(frame.url);
            return;
          }
        }
      }
      const offer = this.vault.fillOffer(frame.url);
      if (!offer) return;
      const cur = this.bars.get(t.id);
      if (cur && cur.kind !== 'fill') return; // 저장 묻는 중이면 그대로
      // 저장된 사이트의 로그인 화면이 뜨면 바로 채운다(0.8.1, 계정이 하나일 때. 설정에서 끌 수 있음)
      const autoId = this.vault.autoFillId(frame.url);
      const key = `${frame.url.split(/[?#]/)[0]}`;
      if (autoId && this.autoFilled.get(t.id) !== key) {
        this.autoFilled.set(t.id, key);
        if (this._fillFrame(frame, autoId, { onlyEmpty: true })) {
          if (t === this.tabs.active()) this.sendToShell('toast', `${offer.host} 아이디·비밀번호를 보관함에서 채웠어요`);
          return;
        }
      }
      this._setBar(t.id, { kind: 'fill', ...offer });
    });

    // 보관함에서 채운 값 그대로 로그인했을 때(0.8.1): 자동 로그아웃 시계를 건다
    ipcMain.on('vault:login-used', (event) => {
      const t = this._webTabOf(event);
      const frame = event.senderFrame;
      if (!t || !frameAlive(frame)) return;
      if (this.vault.hasSite(frame.url)) this.startLogoutTimer(frame.url);
    });

    // 아이디·비밀번호 칸을 처음 눌렀을 때(0.6.3)
    ipcMain.on('vault:field-focus', (event) => {
      const t = this._webTabOf(event);
      const frame = event.senderFrame;
      if (!t || !frameAlive(frame) || t !== this.tabs.active()) return;
      this.formFrames.set(t.id, frame);
      const plan = this.vault.focusPlan(frame.url);
      if (!plan) return;
      const cur = this.bars.get(t.id);
      if (cur && cur.kind !== 'fill') return; // 저장 묻는 중이면 그대로
      if (plan.action === 'fill') {
        if (this._fillFrame(frame, plan.id, { onlyEmpty: true })) this.sendToShell('toast', `${plan.offer.host} 아이디·비밀번호를 보관함에서 채웠어요`);
        return;
      }
      this._setBar(t.id, { kind: 'fill', ...plan.offer });
    });

    ipcMain.on('vault:captured', async (event, data) => {
      const t = this._webTabOf(event);
      const frame = event.senderFrame;
      if (!t || !frameAlive(frame) || !data || typeof data !== 'object') return;
      const p = this.vault.captured({ url: frame.url, username: String(data.username || ''), password: String(data.password || '') });
      if (!p) return;
      if (p.kind === 'same') {
        this.startLogoutTimer(frame.url);
        return;
      }
      p.url = frame.url;
      this.pending.set(t.id, p);
      this._setBar(t.id, { kind: p.kind === 'update' ? 'update' : 'save', host: p.host, username: p.username });
    });
  }

  // ---------- 셸에서 오는 신호 ----------
  setupShellIpc(handle) {
    handle('bm:toggle', () => {
      const t = this.tabs.active();
      if (!t || t.kind !== 'web' || !isWebUrl(t.url || '')) return { ok: false, message: '일반 탭의 웹 페이지에서 눌러 주세요' };
      try {
        const r = this.vault.toggleBookmark({ url: t.url, title: t.title });
        return { ok: true, added: r.added, message: r.added ? '북마크에 넣었어요' : '북마크에서 뺐어요' };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });

    handle('bm:menu', (pos) => {
      const win = this.getWindow();
      if (!win) return false;
      Menu.buildFromTemplate(this._menuTemplate()).popup({ window: win, x: Math.round(Number(pos?.x) || 0), y: Math.round(Number(pos?.y) || 0) });
      return true;
    });

    // 탭 위 북마크 줄(0.6.3)
    handle('bm:bar-open', (req) => {
      const id = String(req?.id || '');
      const hit = this.vault.status().ready ? this.vault.bookmarkTree() : null;
      if (!hit) return false;
      const node = findNode(hit.root, id);
      if (!node) return false;
      this._openBookmark(node, !!req?.newTab);
      return true;
    });
    handle('bm:bar-folder', (req) => {
      const win = this.getWindow();
      if (!win || !this.vault.status().ready) return false;
      const id = String(req?.id || '');
      let folder;
      if (id === 'overflow') {
        const root = this.vault.bookmarkTree().root;
        const from = Math.max(0, Number(req?.from) || 0);
        folder = { children: root.children.slice(from) };
      } else folder = this.vault.folderNode(id);
      if (!folder) return false;
      Menu.buildFromTemplate(this._folderMenu(folder)).popup({ window: win, x: Math.round(Number(req?.x) || 0), y: Math.round(Number(req?.y) || 0) });
      return true;
    });
    handle('bm:bar-import', (req) => {
      const win = this.getWindow();
      if (!win) return false;
      Menu.buildFromTemplate(this._importItems()).popup({ window: win, x: Math.round(Number(req?.x) || 0), y: Math.round(Number(req?.y) || 0) });
      return true;
    });

    // [🔑 보관함] 단추(0.6.3): 이 사이트 로그인 채우기. 없으면 추가·관리 메뉴.
    handle('vault:quick', (pos) => {
      const st = this.vault.status();
      if (!st.ready) return { ok: false, message: st.message };
      const t = this.tabs.active();
      const site = t && t.kind === 'web' ? this.vault.siteOf(t.url || '') : null;
      const frame = t ? this.formFrames.get(t.id) : null;
      const frameOk = frameAlive(frame) && site && this.vault.siteOf(frame.url)?.origin === site.origin;
      const offer = site ? this.vault.fillOffer(t.url) : null;
      if (offer && !offer.canFill) {
        this.openManager('unlock-fill');
        return { ok: true };
      }
      if (offer && frameOk) {
        if (offer.count === 1) {
          this._fillFrame(frame, offer.accounts[0].id);
          return { ok: true, message: `${offer.host} 아이디·비밀번호를 채웠어요` };
        }
        this._accountMenu(frame, offer, pos);
        return { ok: true };
      }
      const win = this.getWindow();
      if (!win) return { ok: false };
      const items = [];
      if (offer) items.push({ label: `${offer.host}에 저장된 로그인 ${offer.count}개 (이 화면에 로그인 칸이 없어요)`, enabled: false });
      else if (site) items.push({ label: `${site.host}에 저장된 로그인이 없어요`, enabled: false });
      else items.push({ label: '웹 페이지(https) 탭에서 쓸 수 있어요', enabled: false });
      if (site) items.push({ label: `${site.host} 로그인 직접 추가…`, click: () => this.openManager('add-login') });
      items.push({ type: 'separator' }, { label: '🔒 비밀번호 보관함 열기…', click: () => this.openManager('passwords') }, { label: '보관함 설정(자동 채우기·자동 로그아웃)…', click: () => this.openManager('settings') });
      Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(Number(pos?.x) || 0), y: Math.round(Number(pos?.y) || 0) });
      return { ok: true };
    });

    handle('vault:open', (section) => {
      this.openManager(String(section || 'bookmarks'));
      return true;
    });

    handle('bar:action', async (req) => {
      const t = this.tabs.active();
      if (!t) return false;
      const action = String(req?.action || '');
      const bar = this.bars.get(t.id);
      if (!bar) return false;
      if (action === 'dismiss') {
        this.pending.delete(t.id);
        this._setBar(t.id, null);
        return true;
      }
      if ((bar.kind === 'save' || bar.kind === 'update') && (action === 'save' || action === 'never')) {
        const p = this.pending.get(t.id);
        if (!p) {
          this._setBar(t.id, null);
          return false;
        }
        try {
          if (action === 'save') {
            const r = await this.vault.saveCaptured(p);
            this.sendToShell('toast', r === 'updated' ? `${p.host} 비밀번호를 바꿔 저장했어요` : `${p.host} 로그인을 보관함에 암호화해 저장했어요`);
            this.startLogoutTimer(p.url || p.origin);
          } else {
            this.vault.neverFor(p.origin);
            this.sendToShell('toast', `${p.host}에서는 비밀번호 저장을 묻지 않을게요`);
          }
        } catch (err) {
          this.sendToShell('toast', err.message);
          return false;
        }
        this.pending.delete(t.id);
        this._setBar(t.id, null);
        return true;
      }
      if (bar.kind === 'fill') {
        const frame = this.formFrames.get(t.id);
        if (action === 'unlock') {
          this.openManager('unlock-fill');
          return true;
        }
        if (action === 'fill') {
          if (!frameAlive(frame)) {
            this._setBar(t.id, null);
            return false;
          }
          return this._fillFrame(frame, req?.id);
        }
      }
      return false;
    });
  }

  // ---------- [북마크] 메뉴 ----------
  _menuTemplate() {
    const st = this.vault.status();
    const items = [];
    if (!st.ready) {
      items.push({ label: st.message, enabled: false });
      return items;
    }
    const t = this.tabs.active();
    const canMark = t && t.kind === 'web' && isWebUrl(t.url || '');
    items.push({
      label: canMark && this.vault.isBookmarked(t.url) ? '★ 이 페이지 북마크 빼기' : '☆ 이 페이지 북마크',
      enabled: !!canMark,
      click: () => {
        try {
          const r = this.vault.toggleBookmark({ url: t.url, title: t.title });
          this.sendToShell('toast', r.added ? '북마크에 넣었어요' : '북마크에서 뺐어요');
        } catch (err) {
          this.sendToShell('toast', err.message);
        }
      },
    });
    items.push({ type: 'separator' });
    // 북마크·폴더 목록은 주소 줄 아래 북마크 줄 한 곳에만 보인다(0.6.6). 이 메뉴는 관리 도구만.
    items.push({ label: '북마크 관리…', click: () => this.openManager('bookmarks') });
    items.push({ label: '가져오기', submenu: this._importItems() });
    items.push({ label: 'HTML 파일로 내보내기…', click: () => this.exportHtmlDialog() });
    items.push({ type: 'separator' });
    items.push({ label: '🔒 비밀번호 보관함…', click: () => this.openManager('passwords') });
    return items;
  }

  _importItems() {
    const browsers = this.vault.browserProfiles();
    return [
      { label: '가져온 북마크바는 탭 위 북마크 줄에, 나머지는 날짜 폴더에 넣어요', enabled: false },
      { type: 'separator' },
      ...browsers.map((b) => ({ label: `${b.label}에서`, click: () => this.importFromBrowser(b.id) })),
      ...(browsers.length ? [{ type: 'separator' }] : [{ label: '이 PC에서 크롬·엣지·웨일 북마크를 찾지 못했어요', enabled: false }]),
      { label: '북마크 HTML 파일…', click: () => this.importHtmlDialog() },
    ];
  }

  // ---------- 가져오기·내보내기(파일 창은 메인이 연다. 화면은 경로를 모른다) ----------
  importFromBrowser(id) {
    try {
      const r = this.vault.importFromBrowser(id);
      const msg = r.added ? `${r.label} 북마크 ${r.added}개를 가져왔어요` + (r.bar ? ` (북마크 줄에 ${r.bar}개)` : '') + (r.dup ? ` · 이미 있는 ${r.dup}개는 뺐어요` : '') : `새로 가져올 북마크가 없어요` + (r.dup ? ` (모두 ${r.dup}개가 이미 있어요)` : '');
      this.sendToShell('toast', msg);
      return { ok: true, message: msg };
    } catch (err) {
      this.sendToShell('toast', err.message);
      return { ok: false, message: err.message };
    }
  }

  async importHtmlDialog(parent) {
    const { canceled, filePaths } = await dialog.showOpenDialog(parent || this.getWindow(), {
      title: '북마크 HTML 파일 가져오기',
      filters: [{ name: '북마크 HTML', extensions: ['html', 'htm'] }],
      properties: ['openFile'],
    });
    if (canceled || !filePaths[0]) return { ok: false, canceled: true };
    try {
      const st = fs.statSync(filePaths[0]);
      if (st.size > 30 * 1024 * 1024) throw new Error('파일이 너무 커요');
      const r = this.vault.importBookmarkHtml(fs.readFileSync(filePaths[0], 'utf8'), path.basename(filePaths[0]));
      const msg = r.added ? `북마크 ${r.added}개를 가져왔어요` + (r.bar ? ` (북마크 줄에 ${r.bar}개)` : '') + (r.dup ? ` · 이미 있는 ${r.dup}개는 뺐어요` : '') : '새로 가져올 북마크가 없어요';
      this.sendToShell('toast', msg);
      return { ok: true, message: msg };
    } catch (err) {
      this.sendToShell('toast', err.message);
      return { ok: false, message: err.message };
    }
  }

  async exportHtmlDialog(parent) {
    let html;
    try {
      html = this.vault.exportBookmarkHtml();
    } catch (err) {
      return { ok: false, message: err.message };
    }
    const { canceled, filePath } = await dialog.showSaveDialog(parent || this.getWindow(), {
      title: '북마크 내보내기',
      defaultPath: `bookmarks_${stamp()}.html`,
      filters: [{ name: '북마크 HTML', extensions: ['html'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    fs.writeFileSync(filePath, html, 'utf8');
    const msg = '북마크를 HTML 파일로 저장했어요. 크롬·엣지·웨일에서 [북마크 가져오기 → HTML 파일]로 읽을 수 있어요';
    this.sendToShell('toast', msg);
    return { ok: true, message: msg };
  }

  // ---------- 관리 창 ----------
  openManager(section = 'bookmarks') {
    const parent = this.getWindow();
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('v:section', section);
      this.win.show();
      this.win.focus();
      return;
    }
    this.win = new BrowserWindow({
      width: 900,
      height: 640,
      minWidth: 720,
      minHeight: 480,
      parent: parent || undefined,
      title: '내 북마크 · 비밀번호 보관함',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'vault-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: 'vault-ui', // 웹 탭과 저장소를 나눔
        spellcheck: false,
      },
    });
    this.win.setMenu(null);
    const wc = this.win.webContents;
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('before-input-event', (e, input) => {
      // 이 창에서는 개발자 도구를 열지 않는다(보관함 내용을 들여다보지 못하게)
      if ((input.key === 'F12' || (input.control && input.shift && /^[ijc]$/i.test(input.key))) && input.type === 'keyDown') e.preventDefault();
    });
    wc.on('devtools-opened', () => wc.closeDevTools());
    this.win.loadFile(path.join(__dirname, '..', 'renderer', 'vault.html'), { query: { section } });
    this.win.once('ready-to-show', () => this.win && this.win.show());
    this.win.on('closed', () => {
      this.win = null;
    });
  }

  setupManagerIpc() {
    const handle = (channel, fn) =>
      ipcMain.handle(channel, async (event, ...args) => {
        if (!this.win || this.win.isDestroyed() || event.sender !== this.win.webContents) throw new Error('not allowed');
        try {
          return { ok: true, data: await fn(...args) };
        } catch (err) {
          return { ok: false, message: err.message || String(err), code: err.code || null };
        }
      });
    const v = this.vault;
    handle('v:status', async () => {
      const st = v.status();
      if (!st.ready) return st;
      return { ...st, lock: await v.lockState() };
    });
    handle('v:bm:list', () => v.bookmarkList());
    handle('v:bm:op', (op, args) => v.bookmarkOp(String(op), args && typeof args === 'object' ? args : {}));
    handle('v:bm:open', (url) => {
      if (!isWebUrl(String(url))) throw new Error('열 수 없는 주소예요');
      this.openUrl(String(url), { newTab: true });
      const w = this.getWindow();
      if (w) w.focus();
      return true;
    });
    handle('v:bm:browsers', () => v.browserProfiles());
    handle('v:bm:import-browser', (id) => this.importFromBrowser(String(id)));
    handle('v:bm:import-html', () => this.importHtmlDialog(this.win));
    handle('v:bm:export', () => this.exportHtmlDialog(this.win));

    handle('v:lock:state', () => v.lockState());
    handle('v:pc:pin', (pin) => v.pcPin(String(pin || '')));
    handle('v:lock:mode', (req) => v.setLockMode({ mode: String(req?.mode || ''), pin: String(req?.pin || ''), current: String(req?.current || '') }));
    // [이 사이트 로그인 추가]에 미리 넣을 지금 탭의 사이트(https 웹 탭만)
    handle('v:current-site', () => {
      const t = this.tabs.active();
      return t && t.kind === 'web' ? v.siteOf(t.url || '') : null;
    });
    handle('v:lock:now', () => v.lockNow());
    handle('v:prefs:get', () => ({ ...v.prefs(), sharedPc: !!this.sharedPc(), timers: this.logoutTimerList() }));
    handle('v:prefs:set', (req) => v.setPrefs({ autoFill: req && 'autoFill' in req ? !!req.autoFill : undefined, logoutMin: req && 'logoutMin' in req ? Number(req.logoutMin) : undefined, keepGoogle: req && 'keepGoogle' in req ? !!req.keepGoogle : undefined }));
    handle('v:logout-now', (host) => this.logoutSite(String(host || '')));
    // 보관함 목록에서 [열고 로그인](0.8.1): 새 탭으로 열고, 로그인 화면이 뜨면 채우고 로그인 단추를 누른다
    handle('v:pw:login', async (id) => {
      const tgt = await v.loginTarget(String(id || ''));
      if (!isWebUrl(tgt.url)) throw new Error('열 수 없는 주소예요');
      const tab = this.tabs.createWebTab(tgt.url);
      this.autoLogin.set(tab.id, { id: tgt.id, origin: tgt.origin, until: this.now() + 90000, tries: 0 });
      const w = this.getWindow();
      if (w) w.focus();
      return { host: tgt.host };
    });

    handle('v:pw:list', () => v.loginList());
    handle('v:usage:list', () => v.usageList()); // 보관함 사용 기록(2.0.1)
    handle('v:usage:clear', () => v.usageClear());
    handle('v:pw:reveal', (id) => v.reveal(String(id)));
    handle('v:pw:copy', async (id) => {
      const pw = await v.reveal(String(id), 'copy');
      clipboard.writeText(pw);
      // 30초 뒤 클립보드에 그 비밀번호가 그대로 있으면 지운다
      setTimeout(() => {
        if (clipboard.readText() === pw) clipboard.clear();
      }, 30000);
      return true;
    });
    handle('v:pw:op', (op, args) => v.loginOp(String(op), args && typeof args === 'object' ? args : {}));
    handle('v:pw:import', async () => {
      await v.loginList(); // 잠금 확인 먼저
      const { canceled, filePaths } = await dialog.showOpenDialog(this.win, {
        title: '비밀번호 CSV 가져오기 (크롬·엣지·웨일·파이어폭스에서 내보낸 파일)',
        filters: [{ name: 'CSV', extensions: ['csv'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths[0]) return { canceled: true };
      if (fs.statSync(filePaths[0]).size > 20 * 1024 * 1024) throw new Error('파일이 너무 커요');
      const r = await v.importPasswordCsv(fs.readFileSync(filePaths[0], 'utf8'));
      return { ...r, file: path.basename(filePaths[0]) };
    });
    handle('v:pw:export', async () => {
      await v.loginList();
      const ok = await dialog.showMessageBox(this.win, {
        type: 'warning',
        buttons: ['내보내기', '그만두기'],
        defaultId: 1,
        cancelId: 1,
        title: '비밀번호 내보내기',
        message: '비밀번호가 암호화되지 않은 글자로 파일에 적힙니다.',
        detail: '그 파일을 연 사람은 누구나 비밀번호를 볼 수 있어요. 다른 브라우저로 옮긴 뒤에는 파일을 꼭 지워 주세요.',
      });
      if (ok.response !== 0) return { canceled: true };
      const { canceled, filePath } = await dialog.showSaveDialog(this.win, {
        title: '비밀번호 내보내기',
        defaultPath: `passwords_${stamp()}.csv`,
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      fs.writeFileSync(filePath, await v.exportPasswordCsv(), { encoding: 'utf8', mode: 0o600 });
      return { saved: path.basename(filePath) };
    });
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}
// 사이트 묶음 키: www. 를 뗀 호스트
// 구글 계정 로그인이 걸리는 곳(accounts·mail·drive 등 google.com 아래)
function isGoogleHost(host) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '');
  return h === 'google.com' || h.endsWith('.google.com');
}
function siteKey(url) {
  return hostOf(url).replace(/^www\./, '');
}
function sameHost(a, b) {
  return siteKey(a) === siteKey(b);
}
// 쿠키 도메인(앞의 점 뗀 것)이 그 사이트이거나 그 사이트의 상위 도메인이면(예: nid.naver.com ← naver.com) 그 사이트 로그인으로 본다
function hostMatches(cookieDomain, host) {
  const d = String(cookieDomain || '').replace(/^\./, '').toLowerCase();
  const h = String(host || '').toLowerCase();
  if (!d || !h || !d.includes('.')) return false;
  return h === d || h.endsWith('.' + d) || d.endsWith('.' + h);
}
// 그 사이트의 쿠키·저장소를 지운다(자동 로그아웃). 다른 사이트는 건드리지 않는다.
async function clearSiteLogin(ses, host) {
  let n = 0;
  const cookies = await ses.cookies.get({});
  for (const c of cookies) {
    if (!hostMatches(c.domain, host)) continue;
    const d = String(c.domain || '').replace(/^\./, '');
    const url = `${c.secure ? 'https' : 'http'}://${d}${c.path || '/'}`;
    try {
      await ses.cookies.remove(url, c.name);
      n++;
    } catch {
      /* 무시 */
    }
  }
  for (const origin of [`https://${host}`, `https://www.${host}`]) {
    try {
      await ses.clearStorageData({ origin, storages: ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'websql'] });
    } catch {
      /* 무시 */
    }
  }
  return n;
}

function frameAlive(frame) {
  try {
    return !!frame && !frame.isDestroyed?.() && !frame.detached && /^https?:/.test(frame.url);
  } catch {
    return false;
  }
}

function findNode(node, id) {
  if (node.id === id) return node;
  for (const c of node.children || []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

function menuLabel(s) {
  const t = String(s || '').replace(/&/g, '&&');
  return t.length > 60 ? t.slice(0, 58) + '…' : t;
}

function stamp() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

module.exports = { VaultUi, BAR_HEIGHT, hostMatches, siteKey, clearSiteLogin, isGoogleHost };
