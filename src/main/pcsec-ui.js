'use strict';
// PC 보안 점검 창(코어 보호, 2026-12-19 초안)
// 따로 만든 PC 보안 점검 프로그램(pc-security-check 0.1)을 브라우저 안에 넣었다. 브라우저를 설치하면 함께 들어오고,
// [🔒 보호] 창의 [🛡 PC 보안 점검] 단추로 연다. 약속은 원래 프로그램과 같다.
//  - 점검은 읽기만 한다(pcsec/collector/collect.ps1 은 Get-* 와 레지스트리 읽기만).
//  - 결과를 PC 밖으로 보내지 않는다. 이 창은 file:// 말고는 어떤 주소도 불러오지 못하고, AI 옆 창으로도 보내지 않는다.
//  - 고치기는 ① 이 창의 확인 창(메인 프로세스가 띄움) ② Windows 관리자 확인 창을 모두 통과해야 실행되고,
//    이전·이후 상태를 %LOCALAPPDATA%\PcSecurityCheck\fix-log.jsonl 에 남긴다.
//  - 화면이 잠기면(자리 비움) 이 창도 숨기고, 잠긴 동안에는 점검·고치기 요청을 받지 않는다.

const fs = require('node:fs');
const path = require('node:path');

// 고치기 중 '설정 화면 열기' 세 가지만 연다.
const ALLOWED_URIS = new Set(['ms-settings:windowsupdate', 'ms-settings:appsfeatures', 'windowsdefender://threatsettings']);
// 디스크에 남지 않는 저장소(persist: 없음). 일반 탭·ERP 탭과 쿠키·캐시를 나누지 않는다.
const PARTITION = 'pcsec';

// 화면에서 오는 고치기 요청 값을 고른다(문자열만, 길이 제한).
function parseFixRequest(req) {
  const fixId = req && typeof req.fixId === 'string' ? req.fixId.slice(0, 40) : '';
  let params = {};
  if (req && req.params != null) {
    const raw = String(req.params);
    if (raw.length > 2000) return { error: '잘못된 요청입니다.' };
    try { params = JSON.parse(raw || '{}'); } catch { return { error: '잘못된 요청입니다.' }; }
    if (!params || typeof params !== 'object' || Array.isArray(params)) return { error: '잘못된 요청입니다.' };
  }
  if (!fixId) return { error: '잘못된 요청입니다.' };
  return { fixId, params };
}

// 확인 창에 보일 글
function confirmText(fix, params) {
  const target = params.share ? `\n대상 공유: ${params.share}` : params.account ? `\n대상 계정: ${params.account === 'guest' ? 'Guest' : 'Administrator'}` : '';
  return `바뀌는 것: ${fix.what}${target}\n\n위험: ${fix.risk}\n되돌리기: ${fix.undo}\n\n${fix.needsAdmin ? '다음에 Windows 관리자 확인 창이 한 번 더 뜹니다.' : ''}${fix.reboot ? '\n다시 시작해야 적용됩니다.' : ''}`;
}

class PcSecUi {
  /**
   * @param {object} o
   * @param {() => any} o.getWindow 브라우저 본 창(확인 창의 부모)
   * @param {() => boolean} o.isLocked 화면 잠금 중인지
   * @param {object} [o.electron] 시험에서 바꿔 끼움
   * @param {object} [o.lib] 점검 라이브러리(시험에서 바꿔 끼움)
   * @param {string} [o.platform]
   */
  constructor({ getWindow, isLocked = () => false, electron, lib, platform = process.platform } = {}) {
    this.getWindow = getWindow || (() => null);
    this.isLocked = isLocked;
    this.e = electron || require('electron');
    this.lib = lib || null;
    this.platform = platform;
    this.win = null;
    this.lastReport = null;
    this.busy = false;
    this.hidden = false;
  }

  _lib() {
    if (!this.lib) {
      this.lib = {
        scan: require('./pcsec/lib/index').scan,
        html: require('./pcsec/lib/report/html'),
        catalog: require('./pcsec/lib/fix/catalog'),
        runner: require('./pcsec/lib/fix/runner'),
        engine: require('./pcsec/lib/engine'),
      };
    }
    return this.lib;
  }

  open() {
    const { BrowserWindow, session } = this.e;
    if (this.win && !this.win.isDestroyed()) {
      if (!this.hidden) { this.win.show(); this.win.focus(); }
      return this.win;
    }
    const ses = session.fromPartition(PARTITION);
    if (!ses.__pcsecReady) {
      ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
      ses.setPermissionCheckHandler(() => false);
      ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith('file://') && !details.url.startsWith('devtools://') }));
      ses.__pcsecReady = true;
    }
    const parent = this.getWindow();
    this.win = new BrowserWindow({
      width: 1000,
      height: 820,
      title: 'PC 보안 점검',
      autoHideMenuBar: true,
      show: !this.hidden,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'pcsec-preload.js'),
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        devTools: !(this.e.app && this.e.app.isPackaged),
      },
    });
    this.win.loadFile(path.join(__dirname, '..', 'renderer', 'pcsec.html'), { query: { win: this.platform === 'win32' ? '1' : '0' } });
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.win.webContents.on('will-navigate', (ev) => ev.preventDefault());
    this.win.on('closed', () => { this.win = null; this.lastReport = null; });
    if (parent && typeof parent.isDestroyed === 'function' && !parent.isDestroyed()) {
      // 본 창을 닫으면 함께 닫는다
      parent.once('closed', () => { if (this.win && !this.win.isDestroyed()) this.win.close(); });
    }
    return this.win;
  }

  // 화면이 잠기면 숨기고, 풀리면 다시 보인다
  setHidden(hidden) {
    this.hidden = !!hidden;
    if (!this.win || this.win.isDestroyed()) return;
    if (this.hidden) this.win.hide();
    else this.win.show();
  }

  _fromOurWindow(ev) {
    return !!(this.win && !this.win.isDestroyed() && ev && ev.sender === this.win.webContents);
  }

  async scan(ev) {
    if (!this._fromOurWindow(ev) || this.busy) return { error: '지금은 점검할 수 없습니다.' };
    if (this.isLocked()) return { error: '화면이 잠겨 있어요. 잠금을 먼저 풀어 주세요.' };
    if (this.platform !== 'win32') return { error: 'PC 보안 점검은 Windows에서만 돌아가요.' };
    this.busy = true;
    try {
      const L = this._lib();
      const { report } = await L.scan({});
      this.lastReport = report;
      return { html: L.html.renderBody(report, 'app'), counts: report.counts };
    } catch (err) {
      return { error: err.message };
    } finally {
      this.busy = false;
    }
  }

  async fix(ev, req) {
    if (!this._fromOurWindow(ev) || this.busy) return { error: '지금은 실행할 수 없습니다.' };
    if (this.isLocked()) return { error: '화면이 잠겨 있어요. 잠금을 먼저 풀어 주세요.' };
    const p = parseFixRequest(req);
    if (p.error) return p;
    const L = this._lib();
    let fix;
    try { fix = L.catalog.getFix(p.fixId); } catch (err) { return { error: err.message }; }
    if (!this.lastReport || !L.engine.isOffered(this.lastReport, p.fixId, p.params)) return { error: '지금 점검 결과에 없는 고치기입니다. 다시 점검해 주세요.' };
    const { response } = await this.e.dialog.showMessageBox(this.win, {
      type: fix.kind === 'change' ? 'warning' : 'question',
      buttons: [fix.kind === 'change' ? '고치기' : '열기', '취소'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: fix.title,
      message: fix.title,
      detail: confirmText(fix, p.params),
    });
    if (response !== 0) return { cancelled: true };
    if (this.isLocked()) return { error: '화면이 잠겨 있어요. 잠금을 먼저 풀어 주세요.' };
    this.busy = true;
    try {
      const confirmation = L.runner.makeConfirmation(p.fixId, p.params, 'dialog');
      const res = await L.runner.runFix({
        fixId: p.fixId,
        params: p.params,
        confirmation,
        openExternal: (uri) => {
          if (!ALLOWED_URIS.has(uri)) throw new Error('허용되지 않은 주소');
          return this.e.shell.openExternal(uri);
        },
      });
      return { ok: !!res.ok, message: res.message || '' };
    } catch (err) {
      return { error: err.message };
    } finally {
      this.busy = false;
    }
  }

  async saveReport(ev) {
    if (!this._fromOurWindow(ev) || !this.lastReport) return { error: '먼저 점검해 주세요.' };
    const { canceled, filePath } = await this.e.dialog.showSaveDialog(this.win, {
      title: '보고서 저장',
      defaultPath: `PC보안점검_${new Date().toISOString().slice(0, 10)}.html`,
      filters: [{ name: 'HTML', extensions: ['html'] }],
    });
    if (canceled || !filePath) return { cancelled: true };
    fs.writeFileSync(filePath, this._lib().html.renderPage(this.lastReport), 'utf8');
    return { ok: true };
  }

  setupIpc() {
    const { ipcMain } = this.e;
    ipcMain.handle('pcsec:scan', (ev) => this.scan(ev));
    ipcMain.handle('pcsec:fix', (ev, req) => this.fix(ev, req));
    ipcMain.handle('pcsec:save-report', (ev) => this.saveReport(ev));
  }
}

module.exports = { PcSecUi, ALLOWED_URIS, PARTITION, parseFixRequest, confirmText };
