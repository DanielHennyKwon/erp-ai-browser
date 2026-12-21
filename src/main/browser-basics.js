'use strict';
// 크롬에 익숙한 사람이 매일 누르는 기본 동작(2.0.1, 시범 전 작은 개선 8가지).
// 오른쪽 단추 메뉴, 찾기·확대·인쇄, 닫은 탭 다시 열기, 크롬 단축키, 탭 아이콘, 연결 실패 안내.
// Electron 없이도 시험할 수 있도록 정하는 일만 순수 함수로 둔다(실제 동작은 main.js·tabs.js).

// ---------- 연결 실패 안내 화면 ----------
// Chromium 오류 번호를 쉬운 말로. 오류 글을 그대로 보여 주지 않는다(번호만 작게).
const NET_ERRORS = [
  { codes: [-106], title: '인터넷에 연결되어 있지 않아요', detail: '랜선이나 와이파이 연결을 확인한 뒤 다시 시도해 주세요.' },
  { codes: [-105, -137], title: '사이트 주소를 찾지 못했어요', detail: '주소에 틀린 글자가 없는지 확인해 주세요. 맞다면 인터넷 연결이나 회사 네트워크(DNS)를 확인해 주세요.' },
  { codes: [-102], title: '사이트가 연결을 거부했어요', detail: '사이트가 잠시 멈췄거나 주소(포트)가 다를 수 있어요. 잠시 뒤 다시 시도해 주세요.' },
  { codes: [-7, -118], title: '사이트가 너무 오래 답하지 않아요', detail: '사이트가 바쁘거나 인터넷이 느릴 수 있어요. 잠시 뒤 다시 시도해 주세요.' },
  { codes: [-100, -101, -103, -324], title: '사이트와 연결이 끊어졌어요', detail: '다시 시도하면 대부분 열려요. 계속 안 되면 사이트 쪽 문제일 수 있어요.' },
  { codes: [-21], title: '네트워크가 바뀌었어요', detail: '와이파이·랜선이 바뀌는 중이었어요. 다시 시도해 주세요.' },
  { codes: [-109, -108], title: '사이트에 닿지 못했어요', detail: '회사 방화벽이나 네트워크 설정이 막고 있을 수 있어요.' },
  { codes: [-130, -111, -115, -127], title: '프록시 서버에 연결하지 못했어요', detail: 'Windows 프록시 설정을 확인하거나 전산 담당자에게 물어 주세요.' },
  { codes: [-310], title: '페이지가 계속 다른 곳으로 넘겨요', detail: '이 사이트의 로그인 정보가 꼬였을 수 있어요. 잠시 뒤 다시 시도하거나 이 사이트에서 로그아웃 후 다시 들어가 주세요.' },
  { codes: [-20], title: '이 브라우저가 막은 주소예요', detail: '업무 브라우저의 보호 규칙으로 열지 않았어요.' },
  { codes: [-312, -301], title: '열지 않는 주소예요', detail: '안전하지 않은 주소(포트·형식)라 브라우저가 열지 않았어요. 주소를 확인해 주세요.' },
];

function netErrorInfo(code, url) {
  const n = Number(code);
  let host = '';
  try { host = new URL(String(url || '')).host; } catch { /* 주소 없음 */ }
  // 인증서 오류(-200~-299): 그냥 넘어가기는 두지 않는다(가짜 사이트일 수 있음)
  if (n <= -200 && n > -300) {
    return { code: n, host, title: '안전한 연결을 확인하지 못했어요', detail: '사이트의 보안 인증서가 맞지 않아요. 가짜 사이트일 수 있어 열지 않았어요. PC 날짜·시간이 맞는지 확인하고, 계속되면 전산 담당자에게 알려 주세요.', retry: true, cert: true };
  }
  const hit = NET_ERRORS.find((e) => e.codes.includes(n));
  if (hit) return { code: n, host, title: hit.title, detail: hit.detail, retry: true, cert: false };
  return { code: n, host, title: '페이지를 열지 못했어요', detail: '잠시 뒤 다시 시도해 주세요. 계속 안 되면 주소를 확인해 주세요.', retry: true, cert: false };
}

// 탭 화면을 가리고 안내를 띄울 실패인지. -3(사용자·리다이렉트·다운로드로 멈춤)은 실패가 아니다.
function isShowableFailure(code, isMainFrame) {
  const n = Number(code);
  return !!isMainFrame && Number.isFinite(n) && n < 0 && n !== -3;
}

// ---------- 닫은 탭 다시 열기 ----------
// 최근 닫은 일반 탭 10개(주소·제목만). 화면 잠금·로그아웃·여러 사람 PC 지우기 때 비운다.
class ClosedTabs {
  constructor(max = 10) {
    this.max = max;
    this.list = [];
  }

  push(entry) {
    const url = String((entry && entry.url) || '');
    if (!/^https?:\/\//i.test(url)) return false; // 빈 탭·내부 화면은 기억하지 않는다
    this.list.push({ url, title: String((entry && entry.title) || '').slice(0, 200) });
    if (this.list.length > this.max) this.list.splice(0, this.list.length - this.max);
    return true;
  }

  pop() {
    return this.list.pop() || null;
  }

  clear() {
    this.list = [];
  }

  get size() {
    return this.list.length;
  }
}

// ---------- 크롬 단축키 ----------
// Ctrl+1은 지금처럼 ERP 탭(맨 왼쪽). Ctrl+2~8은 그 순서의 탭, Ctrl+9는 마지막 탭.
function tabIdForNumber(n, order) {
  const k = Number(n);
  if (!Array.isArray(order) || !order.length || !Number.isInteger(k) || k < 1 || k > 9) return null;
  if (k === 9) return order[order.length - 1];
  return order[k - 1] === undefined ? null : order[k - 1];
}

// Ctrl+Tab(다음)·Ctrl+Shift+Tab(이전). 끝에서 처음으로 돈다.
function nextTabId(order, activeId, dir) {
  if (!Array.isArray(order) || !order.length) return null;
  const i = order.indexOf(activeId);
  if (i < 0) return order[0];
  const step = dir < 0 ? -1 : 1;
  return order[(i + step + order.length) % order.length];
}

// ---------- 확대·축소 ----------
// 크롬과 같은 단계(%). 사이트별 기억은 Chromium이 같은 사이트끼리 맞춰 준다(이번 실행 동안).
const ZOOM_STEPS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

function zoomNext(factor, dir) {
  const pct = Math.round(Number(factor || 1) * 100);
  if (dir === 0) return 1;
  if (dir > 0) {
    const up = ZOOM_STEPS.find((s) => s > pct);
    return (up || ZOOM_STEPS[ZOOM_STEPS.length - 1]) / 100;
  }
  const down = [...ZOOM_STEPS].reverse().find((s) => s < pct);
  return (down || ZOOM_STEPS[0]) / 100;
}

// ---------- 탭 아이콘(파비콘) ----------
// 셸 화면이 인터넷에서 그림을 직접 받지 않게(CSP 그대로) main이 받아 작은 data: 주소로 넘긴다. 쿠키는 보내지 않는다.
const FAVICON_MAX = 64 * 1024;
const FAVICON_TYPES = new Set(['image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/gif', 'image/jpeg', 'image/webp', 'image/svg+xml', 'image/bmp']);

function pickFavicon(urls) {
  if (!Array.isArray(urls)) return null;
  const ok = urls.map(String).filter((u) => /^https?:\/\//i.test(u) || /^data:image\//i.test(u));
  // svg 아닌 것을 먼저(작고 흔함)
  return ok.find((u) => !/\.svg(\?|$)/i.test(u)) || ok[0] || null;
}

function faviconDataUrl(contentType, bytes) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!FAVICON_TYPES.has(type)) return null;
  if (!bytes || !bytes.length || bytes.length > FAVICON_MAX) return null;
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
}

// ---------- 웹 페이지 오른쪽 단추 메뉴 ----------
// Electron context-menu의 params로 어떤 줄을 보일지 정한다. 반환: [{ id, label, enabled } | { type: 'separator' }]
// ctx: { kind: 'erp'|'web', canGoBack, canGoForward, aiOn, locked }
function contextMenuPlan(params = {}, ctx = {}) {
  if (ctx.locked) return []; // 화면 잠금 중에는 메뉴를 띄우지 않는다
  const items = [];
  const sep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };
  const flags = params.editFlags || {};
  const sel = String(params.selectionText || '').trim();
  const link = /^https?:\/\//i.test(String(params.linkURL || '')) ? String(params.linkURL) : '';
  const img = params.mediaType === 'image' && /^(https?:|data:image\/)/i.test(String(params.srcURL || '')) ? String(params.srcURL) : '';
  const password = params.inputFieldType === 'password' || params.formControlType === 'input-password';

  if (link) {
    items.push({ id: 'link-new-tab', label: '링크를 새 탭에서 열기', enabled: true });
    items.push({ id: 'link-copy', label: '링크 주소 복사', enabled: true });
    sep();
  }
  if (img) {
    if (/^https?:/i.test(img)) items.push({ id: 'image-new-tab', label: '이미지를 새 탭에서 열기', enabled: true });
    items.push({ id: 'image-save', label: '이미지를 다른 이름으로 저장…', enabled: true });
    items.push({ id: 'image-copy', label: '이미지 복사', enabled: true });
    sep();
  }
  if (params.isEditable) {
    items.push({ id: 'undo', label: '실행 취소', enabled: !!flags.canUndo });
    sep();
    items.push({ id: 'cut', label: '잘라내기', enabled: !!flags.canCut });
    items.push({ id: 'copy', label: '복사', enabled: !!flags.canCopy && !password });
    items.push({ id: 'paste', label: '붙여넣기', enabled: !!flags.canPaste });
    items.push({ id: 'select-all', label: '모두 선택', enabled: !!flags.canSelectAll });
    sep();
  } else if (sel) {
    items.push({ id: 'copy', label: '복사', enabled: true });
    sep();
  }
  // 선택한 글을 AI 옆 창 질문 칸에 넣기(보내지는 않음). 비밀번호 칸 글은 넣지 않는다.
  if (sel && !password && ctx.aiOn) {
    items.push({ id: 'ask-ai', label: `AI에게 묻기: “${shorten(sel, 18)}”`, enabled: true });
    sep();
  }
  if (!link && !img && !params.isEditable && !sel) {
    items.push({ id: 'back', label: '뒤로', enabled: !!ctx.canGoBack });
    items.push({ id: 'forward', label: '앞으로', enabled: !!ctx.canGoForward });
    items.push({ id: 'reload', label: '새로고침', enabled: true });
    sep();
  }
  items.push({ id: 'find', label: '페이지에서 찾기… (Ctrl+F)', enabled: true });
  items.push({ id: 'print', label: '인쇄… (Ctrl+P)', enabled: true });
  while (items.length && items[items.length - 1].type === 'separator') items.pop();
  return items;
}

function shorten(text, n) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

// 선택한 글을 질문 칸에 넣을 때의 글(너무 길면 자름)
function askAiText(selection) {
  const t = String(selection || '').replace(/\r\n/g, '\n').trim().slice(0, 2000);
  return t ? `다음 글을 쉽게 설명해 줘:\n"${t}"` : '';
}

module.exports = {
  netErrorInfo,
  isShowableFailure,
  ClosedTabs,
  tabIdForNumber,
  nextTabId,
  ZOOM_STEPS,
  zoomNext,
  pickFavicon,
  faviconDataUrl,
  FAVICON_MAX,
  contextMenuPlan,
  askAiText,
};
