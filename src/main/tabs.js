'use strict';
// 탭 관리: 탭 하나 = WebContentsView 하나.
// ERP 탭은 'persist:erp' 파티션, 일반 탭은 'persist:web' 파티션을 써서 쿠키·저장소를 나눈다.

const { WebContentsView } = require('electron');
const { isErpUrl, isErpAppUrl, isWebUrl, toErpHost } = require('./policy');

const ERP_PARTITION = 'persist:erp';
const WEB_PARTITION = 'persist:web';

class TabManager {
  constructor({ window, config, onChange, webPreload = null, erpPreload = null, onClosed = null }) {
    this.window = window;
    this.config = config;
    this.onChange = onChange;
    this.webPreload = webPreload; // 일반 탭에만 붙는 도우미(로그인 폼 저장·채우기). ERP 탭에는 안 붙임
    this.erpPreload = erpPreload; // ERP 탭에만 붙는 작은 통로(2.0: 끊겨도 PC에서 쓰기). 메인 프레임에만
    this.onClosed = onClosed;
    this.tabs = new Map();
    this.order = [];
    this.activeId = null;
    this.erpId = null;
    this.nextId = 1;
    this.contentBounds = { x: 0, y: 0, width: 800, height: 600 };
    this.agentTabId = null; // AI가 일하고 있는 탭(탭 줄에 표시)
    this.lockMode = 'none'; // 화면 잠금(guard-service)
    // 화면 2분할(0.7.0): 왼쪽 ERP, 오른쪽 일반 탭(웹만). ratio = 왼쪽 너비 비율
    this.split = false;
    this.splitRatio = 0.5;
    this.rightId = null;
    // 0.7.2: 2분할에서 왼쪽 ERP를 좁은 띠로 접기(누르면 다시 펴짐). ERP는 늘 왼쪽
    this.erpShrunk = false;
    // 1.0: ERP·회계 모듈을 끄면 false. ERP 탭을 만들지 않고 ERP 주소는 막는다
    this.erpEnabled = true;
    this.onErpBlocked = null;
  }

  static get SPLIT_GAP() {
    return 6;
  }

  static get ERP_STRIP() {
    return 30;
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
        ...(kind === 'erp' && this.erpPreload ? { preload: this.erpPreload } : {}),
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
    if (this.rightId === id) this.rightId = this._lastWebId();
    if (this.activeId === id) {
      const next = this.split ? this.rightId || this.erpId : this.order[Math.max(0, idx - 1)];
      this.activeId = null;
      if (next) this.activate(next);
      else this._apply();
    } else this._apply();
    this._emit();
  }

  // 가장 오른쪽(최근) 일반 탭
  _lastWebId() {
    for (let i = this.order.length - 1; i >= 0; i--) {
      const t = this.tabs.get(this.order[i]);
      if (t && t.kind === 'web') return t.id;
    }
    return null;
  }

  // ---------- 떼어 내기(0.7.0): 일반 탭을 다른 창으로 옮긴다. 웹 내용(로그인·입력)은 그대로 ----------
  detach(id) {
    const tab = this.tabs.get(id);
    if (!tab || tab.kind !== 'web') return null;
    const idx = this.order.indexOf(id);
    this.order.splice(idx, 1);
    this.tabs.delete(id);
    if (this.window.contentView.children.includes(tab.view)) this.window.contentView.removeChildView(tab.view);
    tab.detached = true;
    if (this.rightId === id) this.rightId = this._lastWebId();
    if (this.activeId === id) {
      this.activeId = null;
      const next = this.split ? this.rightId || this.erpId : this.order[Math.max(0, idx - 1)];
      if (next) this.activate(next);
    } else this._apply();
    this._emit();
    return tab;
  }

  // 떼어 낸 탭을 다시 이 창으로
  adopt(tab) {
    if (!tab || tab.kind !== 'web' || this.tabs.has(tab.id)) return;
    tab.detached = false;
    this.tabs.set(tab.id, tab);
    this.order.push(tab.id);
    this.activate(tab.id);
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
    this.activeId = id;
    if (this.split && tab.kind === 'web') this.rightId = id;
    if (this.split && this.erpShrunk && tab.kind === 'erp') this.erpShrunk = false; // ERP 탭을 누르면 다시 편다
    this._apply();
    tab.view.webContents.focus();
    this._emit();
  }

  // 지금 보여야 할 탭과 그 자리. 2분할이면 왼쪽 ERP + 오른쪽 일반 탭
  layoutPlan() {
    const b = this.contentBounds;
    if (this.lockMode === 'all') return [];
    if (this.lockMode === 'erp') return this.erpId ? [{ id: this.erpId, bounds: b }] : [];
    if (this.split && this.erpId && this.erpShrunk && this.rightId && this.tabs.has(this.rightId)) {
      const strip = TabManager.ERP_STRIP;
      return [{ id: this.rightId, bounds: { x: b.x + strip, y: b.y, width: Math.max(100, b.width - strip), height: b.height } }];
    }
    if (this.split && this.erpId) {
      const gap = TabManager.SPLIT_GAP;
      const leftW = Math.max(200, Math.min(b.width - 200 - gap, Math.round(b.width * this.splitRatio)));
      const plan = [{ id: this.erpId, bounds: { x: b.x, y: b.y, width: leftW, height: b.height } }];
      if (this.rightId && this.tabs.has(this.rightId)) {
        plan.push({ id: this.rightId, bounds: { x: b.x + leftW + gap, y: b.y, width: Math.max(100, b.width - leftW - gap), height: b.height } });
      }
      return plan;
    }
    return this.activeId && this.tabs.has(this.activeId) ? [{ id: this.activeId, bounds: b }] : [];
  }

  // 왼쪽·오른쪽 사이 칸(셸이 끌기 손잡이를 그림). 2분할이 아니면 null
  splitInfo() {
    if (!this.split || this.lockMode !== 'none') return null;
    const plan = this.layoutPlan();
    if (this.isErpShrunk()) {
      const cb = this.contentBounds;
      return { shrunk: true, x: cb.x, y: cb.y, width: TabManager.ERP_STRIP, height: cb.height, hasRight: true, ratio: this.splitRatio, contentX: cb.x, contentWidth: cb.width };
    }
    const left = plan[0];
    if (!left) return null;
    const b = this.contentBounds;
    return { x: left.bounds.x + left.bounds.width, y: left.bounds.y, width: TabManager.SPLIT_GAP, height: left.bounds.height, hasRight: plan.length > 1, ratio: this.splitRatio, contentX: b.x, contentWidth: b.width };
  }

  _apply() {
    const plan = this.layoutPlan();
    const want = new Set(plan.map((p) => p.id));
    for (const t of this.tabs.values()) {
      if (!want.has(t.id) && this.window.contentView.children.includes(t.view)) this.window.contentView.removeChildView(t.view);
    }
    for (const p of plan) {
      const t = this.tabs.get(p.id);
      if (!t) continue;
      if (!this.window.contentView.children.includes(t.view)) this.window.contentView.addChildView(t.view);
      t.view.setBounds(p.bounds);
    }
    if (this.onLayout) this.onLayout(this.splitInfo());
  }

  // 2분할 켜기·끄기. 오른쪽에 둘 일반 탭이 없으면 rightId는 비워 두고(main이 새 탭을 연다) false를 돌려준다
  // 접힌 상태가 실제로 보이는지(오른쪽 탭이 있어야 접힘)
  isErpShrunk() {
    return !!(this.split && this.erpShrunk && this.erpId && this.rightId && this.tabs.has(this.rightId));
  }

  setErpShrunk(on) {
    this.erpShrunk = !!on && this.split;
    if (this.erpShrunk && this.activeId === this.erpId && this.rightId) this.activeId = this.rightId;
    this._apply();
    this._emit();
    return this.isErpShrunk();
  }

  setSplit(on) {
    this.split = !!on;
    if (!this.split) this.erpShrunk = false;
    if (this.split) {
      const cur = this.active();
      this.rightId = cur && cur.kind === 'web' ? cur.id : this.rightId && this.tabs.has(this.rightId) ? this.rightId : this._lastWebId();
    }
    this._apply();
    this._emit();
    return !this.split || !!this.rightId;
  }

  setSplitRatio(r) {
    const n = Number(r);
    if (!Number.isFinite(n)) return;
    this.splitRatio = Math.min(0.8, Math.max(0.2, n));
    this._apply();
  }

  // 화면 잠금: 'none' | 'all' | 'erp'
  setLockMode(mode) {
    this.lockMode = ['all', 'erp'].includes(mode) ? mode : 'none';
    if (this.lockMode === 'erp' && this.erpId) this.activeId = this.erpId;
    this._apply();
    const cur = this.lockMode === 'all' ? null : this.active();
    if (cur) cur.view.webContents.focus();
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
    this._apply();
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
        erp.view.webContents.loadURL(toErpHost(url, this.config)).catch(() => {}); // 옛 주소 링크도 지금 ERP 주소로
        this.activate(erp.id);
        return;
      }
      // ERP·회계 모듈이 꺼져 있으면(1.0) ERP 주소는 일반 탭에서도 열지 않는다(ERP 로그인이 일반 탭 저장소에 섞이지 않게)
      if (this.erpEnabled === false) {
        if (this.onErpBlocked) this.onErpBlocked(url);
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
    tab.view.webContents.loadURL(tab.kind === 'erp' ? toErpHost(url, this.config) : url).catch(() => {});
  }

  // ---------- 이벤트 연결 ----------

  _wire(tab) {
    const wc = tab.view.webContents;
    const config = this.config;

    // 새 창 요청은 모두 탭으로 바꿔서 연다.
    // 세무 프로그램처럼 메뉴가 새 창으로 열리는 곳이 많아, 지금 탭을 바꾸지 않고 옆에 새 탭으로 연다(어느 탭이 열었는지 기억).
    // 사용자가 다른 탭을 보는 중이면(예: AI가 맡긴 탭에서 일하는 중) 그 탭을 빼앗지 않는다.
    wc.setWindowOpenHandler((details) => {
      const { url } = details;
      // ERP 보조 창 떼어 내기(0.9.1): 창 이름이 erp-detach…이면 ERP 로그인을 그대로 쓰는 별도 창으로
      if (tab.kind === 'erp' && this.erpPopups && this.erpPopups.wants(details)) return this.erpPopups.options();
      if (isWebUrl(url)) {
        setImmediate(() => {
          if (!this.tabs.has(tab.id)) return;
          if (isErpAppUrl(url, config)) this.open(url, { fromKind: tab.kind });
          else this.createWebTab(url, { activate: this.activeId === tab.id || (this.split && this.rightId === tab.id), openerId: tab.id });
        });
      }
      return { action: 'deny' };
    });

    wc.on('did-create-window', (child) => {
      if (tab.kind === 'erp' && this.erpPopups) this.erpPopups.adopt(child);
    });

    // ERP 탭: ERP·Supabase 주소 밖으로 나가면 막고 일반 탭으로 넘긴다.
    // 일반 탭: ERP 본 화면 주소로 가면 막고 ERP 탭으로 넘긴다.
    const guard = (event, url) => {
      const canon = tab.kind === 'erp' ? toErpHost(url, config) : url;
      if (canon !== url) {
        // ERP 탭이 같은 ERP의 다른 주소(옛 주소)로 가려 하면 지금 주소로 바꿔 연다(로그인이 주소마다 따로라)
        event.preventDefault();
        wc.loadURL(canon).catch(() => {});
      } else if (tab.kind === 'erp' && !isErpUrl(url, config)) {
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
      split: this.split,
      rightId: this.split ? this.rightId : null,
      erpShrunk: this.isErpShrunk(),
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
