'use strict';
// ERP 보조 창 떼어 내기(0.9.1): ERP 화면의 보조 탭에 있는 '새 창으로 떼기' 단추가
//   window.open(주소 또는 '', 'erp-detach…')
// 로 부르면, 팝업으로 막지 않고 ERP 로그인을 그대로 쓰는 별도 창으로 연다. 다른 모니터로 옮겨 크게 볼 수 있다.
// - 창 이름이 'erp-detach'로 시작하고 주소가 ERP 주소나 빈 창(about:blank)일 때만. 나머지 새 창 요청은 지금처럼 탭으로 연다.
// - 빈 창으로 열면 ERP가 window.opener로 내용을 써 넣을 수 있다(같은 ERP 로그인·같은 출처).
// - 떼어 낸 창 안에서 다시 'erp-detach…'로 열면 보조 창의 보조 창이 또 생긴다.
// - 다른 모니터가 있으면 그 모니터 전체 크기로, 없으면 지금 화면 오른쪽 55%에 연다.
// - ERP 로그아웃·다른 사람 로그인·모두 로그아웃·브라우저 닫기 때 함께 닫고, 화면 잠금 중에는 숨긴다.
// - ERP 밖 주소로 가려 하면 막고 메인 창의 일반 탭으로 넘긴다.

const { isErpUrl, isErpAppUrl, isWebUrl } = require('./policy');

const NAME_PREFIX = 'erp-detach';

// 이 새 창 요청을 떼어 낸 ERP 창으로 열지
function wantsDetach(details, config) {
  const name = String((details && details.frameName) || '');
  if (!name.toLowerCase().startsWith(NAME_PREFIX)) return false;
  const url = String((details && details.url) || '');
  return url === '' || url === 'about:blank' || isErpUrl(url, config);
}

// 창 자리: 메인 창이 있는 화면 말고 다른 모니터가 있으면 그 모니터(오른쪽 우선) 전체, 없으면 지금 화면 오른쪽 55%.
// displays: [{ id, workArea:{x,y,width,height} }], n: 이미 열린 떼어 낸 창 수(조금씩 비켜 놓기)
function placeFor(mainBounds, mainDisplayId, displays, n = 0) {
  const list = Array.isArray(displays) ? displays : [];
  const step = (n % 5) * 28;
  const others = list.filter((d) => d.id !== mainDisplayId);
  if (others.length) {
    const cx = mainBounds ? mainBounds.x + mainBounds.width / 2 : 0;
    const right = others.filter((d) => d.workArea.x + d.workArea.width / 2 > cx).sort((a, b) => a.workArea.x - b.workArea.x);
    const d = right[0] || others[0];
    const wa = d.workArea;
    return { x: wa.x + step, y: wa.y + step, width: wa.width - step, height: wa.height - step, otherDisplay: true };
  }
  const main = list.find((d) => d.id === mainDisplayId) || list[0];
  const wa = main ? main.workArea : { x: 0, y: 0, width: 1440, height: 900 };
  const width = Math.max(480, Math.round(wa.width * 0.55));
  return { x: wa.x + wa.width - width - step, y: wa.y + step, width, height: wa.height - step, otherDisplay: false };
}

class ErpPopups {
  // hooks: { config, partition, mainWindow(), screen, openInMain(url) (ERP 주소), openWeb(url) (일반 탭), isLocked() }
  constructor(hooks) {
    this.h = hooks;
    this.all = new Set();
    this.hidden = false;
  }

  wants(details) {
    return wantsDetach(details, this.h.config);
  }

  // setWindowOpenHandler에서 돌려줄 값
  options() {
    const scr = this.h.screen;
    const mw = this.h.mainWindow();
    let bounds = { width: 1000, height: 800 };
    if (scr && mw && !mw.isDestroyed()) {
      const mb = mw.getBounds();
      const md = scr.getDisplayMatching(mb);
      bounds = placeFor(mb, md.id, scr.getAllDisplays().map((d) => ({ id: d.id, workArea: d.workArea })), this.all.size);
    }
    const { otherDisplay, ...b } = bounds;
    return {
      action: 'allow',
      outlivesOpener: true, // ERP 화면을 새로 고쳐도 떼어 낸 창은 남김
      overrideBrowserWindowOptions: {
        ...b,
        minWidth: 420,
        minHeight: 320,
        show: !this.hidden,
        autoHideMenuBar: true,
        title: 'ERP 보조 창 - ERP AI Browser',
        backgroundColor: '#ffffff',
        webPreferences: { partition: this.h.partition, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false },
      },
    };
  }

  // did-create-window로 받은 새 창을 관리한다
  adopt(child) {
    if (!child || child.isDestroyed()) return;
    this.all.add(child);
    child.on('closed', () => this.all.delete(child));
    const wc = child.webContents;
    wc.setWindowOpenHandler((details) => {
      if (this.wants(details)) return this.options();
      const url = details.url;
      if (isWebUrl(url)) setImmediate(() => (isErpAppUrl(url, this.h.config) ? this.h.openInMain(url) : this.h.openWeb(url)));
      return { action: 'deny' };
    });
    wc.on('did-create-window', (grand) => this.adopt(grand));
    const guard = (event, url) => {
      if (url === 'about:blank' || isErpUrl(url, this.h.config)) return;
      event.preventDefault();
      if (isWebUrl(url)) this.h.openWeb(url);
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    if (this.hidden || (this.h.isLocked && this.h.isLocked())) {
      this.hidden = true;
      child.hide();
    }
  }

  // 브라우저 쪽에서 ERP 화면을 새 창으로(ERP 탭 오른쪽 단추 메뉴). BrowserWindow는 hooks.BrowserWindow로 받는다(시험 때 Electron 없이).
  openUrl(url) {
    if (!isErpUrl(url, this.h.config) || !this.h.BrowserWindow) return null;
    const w = new this.h.BrowserWindow(this.options().overrideBrowserWindowOptions);
    this.adopt(w);
    w.loadURL(url).catch(() => {});
    return w;
  }

  count() {
    return this.all.size;
  }

  setHidden(hidden) {
    this.hidden = !!hidden;
    for (const w of this.all) {
      if (w.isDestroyed()) continue;
      if (hidden) w.hide();
      else w.show();
    }
  }

  closeAll() {
    for (const w of [...this.all]) if (!w.isDestroyed()) w.destroy();
    this.all.clear();
  }
}

module.exports = { ErpPopups, wantsDetach, placeFor, NAME_PREFIX };
