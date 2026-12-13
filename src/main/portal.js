'use strict';
// 오른쪽 포털 창: 구글(위)과 네이버(아래) 첫 화면을 탭과 함께 동시에 띄운다.
// - 일반 탭과 같은 저장소(persist:web)라 로그인은 일반 탭과 같이 쓴다. ERP 저장소는 보이지 않는다.
// - 창 안에서 새 창을 열면 새 일반 탭으로, ERP 주소로 가면 ERP 탭으로 넘긴다.
// - 머리 줄(이름·단추)은 셸 화면이 그리고, 여기서는 웹 화면 두 개의 자리만 잡는다.

const { isWebUrl, isErpAppUrl } = require('./policy');

const DEFAULT_PANES = [
  { name: '구글', url: 'https://www.google.com/' },
  { name: '네이버', url: 'https://www.naver.com/' },
];
const WEB_PARTITION = 'persist:web'; // tabs.js와 같은 일반 탭 저장소
const HEAD = 30; // 셸 화면의 머리 줄 높이(renderer/shell.css의 --portal-head와 맞출 것)

// 설정의 portalPanes가 있으면 쓰되, https 주소 두 개까지만.
function panesFrom(config) {
  const list = Array.isArray(config && config.portalPanes) ? config.portalPanes : [];
  const ok = list
    .filter((p) => p && typeof p.url === 'string' && /^https:\/\//i.test(p.url))
    .slice(0, 2)
    .map((p) => ({ name: String(p.name || '').slice(0, 20) || p.url, url: p.url }));
  return ok.length === 2 ? ok : DEFAULT_PANES;
}

// 오른쪽 창 자리 나누기(위아래 반씩, 각 칸 위에 머리 줄)
function splitRects(rect) {
  const half = Math.floor(rect.height / 2);
  return [
    { x: rect.x, y: rect.y + HEAD, width: rect.width, height: Math.max(40, half - HEAD) },
    { x: rect.x, y: rect.y + half + HEAD, width: rect.width, height: Math.max(40, rect.height - half - HEAD) },
  ];
}

class PortalPanel {
  constructor({ window, config, tabs, onChange }) {
    this.window = window;
    this.config = config;
    this.tabs = tabs;
    this.onChange = onChange;
    this.panes = panesFrom(config).map((p) => ({ ...p, view: null, title: p.name }));
    this.open = false;
    this.hidden = false; // 화면 잠금 중
    this.rect = null;
  }

  _make(p) {
    const { WebContentsView } = require('electron'); // 시험에서 이 파일을 Electron 없이 읽을 수 있게
    const view = new WebContentsView({
      webPreferences: { partition: WEB_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false },
    });
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      if (isWebUrl(url)) setImmediate(() => this.tabs.open(url, { fromKind: 'erp' }));
      return { action: 'deny' };
    });
    const guard = (event, url) => {
      if (isErpAppUrl(url, this.config)) {
        event.preventDefault();
        this.tabs.open(url, { fromKind: 'web' });
      } else if (!isWebUrl(url) && url !== 'about:blank') {
        event.preventDefault();
      }
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('page-title-updated', (_e, t) => {
      p.title = t || p.name;
      this._emit();
    });
    wc.loadURL(p.url).catch(() => {});
    p.view = view;
  }

  _attach(on) {
    for (const p of this.panes) {
      if (!p.view) continue;
      const has = this.window.contentView.children.includes(p.view);
      if (on && !has) this.window.contentView.addChildView(p.view);
      if (!on && has) this.window.contentView.removeChildView(p.view);
    }
  }

  setOpen(v) {
    this.open = !!v;
    if (this.open) for (const p of this.panes) if (!p.view) this._make(p);
    this._attach(this.open && !this.hidden);
    this._layout();
    this._emit();
  }

  setHidden(v) {
    this.hidden = !!v;
    this._attach(this.open && !this.hidden);
  }

  visible() {
    return this.open && !this.hidden;
  }

  setBounds(rect) {
    this.rect = rect;
    this._layout();
  }

  _layout() {
    if (!this.rect || !this.open) return;
    const rs = splitRects(this.rect);
    this.panes.forEach((p, i) => p.view && p.view.setBounds(rs[i]));
  }

  // 셸 머리 줄 단추: reload | home | back | tab(지금 주소를 일반 탭으로)
  action(i, act) {
    const p = this.panes[Number(i)];
    if (!p || !p.view) return;
    const wc = p.view.webContents;
    if (act === 'reload') wc.reload();
    else if (act === 'home') wc.loadURL(p.url).catch(() => {});
    else if (act === 'back') wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack();
    else if (act === 'tab') {
      const u = wc.getURL();
      if (isWebUrl(u)) this.tabs.open(u, { fromKind: 'erp' });
    }
  }

  // 일반 탭 로그인을 지운 뒤 첫 화면으로
  reset() {
    for (const p of this.panes) if (p.view) p.view.webContents.loadURL(p.url).catch(() => {});
  }

  state() {
    return { open: this.open, panes: this.panes.map((p) => ({ name: p.name, title: p.title })) };
  }

  _emit() {
    if (this.onChange) this.onChange(this.state());
  }
}

module.exports = { PortalPanel, panesFrom, splitRects, DEFAULT_PANES, HEAD };
