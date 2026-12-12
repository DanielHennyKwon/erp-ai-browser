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

// AI 답(간단한 마크다운)을 화면 요소로 그린다. HTML로 해석하지 않고 글자로만 넣는다.
const NUM_CELL = /^[-+△(]?[\d,.]+\)?\s*(원|%|건|명)?$/;
function inline(parent, text) {
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g);
  for (const p of parts) {
    if (!p) continue;
    if (/^\*\*[^*]+\*\*$/.test(p)) {
      const b = document.createElement('b');
      b.textContent = p.slice(2, -2);
      parent.appendChild(b);
    } else {
      parent.appendChild(document.createTextNode(p.replace(/`([^`]*)`/g, '$1')));
    }
  }
}
function renderMarkdown(el, src) {
  el.textContent = '';
  const L = String(src || '').split(/\r?\n/);
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  let tables = 0;
  for (let i = 0; i < L.length;) {
    const l = L[i];
    if (/^\s*$/.test(l)) { i++; continue; }
    let m;
    if ((m = /^(#{1,6})\s+(.*)/.exec(l))) {
      const h = document.createElement(m[1].length <= 2 ? 'h3' : 'h4');
      inline(h, m[2]);
      el.appendChild(h);
      i++;
      continue;
    }
    if (/^\s*\|/.test(l) && i + 1 < L.length && /^\s*\|?\s*:?-{2,}/.test(L[i + 1])) {
      const wrap = document.createElement('div');
      wrap.className = 'tbl';
      const table = document.createElement('table');
      const tr = document.createElement('tr');
      for (const c of cells(l)) { const th = document.createElement('th'); inline(th, c); tr.appendChild(th); }
      table.appendChild(tr);
      i += 2;
      while (i < L.length && /^\s*\|/.test(L[i])) {
        const r = document.createElement('tr');
        for (const c of cells(L[i])) {
          const td = document.createElement('td');
          if (NUM_CELL.test(c)) td.className = 'n';
          inline(td, c);
          r.appendChild(td);
        }
        table.appendChild(r);
        i++;
      }
      wrap.appendChild(table);
      el.appendChild(wrap);
      tables++;
      continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(l)) {
      const ordered = /^\s*\d+[.)]\s+/.test(l);
      const list = document.createElement(ordered ? 'ol' : 'ul');
      const re = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/;
      while (i < L.length && re.test(L[i])) {
        const li = document.createElement('li');
        inline(li, L[i].replace(re, ''));
        list.appendChild(li);
        i++;
      }
      el.appendChild(list);
      continue;
    }
    const p = document.createElement('p');
    inline(p, l);
    i++;
    while (i < L.length && !/^\s*$/.test(L[i]) && !/^(#{1,6}\s|\s*\||\s*[-*•]\s|\s*\d+[.)]\s)/.test(L[i])) {
      p.appendChild(document.createElement('br'));
      inline(p, L[i]);
      i++;
    }
    el.appendChild(p);
  }
  return tables;
}

function showAnswer(el, answer) {
  el.className = 'msg ai md';
  const body = document.createElement('div');
  const tables = renderMarkdown(body, answer || '(빈 답)');
  el.textContent = '';
  el.appendChild(body);
  const bar = document.createElement('div');
  bar.className = 'msg-actions';
  const copy = document.createElement('button');
  copy.textContent = '답 복사';
  copy.addEventListener('click', async () => {
    await api.copy(answer);
    copy.textContent = '복사했어요';
    setTimeout(() => { copy.textContent = '답 복사'; }, 1500);
  });
  bar.appendChild(copy);
  if (tables) {
    const xl = document.createElement('button');
    xl.textContent = tables > 1 ? `답의 표 ${tables}개 → 엑셀` : '답의 표 → 엑셀';
    xl.addEventListener('click', async () => showSaved(await api.answerToExcel(answer)));
    bar.appendChild(xl);
  }
  el.appendChild(bar);
}

// 엑셀 저장 결과 알림 (폴더 열기 단추)
function showSaved(res) {
  if (!res || res.canceled) return;
  if (!res.ok) { addMsg('note', res.message || '저장하지 못했습니다.'); return; }
  const el = addMsg('ok', `${res.message}\n${res.name}`);
  const open = document.createElement('button');
  open.textContent = '폴더 열기';
  open.style.marginLeft = '6px';
  open.addEventListener('click', () => api.showFile(res.path));
  el.appendChild(open);
}

async function ask(req, label) {
  addMsg('user', label);
  const pending = addMsg('ai', '…');
  setBusy(true);
  try {
    const res = await api.ask(req);
    if (res.ok) {
      showAnswer(pending, res.answer);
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
  for (const id of ['summarize', 'explain', 'compare', 'send']) $(id).disabled = b;
}

$('summarize').addEventListener('click', () => ask({ mode: 'summarize' }, '이 페이지 요약'));
$('explain').addEventListener('click', () => ask({ mode: 'explain_erp' }, 'ERP 화면 설명'));
$('compare').addEventListener('click', () => {
  const q = $('question').value.trim();
  $('question').value = '';
  ask({ mode: 'compare', question: q }, q ? `웹 ↔ ERP 비교: ${q}` : '웹 ↔ ERP 비교');
});
$('excel').addEventListener('click', async () => {
  $('excel').disabled = true;
  try {
    showSaved(await api.tablesToExcel());
  } catch (err) {
    addMsg('note', `오류: ${err.message || err}`);
  } finally {
    $('excel').disabled = false;
  }
});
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
