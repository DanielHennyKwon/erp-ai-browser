'use strict';
// 떼어 낸 탭 창(0.7.0): 일반 탭을 브라우저 밖으로 끌어내면 그 탭만 담은 새 창이 열린다(다른 모니터에 둘 수 있음).
// 웹 내용(로그인·입력한 글)은 그대로 옮긴다. ERP 탭은 떼어 낼 수 없다.
// 화면 잠금 중에는 숨기고, 일반 탭 로그인을 지울 때는 닫는다.

const path = require('node:path');
const { BaseWindow, WebContentsView, ipcMain, screen } = require('electron');
const { normalizeInput, isWebUrl, isErpAppUrl } = require('./policy');

const BAR = 44;
const all = new Set();

class DetachedWindow {
  // tab: TabManager가 내준 탭, point: 화면 좌표, hooks: { config, openInMain(url), returnToMain(tab), onClosed() }
  constructor(tab, point, hooks) {
    this.tab = tab;
    this.hooks = hooks;
    const display = screen.getDisplayNearestPoint(point || screen.getCursorScreenPoint());
    const wa = display.workArea;
    const w = Math.min(1200, wa.width);
    const h = Math.min(860, wa.height);
    const x = Math.max(wa.x, Math.min(wa.x + wa.width - w, Math.round((point ? point.x : wa.x + 80) - 120)));
    const y = Math.max(wa.y, Math.min(wa.y + wa.height - h, Math.round((point ? point.y : wa.y + 80) - 16)));
    this.win = new BaseWindow({ x, y, width: w, height: h, minWidth: 480, minHeight: 360, title: tab.title || 'ERP AI Browser', autoHideMenuBar: true });
    this.bar = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, '..', 'preload', 'detached-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    this.win.contentView.addChildView(this.bar);
    this.win.contentView.addChildView(tab.view);
    this.bar.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'detached.html'));
    this.bar.webContents.on('will-navigate', (e) => e.preventDefault());
    this.bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.bar.webContents.once('did-finish-load', () => this.send());

    const wc = tab.view.webContents;
    // 새 창 요청은 메인 창의 새 탭으로
    wc.setWindowOpenHandler(({ url }) => {
      if (isWebUrl(url)) setImmediate(() => hooks.openInMain(url));
      return { action: 'deny' };
    });
    this.onWc = () => this.send();
    for (const ev of ['page-title-updated', 'did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading']) wc.on(ev, this.onWc);

    this.win.on('resize', () => this.layout());
    this.win.on('closed', () => {
      all.delete(this);
      for (const ev of ['page-title-updated', 'did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading']) {
        if (!wc.isDestroyed()) wc.removeListener(ev, this.onWc);
      }
      if (!this.returned && !wc.isDestroyed()) wc.close();
      if (hooks.onClosed) hooks.onClosed(this);
    });
    all.add(this);
    this.layout();
    this.win.show();
    wc.focus();
  }

  layout() {
    if (this.win.isDestroyed()) return;
    const { width, height } = this.win.getContentBounds();
    this.bar.setBounds({ x: 0, y: 0, width, height: BAR });
    if (!this.returned) this.tab.view.setBounds({ x: 0, y: BAR, width, height: Math.max(50, height - BAR) });
  }

  send() {
    const wc = this.tab.view.webContents;
    if (wc.isDestroyed() || this.bar.webContents.isDestroyed()) return;
    const title = wc.getTitle() || '새 탭';
    if (!this.win.isDestroyed()) this.win.setTitle(`${title} - ERP AI Browser`);
    this.bar.webContents.send('state', {
      url: wc.getURL(),
      title,
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
    });
  }

  action(name, arg) {
    const wc = this.tab.view.webContents;
    if (wc.isDestroyed()) return;
    if (name === 'back') wc.navigationHistory.goBack();
    else if (name === 'forward') wc.navigationHistory.goForward();
    else if (name === 'reload') (wc.isLoading() ? wc.stop() : wc.reload());
    else if (name === 'go') {
      const url = normalizeInput(String(arg || ''), this.hooks.config.searchUrl);
      if (!url) return;
      if (isErpAppUrl(url, this.hooks.config)) this.hooks.openInMain(url);
      else wc.loadURL(url).catch(() => {});
    } else if (name === 'return') this.returnToMain();
  }

  // 메인 창 탭 줄로 돌려보낸다
  returnToMain() {
    if (this.returned) return;
    this.returned = true;
    const wc = this.tab.view.webContents;
    for (const ev of ['page-title-updated', 'did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading']) wc.removeListener(ev, this.onWc);
    this.win.contentView.removeChildView(this.tab.view);
    this.hooks.returnToMain(this.tab);
    this.win.close();
  }

  close() {
    if (!this.win.isDestroyed()) this.win.close();
  }
}

ipcMain.on('dw:action', (event, name, arg) => {
  for (const d of all) {
    if (d.bar.webContents === event.sender) {
      d.action(String(name || ''), arg);
      return;
    }
  }
});

function detachedWindows() {
  return [...all];
}

// 화면 잠금: 숨기기/다시 보이기
function setDetachedHidden(hidden) {
  for (const d of all) {
    if (d.win.isDestroyed()) continue;
    if (hidden) d.win.hide();
    else d.win.show();
  }
}

function closeAllDetached() {
  for (const d of [...all]) d.close();
}

function byWebContents(wc) {
  for (const d of all) if (d.tab.view.webContents === wc) return d;
  return null;
}

module.exports = { DetachedWindow, detachedWindows, setDetachedHidden, closeAllDetached, byWebContents };
