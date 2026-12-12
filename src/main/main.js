'use strict';
// 메인 프로세스: 창, 탭, 파티션, 다운로드, AI 연결부를 관리한다. 웹 페이지는 여기에 손대지 못한다.

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { app, BaseWindow, WebContentsView, ipcMain, session, shell, Menu } = require('electron');
const { TabManager, ERP_PARTITION, WEB_PARTITION } = require('./tabs');
const { normalizeInput, isWebUrl, uniqueName } = require('./policy');
const { readPageText, askAI } = require('./ai');
const { ErpWatcher } = require('./erp-session');

const TOP_HEIGHT = 84; // 탭 줄 36 + 도구 줄 48 (renderer/shell.css와 맞출 것)
const SIDEBAR_WIDTH = 380;

let win = null;
let shellView = null;
let tabs = null;
let sidebarOpen = true;
let config = null;
let erpWatcher = null;

// ---------- 설정 ----------
// 기본값은 앱 안의 config.json, 사용자별 덮어쓰기는 %APPDATA%\ERP AI Browser\config.json.
function loadConfig() {
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config.json'), 'utf8'));
  const userFile = path.join(app.getPath('userData'), 'config.json');
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(userFile, 'utf8'));
  } catch {
    /* 없으면 기본값 */
  }
  return { ...base, ...user };
}

// ---------- 세션(파티션) 설정 ----------
function setupSessions() {
  const allowed = new Set(['clipboard-sanitized-write', 'fullscreen']);
  for (const name of [ERP_PARTITION, WEB_PARTITION]) {
    const ses = session.fromPartition(name);
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  }

  // ERP 다운로드는 문서\ERP 폴더로 바로 저장. 일반 탭은 평소처럼 저장 창을 띄운다.
  session.fromPartition(ERP_PARTITION).on('will-download', (_event, item) => {
    const dir = path.join(app.getPath('documents'), 'ERP');
    fs.mkdirSync(dir, { recursive: true });
    const name = uniqueName(item.getFilename(), (n) => fs.existsSync(path.join(dir, n)));
    item.setSavePath(path.join(dir, name));
    item.once('done', (_e, state) => {
      if (state === 'completed') sendToShell('toast', `ERP 파일을 저장했습니다: 문서\\ERP\\${name}`);
    });
  });
}

// ---------- 창과 셸 화면 ----------
function createWindow() {
  win = new BaseWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'ERP AI Browser',
    autoHideMenuBar: true,
  });

  shellView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'shell-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.contentView.addChildView(shellView);
  shellView.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // 셸 화면은 다른 주소로 이동하거나 새 창을 열 수 없다.
  shellView.webContents.on('will-navigate', (e) => e.preventDefault());
  shellView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  tabs = new TabManager({ window: win, config, onChange: (state) => sendToShell('tabs', state) });

  win.on('resize', layout);
  win.on('focus', () => erpWatcher && erpWatcher.check());
  win.on('closed', () => {
    win = null;
  });

  shellView.webContents.once('did-finish-load', () => {
    sendToShell('init', { sidebarOpen, aiConnected: !!config.aiEndpoint, erpUrl: config.erpUrl });
    const erp = tabs.createErpTab();
    tabs.activate(erp.id);
    layout();
    startErpWatcher(erp);
  });
  layout();
}

// ERP 로그인 상태(누가 어느 회사로 들어와 있는지)를 지켜보고 상단에 띄운다.
function startErpWatcher(erpTab) {
  erpWatcher = new ErpWatcher({
    config,
    getErpWebContents: () => tabs.erp()?.view.webContents || null,
    onChange: (info) => {
      sendToShell('erp-session', { state: info.state, label: info.label });
      if (info.note) sendToShell('toast', info.note);
    },
  });
  const wc = erpTab.view.webContents;
  // 로그인·로그아웃·회사 바꾸기는 ERP 화면 안에서 일어나므로 페이지 변화 때마다 다시 읽는다.
  const soon = () => setTimeout(() => erpWatcher.check(), 800);
  wc.on('did-stop-loading', soon);
  wc.on('did-navigate-in-page', soon);
  wc.on('input-event', (_e, input) => {
    if (input.type === 'mouseUp' || (input.type === 'keyUp' && input.key === 'Enter')) soon();
  });
  erpWatcher.start();
}

function layout() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  shellView.setBounds({ x: 0, y: 0, width, height });
  const side = sidebarOpen ? SIDEBAR_WIDTH : 0;
  tabs.setContentBounds({ x: 0, y: TOP_HEIGHT, width: Math.max(100, width - side), height: Math.max(100, height - TOP_HEIGHT) });
}

function toggleSidebar() {
  sidebarOpen = !sidebarOpen;
  sendToShell('sidebar', sidebarOpen);
  layout();
}

function sendToShell(channel, payload) {
  if (shellView && !shellView.webContents.isDestroyed()) shellView.webContents.send(channel, payload);
}

// ---------- 크롬으로 열기 ----------
// 은행·홈택스처럼 보안 프로그램이 필요한 사이트는 설치된 크롬으로 넘긴다. 크롬이 없으면 기본 브라우저로 연다.
function openInChrome(url) {
  if (!isWebUrl(url)) return;
  if (process.platform === 'win32') {
    const candidates = [
      process.env['PROGRAMFILES'] && path.join(process.env['PROGRAMFILES'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env['LOCALAPPDATA'] && path.join(process.env['LOCALAPPDATA'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].filter(Boolean);
    const chrome = candidates.find((p) => fs.existsSync(p));
    if (chrome) {
      spawn(chrome, [url], { detached: true, stdio: 'ignore' }).unref();
      return;
    }
  }
  shell.openExternal(url);
}

// ---------- 셸 화면과 주고받는 통로 ----------
function senderIsShell(event) {
  return shellView && event.sender === shellView.webContents;
}

function setupIpc() {
  const on = (channel, handler) =>
    ipcMain.on(channel, (event, ...args) => {
      if (senderIsShell(event)) handler(...args);
    });
  const handle = (channel, handler) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!senderIsShell(event)) throw new Error('not allowed');
      return handler(...args);
    });

  on('tab:new', () => tabs.createWebTab('about:blank'));
  on('tab:activate', (id) => tabs.activate(Number(id)));
  on('tab:close', (id) => tabs.close(Number(id)));
  on('nav:go', (input) => {
    const url = normalizeInput(input, config.searchUrl);
    if (url) tabs.navigateActive(url);
  });
  on('nav:back', () => tabs.active()?.view.webContents.navigationHistory.goBack());
  on('nav:forward', () => tabs.active()?.view.webContents.navigationHistory.goForward());
  on('nav:reload', () => tabs.active()?.view.webContents.reload());
  on('nav:stop', () => tabs.active()?.view.webContents.stop());
  on('nav:chrome', () => {
    const t = tabs.active();
    if (t) openInChrome(t.view.webContents.getURL());
  });
  on('sidebar:toggle', toggleSidebar);
  on('erp:logout', async () => {
    // ERP 파티션의 쿠키·저장소만 지운다. 일반 탭은 그대로.
    await session.fromPartition(ERP_PARTITION).clearStorageData();
    if (erpWatcher) erpWatcher.reset();
    const erp = tabs.erp();
    if (erp) {
      erp.view.webContents.loadURL(config.erpUrl).catch(() => {});
      tabs.activate(erp.id);
    }
    sendToShell('toast', 'ERP 로그인 정보를 지웠습니다.');
  });

  // AI: 사용자가 사이드패널에서 누를 때만 탭 글을 읽는다.
  handle('ai:ask', async (req) => {
    const mode = ['chat', 'summarize', 'explain_erp'].includes(req?.mode) ? req.mode : 'chat';
    let target = null;
    if (mode === 'explain_erp') target = tabs.erp();
    else if (mode === 'summarize' || req?.includePage) target = tabs.active();

    let page = null;
    if (target && isWebUrl(target.view.webContents.getURL())) {
      page = await readPageText(target.view.webContents, config.maxPageChars);
    }
    if ((mode === 'summarize' || mode === 'explain_erp') && (!page || !page.text)) {
      return { ok: false, message: '읽을 글이 있는 페이지가 아닙니다.' };
    }
    const erp = tabs.erp();
    return askAI(
      config,
      { mode, question: String(req?.question || '').slice(0, 4000), page, tabKind: target ? target.kind : null },
      erp ? erp.view.webContents : null,
      erpWatcher ? erpWatcher.companyId() : null,
    );
  });
}

// ---------- 단축키 ----------
function setupMenu() {
  const template = [
    {
      label: '파일',
      submenu: [
        { label: '새 탭', accelerator: 'CmdOrCtrl+T', click: () => tabs.createWebTab('about:blank') },
        { label: '탭 닫기', accelerator: 'CmdOrCtrl+W', click: () => tabs.active() && tabs.close(tabs.activeId) },
        { label: '주소창으로', accelerator: 'CmdOrCtrl+L', click: () => sendToShell('focus-address') },
        { label: 'ERP 탭으로', accelerator: 'CmdOrCtrl+1', click: () => tabs.erp() && tabs.activate(tabs.erpId) },
        { type: 'separator' },
        { role: 'quit', label: '끝내기' },
      ],
    },
    {
      label: '보기',
      submenu: [
        { label: '새로고침', accelerator: 'F5', click: () => tabs.active()?.view.webContents.reload() },
        { label: '뒤로', accelerator: 'Alt+Left', click: () => tabs.active()?.view.webContents.navigationHistory.goBack() },
        { label: '앞으로', accelerator: 'Alt+Right', click: () => tabs.active()?.view.webContents.navigationHistory.goForward() },
        { label: 'AI 옆 창', accelerator: 'CmdOrCtrl+Shift+A', click: toggleSidebar },
        { type: 'separator' },
        { label: '개발자 도구(탭)', accelerator: 'F12', click: () => tabs.active()?.view.webContents.toggleDevTools() },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- 시작 ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  // 웹 페이지가 앱 안에 다른 웹뷰를 끼워 넣지 못하게 한다.
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  app.whenReady().then(() => {
    config = loadConfig();
    setupSessions();
    setupIpc();
    setupMenu();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
