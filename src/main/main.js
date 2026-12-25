'use strict';
// 메인 프로세스: 창, 탭, 파티션, 다운로드, AI 연결부를 관리한다. 웹 페이지는 여기에 손대지 못한다.

const path = require('node:path');
const fs = require('node:fs');
const { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, session, shell, Menu, dialog, clipboard, safeStorage, powerMonitor, screen, Notification } = require('electron');
const { TabManager, ERP_PARTITION, WEB_PARTITION } = require('./tabs');
const { normalizeInput, isWebUrl, isErpUrl, isErpAppUrl, toErpHost, uniqueName } = require('./policy');
const { readPageText, askAI, askQuota } = require('./ai');
const { ErpWatcher } = require('./erp-session');
const { readTables, defaultFileName } = require('./tables');
const { buildXlsx, parseMarkdownTables } = require('./xlsx');
const { AgentRun } = require('./agent-run');
const { runReadTool } = require('./agent-read-tools');
const { VaultService } = require('./vault');
const { makeSafeStorageCipher, ProfileStore, profileKey } = require('./vault/store');
const { RoutineBook } = require('./routines');
const { TaskBook } = require('./tasks');
const { VaultUi } = require('./vault-ui');
const { PcSecUi } = require('./pcsec-ui');
const TG = require('./tax-guide');
const RT = require('./tax-rates');
const EG = require('./erp-guide');
const FUND = require('./fund'); // 투자·운용 업종 묶음(2026-12-18 초안)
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
const M = require('./modules');
const { AiGate } = require('./ai-gate');
const DOCS = require('./docs');
const HELP = require('./hometax-help');
const CONN = require('./connection'); // 내 ERP 연결(2.0): 회사 자기 DB·화면
const AD = require('./ai-direct'); // 내 AI(2.0): 회사 키로 이 PC에서 AI 회사로 바로
const { AiKeyBook } = require('./ai-keys');
const { pseudonymizeRequest } = require('./pseudo');
const LS = require('./ledger-safe'); // 장부 금고 2층(2.0): 회사 DB 변경 사슬을 대표 PC에 암호화 사본으로
const BUNDLE = require('./bundle'); // 설치 묶음 파일(2.0): 운영사 서명 검사·회사 설정 넣어 풀기·회사 Vercel/Supabase에 올리기
const VC = require('./vault-copies'); // 장부 금고 사본을 직원 PC에도(2.0): 대표 키로 잠긴 파일을 회사 Storage 거쳐 받아 보관만
const ANCHOR = require('./anchor'); // 장부 금고 3층(2.0): 사슬 끝 지문을 비트코인 공개 타임스탬프에 하루 한 번
const OC = require('./offline-copy'); // 끊겨도 PC에서 쓰기(2.0): ERP 화면 사본을 이 PC에 잠가 둠·장부 금고에서 다시 열기
const ERPREM = require('./erp-remember'); // ERP '이 PC 기억하기' 기간에는 켤 때 ERP 로그인을 남김(2026-12-20)
const ES = require('./erp-session');
const BB = require('./browser-basics'); // 크롬 같은 기본 동작(2.0.1): 오른쪽 단추·찾기·확대·인쇄·닫은 탭·탭 아이콘·연결 실패 안내
const os = require('node:os');

const ERP_MAIN = '#root .main'; // ERP 화면에서 왼쪽 메뉴를 뺀 본문

const TOP_HEIGHT = 114; // 탭 줄 36 + 도구 줄 48 + 북마크 줄 30 (renderer/shell.css --top-h와 맞출 것)
const SIDEBAR_WIDTH = 400;
const FIND_HEIGHT = 40; // 찾기 줄(Ctrl+F, renderer/shell.css #findbar 높이와 맞출 것)

let win = null;
let shellView = null;
let tabs = null;
let sidebarOpen = true;
let config = null;
let erpWatcher = null;
let agent = null; // 지금 돌고 있는 맡기기(한 번에 하나)
let vault = null; // 북마크·비밀번호 보관함(ERP 사용자별, 이 PC에만 암호화)
let vaultUi = null;
let pcsecUi = null; // PC 보안 점검 창(코어 보호)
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
// 코어와 모듈(1.0): ERP 없이도 시작한다. ERP가 꺼져 있으면 '이 PC 사용자' 프로필(Windows 본인 확인 뒤)로 보관함·작업·지시함을 연다.
let mods = M.defaults();
let aiGate = null;
let localConfirmed = false; // ERP 없이 쓸 때 Windows Hello로 본인 확인을 마쳤는지(이번 실행 동안)
// 내 ERP 연결(2.0): ERP·회계 모듈이 켜져 있어도 회사 ERP를 아직 연결하지 않았으면 ERP 없이 시작한다.
let connBook = null;
let conn = null;
let aiKeys = null; // 내 AI 키(프로필별, 이 PC 암호화)
let aiKeysUid = null;
const erpOn = () => M.enabled(mods, 'erp') && !!conn;
const LOCAL_ID = () => M.localProfileId({ username: (() => { try { return os.userInfo().username; } catch { return ''; } })(), hostname: os.hostname() });
// 지금 프로필: ERP가 켜져 있으면 서버가 확인한 ERP 사용자, 꺼져 있으면 본인 확인을 마친 이 PC 사용자
function profileUid() {
  if (erpOn()) return erpWatcher ? erpWatcher.confirmedUserId() : null;
  return localConfirmed ? LOCAL_ID() : null;
}
function profileBase() {
  return erpOn() ? config.erpSupabaseUrl || config.erpUrl : 'local';
}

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
  if (!app.isPackaged && process.env.ERPAI_SMOKE) {
    shellView.webContents.on('console-message', (e, level, message) => {
      const lv = typeof level === 'number' ? level : e.level;
      const msg = typeof message === 'string' ? message : e.message;
      if (lv === 3 || lv === 'error') smokeErrors.push(String(msg).slice(0, 300));
    });
  }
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
    erpPreload: path.join(__dirname, '..', 'preload', 'erp-preload.js'),
    onClosed: (id) => vaultUi && vaultUi.onTabClosed(id),
  });
  tabs.onLayout = (info) => sendToShell('split', info);
  tabs.onNetError = (list) => sendToShell('neterror', list);
  tabs.onFavicon = (tab, urls) => { loadFavicon(tab, urls).catch(() => {}); };
  tabs.onFound = (id, r) => { if (findOpen && id === findTabId) sendToShell('find-result', r); };
  tabs.onContextMenu = (tab, params) => pageMenu(tab, params);
  tabs.onActivated = () => { if (findOpen) closeFind(); };
  tabs.erpEnabled = erpOn();
  tabs.onErpBlocked = () => sendToShell('toast', 'ERP·회계 모듈이 꺼져 있어 ERP 화면은 열지 않아요. 설정 > 모듈에서 켤 수 있어요.');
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
  pcsecUi = new PcSecUi({ getWindow: () => win, isLocked: () => !!(tabs && tabs.lockMode !== 'none') });
  pcsecUi.setupIpc();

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
    sendToShell('init', { sidebarOpen, aiConnected: aiNow().ok, ai: aiKeysState().current, erpUrl: config.erpUrl, modules: M.publicState(mods, indList()), erp: erpOn(), profile: profileState(), connection: connPublic() });
    sendChatGpt();
    if (!erpOn()) {
      // ERP·회계 모듈이 꺼져 있으면(1.0) ERP 탭 없이 코어만으로 시작한다. 시작 탭(구글)을 앞에 띄운다.
      startGuard();
      openStartTabs({ activate: true, force: true });
      if (!tabs.active()) tabs.createWebTab('about:blank');
      sendToShell('toast', M.enabled(mods, 'erp') && !conn ? '회사 ERP를 아직 연결하지 않았어요. ⚙ 설정 > 내 ERP 연결에서 우리 회사 ERP 주소를 넣어 주세요.' : 'ERP 없이 시작했어요. 보관함·작업을 쓰려면 AI 옆 창의 [본인 확인]을 눌러 주세요.');
      layout();
      return;
    }
    // 앞 사람이 남긴 ERP 로그인을 지우고 시작(보호 설정 '브라우저를 켤 때 ERP 로그인 지우기', 기본 켬)
    const keep = startFreshOn() && keepErpLoginOnStart();
    const fresh = startFreshOn() && !keep;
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
    if (keep) sendToShell('toast', 'ERP에서 이 PC 기억하기를 켜 두어 ERP 로그인을 남겼어요. 잠금 화면에서 비밀번호를 넣어 주세요.');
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
  if (!uid || usingChatGpt() || aiNow().provider !== 'erp_server') { quotaKey = ''; sendToShell('ai-quota', null); return; } // 2.0: 운영사 한도는 회사 ERP 서버 AI(옛 연결)를 쓸 때만
  const key = `${uid}:${cid || ''}`;
  if (!force && key === quotaKey) return;
  quotaKey = key;
  const erp = tabs && tabs.erp();
  const q = await askQuota(erpServerConfig(), erp ? erp.view.webContents : null, cid);
  sendToShell('ai-quota', q);
}

// ERP 로그인 상태(누가 어느 회사로 들어와 있는지)를 지켜보고 상단에 띄운다.
function startErpWatcher(erpTab) {
  erpWatcher = new ErpWatcher({
    config,
    getErpWebContents: () => tabs.erp()?.view.webContents || null,
    onChange: (info) => {
      sendToShell('erp-session', { state: info.state, label: info.label, confirmed: !!(erpWatcher && erpWatcher.confirmedUserId()), fund: fundApplicable() }); // 셸은 이 값과 투자·운용 모듈 켜짐을 함께 본다
      // 업종 묶음 모듈 목록이 바뀌면(투자·운용 회사로 들어오거나 나가면) 모듈 화면도 다시 그린다
      { const k = `${fundApplicable()}:${fundOn()}`; if (k !== fundShown) { fundShown = k; sendToShell('modules', { modules: M.publicState(mods, indList()), erp: erpOn(), profile: profileState() }); } }
      if (info.note) sendToShell('toast', info.note);
      if (chatgpt) { const before = chatgpt.uid; chatgpt.setUser(erpWatcher ? erpWatcher.confirmedUserId() : null); if (before !== chatgpt.uid) sendChatGpt(); }
      { const before = routineUid; routines(); if (before !== routineUid) sendRoutines(); }
      { const before = taskUid; tasksBook(); if (before !== taskUid) sendToShell('tasks-user', { ok: !!taskBook }); }
      { const before = aiKeysUid; aiKeysBook(); if (before !== aiKeysUid) sendToShell('aikeys', aiKeysState()); }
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
      staffCopyMaybe('login');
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
  const top = TOP_HEIGHT + (vaultUi ? vaultUi.barHeight() : 0) + (findOpen ? FIND_HEIGHT : 0); // 알림 줄(비밀번호 저장·채우기)·찾기 줄이 뜨면 그만큼 내림
  tabs.setContentBounds({ x: 0, y: top, width: Math.max(100, width - side), height: Math.max(100, height - top) });
}

// 보호 설정 파일(guard.json)에서 '브라우저를 켤 때 ERP 로그인 지우기'를 읽는다(보호 서비스가 뜨기 전이라 직접 읽음).
function sharedPcOn() {
  try {
    return G.normalizeSettings(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'guard.json'), 'utf8'))).sharedPc === true;
  } catch {
    return false;
  }
}
// ERP '이 PC 기억하기' 기간이면 켤 때 ERP 로그인을 남긴다(여러 사람이 쓰는 PC는 빼고)
function keepErpLoginOnStart() {
  let origin = '';
  try { origin = new URL(config.erpUrl).origin; } catch { /* 주소 없음 */ }
  return ERPREM.keepOnStart(ERPREM.read(app.getPath('userData')), { sharedPc: sharedPcOn(), erpOrigin: origin });
}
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

// 투자·운용(2026-12-18 초안): 회사 ERP 메뉴에 투자·운용이 있고 ERP가 정한 업종이 투자·자산운용일 때만. 모르면 숨김.
function fundCtx() {
  const f = erpWatcher ? erpWatcher.fund() : null;
  const id = erpWatcher && erpWatcher.identity;
  return { erpOn: erpOn(), confirmed: erpConfirmed(), operator: !!(id && id.operator), nav: f ? f.nav : null, ind: f ? f.ind : null, tab: f ? f.tab : null };
}
const fundApplicable = () => FUND.applicable(fundCtx()); // 업종이 맞음(모듈 목록에 보임)
const fundOn = () => FUND.visible({ ...fundCtx(), moduleOn: M.enabled(mods, 'fund') }); // 메뉴·AI 도움말까지 보임
const indList = () => (fundApplicable() ? ['fund'] : []);
let fundShown = null;

// ---------- 시작 탭(고전·구글) ----------
// 0.6.2의 오른쪽 창 설정(portalOpen)이 있으면 그대로 따른다.
function startTabsOn() {
  const ui = readUi();
  if (typeof ui.startTabs === 'boolean') return ui.startTabs;
  return ui.portalOpen !== false;
}

// 없는 것만 새 탭으로 연다. focus: 열거나 찾은 첫 탭으로 간다.
function openStartTabs({ activate = false, only = null, force = false } = {}) {
  if (!tabs || tabs.lockMode !== 'none') return;
  if (force && !startTabsOn() && !only) { if (activate && !tabs.active()) tabs.createWebTab('about:blank'); return; }
  let first = null;
  for (const p of ST.startTabsFrom(config)) {
    if (only && p.url !== only) continue;
    let t = ST.findTabFor(Array.from(tabs.tabs.values()), p.url);
    if (!t) {
      t = tabs.createWebTab(p.url, { activate: false });
      if (t) t.startTab = p.url; // 로그인 화면으로 옮겨 가도 같은 시작 탭으로 찾게
    }
    if (!first) first = t;
  }
  if (activate && first) tabs.activate(first.id);
}

async function startTabsMenu(pos) {
  if (!win) return;
  const list = ST.startTabsFrom(config);
  // ERP·고전 로그인이 이 브라우저에 남아 있는지 한눈에(2026-12-19). 쿠키가 있는지만 보고 값은 쓰지 않는다.
  const ses = session.fromPartition(WEB_PARTITION);
  const st = await ST.loginStates(list, (url, name) => ses.cookies.get({ url, name }));
  if (!win) return;
  const erpRow = erpOn() ? [{ label: `ERP${erpWatcher && erpWatcher.confirmedUserId() ? ' · 로그인됨' : ' · 로그인 필요'}`, click: () => { const e = tabs && tabs.erp(); if (e) tabs.activate(e.id); } }] : [];
  const items = [
    { label: `${list.map((p) => p.name).join('·')} 탭 열기`, click: () => openStartTabs({ activate: true }) },
    ...erpRow,
    ...list.map((p) => ({ label: `${p.name}로 가기${ST.loginLabel(st[p.url])}`, click: () => openStartTabs({ activate: true, only: p.url }) })),
    { type: 'separator' },
    {
      label: '시작할 때 이 탭들도 열기',
      type: 'checkbox',
      checked: startTabsOn(),
      click: (item) => {
        writeUi({ startTabs: !!item.checked });
        sendToShell('toast', item.checked ? `다음부터 시작할 때 ${list.map((p) => p.name).join('·')} 탭도 열어요` : '다음부터 시작할 때는 ERP 탭만 열어요');
      },
    },
  ];
  Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(Number(pos?.x) || 0), y: Math.round(Number(pos?.y) || 0) });
}

// ---------- 화면 2분할(0.7.0): 왼쪽 ERP, 오른쪽 일반 탭 ----------
function toggleSplit(force, quiet = false) {
  if (!tabs || tabs.lockMode !== 'none') return;
  if (!erpOn()) {
    if (!quiet) sendToShell('toast', '2분할은 왼쪽 ERP·오른쪽 웹 화면이라 ERP·회계 모듈을 켰을 때 써요.');
    return;
  }
  const on = typeof force === 'boolean' ? force : !tabs.split;
  const ok = tabs.setSplit(on);
  if (on && !ok) {
    // 오른쪽에 둘 일반 탭이 없으면 구글(없으면 시작 탭 첫째) 또는 빈 탭을 연다
    const st = ST.startTabsFrom(config);
    const first = st.find((p) => p.name === '구글') || st[0];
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
  // AI 문(1.0): 모듈이 켜져 있는지, 사전 고지를 확인했는지, 국외 처리 동의로 막힌 회사인지 먼저 본다. 모든 모듈이 같은 문을 지난다.
  const cid = erpWatcher ? erpWatcher.companyId() : null;
  const gctx = { mods, request, profileId: profileUid(), companyId: cid, ai: usingChatGpt() ? { ok: true, provider: 'chatgpt' } : aiNow() };
  const pass = aiGate.before(gctx);
  if (!pass.ok) return pass;
  const out0 = await askViaRaw(request);
  return aiGate.after(gctx, out0);
}
async function askViaRaw(request) {
  const erp = tabs.erp();
  if (usingChatGpt()) {
    // 법률검토(2026-12-15): ChatGPT 개인 구독(소비자 약관)으로는 회사 ERP 자료를 보내지 않는다. ERP 화면이 든 요청은 막는다
    if (request && (request.tabKind === 'erp' || request.erpPage)) {
      return { ok: false, message: 'ERP 화면은 내 ChatGPT 구독으로 보내지 않아요. AI 고르기에서 회사 AI로 바꿔 주세요.', via: 'chatgpt' };
    }
    const pr = buildPrompt({ ...request, question: EG.maskRrn(request.question || ''), page: request.page ? { ...request.page, text: EG.maskRrn(request.page.text || '') } : request.page });
    if (!pr.ok) return { ok: false, message: pr.message };
    const out = await chatgpt.ask({ instructions: pr.instructions, input: pr.input });
    if (out && out.code === 'chatgpt_login') sendChatGpt();
    return { ...out, via: 'chatgpt' };
  }
  const ai = aiNow();
  if (!ai.ok) return ai;
  if (ai.provider === 'erp_server') {
    // 회사 ERP 서버 함수(옛 연결 또는 회사가 배포한 확장 설치). 가명 처리는 그 서버가 한다.
    const out = await askAI(erpServerConfig(), request, erp ? erp.view.webContents : null, erpWatcher ? erpWatcher.companyId() : null);
    if (out && out.quota) sendToShell('ai-quota', out.quota);
    return out;
  }
  // 2.0 기본: 회사 키로 이 PC에서 AI 회사로 바로. 보내기 전에 이 PC에서 가리고 가명 처리, 답은 이 PC에서 되돌린다.
  const { request: masked, pseudo } = pseudonymizeRequest(request);
  const pr = buildPrompt(masked);
  if (!pr.ok) return { ok: false, message: pr.message };
  const out = await AD.ask({ provider: ai.provider, key: ai.key, model: ai.model, instructions: pr.instructions, input: pr.input });
  if (out && out.ok) return { ...out, answer: pseudo.restore(out.answer), masked: pseudo.summary() };
  return out;
}

// ---------- 장부 금고(2.0) ----------
// 회사 ERP(설치판 029)의 vault_log를 대표가 로그인해 있을 때 가져와, 대표만 아는 복구 문구로 암호화해 문서\ERP 장부 금고\<연결>에 쌓는다.
// 복구 문구(또는 나눠 쥔 조각)는 만들 때 한 번만 보여 주고 어디에도 저장하지 않는다. 날마다 쓰는 키만 이 PC에 Windows 암호화로 둔다.
let safePending = null; // { secret, phrase, shares }
let safeLast = null;
let anchorLast = null;
// 3층 고정은 켜 둔 채 시작(2026-12-18 사용자 결정 '고정 켜기'). 회사마다 끌 수 있음
function anchorFile() {
  return conn ? path.join(app.getPath('userData'), `ledger-anchor-${conn.id}.json`) : null;
}
function anchorOn() {
  try {
    return JSON.parse(fs.readFileSync(anchorFile(), 'utf8')).on !== false;
  } catch {
    return true;
  }
}
function setAnchorOn(on) {
  const f = anchorFile();
  if (!f) return { ok: false, message: '회사 ERP를 연결하면 쓸 수 있어요.' };
  fs.writeFileSync(f, JSON.stringify({ on: !!on }));
  return { ok: true, state: safeState() };
}
// 직원 PC에도 사본(2026-12-18 사용자 요청). 대표 PC 설정, 기본 켬. 끄면 회사 Storage의 사본과 직원 PC 사본이 지워진다
function staffCopyFile() {
  return conn ? path.join(app.getPath('userData'), `ledger-staffcopy-${conn.id}.json`) : null;
}
function staffCopiesOn() {
  try {
    return JSON.parse(fs.readFileSync(staffCopyFile(), 'utf8')).on !== false;
  } catch {
    return true;
  }
}
async function setStaffCopiesOn(on) {
  const f = staffCopyFile();
  if (!f) return { ok: false, message: '회사 ERP를 연결하면 쓸 수 있어요.' };
  if (!safeOwner()) return { ok: false, message: '대표로 ERP에 로그인했을 때 바꿀 수 있어요.' };
  fs.writeFileSync(f, JSON.stringify({ on: !!on }));
  await safeBackup(on ? 'staffcopy-on' : 'staffcopy-off');
  return { ok: true, state: safeState() };
}
function staffCopyDir() {
  if (!conn) return null;
  const nice = String(conn.name || 'ERP').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);
  return path.join(app.getPath('documents'), 'ERP 장부 금고 사본(직원 PC)', `${nice}-${conn.id}`);
}
let copyLast = null; // 대표: 마지막 올리기 / 직원: 마지막 받기
let copyBusy = false;
let copyAt = 0;
// 직원 PC: 로그인할 때와 6시간마다 대표가 올린 사본을 받는다(열 수는 없음). 대표 PC는 자기 금고가 있어 받지 않는다
function staffCopyMaybe(reason) {
  if (copyBusy || Date.now() - copyAt < (reason === 'manual' ? 0 : 6 * 60 * 60 * 1000)) return;
  try {
    if (!conn || conn.legacy || !erpOn()) return;
    const id = erpWatcher && erpWatcher.identity;
    if (!id || !id.ok || !erpWatcher.confirmedUserId() || id.role === 'owner') return;
    const sess = erpWatcher.session;
    if (!sess || !sess.accessToken) return;
    copyBusy = true;
    copyAt = Date.now();
    staffCopySync(sess.accessToken)
      .then((r) => { copyLast = { ...r, at: Date.now() }; })
      .catch((err) => { copyLast = { ok: false, at: Date.now(), message: String(err.message || err) }; })
      .finally(() => { copyBusy = false; sendToShell('safe', safeState()); });
  } catch {
    copyBusy = false;
  }
}
async function staffCopySync(token) {
  const base = { supabaseUrl: config.erpSupabaseUrl, publishableKey: config.erpPublishableKey, token };
  const root = staffCopyDir();
  const mc = await VC.memberChains(base);
  if (!mc.ok) return mc;
  const removed = VC.pruneChains(root, mc.chains);
  const api = VC.storageApi(base);
  let got = 0;
  for (const chain of mc.chains) {
    const r = await VC.pullChain({ root, chain, api });
    if (!r.ok) return { ...r, got, removed: removed.length };
    got += r.got || 0;
  }
  return { ok: true, got, removed: removed.length };
}

function safeDir() {
  if (!conn) return null;
  const nice = String(conn.name || 'ERP').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);
  return path.join(app.getPath('documents'), 'ERP 장부 금고', `${nice}-${conn.id}`);
}
function safeKeyFile() {
  return conn ? path.join(app.getPath('userData'), `ledger-key-${conn.id}.enc`) : null;
}
function safeKey() {
  const f = safeKeyFile();
  if (!f || !routineCipher || !routineCipher.available()) return null;
  try {
    return Buffer.from(routineCipher.decrypt(fs.readFileSync(f)), 'hex');
  } catch {
    return null;
  }
}
function safeOwner() {
  const id = erpWatcher && erpWatcher.identity;
  return !!(id && id.ok && id.role === 'owner' && erpWatcher.confirmedUserId());
}
function safeState() {
  if (!conn || !erpOn()) return { ok: false, message: '회사 ERP를 연결하면 쓸 수 있어요.' };
  if (conn.legacy) return { ok: false, message: '옛 운영사 ERP에는 장부 금고가 없어요. 회사 DB로 옮긴 뒤 쓸 수 있어요.' };
  const dir = safeDir();
  const safe = new LS.LedgerSafe({ dir });
  const meta = safe.meta();
  let chains = [];
  try {
    chains = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^[0-9a-f-]{36}$/.test(n)).map((c) => ({ chain: c, ...safe.tail(c) })) : [];
  } catch {
    chains = [];
  }
  return { ok: true, owner: safeOwner(), created: !!meta, unlocked: !!(meta && safeKey() && safe.keyMatches(safeKey())), dir, chains, last: safeLast, shares: meta ? meta.shares || 0 : 0, pending: !!safePending, anchorOn: anchorOn(), anchorLast, staffCopies: staffCopiesOn(), copyLast, copy: { dir: staffCopyDir(), ...VC.copyState(staffCopyDir()) } };
}
function safeCreate(shares) {
  if (!safeOwner()) return { ok: false, message: '장부 금고는 회사 대표만 만들 수 있어요(ERP에 대표로 로그인).' };
  const st = safeState();
  if (!st.ok) return st;
  if (st.created) return { ok: false, message: '이 PC에 이미 금고가 있어요. 다른 PC에서 만든 금고를 이어 쓰려면 복구 문구로 열어 주세요.' };
  const { phrase, secret } = LS.newPhrase();
  safePending = { secret, phrase, shares: shares ? LS.splitSecret(secret, 3, 2) : [] };
  // 문구는 이번 한 번만 화면으로 보낸다(종이에 적거나 인쇄). 앱은 저장하지 않는다.
  return { ok: true, phrase: shares ? '' : phrase, shares: safePending.shares, check: shares ? '첫 조각의 마지막 두 묶음' : '마지막 두 묶음' };
}
function safeStoreKey(key) {
  const f = safeKeyFile();
  if (!routineCipher || !routineCipher.available()) throw new Error('이 PC에서는 암호화 저장을 쓸 수 없어요');
  fs.writeFileSync(f, routineCipher.encrypt(key.toString('hex')), { mode: 0o600 });
}
async function safeConfirm(typed) {
  if (!safePending) return { ok: false, message: '먼저 [금고 만들기]를 눌러 주세요.' };
  const ref = safePending.shares.length ? safePending.shares[0] : safePending.phrase;
  const want = ref.split('-').slice(-2).join('');
  if (String(typed).toUpperCase().replace(/[\s-]/g, '') !== want) return { ok: false, message: '적어 둔 문구의 마지막 두 묶음이 맞지 않아요. 종이에 옮겨 적은 글자를 다시 봐 주세요.' };
  const key = LS.deriveKey(safePending.secret);
  const safe = new LS.LedgerSafe({ dir: safeDir() });
  safe.create(key, { shares: safePending.shares.length });
  safeStoreKey(key);
  safePending = null;
  const b = await safeBackup('first');
  return { ok: true, backup: b, state: safeState() };
}
async function safeUnlock(phrases) {
  const list = phrases.filter((p) => String(p).trim());
  if (!list.length) return { ok: false, message: '복구 문구(또는 조각 2개)를 넣어 주세요.' };
  const r = list.length === 1 ? LS.decodePhrase(list[0]) : LS.combineShares(list);
  if (!r.ok) return r;
  if (list.length === 1 && r.kind !== 'S') return { ok: false, message: '조각 문구예요. 조각은 2개를 함께 넣어 주세요.' };
  const key = LS.deriveKey(r.secret);
  const safe = new LS.LedgerSafe({ dir: safeDir() });
  if (safe.meta() && !safe.keyMatches(key)) return { ok: false, message: '이 금고의 복구 문구가 아니에요.' };
  if (!safe.meta()) safe.create(key, { shares: list.length > 1 ? 3 : 0 });
  safeStoreKey(key);
  return { ok: true, state: safeState() };
}
let safeBusy = false;
async function safeBackup(reason) {
  if (safeBusy) return { ok: false, message: '백업하는 중이에요.' };
  const st = safeState();
  if (!st.ok) return st;
  if (!st.owner) return { ok: false, message: '대표로 ERP에 로그인했을 때 백업해요.' };
  const key = safeKey();
  if (!key || !st.unlocked) return { ok: false, message: '먼저 금고를 만들거나 복구 문구로 열어 주세요.' };
  const sess = erpWatcher && erpWatcher.session;
  if (!sess || !sess.accessToken) return { ok: false, message: 'ERP 로그인을 확인하지 못했어요.' };
  safeBusy = true;
  try {
    const base = { supabaseUrl: config.erpSupabaseUrl, publishableKey: config.erpPublishableKey, token: sess.accessToken };
    const cl = await LS.listChains(base);
    if (!cl.ok) return (safeLast = { ok: false, at: Date.now(), message: cl.message });
    const safe = new LS.LedgerSafe({ dir: safeDir() });
    let added = 0;
    for (const c of cl.chains) {
      const r = await LS.backupChain({ safe, key, chain: c.chain_key, pull: (chain, after) => LS.pullSince({ ...base, chain, after }) });
      if (!r.ok) return (safeLast = { ok: false, at: Date.now(), message: r.message, chain: c.chain_key });
      added += r.added;
      // 파기(개인정보 삭제 요구)한 내용은 이 PC 사본에서도 뺀다. 처음 한 번은 이미 쌓인 사본 전체를 훑는다
      const sc = scrubDone(c.chain_key) ? VC.scrubChain({ safe, key, chain: c.chain_key, seqs: r.redacts }) : VC.scrubAll({ safe, key, chain: c.chain_key });
      if (!sc.ok) return (safeLast = { ok: false, at: Date.now(), message: sc.message, chain: c.chain_key });
      markScrubDone(c.chain_key);
    }
    safeLast = { ok: true, at: Date.now(), added, chains: cl.chains.length, reason };
    safeRememberOwner();
    // 직원 PC에도: 잠긴 사본 파일만 회사 Storage에 올린다(끄면 지운다). 실패해도 백업은 성공
    try {
      const api = VC.storageApi(base);
      const on = staffCopiesOn();
      let up = 0;
      let msg = '';
      for (const c of cl.chains) {
        const r = await VC.pushChain({ safe, chain: c.chain_key, api, on });
        if (!r.ok) { msg = r.message; break; }
        up += r.uploaded || 0;
      }
      copyLast = { ok: !msg, at: Date.now(), on, uploaded: up, message: msg };
    } catch (err) {
      copyLast = { ok: false, at: Date.now(), message: String(err.message || err) };
    }
    // 3층: 사슬 끝 지문(32바이트)만 공개 타임스탬프에. 실패해도 백업은 성공으로 둔다
    if (anchorOn()) {
      try {
        const r = await ANCHOR.anchorChains({ safe, chains: cl.chains.map((c) => c.chain_key) });
        const done = r.results.filter((x) => x.ok).length;
        if (done || !r.ok) anchorLast = { ok: r.ok, at: r.at, done, message: r.results.filter((x) => x.ok === false).map((x) => x.message).join('; ') };
      } catch (err) {
        anchorLast = { ok: false, at: Date.now(), done: 0, message: String(err.message || err) };
      }
    }
    return safeLast;
  } catch (err) {
    return (safeLast = { ok: false, at: Date.now(), message: `백업하지 못했어요: ${err.message || err}` });
  } finally {
    safeBusy = false;
    sendToShell('safe', safeState());
  }
}

// ---------- 설치 묶음 파일(2.0) ----------
let bundleLoaded = null;
// 운영사 서명 공개 키: 앱과 함께 오는 config.json에서만(사용자 설정 파일로는 못 바꿈). 개발 중엔 환경 변수로 시험 키
function bundleKeys() {
  let base = [];
  try {
    base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config.json'), 'utf8')).bundleKeys || [];
  } catch {
    base = [];
  }
  const dev = !app.isPackaged && process.env.ERPAI_BUNDLE_DEV_KEYS ? process.env.ERPAI_BUNDLE_DEV_KEYS.split(',') : [];
  return [...base, ...dev].filter((k) => typeof k === 'string' && k.length < 100);
}
// 서명 키 없이(2026-12-18 사용자 결정): 운영사 공개 저장소의 지문 목록(bundle-hashes.json, GitHub가 지킴)에 있는 묶음만.
// 설치판에 든 목록 + 묶음을 고를 때 받아 오는 목록. 받지 못하면 설치판 목록만 쓴다.
function packagedConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config.json'), 'utf8')) || {};
  } catch {
    return {};
  }
}
async function bundleTrust() {
  const pc = packagedConfig();
  const hashes = [...(Array.isArray(pc.bundleHashes) ? pc.bundleHashes : [])];
  let fetched = 'none';
  const url = String(pc.bundleHashesUrl || '');
  if (/^https:\/\/raw\.githubusercontent\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+\.json$/.test(url)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error', cache: 'no-store' });
      if (res.ok) {
        hashes.push(...BUNDLE.parseHashList(await res.text()));
        fetched = 'ok';
      } else fetched = `http ${res.status}`;
    } catch (err) {
      fetched = String(err.message || err).slice(0, 80);
    }
  }
  if (!app.isPackaged && process.env.ERPAI_BUNDLE_DEV_HASHES) hashes.push(...process.env.ERPAI_BUNDLE_DEV_HASHES.split(','));
  return { keys: bundleKeys(), hashes, fetched };
}
// 묶음을 풀 회사: 화면에서 넣은 Supabase 주소·공개 키(서비스 키 거절). ERP 주소는 아직 없을 수 있음
function bundleTarget(req) {
  const sb = String(req?.supabaseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(sb)) return { ok: false, message: '먼저 회사 Supabase 주소(https://…supabase.co)를 넣어 주세요.' };
  const kind = CONN.classifyKey(req?.publishableKey);
  if (kind === 'secret' || kind === 'service') return { ok: false, message: '서비스(비밀) 키는 넣지 마세요. 공개 키(sb_publishable_…)를 넣어 주세요.' };
  if (kind !== 'publishable' && kind !== 'anon') return { ok: false, message: 'Supabase 공개 키(sb_publishable_…)를 넣어 주세요.' };
  const erp = String(req?.erpUrl || '').trim();
  return { ok: true, value: { name: String(req?.name || '').slice(0, 40), supabaseUrl: sb, publishableKey: String(req.publishableKey).trim(), erpUrl: /^https:\/\//.test(erp) ? erp : '', storageKey: 'smb-tax-erp-auth' } };
}

// ---------- 끊겨도 PC에서 쓰기(2.0) ----------
// ERP 탭(메인 프레임, 회사 ERP 주소)만 이 통로를 쓸 수 있다. 사본은 userData\offline-copies에 Windows 암호화로.
function scrubFile() {
  return path.join(safeDir(), 'scrub.json');
}
function scrubDone(chain) {
  try {
    return !!JSON.parse(fs.readFileSync(scrubFile(), 'utf8'))[chain];
  } catch {
    return false;
  }
}
function markScrubDone(chain) {
  let m = {};
  try {
    m = JSON.parse(fs.readFileSync(scrubFile(), 'utf8')) || {};
  } catch {
    m = {};
  }
  if (m[chain]) return;
  m[chain] = new Date().toISOString();
  fs.writeFileSync(scrubFile(), JSON.stringify(m));
}
function safeOwnerFile() {
  return conn ? path.join(app.getPath('userData'), `ledger-owner-${conn.id}.enc`) : null;
}
function safeRememberOwner() {
  try {
    const uid = erpWatcher && erpWatcher.confirmedUserId();
    if (!uid || !routineCipher || !routineCipher.available()) return;
    const who = { uid, name: (erpWatcher.identity && erpWatcher.identity.userName) || '' };
    fs.writeFileSync(safeOwnerFile(), routineCipher.encrypt(JSON.stringify(who)), { mode: 0o600 });
  } catch {
    /* 다음 백업 때 */
  }
}
function safeOwnerSaved() {
  try {
    return JSON.parse(routineCipher.decrypt(fs.readFileSync(safeOwnerFile())));
  } catch {
    return null;
  }
}
let offCopies = null;
function offlineCopies() {
  if (!offCopies) offCopies = new OC.OfflineCopies({ dir: path.join(app.getPath('userData'), 'offline-copies'), cipher: routineCipher });
  return offCopies;
}
// 요청이 ERP 탭의 메인 프레임에서, 지금 연결한 회사 ERP 주소에서 왔는지
function senderIsErp(event) {
  try {
    const t = tabs && tabs.erp();
    if (!t || !conn || event.sender !== t.view.webContents) return false;
    const fr = event.senderFrame;
    if (!fr || fr !== event.sender.mainFrame) return false;
    return new URL(fr.url).origin === new URL(config.erpUrl).origin || isErpAppUrl(fr.url, config); // 같은 ERP의 다른 주소(https)도
  } catch {
    return false;
  }
}
function registerOfflineIpc() {
  const guardErp = (fn) => async (event, ...args) => {
    if (!senderIsErp(event) || (guard && guard.locked)) return { ok: false, message: 'not allowed' };
    return fn(...args);
  };
  ipcMain.handle('erpoff:save', guardErp((key, text) => (OC.keyAllowed(key, config.erpSupabaseUrl) ? offlineCopies().save(key, String(text)) : { ok: false, message: '열쇠가 맞지 않아요' })));
  ipcMain.handle('erpoff:load', guardErp((key) => (OC.keyAllowed(key, config.erpSupabaseUrl) ? offlineCopies().load(key) : null)));
  ipcMain.handle('erpoff:clear', guardErp((key) => (OC.keyAllowed(key, config.erpSupabaseUrl) ? offlineCopies().clear(key) : { ok: false })));
  ipcMain.handle('erp:remember', guardErp((until) => {
    let origin = '';
    try { origin = new URL(config.erpUrl).origin; } catch { return { ok: false }; }
    if (sharedPcOn() && until !== null) return { ok: false, message: '여러 사람이 쓰는 PC라 기억하지 않아요' };
    try { return { ok: true, rec: ERPREM.write(app.getPath('userData'), until === null ? null : String(until), origin) }; } catch (err) { return { ok: false, message: String(err.message || err) }; }
  }));
  ipcMain.handle('erpoff:restore', guardErp(async () => {
    const st = safeState();
    if (!st.ok) return { ok: false, error: st.message };
    if (!st.created || !st.unlocked) return { ok: false, error: '이 PC에 장부 금고가 없거나 열려 있지 않아요. 설정 > 장부 금고에서 복구 문구로 열어 주세요.' };
    const who = safeOwnerSaved();
    if (!who) return { ok: false, error: '이 PC 장부 금고의 대표 정보를 찾지 못했어요. 대표로 한 번 로그인해 백업한 뒤에 쓸 수 있어요.' };
    const ans = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['장부 금고 사본으로 열기', '그만두기'],
      defaultId: 1,
      cancelId: 1,
      title: '끊겨도 PC에서 쓰기',
      message: '회사 클라우드에 닿지 못해요. 이 PC 장부 금고 사본으로 ERP를 열까요?',
      detail: `${who.name || '대표'}님 장부를 마지막 백업 시점 모습으로 이 PC에서 엽니다. 고친 것은 다시 이어지면 클라우드와 맞춰 올립니다.`,
    });
    if (ans.response !== 0) return { ok: false };
    const r = OC.rowsFromSafe(new LS.LedgerSafe({ dir: safeDir() }), safeKey(), st.chains.map((c) => c.chain));
    if (!r.ok) return { ok: false, error: r.message };
    return { ok: true, rows: r.rows, at: r.at, who: { uid: who.uid, name: who.name, loginId: '' } };
  }));
}
// 대표가 로그인해 있으면 30분마다 새 기록만 가져온다(사슬이 끊겼으면 알림)
setInterval(() => {
  try {
    const st = safeState();
    if (st.ok && st.owner && st.unlocked) safeBackup('auto').then((r) => { if (r && !r.ok && r.message) notify('장부 금고 백업이 멈췄어요', r.message); }).catch(() => {});
    else staffCopyMaybe('timer');
  } catch {
    /* 다음 차례에 */
  }
}, 30 * 60 * 1000);

// ---------- 내 ERP 연결·내 AI(2.0) ----------
function connPublic() {
  const st = CONN.publicState(connBook);
  return { ...st, activeConn: conn ? { id: conn.id, name: conn.name, legacy: !!conn.legacy } : null, moduleOn: M.enabled(mods, 'erp') };
}
// 회사 ERP 서버 함수 주소를 쓰는 설정(옛 연결·확장 설치일 때만)
function erpServerConfig() {
  return { ...config, aiEndpoint: conn ? config.erpAiFunction : '' };
}
function aiKeysBook() {
  const uid = profileUid();
  if (!uid || !routineCipher || !routineCipher.available()) {
    aiKeys = null;
    aiKeysUid = null;
    return null;
  }
  if (aiKeysUid !== uid) {
    const store = new ProfileStore({ baseDir: app.getPath('userData'), key: profileKey(profileBase(), uid), cipher: routineCipher });
    aiKeys = new AiKeyBook({ load: () => store.read('aikeys', () => null), save: (d) => store.write('aikeys', d) });
    aiKeysUid = uid;
  }
  return aiKeys;
}
// 지금 쓸 AI. 키는 이 메인 프로세스 안에서만 쓰고 화면으로 보내지 않는다.
function aiNow() {
  const b = aiKeysBook();
  if (!b) {
    if (conn && conn.legacy && erpOn()) return { ok: true, provider: 'erp_server' }; // 옛 연결: 옮기는 동안 그 ERP 서버 AI 그대로
    if (profileUid() && !(routineCipher && routineCipher.available())) return { ok: false, code: 'no_ai', message: '이 PC에서는 암호화 저장을 쓸 수 없어 API 키를 둘 수 없어요.' };
    return { ok: false, code: 'no_ai', message: erpOn() ? 'ERP에 로그인하면 내 AI(회사 API 키) 설정이 열려요.' : '본인 확인(Windows Hello)을 마치면 내 AI(회사 API 키) 설정이 열려요.' };
  }
  const cur = b.current({ allowErpServer: !!conn });
  if (!cur.ok && cur.code === 'no_ai' && !b.d.provider && conn && conn.legacy) return { ok: true, provider: 'erp_server' };
  return cur;
}
function aiKeysState() {
  const b = aiKeysBook();
  const now = aiNow();
  return {
    ok: !!b,
    message: b ? '' : now.message,
    providers: AD.publicProviders(),
    keys: b ? b.publicState() : null,
    current: { ok: now.ok, provider: now.provider || null, model: now.model || '', message: now.ok ? '' : now.message },
    erpServerAllowed: !!conn,
    legacy: !!(conn && conn.legacy),
  };
}

// ---------- 이 PC 사용자 프로필(ERP 없이 쓸 때, 1.0) ----------
function profileState() {
  if (erpOn()) return { kind: 'erp', ready: !!profileUid() };
  return { kind: 'local', ready: localConfirmed, label: localConfirmed ? '이 PC 사용자' : '본인 확인 전' };
}
function onProfileChanged() {
  if (!erpOn() && vault) vault.setLocalUser(localConfirmed ? { id: LOCAL_ID(), label: '이 PC 사용자', base: 'local' } : null);
  routines();
  tasksBook();
  sendRoutines();
  sendToShell('tasks-user', { ok: !!taskBook });
  sendToShell('profile', profileState());
  sendToShell('aikeys', aiKeysState());
}
async function confirmLocal() {
  if (erpOn()) return { ok: false, message: 'ERP를 쓰는 동안에는 ERP 로그인으로 보관함·작업이 열려요.' };
  if (localConfirmed) return { ok: true };
  // 개발 중 리눅스 시험용(설치본에서는 쓰지 않음)
  const devOk = !app.isPackaged && process.env.ERPAI_DEV_LOCAL_OK === '1';
  const r = devOk ? { status: 'verified' } : await windowsHello({ mode: 'verify', message: 'ERP AI Browser에서 이 PC 사용자의 보관함·작업을 열려면 본인 확인이 필요해요' });
  if (r.status !== 'verified') {
    const why = r.status === 'unavailable' ? 'Windows Hello를 쓸 수 없는 PC예요. 보관함·작업 저장은 ERP·회계 모듈을 켜고 ERP에 로그인하면 써요. 지금 대화는 이 창에만 남아요.' : r.status === 'canceled' ? '본인 확인을 취소했어요.' : 'Windows 본인 확인을 마치지 못했어요.';
    return { ok: false, status: r.status, message: why };
  }
  localConfirmed = true;
  onProfileChanged();
  return { ok: true };
}
function closeLocal() {
  if (!localConfirmed) return;
  localConfirmed = false;
  onProfileChanged();
}
function aiCtx(request) {
  return { mods, request, profileId: profileUid(), companyId: erpWatcher ? erpWatcher.companyId() : null, ai: aiNow() };
}

function toggleSidebar() {
  sidebarOpen = !sidebarOpen;
  sendToShell('sidebar', sidebarOpen);
  layout();
}

// ---------- 크롬 같은 기본 동작(2.0.1) ----------
// 찾기(Ctrl+F): 셸의 찾기 줄에 쓴 글을 지금 탭에서 찾는다. 탭을 바꾸면 닫는다.
let findOpen = false;
let findTabId = null;
let findText = '';
function openFind() {
  if (!tabs || (guard && guard.locked)) return;
  const t = tabs.active();
  if (!t || t.error) return;
  findTabId = t.id;
  if (!findOpen) { findOpen = true; layout(); }
  focusShell(); // 웹 탭이 키보드를 쥐고 있으면 찾기 칸에 글이 안 들어간다
  sendToShell('find-open', { text: findText });
}
function focusShell() {
  if (shellView && !shellView.webContents.isDestroyed()) shellView.webContents.focus();
}
function closeFind() {
  const t = tabs && tabs.tabs.get(findTabId);
  if (t) try { t.view.webContents.stopFindInPage('clearSelection'); } catch { /* 닫힌 탭 */ }
  if (t && tabs.activeId === t.id && findOpen) t.view.webContents.focus(); // 키보드를 페이지로 돌려준다
  findTabId = null;
  if (findOpen) { findOpen = false; layout(); }
  sendToShell('find-close');
}
function findQuery(req) {
  const t = tabs && tabs.tabs.get(findTabId);
  if (!findOpen || !t) return;
  const text = String((req && req.text) || '').slice(0, 300);
  const wc = t.view.webContents;
  if (!text) { findText = ''; wc.stopFindInPage('clearSelection'); sendToShell('find-result', { active: 0, matches: 0, final: true }); return; }
  const next = text === findText && !!(req && req.next);
  findText = text;
  wc.findInPage(text, { forward: !(req && req.back), findNext: !next });
}

// 확대·축소(Ctrl + / - / 0). 같은 사이트 탭은 Chromium이 함께 맞춘다(이번 실행 동안).
function zoomActive(dir) {
  const t = tabs && tabs.active();
  if (!t) return;
  const wc = t.view.webContents;
  wc.setZoomFactor(BB.zoomNext(wc.getZoomFactor(), dir));
  setTimeout(() => tabs && tabs._emit(), 50);
}

// 인쇄(Ctrl+P): Windows 인쇄 창을 연다. 잠금 중에는 안 됨.
function printActive() {
  if (guard && guard.locked) return;
  const t = tabs && tabs.active();
  if (!t || t.error) return;
  t.view.webContents.print({ silent: false, printBackground: true }, (ok, why) => {
    if (!ok && why && why !== 'cancelled' && why !== 'Print job canceled') sendToShell('toast', '인쇄하지 못했어요. 프린터 연결을 확인해 주세요.');
  });
}

// 탭 아이콘: 탭의 세션으로 받아 작은 data: 그림으로(셸은 인터넷에서 그림을 받지 않는다)
const faviconCache = new Map();
async function loadFavicon(tab, urls) {
  const url = BB.pickFavicon(urls);
  if (!url || !tabs || !tabs.tabs.has(tab.id)) return;
  let data = faviconCache.get(url);
  if (data === undefined) {
    data = null;
    if (/^data:image\//i.test(url)) {
      const m = /^data:(image\/[a-z0-9.+-]+)(;base64)?,(.*)$/i.exec(url);
      if (m) data = BB.faviconDataUrl(m[1], m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])));
    } else {
      const ses = session.fromPartition(tab.kind === 'erp' ? ERP_PARTITION : WEB_PARTITION);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await ses.fetch(url, { signal: ctl.signal, credentials: 'omit' });
        const len = Number(r.headers.get('content-length') || 0);
        if (r.ok && !(len > BB.FAVICON_MAX)) {
          const chunks = [];
          let size = 0;
          const reader = r.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > BB.FAVICON_MAX) { reader.cancel().catch(() => {}); chunks.length = 0; break; }
            chunks.push(value);
          }
          if (chunks.length) data = BB.faviconDataUrl(r.headers.get('content-type'), Buffer.concat(chunks.map((c) => Buffer.from(c))));
        }
      } catch { /* 못 받으면 아이콘 없이 */ } finally { clearTimeout(timer); }
    }
    if (faviconCache.size > 300) faviconCache.clear();
    faviconCache.set(url, data);
  }
  if (!tabs || !tabs.tabs.has(tab.id)) return;
  tab.favicon = data;
  try { tab.faviconHost = new URL(tab.view.webContents.getURL()).host; } catch { tab.faviconHost = null; }
  tabs._emit();
}

// 웹 페이지 오른쪽 단추 메뉴(크롬의 기본 메뉴와 같은 자리). 잠금 중에는 띄우지 않는다.
function pageMenu(tab, params) {
  if (!win || !tabs || !tabs.tabs.has(tab.id) || (guard && guard.locked) || tabs.lockMode !== 'none') return;
  const wc = tab.view.webContents;
  const plan = BB.contextMenuPlan(params, {
    kind: tab.kind,
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    aiOn: !!aiNow().ok,
    locked: !!(guard && guard.locked),
  });
  if (!plan.length) return;
  const link = String(params.linkURL || '');
  const src = String(params.srcURL || '');
  const openNew = (u) => {
    if (!isWebUrl(u)) return;
    if (isErpAppUrl(u, config)) tabs.open(u, { fromKind: 'erp' });
    else tabs.createWebTab(u, { activate: false, openerId: tab.id });
  };
  const act = {
    'link-new-tab': () => openNew(link),
    'link-copy': () => clipboard.writeText(link),
    'image-new-tab': () => openNew(src),
    'image-save': () => wc.downloadURL(src),
    'image-copy': () => wc.copyImageAt(params.x, params.y),
    undo: () => wc.undo(),
    cut: () => wc.cut(),
    copy: () => wc.copy(),
    paste: () => wc.paste(),
    'select-all': () => wc.selectAll(),
    'ask-ai': () => {
      const text = BB.askAiText(params.selectionText);
      if (!text) return;
      if (!sidebarOpen) toggleSidebar();
      focusShell();
      sendToShell('ai-prefill', text); // 질문 칸에 넣기만 한다. 보내기는 사용자가 누름(가명 처리·동의는 지금 길 그대로)
    },
    back: () => wc.navigationHistory.goBack(),
    forward: () => wc.navigationHistory.goForward(),
    reload: () => wc.reload(),
    find: () => { tabs.activate(tab.id); openFind(); },
    print: () => { tabs.activate(tab.id); printActive(); },
  };
  const template = plan.map((it) => (it.type === 'separator' ? { type: 'separator' } : {
    label: it.label,
    enabled: it.enabled,
    click: () => { if (guard && guard.locked) return; if (tabs.tabs.has(tab.id) && act[it.id]) act[it.id](); },
  }));
  Menu.buildFromTemplate(template).popup({ window: win });
}

function sendToShell(channel, payload) {
  if (shellView && !shellView.webContents.isDestroyed()) shellView.webContents.send(channel, payload);
}

// ---------- 로그인 지우기 ----------
// ERP 로그인만 지운다(ERP 파티션). 일반 탭은 그대로.
async function clearErpLogin() {
  if (erpPopups) erpPopups.closeAll(); // 떼어 낸 ERP 보조 창도 닫는다(0.9.1)
  await session.fromPartition(ERP_PARTITION).clearStorageData();
  try { ERPREM.write(app.getPath('userData'), null); } catch { /* 없으면 그만 */ }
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
  if (!erpOn() && tabs.lockMode === 'none' && !tabs.active()) tabs.createWebTab('about:blank'); // ERP 없이 쓸 때 탭이 하나도 없지 않게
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
      if (pcsecUi) pcsecUi.setHidden(mode !== 'none'); // PC 보안 점검 창도 잠금 중에는 숨김
      if (mode !== 'none' && findOpen) closeFind(); // 찾기 줄도 닫는다(2.0.1)
      layout();
    },
    clearErp: async () => (erpOn() ? clearErpLogin() : closeLocal()),
    clearWeb: clearWebLogins,
    erpEnabled: erpOn,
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
  // 2.0.1: 연결 실패 안내 [다시 시도], 찾기 줄, 확대 표시 누르면 100%, 닫은 탭 다시 열기
  on('nav:retry', (id) => tabs.retry(Number(id)));
  on('find:open', () => openFind());
  on('find:query', (req) => findQuery(req && typeof req === 'object' ? req : {}));
  on('find:close', () => closeFind());
  on('zoom:reset', () => zoomActive(0));
  on('tab:reopen', () => tabs.reopenClosed());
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
  on('start-tabs:menu', (pos) => { startTabsMenu(pos).catch(() => {}); });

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
    // 투자·운용 화면(2026-12-18 초안): 업종이 맞고 모듈이 켜져 있을 때만 그 화면에 맞는 설명·점검 규칙(F1~F5)을 쓴다.
    const fundScreen = (want === 'explain_erp' || want === 'reconcile') && page && fundOn() && FUND.isFundScreen(page.text);
    const fundTab = fundScreen ? fundCtx().tab : null;
    if (want === 'explain_erp') {
      // 화면 종류(목록·입력·서식·계산표·대사표)에 맞게 먼저 말할 것을 붙인다.
      question = EG.explainHint(page.text, fy) + (fundScreen ? FUND.explainHint(page.text, fundTab) : '') + (userQ ? `\n질문: ${userQ}` : '');
    } else if (want === 'reconcile') {
      mode = 'chat';
      question = fundScreen ? FUND.reconcileQuestion(page.text, userQ, fy, fundTab) : EG.reconcileQuestion(page.text, userQ, fy);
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
    const module = want === 'tax_step' ? 'tax' : fundScreen ? 'fund' : ['explain_erp', 'compare', 'reconcile'].includes(want) ? 'erp' : 'core';
    return askVia({ module, mode, question: question.slice(0, 4000), page, erpPage, tabKind: target ? target.kind : null });
  });

  // 신고 안내(홈택스·위택스): 세목 목록, 지금 탭이 홈택스·위택스인지, 목표 글에 맞는 세목
  const taxOff = () => (M.enabled(mods, 'tax') ? null : { ok: false, message: '세무 실무 모듈이 꺼져 있어요. ⚙ 모듈에서 켜 주세요.' });
  handle('guide:list', () => {
    if (taxOff()) return { ...taxOff(), taxes: [] };
    const t = tabs.active();
    const url = t ? t.view.webContents.getURL() : '';
    const hit = TG.match(t ? t.view.webContents.getTitle() : '');
    const inErp = erpConfirmed(); // 양도·상속·증여는 ERP 로그인 뒤에만(0.6.4)
    const taxes = TG.list().filter((x) => inErp || x.id !== 'asset');
    const suggest = hit ? (hit.group === 'asset' ? (inErp ? 'asset' : null) : hit.id) : inErp ? 'asset' : null;
    return { taxes, site: TG.taxSiteOf(url), suggest: suggest || (taxes[0] && taxes[0].id) };
  });
  handle('guide:get', (id) => {
    if (taxOff()) return taxOff();
    const t = TG.get(String(id || ''));
    if (t && t.group === 'asset' && !erpConfirmed()) return { ok: false, message: 'ERP에 로그인하면 양도·상속·증여 안내를 볼 수 있어요.' };
    return t ? { ok: true, id: t.id, name: t.name, site: t.site, markdown: TG.toMarkdown(t) } : { ok: false, message: '그 세목 안내가 없어요.' };
  });
  // 양도·상속·증여 통합 메뉴: 세목 → 신고 유형 → 경로·기한·단계·첨부·확인할 것 (이 PC 안 정리본, AI로 보내지 않음)
  // 양도·상속·증여 메뉴는 ERP 로그인이 확인된 뒤에만(0.6.4)
  const assetLocked = () => taxOff() || (erpConfirmed() ? null : { ok: false, locked: true, message: 'ERP에 로그인하면 양도·상속·증여 메뉴를 쓸 수 있어요.' });
  handle('asset:menu', () => assetLocked() || AT.menu());
  handle('asset:view', (req) => assetLocked() || AT.view(String(req?.tax || ''), String(req?.type || '')) || null);
  handle('asset:due', (req) => {
    if (assetLocked()) return assetLocked();
    const r = AT.dueDate(String(req?.tax || ''), String(req?.type || ''), String(req?.date || ''));
    if (!r.ok) return r;
    return { ...r, daysLeft: AT.daysLeft(r.date, localToday()) };
  });
  handle('asset:goal', (req) => (erpConfirmed() ? AT.agentGoal(String(req?.tax || ''), String(req?.type || '')) : ''));

  // 투자·운용(2026-12-18 초안): 업종이 투자·자산운용이고 회사 ERP에 그 메뉴가 있을 때만. 계산·전표는 ERP 화면에서.
  const fundLocked = () => (fundOn() ? null : { ok: false, locked: true, message: '이 회사 ERP에는 투자·운용 메뉴가 없어요.' });
  handle('fund:menu', () => fundLocked() || { ok: true, ...FUND.menu(), tab: fundCtx().tab });
  handle('fund:open', async (req) => {
    if (fundLocked()) return fundLocked();
    const erp = tabs.erp();
    if (!erp) return { ok: false, message: 'ERP 탭이 열려 있지 않아요.' };
    tabs.activate(erp.id);
    let r = null;
    try { r = await erp.view.webContents.executeJavaScript(FUND.openScript(String(req?.tab || '')), true); } catch { r = null; }
    setTimeout(() => erpWatcher && erpWatcher.check(), 500);
    return r && r.ok ? { ok: true } : { ok: false, message: 'ERP에서 투자·운용 화면을 열지 못했어요. 쉬운 화면이거나 이 메뉴 권한이 꺼져 있는지 ERP에서 확인해 주세요.' };
  });

  // PC 보안 점검 창(코어 보호). 이 PC를 읽기만 하고, 결과는 밖으로 보내지 않는다.
  on('pcsec:open', () => { if (pcsecUi) pcsecUi.open(); });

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
    { const g = aiGate.before(aiCtx({ module: 'core', mode: 'chat' })); if (!g.ok) return g; } // AI 문(1.0)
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

  // ---------- 코어와 모듈(1.0) ----------
  handle('modules:get', () => ({ modules: M.publicState(mods, indList()), erp: erpOn(), profile: profileState() }));
  handle('modules:set', async (req) => {
    const id = String(req?.id || '');
    if (M.IND_IDS.includes(id) && !indList().includes(id)) return { ok: false, message: '이 회사에는 없는 모듈이에요.' }; // 업종 묶음 모듈은 업종이 맞을 때만
    let r;
    try {
      r = M.toggle(mods, id, !!req?.on);
    } catch (err) {
      return { ok: false, message: err.message || String(err) };
    }
    if (!r.changed) return { ok: true, modules: M.publicState(mods, indList()) };
    if (r.restart && win) {
      const ask = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'ERP AI Browser',
        message: `ERP·회계 모듈을 ${r.mods[id] ? '켜려면' : '끄려면'} 브라우저를 다시 시작해야 해요.`,
        detail: r.mods[id] ? 'ERP 고정 탭이 다시 생기고, ERP 로그인으로 보관함·작업이 열려요.' : 'ERP 탭 없이 시작하고, 보관함·작업은 Windows 본인 확인 뒤 이 PC 사용자 것으로 열려요. ERP 사용자의 보관함·작업은 지우지 않고 그대로 둬요.',
        buttons: ['다시 시작', '취소'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (ask.response !== 0) return { ok: false, canceled: true, modules: M.publicState(mods, indList()) };
    }
    try {
      mods = M.save(app.getPath('userData'), r.mods);
    } catch (err) {
      return { ok: false, message: `저장하지 못했어요: ${err.message || err}` };
    }
    if (r.restart) {
      closingChecked = true;
      app.relaunch();
      app.exit(0);
      return { ok: true };
    }
    sendToShell('modules', { modules: M.publicState(mods, indList()), erp: erpOn(), profile: profileState() });
    return { ok: true, modules: M.publicState(mods, indList()) };
  });
  handle('profile:confirm', () => confirmLocal());
  handle('profile:close', () => { closeLocal(); return { ok: true }; });

  // AI 문(1.0): 사전 고지 확인, 국외 처리 동의로 멈춘 회사 다시 확인
  handle('ai:gate', (req) => aiGate.state(aiCtx(req || {})));
  handle('ai:notice-ack', () => aiGate.ack(profileUid(), aiNow().provider || 'anthropic'));
  handle('ai:recheck', () => aiGate.recheck(erpWatcher ? erpWatcher.companyId() : null));

  // ---------- 내 ERP 연결(2.0): 회사 자기 ERP 주소·Supabase 주소·공개 키 ----------
  const restartFor = async (message, detail) => {
    if (!win) return true;
    const ask = await dialog.showMessageBox(win, { type: 'question', title: 'ERP AI Browser', message, detail, buttons: ['다시 시작', '나중에'], defaultId: 0, cancelId: 1, noLink: true });
    if (ask.response !== 0) return false;
    closingChecked = true;
    app.relaunch();
    app.exit(0);
    return true;
  };
  handle('conn:get', () => connPublic());
  handle('conn:test', async (req) => CONN.test(req && typeof req === 'object' ? req : {}));
  handle('conn:save', async (req) => {
    const r = CONN.upsert(connBook, req && typeof req === 'object' ? req : {});
    if (!r.ok) return { ok: false, errors: r.errors };
    let book = r.book;
    const switching = !conn || conn.id !== r.conn.id || conn.erpUrl !== r.conn.erpUrl || conn.supabaseUrl !== r.conn.supabaseUrl || conn.publishableKey !== r.conn.publishableKey;
    if (req && req.activate) book = CONN.activate(book, r.conn.id).book;
    try {
      connBook = CONN.save(app.getPath('userData'), book);
    } catch (err) {
      return { ok: false, errors: [`저장하지 못했어요: ${err.message || err}`] };
    }
    if (req && req.activate && switching) {
      // 다른 ERP로 바꾸면 앞 ERP의 로그인 저장소를 지우고 다시 시작한다(두 회사의 로그인이 섞이지 않게).
      const go = await restartFor('우리 회사 ERP로 바꾸려면 브라우저를 다시 시작해야 해요.', `${r.conn.name} (${r.conn.erpUrl})\n앞 ERP의 로그인은 지워요. 보관함·작업은 지우지 않아요.`);
      if (go) await session.fromPartition(ERP_PARTITION).clearStorageData().catch(() => {});
      return { ok: true, restarted: go, connection: connPublic() };
    }
    return { ok: true, connection: connPublic() };
  });
  handle('conn:activate', async (id) => {
    const r = CONN.activate(connBook, String(id || ''));
    if (!r.ok) return { ok: false, errors: ['그 연결이 없어요.'] };
    if (!r.changed) return { ok: true, connection: connPublic() };
    connBook = CONN.save(app.getPath('userData'), r.book);
    await session.fromPartition(ERP_PARTITION).clearStorageData().catch(() => {});
    const go = await restartFor('다른 회사 ERP로 바꾸려면 브라우저를 다시 시작해야 해요.', '앞 ERP의 로그인은 지웠어요.');
    return { ok: true, restarted: go, connection: connPublic() };
  });
  handle('conn:remove', async (id) => {
    const wasActive = conn && conn.id === String(id || '');
    connBook = CONN.save(app.getPath('userData'), CONN.remove(connBook, String(id || '')));
    if (wasActive) {
      await session.fromPartition(ERP_PARTITION).clearStorageData().catch(() => {});
      await restartFor('지금 쓰던 ERP 연결을 지웠어요. 다시 시작하면 적용돼요.', '보관함·작업은 지우지 않아요.');
    }
    return { ok: true, connection: connPublic() };
  });
  // 처음 설치 도우미: 정해진 안내 사이트만 새 탭으로 연다(다른 주소는 받지 않음)
  const SETUP_SITES = { supabase: 'https://supabase.com/dashboard/projects', vercel: 'https://vercel.com/new', cloudflare: 'https://dash.cloudflare.com/?to=/:account/pages' };
  for (const id of AD.IDS) SETUP_SITES[`key-${id}`] = AD.PROVIDERS[id].console;
  on('conn:open-site', (k) => { const u = SETUP_SITES[String(k || '')]; if (u) tabs.createWebTab(u); });

  // ---------- 설치 묶음 파일(2.0): 운영사가 서명한 ERP 묶음을 검사해 회사 설정을 넣고 회사 Vercel·Supabase에 ----------
  handle('bundle:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'ERP 설치 묶음 파일 고르기', filters: [{ name: 'ERP 설치 묶음', extensions: ['erpbundle'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    let text;
    try {
      if (fs.statSync(r.filePaths[0]).size > 90 * 1024 * 1024) return { ok: false, message: '묶음 파일이 너무 커요.' };
      text = fs.readFileSync(r.filePaths[0], 'utf8');
    } catch (err) {
      return { ok: false, message: `파일을 읽지 못했어요: ${err.message || err}` };
    }
    const trust = await bundleTrust();
    const v = BUNDLE.verify(text, trust);
    bundleLoaded = v.ok ? v : null;
    if (!v.ok && trust.fetched !== 'ok' && !v.signed) return { ...v, message: `${v.message} (운영사 지문 목록을 받지 못했어요: 인터넷 연결을 확인해 주세요)` };
    return v.ok ? { ok: true, version: v.version, schema: v.schema, built: v.built, keyId: v.keyId, via: v.via, fingerprint: v.fingerprint, files: v.files.length } : v;
  });
  handle('bundle:unpack', (req) => {
    if (!bundleLoaded) return { ok: false, message: '먼저 묶음 파일을 골라 주세요.' };
    const c = bundleTarget(req);
    if (!c.ok) return c;
    const nice = String(c.value.name || 'ERP').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);
    const dir = path.join(app.getPath('documents'), 'ERP 설치 묶음', `${nice}-${bundleLoaded.version}`);
    try {
      const r = BUNDLE.unpack(bundleLoaded, c.value, dir, { siteUrl: c.value.erpUrl || '' });
      shell.openPath(dir);
      return r;
    } catch (err) {
      return { ok: false, message: `풀지 못했어요: ${err.message || err}` };
    }
  });
  handle('bundle:deploy', async (req) => {
    if (!bundleLoaded) return { ok: false, message: '먼저 묶음 파일을 골라 주세요.' };
    const c = bundleTarget(req);
    if (!c.ok) return c;
    // 토큰은 이 요청 한 번만 쓰고 버린다(저장·기록 안 함)
    return BUNDLE.deployVercel({ token: String(req?.token || ''), project: String(req?.project || ''), teamId: String(req?.teamId || ''), v: bundleLoaded, conn: c.value });
  });
  handle('bundle:sql', async (req) => {
    if (!bundleLoaded) return { ok: false, message: '먼저 묶음 파일을 골라 주세요.' };
    const c = bundleTarget(req);
    if (!c.ok) return c;
    // 이미 설치된 DB면 돌리지 않는다(처음 설치 전용)
    try {
      const r = await fetch(`${c.value.supabaseUrl}/rest/v1/rpc/instance_status`, { method: 'POST', headers: { apikey: c.value.publishableKey, 'Content-Type': 'application/json' }, body: '{}' });
      if (r.ok) return { ok: false, message: '이 DB에는 이미 ERP가 설치돼 있어요. 업데이트는 업데이트 SQL로 해요.' };
    } catch (err) {
      return { ok: false, message: `회사 Supabase에 닿지 못했어요: ${err.message || err}` };
    }
    return BUNDLE.runInstallSql({ token: String(req?.token || ''), conn: c.value, v: bundleLoaded });
  });

  // ---------- 내 AI(2.0): 회사가 계약한 AI 회사와 API 키 ----------
  handle('aikeys:get', () => aiKeysState());
  handle('aikeys:test', async (req) => {
    const provider = String(req?.provider || '');
    const key = req && typeof req.key === 'string' && req.key.trim() ? req.key : aiKeys ? aiKeys.key(provider) : null;
    if (!key) return { ok: false, message: '키를 넣어 주세요.' };
    return AD.listModels(provider, key);
  });
  handle('aikeys:set', (req) => {
    const b = aiKeysBook();
    if (!b) return { ok: false, message: aiNow().message };
    const r = b.setKey(String(req?.provider || ''), String(req?.key || ''), { model: String(req?.model || ''), overseasAck: req?.overseasAck === true });
    if (r.ok) sendToShell('aikeys', aiKeysState());
    return r.ok ? { ok: true, state: aiKeysState() } : r;
  });
  handle('aikeys:model', (req) => { const b = aiKeysBook(); if (!b) return { ok: false, message: aiNow().message }; const r = b.setModel(String(req?.provider || ''), String(req?.model || '')); if (r.ok) sendToShell('aikeys', aiKeysState()); return r.ok ? { ok: true, state: aiKeysState() } : r; });
  handle('aikeys:use', (p) => { const b = aiKeysBook(); if (!b) return { ok: false, message: aiNow().message }; const r = b.use(String(p || '')); refreshQuota(true); if (r.ok) sendToShell('aikeys', aiKeysState()); return r.ok ? { ok: true, state: aiKeysState() } : r; });
  // ---------- 장부 금고(2.0): 지울 수 없는 변경 사슬을 대표 PC에 암호화 사본으로 ----------
  handle('safe:state', () => safeState());
  handle('safe:create', (req) => safeCreate(!!req?.shares));
  handle('safe:confirm', (req) => safeConfirm(String(req?.typed || '')));
  handle('safe:unlock', (req) => safeUnlock(Array.isArray(req?.phrases) ? req.phrases.map(String).slice(0, 3) : []));
  handle('safe:backup', () => safeBackup('manual'));
  handle('safe:anchor', (req) => setAnchorOn(!!req?.on));
  handle('safe:staffcopies', (req) => setStaffCopiesOn(!!req?.on));
  handle('safe:copysync', () => { staffCopyMaybe('manual'); return { ok: true }; });
  on('safe:open-copy-folder', () => { const d = staffCopyDir(); if (d) { fs.mkdirSync(d, { recursive: true }); shell.openPath(d); } });
  on('safe:open-folder', () => { const d = safeDir(); if (d) { fs.mkdirSync(d, { recursive: true }); shell.openPath(d); } });
  handle('aikeys:clear', (p) => { const b = aiKeysBook(); if (!b) return { ok: false, message: aiNow().message }; b.clear(String(p || '')); sendToShell('aikeys', aiKeysState()); return { ok: true, state: aiKeysState() }; });

  // 일반 업무 모듈(1.0): 끌어다 놓은 파일을 이 PC에서 읽어 요약·표를 만든다(AI로 보내지 않음)
  handle('docs:read', async (req) => {
    if (!M.enabled(mods, 'docs')) return { ok: false, message: '일반 업무 모듈이 꺼져 있어요. 설정 > 모듈에서 켜 주세요.' };
    const name = String(req?.name || '').slice(0, 200);
    const buf = req && req.data ? Buffer.from(req.data) : null;
    if (!buf) return { ok: false, message: '파일을 읽지 못했어요.' };
    try {
      const r = await DOCS.analyze(name, buf);
      if (r.ok) lastDocs.set(r.id, r);
      while (lastDocs.size > 10) lastDocs.delete(lastDocs.keys().next().value);
      return r.ok ? DOCS.publicResult(r) : r;
    } catch (err) {
      return { ok: false, message: `파일을 읽지 못했어요: ${err.message || err}` };
    }
  });
  handle('docs:excel', async (id) => {
    const r = lastDocs.get(String(id || ''));
    if (!r || !r.tables.length) return { ok: false, message: '엑셀로 저장할 표가 없어요.' };
    return saveXlsx(r.tables.map((t) => ({ name: t.name, rows: t.rows })), r.name.replace(/\.[^.]+$/, ''), 'web', 0);
  });
  // AI로 더 자세히 요약(ERP·회계 모듈을 켜고 로그인했을 때만, AI 문을 지남)
  handle('docs:ai', async (req) => {
    const r = lastDocs.get(String(req?.id || ''));
    if (!r) return { ok: false, message: '다시 끌어다 놓아 주세요.' };
    return askVia({ module: 'docs', mode: 'summarize', question: String(req?.question || '').slice(0, 2000), page: { url: '', title: r.name, text: EG.maskRrn(DOCS.textForAi(r, config.maxPageChars || 20000)) }, tabKind: 'web' });
  });

  // 세무 실무 모듈(1.0): 홈택스 세목별 신고 절차 도움말(이 PC 안의 정리본, AI로 보내지 않음)
  handle('help:list', () => (M.enabled(mods, 'tax') ? { ok: true, items: HELP.list(), source: HELP.SOURCE } : { ok: false, message: '세무 실무 모듈이 꺼져 있어요. 설정 > 모듈에서 켜 주세요.' }));
  handle('help:get', (id) => {
    if (!M.enabled(mods, 'tax')) return { ok: false, message: '세무 실무 모듈이 꺼져 있어요.' };
    const h = HELP.get(String(id || ''));
    return h ? { ok: true, ...h } : { ok: false, message: '그 세목 도움말이 없어요.' };
  });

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
  const uid = profileUid();
  if (!uid || !routineCipher || !routineCipher.available()) {
    routineBook = null;
    routineUid = null;
    return null;
  }
  if (routineUid !== uid) {
    const store = new ProfileStore({ baseDir: app.getPath('userData'), key: profileKey(profileBase(), uid), cipher: routineCipher });
    routineBook = new RoutineBook({ load: () => store.read('routines', () => null), save: (d) => store.write('routines', d) });
    routineUid = uid;
  }
  return routineBook;
}
// ---------- AI 도우미 작업(0.9.0) ----------
function tasksBook() {
  const uid = profileUid();
  if (!uid || !routineCipher || !routineCipher.available()) {
    taskBook = null;
    taskUid = null;
    return null;
  }
  if (taskUid !== uid) {
    const store = new ProfileStore({ baseDir: app.getPath('userData'), key: profileKey(profileBase(), uid), cipher: routineCipher });
    taskBook = new TaskBook({ load: () => store.read('tasks', () => null), save: (d) => store.write('tasks', d) });
    taskUid = uid;
  }
  return taskBook;
}
function taskCall(fn) {
  const b = tasksBook();
  if (!b) return { ok: false, message: erpOn() ? 'ERP에 로그인하면 작업이 저장돼요. 지금 대화는 이 창에만 남아요.' : '본인 확인(Windows Hello)을 마치면 작업이 이 PC에 저장돼요. 지금 대화는 이 창에만 남아요.' };
  try {
    return { ok: true, data: fn(b) };
  } catch (err) {
    return { ok: false, message: err.message || String(err) };
  }
}

function routinesState() {
  const b = routines();
  if (!b) {
    const msg = !profileUid() ? (erpOn() ? 'ERP에 로그인하면 지시함을 쓸 수 있어요. 지시와 루틴은 ERP 사용자별로 이 PC에만 저장돼요.' : '본인 확인(Windows Hello)을 마치면 지시함을 쓸 수 있어요. 지시와 루틴은 이 PC 사용자별로 암호화해 저장돼요.') : '이 PC에서는 암호화 저장을 쓸 수 없어 지시함을 쓸 수 없어요.';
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
  { const a = aiNow(); if (!a.ok) return { ok: false, message: a.message }; }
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
      if (tab && isErpAppUrl(set.startUrl, config) && tab.view.webContents.getURL() !== set.startUrl) tab.view.webContents.loadURL(toErpHost(set.startUrl, config)).catch(() => {});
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

// 이 PC 시각의 오늘(YYYY-MM-DD)
function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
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
    // 읽기만 하는 도구: 결과는 다음 질문의 자료로 askVia(AI 문·가명 처리)를 지나 간다
    readTool: (action, tab) => runReadTool(action, {
      tables: () => readTables(tab.wc, tab.kind === 'erp' ? ERP_MAIN : ''),
      taxOn: M.enabled(mods, 'tax'),
      erpReady: erpConfirmed(),
      today: localToday(),
    }),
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
const smokeErrors = []; // 연기 시험 때 셸 화면 오류
const lastDocs = new Map(); // 끌어다 놓은 문서 결과(이번 실행, 메모리에만)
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

// ---------- 프로그램 정보(소유자 표시) ----------
const OWNER = {
  ko: '주식회사 원문당',
  en: 'Wonmundang Co., Ltd.',
  addrKo: '서울특별시 강서구',
  addrEn: 'Gangseo-gu, Seoul, Republic of Korea',
};
function showAbout() {
  const opts = {
    type: 'info',
    title: '이 프로그램 정보',
    message: `${app.getName()} ${app.getVersion()}`,
    detail: `만든 곳: ${OWNER.ko} (${OWNER.en})\n${OWNER.addrKo}\n${OWNER.addrEn}\n\n© 2026 ${OWNER.en}. All rights reserved.`,
    buttons: ['닫기'],
  };
  return win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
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
        { label: '주소창으로', accelerator: 'CmdOrCtrl+L', click: ok(() => { focusShell(); sendToShell('focus-address'); }) },
        { label: 'ERP 탭으로', accelerator: 'CmdOrCtrl+1', click: ok(() => { const id = tabs.erp() ? tabs.erpId : BB.tabIdForNumber(1, tabs.order); if (id) tabs.activate(id); }) },
        // 2.0.1: 크롬과 같은 단축키
        { label: '닫은 탭 다시 열기', accelerator: 'CmdOrCtrl+Shift+T', click: ok(() => { if (!tabs.reopenClosed()) sendToShell('toast', '다시 열 닫은 탭이 없어요.'); }) },
        { label: '다음 탭', accelerator: 'CmdOrCtrl+Tab', click: ok(() => { const id = BB.nextTabId(tabs.order, tabs.activeId, 1); if (id) tabs.activate(id); }) },
        { label: '이전 탭', accelerator: 'CmdOrCtrl+Shift+Tab', click: ok(() => { const id = BB.nextTabId(tabs.order, tabs.activeId, -1); if (id) tabs.activate(id); }) },
        ...[2, 3, 4, 5, 6, 7, 8].map((n) => ({ label: `${n}번째 탭`, accelerator: `CmdOrCtrl+${n}`, click: ok(() => { const id = BB.tabIdForNumber(n, tabs.order); if (id) tabs.activate(id); }) })),
        { label: '마지막 탭', accelerator: 'CmdOrCtrl+9', click: ok(() => { const id = BB.tabIdForNumber(9, tabs.order); if (id) tabs.activate(id); }) },
        { label: '이 페이지 북마크', accelerator: 'CmdOrCtrl+D', click: ok(() => sendToShell('bm-shortcut')) },
        { label: '인쇄…', accelerator: 'CmdOrCtrl+P', click: ok(() => printActive()) },
        { type: 'separator' },
        { role: 'quit', label: '끝내기' },
      ],
    },
    {
      label: '보기',
      submenu: [
        { label: '새로고침', accelerator: 'F5', click: ok(() => tabs.active()?.view.webContents.reload()) },
        { label: '새로고침 (Ctrl+R)', accelerator: 'CmdOrCtrl+R', click: ok(() => tabs.active()?.view.webContents.reload()) },
        { label: '캐시 없이 새로고침', accelerator: 'CmdOrCtrl+Shift+R', click: ok(() => tabs.active()?.view.webContents.reloadIgnoringCache()) },
        { label: '페이지에서 찾기', accelerator: 'CmdOrCtrl+F', click: ok(() => openFind()) },
        { label: '다음 찾기', accelerator: 'F3', click: ok(() => (findOpen ? findQuery({ text: findText, next: true }) : openFind())) },
        { label: '이전 찾기', accelerator: 'Shift+F3', click: ok(() => findOpen && findQuery({ text: findText, next: true, back: true })) },
        { label: '확대', accelerator: 'CmdOrCtrl+=', click: ok(() => zoomActive(1)) },
        { label: '축소', accelerator: 'CmdOrCtrl+-', click: ok(() => zoomActive(-1)) },
        { label: '원래 크기 (100%)', accelerator: 'CmdOrCtrl+0', click: ok(() => zoomActive(0)) },
        {
          label: '같은 동작의 다른 단축키',
          submenu: [
            { label: '확대 (Ctrl+Shift+=)', accelerator: 'CmdOrCtrl+Plus', click: ok(() => zoomActive(1)) },
            { label: '확대 (숫자판 +)', accelerator: 'CmdOrCtrl+numadd', click: ok(() => zoomActive(1)) },
            { label: '축소 (숫자판 -)', accelerator: 'CmdOrCtrl+numsub', click: ok(() => zoomActive(-1)) },
            { label: '원래 크기 (숫자판 0)', accelerator: 'CmdOrCtrl+num0', click: ok(() => zoomActive(0)) },
            { label: '다음 찾기 (Ctrl+G)', accelerator: 'CmdOrCtrl+G', click: ok(() => (findOpen ? findQuery({ text: findText, next: true }) : openFind())) },
            { label: '이전 찾기 (Ctrl+Shift+G)', accelerator: 'CmdOrCtrl+Shift+G', click: ok(() => findOpen && findQuery({ text: findText, next: true, back: true })) },
            { label: '캐시 없이 새로고침 (Ctrl+F5)', accelerator: 'CmdOrCtrl+F5', click: ok(() => tabs.active()?.view.webContents.reloadIgnoringCache()) },
            { label: '다음 탭 (Ctrl+PageDown)', accelerator: 'CmdOrCtrl+PageDown', click: ok(() => { const id = BB.nextTabId(tabs.order, tabs.activeId, 1); if (id) tabs.activate(id); }) },
            { label: '이전 탭 (Ctrl+PageUp)', accelerator: 'CmdOrCtrl+PageUp', click: ok(() => { const id = BB.nextTabId(tabs.order, tabs.activeId, -1); if (id) tabs.activate(id); }) },
          ],
        },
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
    {
      label: '도움말',
      submenu: [{ label: '이 프로그램 정보', click: () => showAbout() }],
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
    // 내 ERP 연결(2.0): 앱에는 운영사 주소가 없다. 회사가 등록한 연결을 설정에 입힌다(없으면 ERP 없이 시작).
    connBook = CONN.load(app.getPath('userData'));
    conn = CONN.active(connBook);
    config = CONN.applyToConfig(loadConfig(), conn);
    ES.configure({ sessionKeys: config.erpSessionKeys });
    mods = M.load(app.getPath('userData'));
    // 시험·개발용: ERPAI_MODULES="erp=0,docs=1"처럼 이번 실행만 덮어쓰기(설치본에서는 쓰지 않음)
    if (!app.isPackaged && process.env.ERPAI_MODULES) {
      const o = {};
      for (const kv of String(process.env.ERPAI_MODULES).split(',')) { const [k, v] = kv.split('='); if (k) o[k.trim()] = v !== '0'; }
      mods = M.normalize({ ...mods, ...o });
    }
    const noticeFile = path.join(app.getPath('userData'), 'ai-notice.json');
    aiGate = new AiGate({
      load: () => JSON.parse(fs.readFileSync(noticeFile, 'utf8')),
      save: (d) => fs.writeFileSync(noticeFile, JSON.stringify(d)),
    });
    vault = new VaultService({
      baseDir: app.getPath('userData'),
      config,
      // 개발 중 리눅스 시험용으로만 약한 암호화를 허용(설치본·Windows에서는 쓰지 않음)
      cipher: makeSafeStorageCipher(safeStorage, { allowWeak: !app.isPackaged && process.env.ERPAI_ALLOW_WEAK_CRYPTO === '1' }),
      getSession: () => (erpWatcher ? erpWatcher.session : null),
    });
    if (!erpOn()) vault.loginHint = '본인 확인(Windows Hello)을 마치면 이 PC 사용자의 북마크와 비밀번호 보관함을 쓸 수 있어요.';
    routineCipher = makeSafeStorageCipher(safeStorage, { allowWeak: !app.isPackaged && process.env.ERPAI_ALLOW_WEAK_CRYPTO === '1' });
    setInterval(routineTick, 30000);
    chatgpt = new ChatGptLink({
      dir: app.getPath('userData'),
      cipher: makeSafeStorageCipher(safeStorage, { allowWeak: !app.isPackaged && process.env.ERPAI_ALLOW_WEAK_CRYPTO === '1' }),
      openWindow: openChatGptWindow,
    });
    setupSessions();
    setupIpc();
    registerOfflineIpc();
    setupMenu();
    createWindow();
    // 개발 중 연기 시험(설치본에서는 쓰지 않음): 창을 띄운 뒤 탭 상태를 찍고 끝낸다
    if (!app.isPackaged && process.env.ERPAI_SMOKE) {
      setTimeout(async () => {
        const out = { modules: mods, erpTab: !!(tabs && tabs.erp()), tabs: tabs ? Array.from(tabs.tabs.values()).map((t) => t.kind) : [], erpWatcher: !!erpWatcher, guard: guard ? guard.state() : null, profile: profileState() };
        if (tabs && tabs.erp()) out.erpOffline = await tabs.erp().view.webContents.executeJavaScript(`(async () => ({ bridge: typeof window.erpaiOffline, keys: window.erpaiOffline ? Object.keys(window.erpaiOffline).join(',') : '', url: location.href.slice(0, 40), save: window.erpaiOffline ? await window.erpaiOffline.save('erp-off:x:y', '{}') : null, own: window.erpaiOffline ? [await window.erpaiOffline.save('erp-off:' + ${JSON.stringify(String(config.erpSupabaseUrl || ''))} + ':00000000-0000-4000-8000-000000000001', '{\"v\":1}'), await window.erpaiOffline.load('erp-off:' + ${JSON.stringify(String(config.erpSupabaseUrl || ''))} + ':00000000-0000-4000-8000-000000000001')] : null, off: typeof OFF === 'undefined' ? null : !!window.ERPOFF }))()`).catch((err) => String(err));
        const wt = tabs ? Array.from(tabs.tabs.values()).find((t) => t.kind === 'web') : null;
        if (wt) out.webOffline = await wt.view.webContents.executeJavaScript('typeof window.erpaiOffline').catch((err) => String(err));
        if (process.env.ERPAI_SMOKE === 'local') { out.confirm = await confirmLocal(); out.profileAfter = profileState(); out.tasks = !!tasksBook(); out.vault = vault.status(); }
        if (process.env.ERPAI_SMOKE_DOC) {
          const f = process.env.ERPAI_SMOKE_DOC;
          const r = await DOCS.analyze(path.basename(f), fs.readFileSync(f));
          out.doc = r.ok ? { meta: r.metaText, tables: r.tables.length } : r.message;
          // 셸 화면에서 끌어다 놓기와 같은 길(readDocs)로 한 번
          const b64 = fs.readFileSync(f).toString('base64');
          out.docUi = await shellView.webContents.executeJavaScript(`(async () => { const bin = atob(${JSON.stringify(b64)}); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); await readDocs([new File([u], ${JSON.stringify(path.basename(f))})]); const c = document.querySelector('.msg.doc'); return c ? { head: c.querySelector('.doc-head').textContent, rows: c.querySelectorAll('tr').length, label: c.querySelector('.local-label').textContent } : document.getElementById('log').innerText.slice(-300); })()`).catch((err) => String(err));
          out.helpUi = await shellView.webContents.executeJavaScript(`(async () => { await showHometaxHelp(); const c = document.querySelector('.msg.help'); return c ? { tabs: c.querySelectorAll('.help-tabs button').length, text: c.innerText.slice(0, 200) } : null; })()`).catch((err) => String(err));
        }
        if (process.env.ERPAI_SMOKE_SHOT) {
          for (const step of ['doc', 'help', 'modules']) {
            if (step === 'help') await shellView.webContents.executeJavaScript("(() => { const c = document.querySelector('.msg.help'); if (c) c.scrollIntoView(); })()").catch(() => {});
            if (step === 'doc') await shellView.webContents.executeJavaScript("(() => { const c = document.querySelector('.msg.doc'); if (c) c.scrollIntoView(); })()").catch(() => {});
            if (step === 'modules') await shellView.webContents.executeJavaScript("showPane('modules')").catch(() => {});
            await new Promise((r) => setTimeout(r, 600));
            const img = await shellView.webContents.capturePage();
            fs.writeFileSync(`${process.env.ERPAI_SMOKE_SHOT}-${step}.png`, img.toPNG());
          }
        }
        if (process.env.ERPAI_SMOKE_ASK) {
          out.askUi = await shellView.webContents.executeJavaScript("(async () => { await ask({ mode: 'chat', question: '안녕' }, '안녕'); const n = document.querySelector('.msg.notice'); return n ? n.innerText.slice(0, 160) : document.getElementById('log').innerText.slice(-200); })()").catch((err) => String(err));
        }
        out.shellErrors = smokeErrors;
        out.shellCheck = await shellView.webContents.executeJavaScript("({ noErp: document.body.classList.contains('no-erp'), logoutHidden: getComputedStyle(document.getElementById('logout')).display === 'none', who: document.getElementById('erp-who').textContent, modBtn: !!document.getElementById('modules-btn') })").catch((err) => String(err));
        out.gate = await askVia({ module: 'docs', mode: 'summarize', page: { title: 't', text: 'x' } });
        console.log('SMOKE ' + JSON.stringify(out));
        app.exit(0);
      }, Number(process.env.ERPAI_SMOKE_MS) || 4000);
    }
  });

  app.on('window-all-closed', () => app.quit());
}
