'use strict';
// 셸 화면: 탭 줄, 주소창, AI 옆 창을 그린다. 웹 페이지 내용에는 접근하지 않고 window.browserApi로만 일한다.
const api = window.browserApi;
const $ = (id) => document.getElementById(id);

let state = { activeId: null, tabs: [] };
let aiConnected = false;
let addressEditing = false;
let lastError = null;

// ---------- 탭 줄 ----------
function renderTabs() {
  const box = $('tabs');
  box.textContent = '';
  for (const t of state.tabs) {
    const el = document.createElement('div');
    el.className = `tab ${t.kind}` + (t.id === state.activeId ? ' active' : '') + (t.loading ? ' loading' : '');
    el.title = t.url || '';
    if (t.kind === 'erp') {
      const pin = document.createElement('span');
      pin.className = 'pin';
      pin.textContent = '📌';
      el.appendChild(pin);
    }
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = t.kind === 'erp' ? `ERP · ${t.title || ''}` : t.title || '새 탭';
    el.appendChild(title);
    if (t.kind !== 'erp') {
      const close = document.createElement('button');
      close.className = 'close';
      close.textContent = '×';
      close.title = '탭 닫기 (Ctrl+W)';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        api.closeTab(t.id);
      });
      el.appendChild(close);
    }
    el.addEventListener('click', () => api.activateTab(t.id));
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1 && t.kind !== 'erp') api.closeTab(t.id);
    });
    box.appendChild(el);
  }
}

function activeTab() {
  return state.tabs.find((t) => t.id === state.activeId) || null;
}

function renderToolbar() {
  const t = activeTab();
  $('back').disabled = !t || !t.canGoBack;
  $('forward').disabled = !t || !t.canGoForward;
  $('reload').textContent = t && t.loading ? '✕' : '⟳';
  $('reload').title = t && t.loading ? '멈추기' : '새로고침 (F5)';
  const zone = $('zone');
  zone.className = 'zone ' + (t ? t.kind : 'web');
  zone.textContent = t && t.kind === 'erp' ? 'ERP 전용' : '일반';
  if (!addressEditing) $('address').value = t && t.url !== 'about:blank' ? t.url || '' : '';
  const err = t && t.error ? `${t.id}:${t.error}` : null;
  if (err && err !== lastError) toast(`페이지를 열지 못했습니다: ${t.error}`);
  lastError = err;
}

api.onTabs((s) => {
  const prevActive = state.activeId;
  state = s;
  if (prevActive !== s.activeId) addressEditing = false;
  renderTabs();
  renderToolbar();
  const t = activeTab();
  if (t && t.url === 'about:blank' && prevActive !== s.activeId) focusAddress();
});

// ---------- 주소창·버튼 ----------
function focusAddress() {
  const a = $('address');
  a.focus();
  a.select();
}
$('address').addEventListener('focus', () => { addressEditing = true; });
$('address').addEventListener('blur', () => { addressEditing = false; renderToolbar(); });
$('address-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('address').value.trim();
  if (!v) return;
  addressEditing = false;
  api.go(v);
  $('address').blur();
});
$('new-tab').addEventListener('click', () => api.newTab());
$('back').addEventListener('click', () => api.back());
$('forward').addEventListener('click', () => api.forward());
$('reload').addEventListener('click', () => {
  const t = activeTab();
  if (t && t.loading) api.stop();
  else api.reload();
});
$('chrome').addEventListener('click', () => api.openInChrome());
$('logout').addEventListener('click', () => {
  if (confirm('이 브라우저에 저장된 ERP 로그인 정보를 지울까요? 일반 탭은 그대로 둡니다.')) api.erpLogout();
});
$('toggle-sidebar').addEventListener('click', () => api.toggleSidebar());
api.onFocusAddress(focusAddress);
api.onSidebar((open) => document.body.classList.toggle('no-sidebar', !open));

let toastTimer = null;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}
api.onToast(toast);

// ERP 로그인 상태: 회사 이름·사용자 이름 (토큰은 셸로 오지 않는다)
api.onErpSession((info) => {
  const el = $('erp-who');
  el.className = 'who ' + (info.state || '');
  el.textContent = info.label || '';
});

api.onInit((info) => {
  aiConnected = !!info.aiConnected;
  document.body.classList.toggle('no-sidebar', !info.sidebarOpen);
  $('ai-status').textContent = aiConnected ? '회사 AI 계정 · ERP 서버 경유' : 'AI 서버 연결 전';
  if (!aiConnected) {
    addMsg('note', 'AI 서버 함수가 아직 연결되지 않았습니다. 버튼을 누르면 어떤 글을 보낼지까지만 확인합니다.');
  }
});

// ---------- AI 옆 창 ----------
function addMsg(kind, text) {
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  el.textContent = text;
  $('log').appendChild(el);
  $('log').scrollTop = $('log').scrollHeight;
  return el;
}

async function ask(req, label) {
  addMsg('user', label);
  const pending = addMsg('ai', '…');
  setBusy(true);
  try {
    const res = await api.ask(req);
    if (res.ok) {
      pending.textContent = res.answer || '(빈 답)';
    } else if (res.notConnected) {
      pending.className = 'msg note';
      const s = res.sent || {};
      pending.textContent = s.chars
        ? `${res.message}\n보낼 내용: 「${s.title || s.url}」 글 ${s.chars.toLocaleString()}자`
        : res.message;
    } else {
      pending.className = 'msg note';
      pending.textContent = res.message || '실패했습니다.';
    }
  } catch (err) {
    pending.className = 'msg note';
    pending.textContent = `오류: ${err.message || err}`;
  } finally {
    setBusy(false);
  }
}

function setBusy(b) {
  for (const id of ['summarize', 'explain', 'send']) $(id).disabled = b;
}

$('summarize').addEventListener('click', () => ask({ mode: 'summarize' }, '이 페이지 요약'));
$('explain').addEventListener('click', () => ask({ mode: 'explain_erp' }, 'ERP 화면 설명'));
$('ask-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('question').value.trim();
  if (!q) return;
  $('question').value = '';
  ask({ mode: 'chat', question: q, includePage: $('include-page').checked }, q);
});
$('question').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('ask-form').requestSubmit();
  }
});
