'use strict';
// 탭 관리: 탭 하나 = WebContentsView 하나.
// ERP 탭은 'persist:erp' 파티션, 일반 탭은 'persist:web' 파티션을 써서 쿠키·저장소를 나눈다.

const { WebContentsView } = require('electron');
const { isErpUrl, isErpAppUrl, isWebUrl } = require('./policy');

const ERP_PARTITION = 'persist:erp';
const WEB_PARTITION = 'persist:web';

class TabManager {
  constructor({ window, config, onChange, webPreload = null, onClosed = null }) {
    this.window = window;
    this.config = config;
    this.onChange = onChange;
    this.webPreload = webPreload; // 일반 탭에만 붙는 도우미(로그인 폼 저장·채우기). ERP 탭에는 안 붙임
    this.onClosed = onClosed;
    this.tabs = new Map();
    this.order = [];
    this.activeId = null;
    this.erpId = null;
    this.nextId = 1;
    this.contentBounds = { x: 0, y: 0, width: 800, height: 600 };
    this.agentTabId = null; // AI가 일하고 있는 탭(탭 줄에 표시)
    this.lockMode = 'none'; // 화면 잠금(guard-service)
  }

  // ---------- 만들기·닫기 ----------

  createErpTab() {
    const tab = this._create('erp', this.config.erpUrl);
    this.erpId = tab.id;
    return tab;
  }

  createWebTab(url = 'about:blank', { activate = true, openerId = null } = {}) {
    const tab = this._create('web', url);
    if (openerId) tab.openerId = openerId;
    if (activate) this.activate(tab.id);
    else this._emit();
    return tab;
  }

  // 어느 탭이 새 창(window.open)으로 연 탭 중 가장 새 것. sinceId 이후에 생긴 것만.
  openedBy(openerId, sinceId = 0) {
    let hit = null;
    for (const t of this.tabs.values()) {
      if (t.openerId === openerId && t.id > sinceId && (!hit || t.id > hit.id)) hit = t;
    }
    return hit;
  }

  _create(kind, url) {
    const id = this.nextId++;
    const view = new WebContentsView({
      webPreferences: {
        partition: kind === 'erp' ? ERP_PARTITION : WEB_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        ...(kind === 'web' && this.webPreload ? { preload: this.webPreload, nodeIntegrationInSubFrames: true } : {}),
      },
    });
    const tab = { id, kind, view, title: kind === 'erp' ? 'ERP' : '새 탭', url, loading: false };
    this.tabs.set(id, tab);
    // ERP 탭은 항상 맨 왼쪽.
    if (kind === 'erp') this.order.unshift(id);
    else this.order.push(id);

    this._wire(tab);
    view.webContents.loadURL(url).catch(() => {});
    this._emit();
    return tab;
  }

  close(id) {
    const tab = this.tabs.get(id);
    if (!tab || tab.kind === 'erp') return; // ERP 탭은 닫을 수 없다.
    const idx = this.order.indexOf(id);
    this.order.splice(idx, 1);
    this.tabs.delete(id);
    if (this.window.contentView.children.includes(tab.view)) {
      this.window.contentView.removeChildView(tab.view);
    }
    tab.view.webContents.close();
    if (this.onClosed) this.onClosed(id);
    if (this.activeId === id) {
      const next = this.order[Math.max(0, idx - 1)];
      this.activeId = null;
      if (next) this.activate(next);
    }
    this._emit();
  }

  // ---------- 화면 배치 ----------

  activate(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    // 화면 잠금 중: 'all'이면 아무 탭도 보이지 않게, 'erp'면 ERP 탭만(다시 로그인 화면).
    if (this.lockMode === 'all') {
      this.activeId = id;
      this._emit();
      return;
    }
    if (this.lockMode === 'erp' && tab.kind !== 'erp') return;
    const prev = this.tabs.get(this.activeId);
    if (prev && prev !== tab && this.window.contentView.children.includes(prev.view)) {
      this.window.contentView.removeChildView(prev.view);
    }
    this.activeId = id;
    this.window.contentView.addChildView(tab.view);
    tab.view.setBounds(this.contentBounds);
    tab.view.webContents.focus();
    this._emit();
  }

  // 화면 잠금: 'none' | 'all' | 'erp'
  setLockMode(mode) {
    this.lockMode = ['all', 'erp'].includes(mode) ? mode : 'none';
    const cur = this.tabs.get(this.activeId);
    if (cur && this.window.contentView.children.includes(cur.view)) this.window.contentView.removeChildView(cur.view);
    if (this.lockMode === 'all') {
      this._emit();
      return;
    }
    const show = this.lockMode === 'erp' ? this.erp() : cur;
    if (show) {
      this.activeId = show.id;
      this.window.contentView.addChildView(show.view);
      show.view.setBounds(this.contentBounds);
      show.view.webContents.focus();
    }
    this._emit();
  }

  // 일반 탭을 모두 닫는다(다른 사람이 로그인했을 때 등)
  closeAllWeb() {
    for (const id of [...this.order]) {
      const t = this.tabs.get(id);
      if (t && t.kind === 'web') this.close(id);
    }
  }

  setContentBounds(bounds) {
    this.contentBounds = bounds;
    const tab = this.tabs.get(this.activeId);
    if (tab) tab.view.setBounds(bounds);
  }

  active() {
    return this.tabs.get(this.activeId) || null;
  }

  erp() {
    return this.tabs.get(this.erpId) || null;
  }

  byWebContents(wc) {
    for (const t of this.tabs.values()) if (t.view.webContents === wc) return t;
    return null;
  }

  // ---------- 주소 이동 ----------

  // 어느 탭에서 열어야 하는지 정해서 연다.
  open(url, { fromKind } = {}) {
    if (!isWebUrl(url) && url !== 'about:blank') return;
    if (isErpAppUrl(url, this.config)) {
      const erp = this.erp();
      if (erp) {
        erp.view.webContents.loadURL(url).catch(() => {});
        this.activate(erp.id);
        return;
      }
    }
    if (fromKind === 'erp' || !this.active() || this.active().kind === 'erp') {
      this.createWebTab(url);
    } else {
      this.active().view.webContents.loadURL(url).catch(() => {});
    }
  }

  navigateActive(url) {
    const tab = this.active();
    if (!tab) return;
    if (tab.kind === 'erp' && !isErpUrl(url, this.config)) {
      // ERP 탭 주소창에 다른 주소를 넣으면 새 일반 탭으로 연다.
      this.createWebTab(url);
      return;
    }
    if (tab.kind === 'web' && isErpAppUrl(url, this.config)) {
      this.open(url, { fromKind: 'web' });
      return;
    }
    tab.view.webContents.loadURL(url).catch(() => {});
  }

  // ---------- 이벤트 연결 ----------

  _wire(tab) {
    const wc = tab.view.webContents;
    const config = this.config;

    // 새 창 요청은 모두 탭으로 바꿔서 연다.
    // 세무 프로그램처럼 메뉴가 새 창으로 열리는 곳이 많아, 지금 탭을 바꾸지 않고 옆에 새 탭으로 연다(어느 탭이 열었는지 기억).
    // 사용자가 다른 탭을 보는 중이면(예: AI가 맡긴 탭에서 일하는 중) 그 탭을 빼앗지 않는다.
    wc.setWindowOpenHandler(({ url }) => {
      if (isWebUrl(url)) {
        setImmediate(() => {
          if (!this.tabs.has(tab.id)) return;
          if (isErpAppUrl(url, config)) this.open(url, { fromKind: tab.kind });
          else this.createWebTab(url, { activate: this.activeId === tab.id, openerId: tab.id });
        });
      }
      return { action: 'deny' };
    });

    // ERP 탭: ERP·Supabase 주소 밖으로 나가면 막고 일반 탭으로 넘긴다.
    // 일반 탭: ERP 본 화면 주소로 가면 막고 ERP 탭으로 넘긴다.
    const guard = (event, url) => {
      if (tab.kind === 'erp' && !isErpUrl(url, config)) {
        event.preventDefault();
        if (isWebUrl(url)) this.createWebTab(url);
      } else if (tab.kind === 'web' && isErpAppUrl(url, config)) {
        event.preventDefault();
        this.open(url, { fromKind: 'web' });
      } else if (!isWebUrl(url) && url !== 'about:blank') {
        event.preventDefault();
      }
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);

    const refresh = () => {
      tab.url = wc.getURL();
      tab.title = wc.getTitle() || (tab.kind === 'erp' ? 'ERP' : '새 탭');
      this._emit();
    };
    wc.on('page-title-updated', refresh);
    wc.on('did-navigate', refresh);
    wc.on('did-navigate-in-page', refresh);
    wc.on('did-start-loading', () => { tab.loading = true; this._emit(); });
    wc.on('did-stop-loading', () => { tab.loading = false; refresh(); });
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        tab.error = `${desc} (${code})`;
        tab.url = url;
        this._emit();
      }
    });
    wc.on('did-start-navigation', (_e, _url, _inPage, isMainFrame) => {
      if (isMainFrame) tab.error = null;
    });
  }

  // 셸(탭 줄·주소창)에 보낼 상태. 웹 내용은 넣지 않는다.
  snapshot() {
    return {
      activeId: this.activeId,
      tabs: this.order.map((id) => {
        const t = this.tabs.get(id);
        const wc = t.view.webContents;
        return {
          id: t.id,
          kind: t.kind,
          title: t.title,
          url: t.url,
          loading: t.loading,
          error: t.error || null,
          canGoBack: wc.navigationHistory.canGoBack(),
          canGoForward: wc.navigationHistory.canGoForward(),
          agent: t.id === this.agentTabId,
        };
      }),
    };
  }

  _emit() {
    if (this.onChange) this.onChange(this.snapshot());
  }
}

module.exports = { TabManager, ERP_PARTITION, WEB_PARTITION };
