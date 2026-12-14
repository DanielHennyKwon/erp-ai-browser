'use strict';
// 메인 프로세스: 창, 탭, 파티션, 다운로드, AI 연결부를 관리한다. 웹 페이지는 여기에 손대지 못한다.

const path = require('node:path');
const fs = require('node:fs');
const { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, session, shell, Menu, dialog, clipboard, safeStorage, powerMonitor, screen, Notification } = require('electron');
const { TabManager, ERP_PARTITION, WEB_PARTITION } = require('./tabs');
const { normalizeInput, isWebUrl, isErpUrl, isErpAppUrl, uniqueName } = require('./policy');
const { readPageText, askAI, askQuota } = require('./ai');
const { ErpWatcher } = require('./erp-session');
const { readTables, defaultFileName } = require('./tables');
const { buildXlsx, parseMarkdownTables } = require('./xlsx');
const { AgentRun } = require('./agent-run');
const { VaultService } = require('./vault');
const { makeSafeStorageCipher, ProfileStore, profileKey } = require('./vault/store');
const { RoutineBook } = require('./routines');
const { TaskBook } = require('./tasks');
const { VaultUi } = require('./vault-ui');
const TG = require('./tax-guide');
const RT = require('./tax-rates');
const EG = require('./erp-guide');
const AT = require('./asset-tax');
const G = require('./guard');
const { GuardService } = require('./guard-service');
const ST = require('./start-tabs');
const { chromeLikeUA } = require('./user-agent');
const { windowsHello } = require('./vault/reauth');
const { ChatGptLink } = require('./chatgpt');
const { buildPrompt } = require('./ai-prompt');
const DW = require('./detached');
const { ErpPopups } = require('./erp-popups');

const ERP_MAIN = '#root .main'; // ERP 화면에서 왼쪽 메뉴를 뺀 본문

const TOP_HEIGHT = 114; // 탭 줄 36 + 도구 줄 48 + 북마크 줄 30 (renderer/shell.css --top-h와 맞출 것)
const SIDEBAR_WIDTH = 400;

let win = null;
let shellView = null;
let tabs = null;
let sidebarOpen = true;
let config = null;
let erpWatcher = null;
let agent = null; // 지금 돌고 있는 맡기기(한 번에 하나)
let vault = null; // 북마크·비밀번호 보관함(ERP 사용자별, 이 PC에만 암호화)
let vaultUi = null;
let guard = null; // 로그인 상태 보호(자리 비움·다시 로그인)
let erpPopups = null; // ERP 보조 창 떼어 낸 창들(0.9.1)
let popupUser = null; // 떼어 낸 창을 연 ERP 사용자
let closingChecked = false; // 여러 사람이 쓰는 PC: 창 닫기 확인을 마쳤는지(0.9.1)
let sharedAsked = false; // 이번 실행에서 '여러 사람이 쓰나요?'를 물었는지
let chatgpt = null; // 내 ChatGPT 구독 연결(0.7.0, ERP 사용자별, 이 PC에만)
let routineCipher = null; // 업무 지시함(0.8.0): ERP 사용자별, 이 PC에만 암호화
let routineBook = null;
let routineUid = null;
let routineRunning = null;
let taskBook = null; // AI 도우미 작업(0.9.0): ERP 사용자별, 이 PC에만 암호화
let taskUid = null; // 지금 도는 세트 {id, name, reason, step, total}
const CHATGPT_PARTITION = 'persist:chatgpt-login';

// 화면 배치 기억(이 PC): 시작할 때 구글 탭을 열지
function uiFile() {
  return path.join(app.getPath('userData'), 'ui.json');
}
function readUi() {
  try {
    return JSON.parse(fs.readFileSync(uiFile(), 'utf8')) || {};
  } catch {
    return {};
  }
}
function writeUi(patch) {
  try {
    fs.writeFileSync(uiFile(), JSON.stringify({ ...readUi(), ...patch }));
  } catch {
    /* 무시 */
  }
}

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
  // 크롬과 같은 사용자 에이전트(0.9.1): 구글 로그인이 "안전하지 않은 브라우저"로 막히지 않게
  const ua = chromeLikeUA(app.userAgentFallback);
  app.userAgentFallback = ua;
  for (const name of [ERP_PARTITION, WEB_PARTITION, CHATGPT_PARTITION]) {
    const ses = session.fromPartition(name);
    ses.setUserAgent(ua);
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

  tabs = new TabManager({
    window: win,
    config,
    onChange: (state) => {
      sendToShell('tabs', state);
      if (vaultUi) vaultUi.onTabs();
    },
    webPreload: path.join(__dirname, '..', 'preload', 'tab-preload.js'),
    onClosed: (id) => vaultUi && vaultUi.onTabClosed(id),
  });
  tabs.onLayout = (info) => sendToShell('split', info);
  erpPopups = new ErpPopups({
    config,
    partition: ERP_PARTITION,
    screen,
    BrowserWindow,
    mainWindow: () => win,
    isLocked: () => !!(tabs && tabs.lockMode !== 'none'),
    openInMain: (url) => { if (tabs) { tabs.open(url, { fromKind: 'erp' }); if (win) win.focus(); } },
    openWeb: (url) => { if (tabs) { tabs.createWebTab(url); if (win) win.focus(); } },
  });
  tabs.erpPopups = erpPopups;
  { const r = Number(readUi().splitRatio); if (Number.isFinite(r)) tabs.splitRatio = Math.min(0.8, Math.max(0.2, r)); }
  vaultUi = new VaultUi({
    getWindow: () => win,
    tabs,
    vault,
    sendToShell,
    relayout: layout,
    webSession: () => session.fromPartition(WEB_PARTITION),
    sharedPc: () => !!(guard && guard.sharedPc), // 여러 사람이 쓰는 PC면 구글도 자동 로그아웃(0.9.1)
    openUrl: (url, { newTab } = {}) => {
      if (newTab) tabs.open(url, { fromKind: 'erp' });
      else tabs.open(url, { fromKind: tabs.active() ? tabs.active().kind : 'erp' });
    },
  });
  vaultUi.setupShellIpc(handleShell);
  vaultUi.setupTabIpc();
  vaultUi.setupManagerIpc();

  win.on('resize', layout);
  win.on('focus', () => erpWatcher && erpWatcher.check());
  // 여러 사람이 쓰는 PC(0.9.1): 창을 닫을 때 구글 등 모든 로그인을 지울지 확인한다.
  win.on('close', (e) => {
    if (closingChecked || !guard || guard.sharedPc !== true) return;
    e.preventDefault();
    confirmCloseShared().catch(() => {
      closingChecked = true;
      if (win) win.close();
    });
  });
  win.on('closed', () => {
    win = null;
    DW.closeAllDetached();
    if (erpPopups) erpPopups.closeAll();
  });

  shellView.webContents.once('did-finish-load', async () => {
    sendToShell('init', { sidebarOpen, aiConnected: !!config.aiEndpoint, erpUrl: config.erpUrl });
    sendChatGpt();
    // 앞 사람이 남긴 ERP 로그인을 지우고 시작(보호 설정 '브라우저를 켤 때 ERP 로그인 지우기', 기본 켬)
    const fresh = startFreshOn();
    if (fresh) {
      try {
        await session.fromPartition(ERP_PARTITION).clearStorageData();
      } catch {
        /* 지우지 못하면 그대로 시작 */
      }
    }
    const erp = tabs.createErpTab();
    tabs.activate(erp.id);
    startErpWatcher(erp);
    startGuard();
    if (startTabsOn()) openStartTabs({ activate: false }); // ERP 화면은 그대로 두고 옆에 탭으로
    if (fresh) sendToShell('toast', '앞 사람이 남긴 ERP 로그인을 지웠어요. ERP에 로그인해 주세요.');
    if (readUi().split) { toggleSplit(true, true); if (readUi().erpShrunk) tabs.setErpShrunk(true); } // 지난번에 2분할로 쓰던 PC면 그대로
    layout();
  });
  layout();
}

// 회사별 ERP AI 남은 사용량(0.6.6): 서버에 묻고 상단에 띄운다. 로그인 전·확인 전이면 숨긴다.
let quotaKey = '';
async function refreshQuota(force) {
  const uid = erpWatcher ? erpWatcher.confirmedUserId() : null;
  const cid = erpWatcher ? erpWatcher.companyId() : null;
  if (!uid || usingChatGpt()) { quotaKey = ''; sendToShell('ai-quota', null); return; }
  const key = `${uid}:${cid || ''}`;
  if (!force && key === quotaKey) return;
  quotaKey = key;
  const erp = tabs && tabs.erp();
  const q = await askQuota(config, erp ? erp.view.webContents : null, cid);
  sendToShell('ai-quota', q);
}

// ERP 로그인 상태(누가 어느 회사로 들어와 있는지)를 지켜보고 상단에 띄운다.
function startErpWatcher(erpTab) {
  erpWatcher = new ErpWatcher({
    config,
    getErpWebContents: () => tabs.erp()?.view.webContents || null,
    onChange: (info) => {
      sendToShell('erp-session', { state: info.state, label: info.label, confirmed: !!(erpWatcher && erpWatcher.confirmedUserId()) });
      if (info.note) sendToShell('toast', info.note);
      if (chatgpt) { const before = chatgpt.uid; chatgpt.setUser(erpWatcher ? erpWatcher.confirmedUserId() : null); if (before !== chatgpt.uid) sendChatGpt(); }
      { const before = routineUid; routines(); if (before !== routineUid) sendRoutines(); }
      { const before = taskUid; tasksBook(); if (before !== taskUid) sendToShell('tasks-user', { ok: !!taskBook }); }
      refreshQuota(); // 회사별 ERP AI 남은 사용량(0.6.6). 로그인·회사가 바뀌면 다시 묻는다.
      // ERP 안에서 로그아웃했거나 다른 사람으로 바뀌면 떼어 낸 ERP 보조 창을 닫는다(0.9.1)
      if (erpPopups) {
        const uid = erpWatcher ? erpWatcher.confirmedUserId() : null;
        if (info.state === 'out' || (uid && popupUser && uid !== popupUser)) erpPopups.closeAll();
        if (uid) popupUser = uid;
        else if (info.state === 'out') popupUser = null;
      }
      // 서버가 로그인을 확인해 준 사람의 보관함만 연다. 로그아웃·다른 사람이면 닫는다.
      if (erpWatcher && vault) vault.setUser(erpWatcher.session, erpWatcher.identity);
      // 다시 로그인 보호: 서버가 확인한 로그인일 때만
      if (guard && erpWatcher && erpWatcher.identity && erpWatcher.identity.ok && erpWatcher.confirmedUserId()) {
        guard.onLogin(erpWatcher.confirmedUserId()).then(() => askSharedPcOnce()).catch(() => {});
      } else if (guard) sendToShell('guard', guard.state());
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
  const top = TOP_HEIGHT + (vaultUi ? vaultUi.barHeight() : 0); // 알림 줄(비밀번호 저장·채우기)이 뜨면 그만큼 내림
  tabs.setContentBounds({ x: 0, y: top, width: Math.max(100, width - side), height: Math.max(100, height - top) });
}

// 보호 설정 파일(guard.json)에서 '브라우저를 켤 때 ERP 로그인 지우기'를 읽는다(보호 서비스가 뜨기 전이라 직접 읽음).
function startFreshOn() {
  try {
    return G.normalizeSettings(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'guard.json'), 'utf8'))).startFresh;
  } catch {
    return G.normalizeSettings({}).startFresh;
  }
}

// 서버가 확인한 ERP 로그인인지(양도·상속·증여 메뉴처럼 로그인한 사람에게만 보여 줄 것에 씀)
function erpConfirmed() {
  return !!(erpWatcher && erpWatcher.confirmedUserId());
}

// ---------- 구글 탭 ----------
// 0.6.2의 오른쪽 창 설정(portalOpen)이 있으면 그대로 따른다.
function startTabsOn() {
  const ui = readUi();
  if (typeof ui.startTabs === 'boolean') return ui.startTabs;
  return ui.portalOpen !== false;
}

// 없는 것만 새 탭으로 연다. focus: 열거나 찾은 첫 탭으로 간다.
function openStartTabs({ activate = false, only = null } = {}) {
  if (!tabs || tabs.lockMode !== 'none') return;
  let first = null;
  for (const p of ST.startTabsFrom(config)) {
    if (only && p.url !== only) continue;
    let t = ST.findTabFor(Array.from(tabs.tabs.values()), p.url);
    if (!t) t = tabs.createWebTab(p.url, { activate: false });
    if (!first) first = t;
  }
  if (activate && first) tabs.activate(first.id);
}

function startTabsMenu(pos) {
  if (!win) return;
  const list = ST.startTabsFrom(config);
  const items = [
    { label: `${list.map((p) => p.name).join('·')} 탭 열기`, click: () => openStartTabs({ activate: true }) },
    ...list.map((p) => ({ label: `${p.name}로 가기`, click: () => openStartTabs({ activate: true, only: p.url }) })),
    { type: 'separator' },
    {
      label: '시작할 때 이 탭들도 열기',
      type: 'checkbox',
      checked: startTabsOn(),
      click: (item) => {
        writeUi({ startTabs: !!item.checked });
        sendToShell('toast', item.checked ? '다음부터 시작할 때 구글 탭도 열어요' : '다음부터 시작할 때는 ERP 탭만 열어요');
      },
    },
  ];
  Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(Number(pos?.x) || 0), y: Math.round(Number(pos?.y) || 0) });
}

// ---------- 화면 2분할(0.7.0): 왼쪽 ERP, 오른쪽 일반 탭 ----------
function toggleSplit(force, quiet = false) {
  if (!tabs || tabs.lockMode !== 'none') return;
  const on = typeof force === 'boolean' ? force : !tabs.split;
  const ok = tabs.setSplit(on);
  if (on && !ok) {
    // 오른쪽에 둘 일반 탭이 없으면 구글(시작 탭 첫째) 또는 빈 탭을 연다
    const first = ST.startTabsFrom(config)[0];
    tabs.createWebTab(first ? first.url : 'about:blank');
  }
  writeUi({ split: tabs.split });
  if (on && !quiet) sendToShell('toast', '화면을 둘로 나눴어요. 왼쪽은 ERP, 오른쪽은 일반 탭이에요. 가운데 줄을 끌어 너비를 바꿀 수 있어요.');
}

// ---------- 탭 떼어 내기(0.7.0) ----------
function detachTab(id, point) {
  const t = tabs && tabs.tabs.get(Number(id));
  if (!t || t.kind !== 'web' || tabs.lockMode !== 'none') return;
  if (tabs.agentTabId === t.id) { sendToShell('toast', 'AI가 일하는 탭은 떼어 낼 수 없어요. 맡기기를 멈춘 뒤 해 주세요.'); return; }
  const tab = tabs.detach(t.id);
  if (!tab) return;
  if (vaultUi) vaultUi.onTabClosed(tab.id);
  new DW.DetachedWindow(tab, point, {
    config,
    openInMain: (url) => {
      if (!tabs) return;
      tabs.open(url, { fromKind: 'erp' });
      if (win) win.focus();
    },
    returnToMain: (back) => tabs && tabs.adopt(back),
  });
}

// 탭을 끌어 놓은 곳이 창 밖이면 떼어 낸다
function tabDragEnd(id) {
  if (!win) return;
  const p = screen.getCursorScreenPoint();
  const b = win.getBounds();
  const inside = p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
  if (!inside) detachTab(id, p);
}

function tabMenu(id, pos) {
  const t = tabs && tabs.tabs.get(Number(id));
  if (!t || !win) return;
  const items = [];
  if (t.kind === 'web') {
    items.push({ label: '새 창으로 떼어 내기 (다른 모니터에 두기)', click: () => detachTab(t.id, null) });
    items.push({ label: tabs.split ? '오른쪽 화면에 보기' : '2분할로 ERP 옆에 보기', click: () => { tabs.activate(t.id); if (!tabs.split) toggleSplit(true); } });
    items.push({ type: 'separator' });
    items.push({ label: '탭 닫기', click: () => tabs.close(t.id) });
  } else {
    items.push({ label: tabs.split ? '2분할 끄기' : '화면 2분할 (ERP + 웹)', click: () => toggleSplit() });
    items.push({ label: '지금 ERP 화면을 새 창으로 (다른 모니터에 크게)', enabled: tabs.lockMode === 'none', click: () => { const u = t.view.webContents.getURL(); if (erpPopups) erpPopups.openUrl(u); } });
  }
  Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(Number(pos?.x) || 0), y: Math.round(Number(pos?.y) || 0) });
}

// ---------- 내 ChatGPT 구독(0.7.0) ----------
// 0.7.1: 본사 방침(AI는 Claude API만)에 따라 기본은 숨김. 설정 allowChatGpt: true일 때만 쓸 수 있다.
const chatGptAllowed = () => config.allowChatGpt === true;
function usingChatGpt() {
  if (!chatGptAllowed()) return false;
  const st = chatgpt ? chatgpt.state() : null;
  return !!(st && st.connected && st.use && erpConfirmed());
}
function sendChatGpt() {
  if (!chatgpt) return;
  sendToShell('chatgpt', { ...chatgpt.state(), erp: erpConfirmed(), allowed: chatGptAllowed() });
}
function openChatGptWindow(url) {
  const w = new BrowserWindow({
    width: 520,
    height: 720,
    parent: win || undefined,
    title: 'ChatGPT 연결 - OpenAI',
    autoHideMenuBar: true,
    webPreferences: { partition: CHATGPT_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { parent: w, autoHideMenuBar: true, webPreferences: { partition: CHATGPT_PARTITION, sandbox: true, contextIsolation: true } } }));
  w.loadURL(url).catch(() => {});
  return { close: () => !w.isDestroyed() && w.close(), onClosed: (fn) => w.on('closed', fn) };
}

// AI 묻기: 내 ChatGPT 구독을 쓰면 이 PC에서 OpenAI로 바로, 아니면 ERP 서버 함수로
async function askVia(request) {
  const erp = tabs.erp();
  if (usingChatGpt()) {
    // 법률검토(2026-12-15): ChatGPT 개인 구독(소비자 약관)으로는 회사 ERP 자료를 보내지 않는다. ERP 화면이 든 요청은 막는다
    if (request && (request.tabKind === 'erp' || request.erpPage)) {
      return { ok: false, message: 'ERP 화면은 내 ChatGPT 구독으로 보내지 않아요. AI 고르기에서 ERP의 Claude로 바꿔 주세요.', via: 'chatgpt' };
    }
    const pr = buildPrompt({ ...request, question: EG.maskRrn(request.question || ''), page: request.page ? { ...request.page, text: EG.maskRrn(request.page.text || '') } : request.page });
    if (!pr.ok) return { ok: false, message: pr.message };
    const out = await chatgpt.ask({ instructions: pr.instructions, input: pr.input });
    if (out && out.code === 'chatgpt_login') sendChatGpt();
    return { ...out, via: 'chatgpt' };
  }
  const out = await askAI(config, request, erp ? erp.view.webContents : null, erpWatcher ? erpWatcher.companyId() : null);
  if (out && out.quota) sendToShell('ai-quota', out.quota); // 답할 때마다 남은 사용량 고침
  return out;
}

function toggleSidebar() {
  sidebarOpen = !sidebarOpen;
  sendToShell('sidebar', sidebarOpen);
  layout();
}

function sendToShell(channel, payload) {
  if (shellView && !shellView.webContents.isDestroyed()) shellView.webContents.send(channel, payload);
}

// ---------- 로그인 지우기 ----------
// ERP 로그인만 지운다(ERP 파티션). 일반 탭은 그대로.
async function clearErpLogin() {
  if (erpPopups) erpPopups.closeAll(); // 떼어 낸 ERP 보조 창도 닫는다(0.9.1)
  await session.fromPartition(ERP_PARTITION).clearStorageData();
  if (erpWatcher) erpWatcher.reset();
  if (vault) vault.setUser(null, null); // 보관함도 닫고 잠금을 처음으로
  const erp = tabs.erp();
  if (erp) {
    erp.view.webContents.loadURL(config.erpUrl).catch(() => {});
    tabs.activate(erp.id);
  }
}

// 일반 탭을 모두 닫고 일반 탭 로그인(쿠키·저장소)을 지운다. 구글 탭은 켜 두었으면 첫 화면으로 다시 연다.
async function clearWebLogins() {
  DW.closeAllDetached();
  tabs.closeAllWeb();
  await session.fromPartition(WEB_PARTITION).clearStorageData();
  await session.fromPartition(CHATGPT_PARTITION).clearStorageData().catch(() => {}); // OpenAI 로그인 창의 로그인(토큰은 ERP 사용자별 파일이라 그대로)
  if (startTabsOn() && tabs.lockMode === 'none') openStartTabs({ activate: false });
}

// ---------- 여러 사람이 쓰는 PC(0.9.1) ----------
// 저장소만 지운다(창을 닫는 중이라 탭을 다시 열지 않음).
async function clearAllPartitions() {
  for (const p of [ERP_PARTITION, WEB_PARTITION, CHATGPT_PARTITION]) {
    await session.fromPartition(p).clearStorageData().catch(() => {});
  }
}

const SHARED_RISK_TEXT = () => G.SHARED_RISK.map((t) => `· ${t}`).join('\n');

async function confirmCloseShared() {
  // 잠겨 있으면(자리를 뜬 사이 다른 사람이 닫는 경우) 묻지 않고 모두 지운다.
  let clear = true;
  if (!guard.locked) {
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'ERP AI Browser',
      message: '이 PC는 여러 사람이 써요. 닫기 전에 모든 로그인을 지울까요?',
      detail: `ERP와 구글·네이버 등 일반 탭 로그인을 모두 지우고 닫아요.\n지우지 않으면:\n${SHARED_RISK_TEXT()}`,
      buttons: ['모두 로그아웃하고 닫기', '로그인 남기고 닫기', '취소'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (r.response === 2) return;
    clear = r.response === 0;
  }
  if (clear) {
    if (agent) agent.stop();
    if (erpPopups) erpPopups.closeAll();
    await clearAllPartitions();
  }
  closingChecked = true;
  if (win) win.close();
}

// ERP 로그인이 처음 확인될 때 한 번 묻는다(아직 안 골랐을 때만, 실행마다 한 번).
async function askSharedPcOnce() {
  if (sharedAsked || !guard || guard.sharedPc !== null || !win || guard.locked) return;
  sharedAsked = true;
  const r = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'ERP AI Browser',
    message: '이 PC를 여러 사람이 쓰나요?',
    detail:
      `여러 사람이 같은 PC를 쓰면 이런 위험이 있어요.\n${SHARED_RISK_TEXT()}\n\n` +
      `'여러 사람이 써요'를 고르면 자리를 뜰 때(${G.SHARED_GRACE_SEC}초 안에 본인 확인이 없을 때·Windows 잠금·절전), 창을 닫을 때, ERP 로그아웃할 때 구글 등 모든 로그인을 지울지 확인하고 지워요.\n` +
      `'나 혼자 써요'를 고르면 구글 로그인은 크롬처럼 남겨 둬요. 나중에 [보호] 설정에서 바꿀 수 있어요.`,
    buttons: ['여러 사람이 써요', '나 혼자 써요', '나중에 정할게요'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (r.response === 2) return;
  const res = guard.setSharedPc(r.response === 0);
  if (res && res.message) sendToShell('toast', res.message);
}

// ---------- 로그인 상태 보호 ----------
function startGuard() {
  guard = new GuardService({
    file: path.join(app.getPath('userData'), 'guard.json'),
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    currentRole: () => (erpWatcher && erpWatcher.session && erpWatcher.session.loggedIn ? G.roleOf(erpWatcher.identity) : null),
    currentUserId: () => (erpWatcher ? erpWatcher.confirmedUserId() : null),
    setLockMode: (mode) => {
      tabs.setLockMode(mode);
      DW.setDetachedHidden(mode !== 'none'); // 떼어 낸 창도 잠금 중에는 숨김
      if (erpPopups) erpPopups.setHidden(mode !== 'none'); // ERP 보조 창도(0.9.1)
      if (vaultUi && mode !== 'none') vaultUi.onTabs(); // 알림 줄 정리
      layout();
    },
    clearErp: clearErpLogin,
    clearWeb: clearWebLogins,
    stopAgent: () => agent && agent.stop(),
    hello: (opts) => windowsHello(opts),
    hasPin: () => !!(vault && vault.user && vault.user.lockFile && vault.user.lockFile.pin),
    pinCheck: (pin) => (vault && vault.user && vault.user.lockFile && vault.user.lockFile.pin ? vault.pcPin(pin) : { ok: false, message: '보관함 비밀번호가 정해져 있지 않아요.' }),
    emit: (st) => sendToShell('guard', st),
    toast: (t) => sendToShell('toast', t),
  });
  guard.start();
  powerMonitor.on('lock-screen', () => guard.onSystemLock().catch(() => {}));
  powerMonitor.on('suspend', () => guard.onSystemLock().catch(() => {}));
  sendToShell('guard', guard.state());
}

// ---------- 셸 화면과 주고받는 통로 ----------
function senderIsShell(event) {
  return shellView && event.sender === shellView.webContents;
}

// 화면이 잠겨 있으면 셸에서 오는 요청은 잠금 풀기(guard:*)만 받는다. 잠금 중에 탭 글을 읽거나 AI로 보내지 않게.
function blockedWhileLocked(channel) {
  return !!(guard && guard.locked && !channel.startsWith('guard:'));
}

function handleShell(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!senderIsShell(event)) throw new Error('not allowed');
    if (blockedWhileLocked(channel)) return { ok: false, locked: true, message: '화면이 잠겨 있어요. 잠금을 먼저 풀어 주세요.' };
    return handler(...args);
  });
}

function setupIpc() {
  const on = (channel, handler) =>
    ipcMain.on(channel, (event, ...args) => {
      if (senderIsShell(event) && !blockedWhileLocked(channel)) handler(...args);
    });
  const handle = handleShell;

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
  on('sidebar:toggle', toggleSidebar);
  on('erp:logout', async () => {
    // ERP 파티션의 쿠키·저장소만 지운다. 일반 탭은 그대로.
    // 여러 사람이 쓰는 PC(0.9.1)면 구글 등 일반 탭 로그인도 함께 지울지 묻는다.
    if (guard && guard.sharedPc === true && win) {
      const r = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'ERP AI Browser',
        message: '이 PC는 여러 사람이 써요. 구글 등 일반 탭 로그인도 함께 지울까요?',
        detail: `지우지 않으면 다음 사람이 앞 사람의 구글 메일·드라이브 등을 볼 수 있어요.`,
        buttons: ['모두 로그아웃', 'ERP만 로그아웃'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (r.response === 0) {
        await guard.logoutEverything('ERP 로그아웃하면서');
        return;
      }
    }
    await clearErpLogin();
    sendToShell('toast', 'ERP 로그인 정보를 지웠습니다.');
  });

  // 구글 탭(0.6.3)
  on('start-tabs:open', () => openStartTabs({ activate: true }));
  on('start-tabs:menu', (pos) => startTabsMenu(pos));

  // 화면 2분할·탭 떼어 내기(0.7.0)
  on('split:toggle', () => toggleSplit());
  on('split:shrink', (v) => {
    if (!tabs || !tabs.split || tabs.lockMode !== 'none') return;
    tabs.setErpShrunk(typeof v === 'boolean' ? v : !tabs.erpShrunk);
    writeUi({ erpShrunk: tabs.erpShrunk });
  });
  on('split:ratio', (r) => {
    tabs.setSplitRatio(r);
    writeUi({ splitRatio: tabs.splitRatio });
  });
  on('tab:dragend', (id) => tabDragEnd(id));
  on('tab:menu', (req) => tabMenu(req && req.id, req));

  // 내 ChatGPT 구독(0.7.0)
  handle('chatgpt:state', () => ({ ...chatgpt.state(), erp: erpConfirmed(), allowed: chatGptAllowed() }));
  handle('chatgpt:connect', async () => {
    if (!chatGptAllowed()) return { ok: false, message: '이 브라우저의 AI는 Claude만 씁니다.' };
    if (!erpConfirmed()) return { ok: false, message: 'ERP에 로그인한 뒤 연결할 수 있어요.' };
    sendChatGpt();
    const p = chatgpt.connect();
    setTimeout(sendChatGpt, 300);
    const res = await p;
    if (res.ok) chatgpt.setUse(true);
    sendChatGpt();
    refreshQuota(true);
    return res;
  });
  handle('chatgpt:cancel', () => { chatgpt.cancel(); sendChatGpt(); return { ok: true }; });
  handle('chatgpt:disconnect', () => { const r = chatgpt.disconnect(); sendChatGpt(); refreshQuota(true); return r; });
  handle('chatgpt:models', () => chatgpt.models());
  handle('chatgpt:model', (m) => { chatgpt.setModel(String(m || '')); sendChatGpt(); return { ok: true }; });
  handle('chatgpt:use', (v) => { chatgpt.setUse(!!v); sendChatGpt(); refreshQuota(true); return { ok: true }; });
  handle('chatgpt:welcomed', () => { chatgpt.setWelcomed(); return { ok: true }; });
  on('chatgpt:usage', () => shell.openExternal('https://chatgpt.com/settings/usage'));

  // 로그인 상태 보호(자리 비움·다시 로그인)
  handle('guard:get', () => guard.view());
  handle('guard:save', (req) => guard.save(String(req?.role || ''), req?.policy || {}));
  handle('guard:reset', (role) => guard.reset(String(role || '')));
  handle('guard:start-fresh', (v) => guard.setStartFresh(!!v));
  handle('guard:shared', (v) => guard.setSharedPc(!!v));
  handle('guard:logout-all', () => guard.logoutEverything('자리를 뜬다고 해서'));
  handle('guard:lock', () => {
    guard.lock('직접 잠가서');
    return { ok: true };
  });
  handle('guard:unlock', (req) => guard.unlock(String(req?.method || 'hello'), String(req?.pin || '')));
  handle('guard:clear-web', async () => {
    await clearWebLogins();
    return { ok: true, message: '일반 탭을 닫고 일반 탭 로그인(구글 등)을 지웠어요.' };
  });

  // AI: 사용자가 사이드패널에서 누를 때만 탭 글을 읽는다.
  // 셸 쪽 요청 종류: chat, summarize, explain_erp, compare + (0.6.0) reconcile(연결 점검), tax_step(홈택스 화면 단계).
  // 서버 함수(ai-browser v2)는 앞의 네 가지만 받으므로 reconcile·tax_step은 질문을 만들어 chat으로 보낸다.
  handle('ai:ask', async (req) => {
    const want = ['chat', 'summarize', 'explain_erp', 'compare', 'reconcile', 'tax_step'].includes(req?.mode) ? req.mode : 'chat';
    const userQ = String(req?.question || '').slice(0, 4000);
    if (want === 'chat' && userQ.trim()) { const at = tabs.active(); rememberInstruction('ask', userQ, at ? at.view.webContents.getURL() : ''); }
    const fy = erpWatcher ? erpWatcher.fiscalYear() : null;
    const erp = tabs.erp();
    const read = (t, max) => readPageText(t.view.webContents, max, t.kind === 'erp' ? ERP_MAIN : '');
    let target = null;
    if (want === 'explain_erp' || want === 'reconcile') target = erp;
    else if (want === 'summarize' || want === 'compare' || want === 'tax_step' || req?.includePage) target = tabs.active();
    // 2분할에서 ERP 쪽을 보고 있어도 비교는 오른쪽 일반 탭과 한다
    if (want === 'compare' && tabs.split && target && target.kind === 'erp' && tabs.rightId) target = tabs.tabs.get(tabs.rightId) || target;

    let page = null;
    let erpPage = null;
    let mode = want;
    let question = userQ;
    if (want === 'compare') {
      // 앞에 띄운 일반 탭 글과 ERP 탭 화면 글을 함께 보낸다. 둘 다 사용자가 이미 AI에 보내던 종류의 글이다.
      if (!target || target.kind !== 'web' || !isWebUrl(target.view.webContents.getURL())) {
        return { ok: false, message: '비교할 웹 페이지를 일반 탭에 띄운 뒤 그 탭을 보면서 눌러 주세요. ERP 탭은 따로 읽습니다.' };
      }
      if (!erp || !isWebUrl(erp.view.webContents.getURL())) return { ok: false, message: 'ERP 탭이 열려 있지 않습니다.' };
      const half = Math.floor((config.maxPageChars || 20000) * 0.75);
      page = await read(target, half);
      erpPage = await read(erp, half);
      if (!page.text) return { ok: false, message: '지금 탭에서 읽을 글이 없습니다.' };
      if (!erpPage.text) return { ok: false, message: 'ERP 탭에서 읽을 글이 없습니다. 비교할 ERP 화면을 먼저 열어 주세요.' };
      if (fy) question = (question ? question + '\n' : '') + `(ERP에서 고른 회계연도: ${fy})`;
    } else if (target && isWebUrl(target.view.webContents.getURL())) {
      page = await read(target, config.maxPageChars);
    }
    if (['summarize', 'explain_erp', 'reconcile'].includes(want) && (!page || !page.text)) {
      return { ok: false, message: want === 'summarize' ? '읽을 글이 있는 페이지가 아닙니다.' : 'ERP 탭에서 읽을 글이 없습니다. 점검할 ERP 화면을 먼저 열어 주세요.' };
    }
    if (want === 'explain_erp') {
      // 화면 종류(목록·입력·서식·계산표·대사표)에 맞게 먼저 말할 것을 붙인다.
      question = EG.explainHint(page.text, fy) + (userQ ? `\n질문: ${userQ}` : '');
    } else if (want === 'reconcile') {
      mode = 'chat';
      question = EG.reconcileQuestion(page.text, userQ, fy);
    } else if (want === 'tax_step') {
      const site = target ? TG.taxSiteOf(target.view.webContents.getURL()) : null;
      if (!site || !page || !page.text) return { ok: false, message: '홈택스나 위택스 화면을 띄운 탭에서 눌러 주세요.' };
      mode = 'chat';
      const t = TG.get(req?.taxId) || TG.match(`${userQ} ${page.title}`) || null;
      question = TG.stepQuestion(t, userQ);
    } else if (mode === 'chat' && target && target.kind === 'erp' && fy) {
      question = `${userQ}\n(ERP에서 고른 회계연도: ${fy})`;
    }
    // 세율·공제를 물으면 현행 법령으로 대조한 표를 함께 보낸다(0.6.5). AI가 옛 세율로 답하지 않게.
    const rateTax = mode === 'chat' ? RT.taxFor(userQ) : null;
    if (rateTax) question = `${question}\n아래 표는 현행 법령 원문으로 대조한 값입니다. 세율·공제는 이 표를 따르고 근거 조문을 함께 쓰세요. "확인 필요" 표시는 그렇게 밝혀 주세요.\n${RT.compact(rateTax, 1800)}`;
    return askVia({ mode, question: question.slice(0, 4000), page, erpPage, tabKind: target ? target.kind : null });
  });

  // 신고 안내(홈택스·위택스): 세목 목록, 지금 탭이 홈택스·위택스인지, 목표 글에 맞는 세목
  handle('guide:list', () => {
    const t = tabs.active();
    const url = t ? t.view.webContents.getURL() : '';
    const hit = TG.match(t ? t.view.webContents.getTitle() : '');
    const inErp = erpConfirmed(); // 양도·상속·증여는 ERP 로그인 뒤에만(0.6.4)
    const taxes = TG.list().filter((x) => inErp || x.id !== 'asset');
    const suggest = hit ? (hit.group === 'asset' ? (inErp ? 'asset' : null) : hit.id) : inErp ? 'asset' : null;
    return { taxes, site: TG.taxSiteOf(url), suggest: suggest || (taxes[0] && taxes[0].id) };
  });
  handle('guide:get', (id) => {
    const t = TG.get(String(id || ''));
    if (t && t.group === 'asset' && !erpConfirmed()) return { ok: false, message: 'ERP에 로그인하면 양도·상속·증여 안내를 볼 수 있어요.' };
    return t ? { ok: true, id: t.id, name: t.name, site: t.site, markdown: TG.toMarkdown(t) } : { ok: false, message: '그 세목 안내가 없어요.' };
  });
  // 양도·상속·증여 통합 메뉴: 세목 → 신고 유형 → 경로·기한·단계·첨부·확인할 것 (이 PC 안 정리본, AI로 보내지 않음)
  // 양도·상속·증여 메뉴는 ERP 로그인이 확인된 뒤에만(0.6.4)
  const assetLocked = () => (erpConfirmed() ? null : { ok: false, locked: true, message: 'ERP에 로그인하면 양도·상속·증여 메뉴를 쓸 수 있어요.' });
  handle('asset:menu', () => assetLocked() || AT.menu());
  handle('asset:view', (req) => assetLocked() || AT.view(String(req?.tax || ''), String(req?.type || '')) || null);
  handle('asset:due', (req) => {
    if (assetLocked()) return assetLocked();
    const r = AT.dueDate(String(req?.tax || ''), String(req?.type || ''), String(req?.date || ''));
    if (!r.ok) return r;
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    return { ...r, daysLeft: AT.daysLeft(r.date, today) };
  });
  handle('asset:goal', (req) => (erpConfirmed() ? AT.agentGoal(String(req?.tax || ''), String(req?.type || '')) : ''));

  // 홈택스·위택스 첫 화면만 새 탭으로 연다(다른 주소는 받지 않음).
  on('guide:open', (site) => {
    const url = site === 'wetax' ? TG.WETAX_HOME : TG.HOMETAX_HOME;
    tabs.createWebTab(url);
  });

  // 표 → 엑셀: 지금 탭의 표를 읽어 이 PC에 .xlsx로 저장한다. AI나 서버로 보내지 않는다.
  handle('tables:excel', async () => {
    const t = tabs.active();
    if (!t || !isWebUrl(t.view.webContents.getURL())) return { ok: false, message: '표를 읽을 수 있는 페이지가 아닙니다.' };
    const got = await readTables(t.view.webContents, t.kind === 'erp' ? ERP_MAIN : '');
    if (got.error) return { ok: false, message: `표를 읽지 못했습니다: ${got.error}` };
    if (!got.tables.length) return { ok: false, message: '이 화면에서 표를 찾지 못했습니다.' };
    return saveXlsx(got.tables, got.title, t.kind, got.skipped);
  });

  // AI 답 속의 표 → 엑셀
  handle('answer:excel', async (markdown) => {
    const found = parseMarkdownTables(String(markdown || '').slice(0, 200000));
    if (!found.length) return { ok: false, message: '이 답에는 표가 없습니다.' };
    return saveXlsx(found, 'AI 답', 'web', 0);
  });

  // ---------- AI에게 맡기기 ----------
  handle('agent:start', (req) => {
    if (agent && ['running', 'waiting', 'asking'].includes(agent.status)) return { ok: false, message: '이미 맡긴 일이 있어요. 끝나거나 멈춘 뒤 새로 맡겨 주세요.' };
    const goal = String(req?.goal || '').trim();
    if (!goal) return { ok: false, message: '무엇을 할지 적어 주세요.' };
    if (!config.aiEndpoint) return { ok: false, message: 'AI 서버 함수가 아직 연결되지 않았습니다.' };
    const t = tabs.active();
    if (!t || !isWebUrl(t.view.webContents.getURL())) return { ok: false, message: '웹 페이지가 열린 탭에서 맡겨 주세요. 새 탭이면 먼저 주소를 열거나 검색해 주세요.' };
    agent = new AgentRun(agentDeps(), { goal, tabId: t.id, autoSafe: !!req?.autoSafe });
    agent.run().catch(() => {});
    rememberInstruction('agent', goal, t.view.webContents.getURL());
    return { ok: true };
  });
  handle('agent:decide', (req) => {
    if (!agent) return false;
    const d = ['run', 'skip', 'stop', 'answer'].includes(req?.decision) ? req.decision : 'skip';
    return agent.decide(d, req?.text);
  });
  handle('agent:stop', () => {
    if (agent) agent.stop();
    return true;
  });
  handle('agent:undo', async () => (agent ? agent.undo() : { ok: false, message: '되돌릴 단계가 없어요' }));
  handle('agent:auto', (v) => {
    if (agent) agent.setAutoSafe(!!v);
    return true;
  });
  on('agent:show-tab', () => {
    if (agent && tabs.tabs.has(agent.tabId)) tabs.activate(agent.tabId);
  });

  // AI 도우미 작업(0.9.0)
  handle('tasks:list', () => taskCall((b) => b.list()));
  handle('tasks:get', (id) => taskCall((b) => b.get(String(id || ''))));
  handle('tasks:new', (req) => taskCall((b) => b.create({ project: String(req?.project || '') })));
  handle('tasks:append', (req) => taskCall((b) => b.append(String(req?.id || ''), req?.msg && typeof req.msg === 'object' ? req.msg : {})));
  handle('tasks:rename', (req) => taskCall((b) => b.rename(String(req?.id || ''), String(req?.title || ''))));
  handle('tasks:remove', (id) => taskCall((b) => b.remove(String(id || ''))));
  handle('tasks:set-project', (req) => taskCall((b) => b.setProject(String(req?.id || ''), String(req?.project || ''))));
  handle('tasks:project-add', (name) => taskCall((b) => b.addProject(String(name || ''))));
  handle('tasks:project-rename', (req) => taskCall((b) => b.renameProject(String(req?.id || ''), String(req?.name || ''))));
  handle('tasks:project-del', (id) => taskCall((b) => b.removeProject(String(id || ''))));

  // 업무 지시함·루틴(0.8.0)
  handle('routines:get', () => routinesState());
  handle('routines:history-del', (id) => routineCall((b) => b.removeHistory(String(id || ''))));
  handle('routines:history-clear', () => routineCall((b) => b.clearHistory()));
  handle('routines:block-save', (req) => routineCall((b) => {
    const h = req && req.fromHistory ? b.historyItem(req.fromHistory) : null;
    b.saveBlock(h ? { name: h.text.slice(0, 30), text: h.text, mode: h.mode } : { id: req?.id, name: req?.name, text: req?.text, mode: req?.mode });
  }));
  handle('routines:block-del', (id) => routineCall((b) => b.removeBlock(String(id || ''))));
  handle('routines:set-save', (req) => routineCall((b) => b.saveSet({ id: req?.id, name: req?.name, blockIds: req?.blockIds, trigger: req?.trigger, startUrl: req?.startUrl, enabled: !!req?.enabled })));
  handle('routines:set-enable', (req) => routineCall((b) => b.setEnabled(String(req?.id || ''), !!req?.on)));
  handle('routines:set-del', (id) => routineCall((b) => b.removeSet(String(id || ''))));
  handle('routines:run', (id) => runRoutineSet(String(id || ''), 'manual'));

  handle('clip:copy', (text) => {
    clipboard.writeText(String(text || '').slice(0, 200000));
    return true;
  });
  // 이 앱이 저장한 파일만 폴더에서 보여 준다.
  handle('file:show', (p) => {
    if (savedFiles.has(p)) shell.showItemInFolder(p);
    return savedFiles.has(p);
  });
}

// ---------- 업무 지시함·루틴(0.8.0) ----------
function routines() {
  const uid = erpWatcher ? erpWatcher.confirmedUserId() : null;
  if (!uid || !routineCipher || !routineCipher.available()) {
    routineBook = null;
    routineUid = null;
    return null;
  }
  if (routineUid !== uid) {
    const store = new ProfileStore({ baseDir: app.getPath('userData'), key: profileKey(config.erpSupabaseUrl || config.erpUrl, uid), cipher: routineCipher });
    routineBook = new RoutineBook({ load: () => store.read('routines', () => null), save: (d) => store.write('routines', d) });
    routineUid = uid;
  }
  return routineBook;
}
// ---------- AI 도우미 작업(0.9.0) ----------
function tasksBook() {
  const uid = erpWatcher ? erpWatcher.confirmedUserId() : null;
  if (!uid || !routineCipher || !routineCipher.available()) {
    taskBook = null;
    taskUid = null;
    return null;
  }
  if (taskUid !== uid) {
    const store = new ProfileStore({ baseDir: app.getPath('userData'), key: profileKey(config.erpSupabaseUrl || config.erpUrl, uid), cipher: routineCipher });
    taskBook = new TaskBook({ load: () => store.read('tasks', () => null), save: (d) => store.write('tasks', d) });
    taskUid = uid;
  }
  return taskBook;
}
function taskCall(fn) {
  const b = tasksBook();
  if (!b) return { ok: false, message: 'ERP에 로그인하면 작업이 저장돼요. 지금 대화는 이 창에만 남아요.' };
  try {
    return { ok: true, data: fn(b) };
  } catch (err) {
    return { ok: false, message: err.message || String(err) };
  }
}

function routinesState() {
  const b = routines();
  if (!b) {
    const msg = !erpConfirmed() ? 'ERP에 로그인하면 지시함을 쓸 수 있어요. 지시와 루틴은 ERP 사용자별로 이 PC에만 저장돼요.' : '이 PC에서는 암호화 저장을 쓸 수 없어 지시함을 쓸 수 없어요.';
    return { ok: false, message: msg };
  }
  return { ok: true, ...b.snapshot(), running: routineRunning ? { id: routineRunning.id, name: routineRunning.name, step: routineRunning.step, total: routineRunning.total } : null };
}
function sendRoutines() {
  sendToShell('routines', routinesState());
}
function hostOf(u) {
  try {
    return new URL(u).hostname;
  } catch {
    return '';
  }
}
function rememberInstruction(mode, text, url) {
  try {
    const b = routines();
    if (b) {
      b.addHistory({ mode, text, host: hostOf(url) });
      sendRoutines();
    }
  } catch {
    /* 기록 실패는 일을 막지 않는다 */
  }
}
function notify(title, body) {
  sendToShell('toast', `${title}. ${body}`);
  try {
    if (Notification && Notification.isSupported()) new Notification({ title, body }).show();
  } catch {
    /* 무시 */
  }
}
function routineCall(fn) {
  try {
    const b = routines();
    if (!b) return routinesState();
    fn(b);
    const st = routinesState();
    sendRoutines();
    return st;
  } catch (err) {
    return { ...routinesState(), error: err.message || String(err) };
  }
}
async function waitLoaded(wc, ms = 20000) {
  const end = Date.now() + ms;
  await new Promise((r) => setTimeout(r, 300));
  while (Date.now() < end && !wc.isDestroyed() && wc.isLoading()) await new Promise((r) => setTimeout(r, 300));
}
// 세트를 차례로 돌린다. 맡기기 마디는 '묻지 않고 판단'(되돌릴 수 있는 단계만 스스로) 그대로, 되돌리기 어려운 단계는 사람이 확인할 때까지 멈춘다.
async function runRoutineSet(setId, reason) {
  const b = routines();
  const set = b && b.set(setId);
  if (!set) return { ok: false, message: '세트를 찾지 못했어요' };
  if (routineRunning || (agent && ['running', 'waiting', 'asking'].includes(agent.status))) return { ok: false, message: '다른 일을 하는 중이에요. 끝난 뒤 다시 해 주세요.' };
  if (!tabs || tabs.lockMode !== 'none') return { ok: false, message: '화면이 잠겨 있어 실행하지 않았어요' };
  if (!config.aiEndpoint) return { ok: false, message: 'AI 서버 함수가 아직 연결되지 않았습니다.' };
  const blocks = b.blocksOf(setId);
  if (!blocks.length) return { ok: false, message: '세트에 마디가 없어요' };
  routineRunning = { id: set.id, name: set.name, reason, step: 0, total: blocks.length, waitNote: -1 };
  b.markRun(set.id, '도는 중');
  sendRoutines();
  if (reason === 'auto') notify(`루틴 '${set.name}' 시작`, `${blocks.length}개 마디를 차례로 실행해요. 되돌리기 어려운 단계는 확인을 기다려요.`);
  let result = '끝';
  try {
    let tab = null;
    if (set.startUrl) {
      tab = isErpAppUrl(set.startUrl, config) ? tabs.erp() : tabs.createWebTab(set.startUrl);
      if (tab && isErpAppUrl(set.startUrl, config) && tab.view.webContents.getURL() !== set.startUrl) tab.view.webContents.loadURL(set.startUrl).catch(() => {});
      if (tab) {
        tabs.activate(tab.id);
        await waitLoaded(tab.view.webContents);
      }
    } else tab = tabs.active();
    if (!tab || !isWebUrl(tab.view.webContents.getURL())) throw new Error('일할 웹 페이지가 없어요. 세트에 시작 주소를 넣어 주세요');
    for (let i = 0; i < blocks.length; i++) {
      const blk = blocks[i];
      routineRunning.step = i + 1;
      sendRoutines();
      if (tabs.lockMode !== 'none') throw new Error('화면이 잠겨 멈췄어요');
      if (blk.mode === 'agent') {
        agent = new AgentRun(agentDeps(), { goal: blk.text, tabId: tab.id, autoSafe: true });
        sendToShell('routine-step', { set: set.name, block: blk.name, step: i + 1, total: blocks.length });
        await agent.run().catch(() => {});
        const t2 = tabs.tabs.get(agent.tabId);
        if (t2) tab = t2;
        if (agent.status !== 'done') throw new Error(`'${blk.name}'에서 멈췄어요(${agent.status === 'stopped' ? '멈춤' : '못 끝냄'})`);
      } else {
        const page = await readPageText(tab.view.webContents, config.maxPageChars, tab.kind === 'erp' ? ERP_MAIN : '');
        const r = await askVia({ mode: 'chat', question: blk.text.slice(0, 4000), page, tabKind: tab.kind });
        sendToShell('routine-answer', { set: set.name, block: blk.name, ok: !!(r && r.ok), text: r && r.ok ? r.answer : (r && r.message) || '답을 받지 못했어요' });
        if (!r || !r.ok) throw new Error(`'${blk.name}' 질문에 답을 받지 못했어요`);
      }
    }
  } catch (err) {
    result = err.message || String(err);
  }
  const done = routineRunning;
  routineRunning = null;
  try {
    b.markRun(set.id, result);
  } catch {
    /* 무시 */
  }
  sendRoutines();
  if (done && done.reason === 'auto') notify(`루틴 '${set.name}' ${result === '끝' ? '끝' : '멈춤'}`, result === '끝' ? '모든 마디를 실행했어요.' : result);
  return { ok: result === '끝', message: result };
}
// 30초마다 돌 차례인 루틴을 본다(ERP에 로그인돼 있고, 화면이 잠기지 않았고, 다른 일이 없을 때만)
function routineTick() {
  try {
    if (routineRunning || !tabs || tabs.lockMode !== 'none') return;
    if (agent && ['running', 'waiting', 'asking'].includes(agent.status)) return;
    const b = routines();
    if (!b) return;
    const hosts = [...tabs.tabs.values()].filter((t) => t.kind === 'web').map((t) => hostOf(t.view.webContents.getURL())).filter(Boolean);
    const due = b.due(new Date(), hosts);
    if (due.length) runRoutineSet(due[0].id, 'auto').catch(() => {});
  } catch {
    /* 다음 차례에 다시 */
  }
}

function agentDeps() {
  const wrap = (t) => (t ? { id: t.id, kind: t.kind, wc: t.view.webContents } : null);
  return {
    getTab: (id) => {
      const t = tabs.tabs.get(id);
      return t && !t.view.webContents.isDestroyed() ? wrap(t) : null;
    },
    openWebTab: (url) => wrap(tabs.createWebTab(url)),
    erpTab: () => wrap(tabs.erp()),
    isErpUrl: (u) => isErpUrl(u, config),
    isErpAppUrl: (u) => isErpAppUrl(u, config),
    textRoot: (kind) => (kind === 'erp' ? ERP_MAIN : ''),
    maxTabId: () => tabs.nextId - 1,
    openedBy: (id, since) => wrap(tabs.openedBy(id, since)),
    ask: ({ question, page, tabKind }) => askVia({ mode: 'chat', question, page, tabKind }),
    emit: (st) => {
      sendToShell('agent', st);
      if (routineRunning && (st.status === 'waiting' || st.status === 'asking') && routineRunning.waitNote !== st.steps.length) {
        routineRunning.waitNote = st.steps.length;
        notify(`루틴 '${routineRunning.name}'이 확인을 기다려요`, st.status === 'waiting' ? '되돌리기 어려운 단계라 직접 확인해 주셔야 계속해요.' : 'AI가 여쭤볼 것이 있어요.');
      }
      tabs.agentTabId = ['running', 'waiting', 'asking'].includes(st.status) ? st.tabId : null;
      tabs._emit();
    },
  };
}

const savedFiles = new Set();
async function saveXlsx(tables, title, kind, skipped) {
  const dir = kind === 'erp' ? path.join(app.getPath('documents'), 'ERP') : app.getPath('downloads');
  fs.mkdirSync(dir, { recursive: true });
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '엑셀로 저장',
    defaultPath: path.join(dir, defaultFileName(title)),
    filters: [{ name: 'Excel 통합 문서', extensions: ['xlsx'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true, message: '저장을 취소했습니다.' };
  const file = /\.xlsx$/i.test(filePath) ? filePath : `${filePath}.xlsx`;
  try {
    fs.writeFileSync(file, buildXlsx(tables, { title }));
  } catch (err) {
    return { ok: false, message: `저장하지 못했습니다: ${err.message || err}` };
  }
  savedFiles.add(file);
  const rows = tables.reduce((n, t) => n + Math.max(0, t.rows.length - 1), 0);
  return {
    ok: true,
    path: file,
    name: path.basename(file),
    message: `표 ${tables.length}개(${rows.toLocaleString()}줄)를 시트 ${tables.length}개로 저장했습니다.` + (skipped ? ` 표가 많아 ${skipped}개는 뺐습니다.` : ''),
  };
}

// ---------- 단축키 ----------
function setupMenu() {
  // 화면이 잠겨 있으면 단축키도 듣지 않는다(잠금 풀기는 셸 화면에서).
  const ok = (fn) => () => {
    if (guard && guard.locked) return;
    fn();
  };
  const template = [
    {
      label: '파일',
      submenu: [
        { label: '새 탭', accelerator: 'CmdOrCtrl+T', click: ok(() => tabs.createWebTab('about:blank')) },
        { label: '탭 닫기', accelerator: 'CmdOrCtrl+W', click: ok(() => tabs.active() && tabs.close(tabs.activeId)) },
        { label: '주소창으로', accelerator: 'CmdOrCtrl+L', click: ok(() => sendToShell('focus-address')) },
        { label: 'ERP 탭으로', accelerator: 'CmdOrCtrl+1', click: ok(() => tabs.erp() && tabs.activate(tabs.erpId)) },
        { type: 'separator' },
        { role: 'quit', label: '끝내기' },
      ],
    },
    {
      label: '보기',
      submenu: [
        { label: '새로고침', accelerator: 'F5', click: ok(() => tabs.active()?.view.webContents.reload()) },
        { label: '뒤로', accelerator: 'Alt+Left', click: ok(() => tabs.active()?.view.webContents.navigationHistory.goBack()) },
        { label: '앞으로', accelerator: 'Alt+Right', click: ok(() => tabs.active()?.view.webContents.navigationHistory.goForward()) },
        { label: 'AI 옆 창', accelerator: 'CmdOrCtrl+Shift+A', click: toggleSidebar },
        { label: '화면 2분할 (ERP + 웹)', accelerator: 'CmdOrCtrl+Shift+D', click: ok(() => toggleSplit()) },
        { label: '지금 탭을 새 창으로', accelerator: 'CmdOrCtrl+Shift+N', click: ok(() => { const t = tabs.active(); if (t && t.kind === 'web') detachTab(t.id, null); }) },
        { label: '지금 잠그기', accelerator: 'CmdOrCtrl+Shift+L', click: () => guard && guard.lock('직접 잠가서') },
        { type: 'separator' },
        { label: '개발자 도구(탭)', accelerator: 'F12', click: ok(() => tabs.active()?.view.webContents.toggleDevTools()) },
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
    vault = new VaultService({
      baseDir: app.getPath('userData'),
      config,
      // 개발 중 리눅스 시험용으로만 약한 암호화를 허용(설치본·Windows에서는 쓰지 않음)
      cipher: makeSafeStorageCipher(safeStorage, { allowWeak: !app.isPackaged && process.env.ERPAI_ALLOW_WEAK_CRYPTO === '1' }),
      getSession: () => (erpWatcher ? erpWatcher.session : null),
    });
    routineCipher = makeSafeStorageCipher(safeStorage, { allowWeak: !app.isPackaged && process.env.ERPAI_ALLOW_WEAK_CRYPTO === '1' });
    setInterval(routineTick, 30000);
    chatgpt = new ChatGptLink({
      dir: app.getPath('userData'),
      cipher: makeSafeStorageCipher(safeStorage, { allowWeak: !app.isPackaged && process.env.ERPAI_ALLOW_WEAK_CRYPTO === '1' }),
      openWindow: openChatGptWindow,
    });
    setupSessions();
    setupIpc();
    setupMenu();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
