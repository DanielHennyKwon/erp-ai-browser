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
    el.className = `tab ${t.kind}` + (t.id === state.activeId ? ' active' : '') + (state.split && t.id === state.rightId ? ' right' : '') + (t.loading ? ' loading' : '') + (t.agent ? ' agent' : '') + (t.error ? ' failed' : '');
    el.title = t.url || '';
    el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', String(t.id === state.activeId));
    if (t.kind === 'erp') {
      const pin = document.createElement('span');
      pin.className = 'pin';
      pin.textContent = '📌';
      el.appendChild(pin);
    }
    // 탭 아이콘(2.0.1): main이 넘긴 data: 그림만 쓴다(셸은 인터넷에서 그림을 받지 않음)
    if (t.kind !== 'erp' || t.favicon) {
      if (t.favicon && /^data:image\//.test(t.favicon)) {
        const img = document.createElement('img');
        img.className = 'fav';
        img.alt = '';
        img.src = t.favicon;
        el.appendChild(img);
      } else if (!t.loading) {
        const dot = document.createElement('span');
        dot.className = 'fav blank';
        el.appendChild(dot);
      }
    }
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = t.kind === 'erp' ? `ERP · ${t.title || ''}` : t.title || '새 탭';
    el.appendChild(title);
    if (t.audible) {
      const snd = document.createElement('span');
      snd.className = 'audio';
      snd.textContent = '🔊';
      snd.title = '이 탭에서 소리가 나고 있어요';
      el.appendChild(snd);
    }
    if (t.agent) {
      const dot = document.createElement('span');
      dot.className = 'agent-dot';
      dot.textContent = 'AI';
      dot.title = 'AI가 이 탭에서 일하는 중';
      el.appendChild(dot);
    }
    if (t.kind !== 'erp') {
      const close = document.createElement('button');
      close.className = 'close';
      close.textContent = '×';
      close.title = '탭 닫기 (Ctrl+W)';
      close.setAttribute('aria-label', '탭 닫기');
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        api.closeTab(t.id);
      });
      el.appendChild(close);
    }
    el.addEventListener('click', () => api.activateTab(t.id));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      api.tabMenu(t.id, e.clientX, e.clientY);
    });
    // 일반 탭은 창 밖으로 끌어 놓으면 새 창으로 떼어 낸다(0.7.0)
    if (t.kind === 'web') {
      el.draggable = true;
      el.title = `${t.url || ''}\n창 밖으로 끌어 놓으면 새 창으로 떼어 내요`;
      el.addEventListener('dragstart', (e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', t.url || '');
      });
      el.addEventListener('dragend', () => api.tabDragEnd(t.id));
    }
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
  $('reload').setAttribute('aria-label', t && t.loading ? '멈추기' : '새로고침');
  const zone = $('zone');
  zone.className = 'zone ' + (t ? t.kind : 'web');
  zone.textContent = t && t.kind === 'erp' ? 'ERP 전용' : '일반';
  if (!addressEditing) $('address').value = t && t.url !== 'about:blank' ? t.url || '' : '';
  // 연결 실패는 탭 자리에 안내 화면으로 보여 준다(2.0.1). 2분할 오른쪽처럼 안 보이는 탭만 알림으로
  const err = t && t.error ? `${t.id}:${t.error.code}` : null;
  lastError = err;
  // 확대·축소 표시(100%가 아닐 때만)
  const zb = $('zoom-badge');
  zb.hidden = !t || !t.zoom || t.zoom === 100;
  if (!zb.hidden) zb.textContent = `${t.zoom}%`;
  updateAddrAi();
}

api.onTabs((s) => {
  const prevActive = state.activeId;
  state = s;
  if (prevActive !== s.activeId) addressEditing = false;
  renderTabs();
  renderToolbar();
  $('split-btn').classList.toggle('on', !!s.split);
  $('split-btn').textContent = s.split ? '◫ 2분할 끄기' : '◫ 2분할';
  $('split-shrink').hidden = !s.split;
  $('split-shrink').textContent = s.erpShrunk ? '▸ ERP 펴기' : '◂ ERP 접기';
  const t = activeTab();
  if (t && t.url === 'about:blank' && prevActive !== s.activeId) focusAddress();
});

// ---------- 주소창·버튼 ----------
function focusAddress() {
  const a = $('address');
  a.focus();
  a.select();
}
$('address').addEventListener('focus', () => { addressEditing = true; updateAddrAi(); });
$('address').addEventListener('blur', () => { addressEditing = false; renderToolbar(); setTimeout(updateAddrAi, 150); });

// ---------- 주소창에서 바로 AI에 묻기(2.0.1) ----------
// 주소가 아닌 글을 쓰면 [AI에게 묻기]가 보이고, Tab이나 그 단추로 AI 옆 창에 묻는다. Enter는 지금처럼 검색.
// main/policy.js isSearchInput과 같은 규칙이니 함께 고칠 것.
function isSearchText(input) {
  const text = String(input || '').trim();
  if (!text || text === 'about:blank') return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/\s/.test(text)) return false;
  const looksLikeHost = !/\s/.test(text) && (/^[^/]+\.[a-z]{2,}(?::\d+)?(\/.*)?$/i.test(text) || /^localhost(:\d+)?(\/.*)?$/i.test(text));
  return !looksLikeHost;
}
function updateAddrAi() {
  const a = $('address');
  const show = aiConnected && (document.activeElement === a || document.activeElement === $('addr-ai')) && addressEditing && isSearchText(a.value);
  $('addr-ai').hidden = !show;
}
function askFromAddress() {
  const q = $('address').value.trim();
  if (!isSearchText(q) || !aiConnected) return false;
  addressEditing = false;
  $('address').blur();
  renderToolbar();
  if (document.body.classList.contains('no-sidebar')) api.toggleSidebar();
  showPane('ask');
  $('question').value = q;
  $('ask-form').requestSubmit(); // 옆 창의 질문과 같은 길(가명 처리·AI 동의·맡기기 판단 그대로)
  return true;
}
$('address').addEventListener('input', updateAddrAi);
$('address').addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey && !e.isComposing && !$('addr-ai').hidden) {
    e.preventDefault();
    askFromAddress();
  }
});
$('addr-ai').addEventListener('mousedown', (e) => e.preventDefault()); // 누를 때 주소창 포커스를 잃지 않게
$('addr-ai').addEventListener('click', () => askFromAddress());
$('zoom-badge').addEventListener('click', () => api.zoomReset());

// ---------- 연결 실패 안내(2.0.1) ----------
api.onNetError((list) => {
  const box = $('neterror-box');
  box.textContent = '';
  for (const f of Array.isArray(list) ? list : []) {
    const info = f.info || {};
    const p = document.createElement('div');
    p.className = 'neterror';
    Object.assign(p.style, { left: `${f.bounds.x}px`, top: `${f.bounds.y}px`, width: `${f.bounds.width}px`, height: `${f.bounds.height}px` });
    const card = document.createElement('div');
    card.className = 'ne-card';
    const icon = document.createElement('div');
    icon.className = 'ne-icon';
    icon.textContent = info.cert ? '⚠' : '⌁';
    const h = document.createElement('h2');
    h.textContent = info.title || '페이지를 열지 못했어요';
    const host = document.createElement('p');
    host.className = 'ne-host';
    host.textContent = f.kind === 'erp' ? `ERP 화면 · ${info.host || ''}` : info.host || '';
    const d = document.createElement('p');
    d.className = 'ne-detail';
    d.textContent = info.detail || '';
    const btns = document.createElement('div');
    btns.className = 'ne-btns';
    const again = document.createElement('button');
    again.className = 'primary';
    again.textContent = '다시 시도';
    again.addEventListener('click', () => api.retry(f.id));
    btns.appendChild(again);
    if (f.kind !== 'erp') {
      const close = document.createElement('button');
      close.textContent = '탭 닫기';
      close.addEventListener('click', () => api.closeTab(f.id));
      btns.appendChild(close);
    }
    const code = document.createElement('div');
    code.className = 'ne-code';
    code.textContent = `오류 번호 ${info.code}`;
    card.append(icon, h, host, d, btns, code);
    p.appendChild(card);
    box.appendChild(p);
  }
});

// ---------- 페이지에서 찾기(2.0.1, Ctrl+F) ----------
let findTimer = null;
api.onFindOpen((st) => {
  $('findbar').hidden = false;
  const inp = $('find-input');
  if (st && st.text && !inp.value) inp.value = st.text;
  inp.focus();
  inp.select();
  if (inp.value) api.findQuery(inp.value, {});
});
api.onFindClose(() => {
  $('findbar').hidden = true;
  $('find-count').textContent = '';
  $('find-input').classList.remove('none');
});
api.onFindResult((r) => {
  if (!r) return;
  const v = $('find-input').value;
  $('find-count').textContent = v ? `${r.matches ? r.active : 0}/${r.matches}` : '';
  $('find-input').classList.toggle('none', !!v && r.final && r.matches === 0);
});
$('find-input').addEventListener('input', () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(() => api.findQuery($('find-input').value, {}), 120);
});
$('find-input').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); api.findClose(); }
});
$('findbar').addEventListener('submit', (e) => {
  e.preventDefault();
  api.findQuery($('find-input').value, { next: true, back: e.submitter === $('find-prev') });
});
$('find-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.shiftKey && !e.isComposing) { e.preventDefault(); api.findQuery($('find-input').value, { next: true, back: true }); }
});
$('find-next').addEventListener('click', () => api.findQuery($('find-input').value, { next: true }));
$('find-prev').addEventListener('click', () => api.findQuery($('find-input').value, { next: true, back: true }));
$('find-close').addEventListener('click', () => api.findClose());

// 오른쪽 단추 메뉴의 [AI에게 묻기]: 질문 칸에 넣기만 하고 보내지는 않는다
api.onAiPrefill((text) => {
  if (!text) return;
  showPane('ask');
  $('question').value = String(text);
  $('question').focus();
});
// Ctrl+D: 별 단추와 같은 길
api.onBmShortcut(() => { if (!$('star').disabled) $('star').click(); else toast('일반 탭의 웹 페이지에서 ERP 로그인 뒤에 북마크할 수 있어요.'); });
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
$('logout').addEventListener('click', () => {
  // 여러 사람이 쓰는 PC(0.9.1)면 구글 등도 함께 지울지 브라우저가 따로 물어요.
  if (guardState && guardState.sharedPc === true) api.erpLogout();
  else if (confirm('이 브라우저에 저장된 ERP 로그인 정보를 지울까요? 일반 탭은 그대로 둡니다.')) api.erpLogout();
});
$('toggle-sidebar').addEventListener('click', () => api.toggleSidebar());

// ---------- 화면 2분할(0.7.0) ----------
$('split-btn').addEventListener('click', () => api.splitToggle());
$('split-shrink').addEventListener('click', () => api.splitShrink());
$('erp-strip').addEventListener('click', () => api.splitShrink(false));
let splitInfo = null;
api.onSplit((info) => {
  splitInfo = info;
  const h = $('split-handle');
  const strip = $('erp-strip');
  strip.hidden = !(info && info.shrunk);
  if (info && info.shrunk) {
    h.hidden = true;
    strip.style.left = `${info.x}px`;
    strip.style.top = `${info.y}px`;
    strip.style.width = `${info.width}px`;
    strip.style.height = `${info.height}px`;
    return;
  }
  if (!info) { h.hidden = true; return; }
  h.hidden = false;
  h.style.left = `${info.x}px`;
  h.style.top = `${info.y}px`;
  h.style.width = `${info.width}px`;
  h.style.height = `${info.height}px`;
});
{
  const h = $('split-handle');
  let dragging = false;
  let last = 0;
  h.addEventListener('pointerdown', (e) => {
    if (!splitInfo) return;
    dragging = true;
    h.setPointerCapture(e.pointerId);
    h.classList.add('drag');
  });
  h.addEventListener('pointermove', (e) => {
    if (!dragging || !splitInfo) return;
    const now = Date.now();
    if (now - last < 30) return;
    last = now;
    api.splitRatio((e.clientX - splitInfo.contentX) / Math.max(1, splitInfo.contentWidth));
  });
  const stop = (e) => {
    if (!dragging) return;
    dragging = false;
    h.classList.remove('drag');
    if (splitInfo) api.splitRatio((e.clientX - splitInfo.contentX) / Math.max(1, splitInfo.contentWidth));
  };
  h.addEventListener('pointerup', stop);
  h.addEventListener('pointercancel', stop);
  h.addEventListener('dblclick', () => api.splitRatio(0.5));
}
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
// 회사별 ERP AI 남은 사용량(0.6.6). 내 AI 계정이나 운영자 계정으로 쓰면 서버가 show:false를 보내 숨긴다.
const won = (n) => Math.round(n).toLocaleString('ko-KR');
api.onAiQuota((q) => {
  const el = $('ai-quota');
  if (!q || !q.show) { el.hidden = true; return; }
  el.hidden = false;
  el.classList.toggle('over', !!q.over || q.remaining <= 0);
  el.classList.toggle('low', !q.over && q.remaining > 0 && q.remaining < q.limit * 0.2);
  el.textContent = q.remaining > 0 ? `AI 남은 ${won(q.remaining)}원` : 'AI 이번 달 한도 다 씀';
  el.title = `${q.month ? q.month.replace('-', '년 ') + '월 ' : '이번 달 '}ERP AI 사용 ${won(q.used)}원 / 한도 ${won(q.limit)}원. 한도를 넘으면 다음 달 1일까지 AI가 멈춰요(내 AI 계정을 연결하면 한도 없이 씀).`;
});
api.onErpSession((info) => {
  const el = $('erp-who');
  el.className = 'who ' + (info.state || '');
  el.textContent = info.label || '';
  // 양도·상속·증여 메뉴는 ERP 로그인이 확인된 뒤에만 보인다(0.6.4)
  $('asset-tax').hidden = !info.confirmed;
  if (!info.confirmed) for (const b of document.querySelectorAll('.msg.guide.asset')) b.remove();
  fundOk = !!info.fund;
  applyFundChip();
});
$('asset-tax').hidden = true;

// 투자·운용(2026-12-18 초안): 회사 ERP에 투자·운용 메뉴가 있고 업종이 투자·자산운용일 때만 보인다. 다른 회사로 바뀌면 흔적 없이 지운다.
let fundOk = false;
function applyFundChip() {
  const on = fundOk && (!window.moduleOn || window.moduleOn('fund'));
  $('fund-menu').hidden = !on;
  if (!on) for (const b of document.querySelectorAll('.msg.guide.fund')) b.remove();
}
api.onModules(() => setTimeout(applyFundChip, 0)); // 모듈 화면에서 끄고 켤 때
$('fund-menu').hidden = true;
async function showFund() {
  const m = await api.fundMenu();
  if (!m || !m.ok) { addMsg('note', (m && m.message) || '이 회사 ERP에는 투자·운용 메뉴가 없어요.'); return; }
  for (const b of document.querySelectorAll('.msg.guide.fund')) b.remove();
  const box = el('div', 'msg guide fund md');
  box.appendChild(el('div', 'guide-title', m.title));
  const list = el('div', 'fund-tabs');
  for (const t of m.tabs) {
    const b = el('button', 'asset-tax-btn' + (t.id === m.tab ? ' on' : ''));
    b.appendChild(el('b', '', t.name));
    b.appendChild(el('span', '', t.help));
    b.title = `ERP에서 투자·운용 > ${t.name} 열기`;
    b.addEventListener('click', async () => {
      b.disabled = true;
      const r = await api.fundOpen(t.id).catch((err) => ({ ok: false, message: String(err && err.message || err) }));
      b.disabled = false;
      if (!r.ok) { toast(r.message || '열지 못했어요'); return; }
      for (const x of list.children) x.classList.toggle('on', x === b);
    });
    list.appendChild(b);
  }
  box.appendChild(list);
  const act = el('div', 'guide-row');
  const ex = el('button', 'primary', '이 화면 설명');
  ex.title = 'ERP 탭에 띄운 투자·운용 화면을 AI가 설명해요(숫자는 ERP 계산 그대로)';
  ex.addEventListener('click', () => $('explain').click());
  const ck = el('button', '', '연결 점검 (F1~F5)');
  ck.title = m.rules.map((r) => `${r.id} ${r.name}`).join('\n');
  ck.addEventListener('click', () => $('reconcile').click());
  act.append(ex, ck);
  box.appendChild(act);
  box.appendChild(el('div', 'why', m.note));
  $('log').appendChild(box);
  box.scrollIntoView({ block: 'start' });
}
$('fund-menu').addEventListener('click', () => showFund().catch((err) => addMsg('note', `오류: ${err.message || err}`)));

// 2.0: 위쪽 AI 표시는 지금 쓰는 AI(회사 키로 PC에서 바로, 또는 옛 연결의 ERP 서버 AI)
const AI_NAMES = { anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini', erp_server: 'ERP 서버 AI' };
let aiCur = null;
function showAiStatus(cur) {
  aiCur = cur || null;
  aiConnected = !!(cur && cur.ok);
  const name = aiConnected ? AI_NAMES[cur.provider] || 'AI' : '';
  $('ai-status').textContent = aiConnected ? name : 'AI 연결 전';
  $('ai-status').title = !aiConnected
    ? (cur && cur.message) || '⚙ 설정 > 내 AI에서 회사 AI 키를 넣으면 써요'
    : cur.provider === 'erp_server'
      ? '옛 운영사 ERP 서버 AI(옮기기 전)'
      : `회사 키로 이 PC에서 ${name}에 바로${cur.model ? ` · ${cur.model}` : ''} · ERP 없이도`;
}
api.onInit((info) => {
  document.body.classList.toggle('no-sidebar', !info.sidebarOpen);
  showAiStatus(info.ai || (info.aiConnected ? { ok: true, provider: 'erp_server' } : null));
  api.chatgptState().then(renderChatGpt).catch(() => {});
  if (!aiConnected) {
    addMsg('note', 'AI가 아직 연결되지 않았어요. ⚙ 설정 > 내 AI에서 회사 AI 키를 넣으면 ERP 없이도 문서 요약·세무 도움말에서 AI를 쓸 수 있어요. 그전에는 어떤 글을 보낼지까지만 보여 줘요.');
  }
});
api.onAiKeys((st) => showAiStatus(st && st.current));

// ---------- 내 ChatGPT 구독(0.7.0) ----------
let cg = null;
let cgShowPanel = false;
async function fillModels(cur) {
  const sel = $('cg-model');
  const list = await api.chatgptModels().catch(() => []);
  sel.textContent = '';
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = '자동(목록 첫 모델)';
  sel.appendChild(auto);
  for (const m of list) {
    const o = document.createElement('option');
    o.value = m.slug;
    o.textContent = m.name && m.name !== m.slug ? `${m.name} (${m.slug})` : m.slug;
    sel.appendChild(o);
  }
  sel.value = list.some((m) => m.slug === cur) ? cur : '';
}
function renderChatGpt(st) {
  if (!st) return;
  const prev = cg;
  cg = st;
  const sel = $('ai-source-sel');
  // 0.7.1: 본사 AI는 Claude API만. 설정에서 허용한 경우에만 ChatGPT 선택이 보인다
  $('ai-source').hidden = !st.allowed;
  if (!st.allowed) { $('cg-panel').hidden = true; $('cg-inuse').hidden = true; return; }
  const using = st.connected && st.use && st.erp;
  sel.value = using || (cgShowPanel && !st.connected) ? 'chatgpt' : 'erp';
  sel.disabled = !st.erp || !st.available;
  sel.title = !st.erp ? 'ERP에 로그인하면 고를 수 있어요' : !st.available ? '이 PC에서 안전하게 저장할 수 없어 쓸 수 없어요' : '';
  $('cg-inuse').hidden = !using;
  $('cg-panel').hidden = !(st.erp && (using || cgShowPanel));
  $('cg-off').hidden = st.connected;
  $('cg-on').hidden = !st.connected;
  $('cg-connect').disabled = st.connecting;
  $('cg-connect').textContent = st.connecting ? 'OpenAI 창에서 로그인해 주세요…' : 'Continue with ChatGPT';
  $('cg-cancel').hidden = !st.connecting;
  $('cg-who').textContent = st.connected ? `ChatGPT 연결됨${st.email ? `: ${st.email}` : ''}` : '';
  if (st.needsLogin && !st.connecting) $('cg-msg').textContent = 'ChatGPT 연결이 끝났어요. 다시 연결해 주세요.';
  if (using) {
    $('ai-status').textContent = 'ChatGPT';
    $('ai-status').title = '내 ChatGPT 구독 · 이 PC에서 OpenAI로 바로';
  } else showAiStatus(aiCur);
  if (st.connected && (!prev || !prev.connected || prev.email !== st.email)) fillModels(st.model);
  if (using && !st.welcomed && !document.querySelector('.msg.cg-welcome')) {
    const el = addMsg('note cg-welcome', '이제 AI 옆 창의 질문은 ChatGPT 구독 사용량에서 나가요. ERP AI 사용량에는 잡히지 않아요. 이 앱이 쓸 수 있는 양은 ChatGPT 설정 > 사용량에서 정할 수 있어요.');
    const ok = document.createElement('button');
    ok.textContent = '알겠어요';
    ok.style.marginLeft = '6px';
    ok.addEventListener('click', () => { api.chatgptWelcomed(); el.remove(); });
    el.appendChild(ok);
  }
}
api.onChatGpt(renderChatGpt);
$('ai-source-sel').addEventListener('change', async (e) => {
  $('cg-msg').textContent = '';
  if (e.target.value === 'chatgpt') {
    cgShowPanel = true;
    if (cg && cg.connected) await api.chatgptUse(true);
    else renderChatGpt(cg);
  } else {
    cgShowPanel = false;
    if (cg && cg.connected) await api.chatgptUse(false);
    else renderChatGpt(cg);
  }
});
$('cg-connect').addEventListener('click', async () => {
  $('cg-msg').textContent = '';
  const r = await api.chatgptConnect();
  if (!r.ok && !r.canceled) $('cg-msg').textContent = r.message || '연결하지 못했어요.';
  else if (r.ok) $('cg-msg').textContent = '';
});
$('cg-cancel').addEventListener('click', () => api.chatgptCancel());
$('cg-disconnect').addEventListener('click', async () => {
  if (!confirm('이 PC의 ChatGPT 연결을 끊을까요? 다시 쓰려면 Continue with ChatGPT로 다시 연결하면 돼요.')) return;
  cgShowPanel = false;
  await api.chatgptDisconnect();
});
$('cg-model').addEventListener('change', (e) => api.chatgptModel(e.target.value));
$('cg-usage').addEventListener('click', () => api.chatgptUsage());
$('cg-usage2').addEventListener('click', () => api.chatgptUsage());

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

// '열어 줘·눌러 줘·입력해 줘'처럼 화면을 실제로 움직이라는 요청인지
const ACTION_RE = /(열어|눌러|클릭|들어가|입력해|적어\s?줘|채워|골라\s?줘|선택해|체크해|이동해|가\s?줘|넘어가|찾아서\s?(열|눌|들어|보여)|다운로드해|내려받아|검색해\s?줘|스크롤|넘겨\s?줘|닫아\s?줘|펼쳐|켜\s?줘|꺼\s?줘|보내\s?줘|작성해|답장해|읽음\s?처리|옮겨\s?줘|지워\s?줘|삭제해)/;
function isActionRequest(q) {
  return ACTION_RE.test(String(q || ''));
}

function showAnswer(el, answer, handoff, route) {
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
  if (handoff) {
    const go = document.createElement('button');
    go.textContent = '✦ AI가 직접 하기';
    go.title = '이 요청을 [맡기기]로 넘겨 AI가 탭에서 실제로 누르고 입력합니다. 누르기 전에 여쭤봅니다.';
    go.addEventListener('click', () => startAgent(handoff));
    bar.appendChild(go);
  }
  if (tables) {
    const xl = document.createElement('button');
    xl.textContent = tables > 1 ? `답의 표 ${tables}개 → 엑셀` : '답의 표 → 엑셀';
    xl.addEventListener('click', async () => showSaved(await api.answerToExcel(answer)));
    bar.appendChild(xl);
  }
  el.appendChild(bar);
  // AI 기본법 제31조 제2항: AI가 만든 결과임을 답마다 표시(1.0)
  const lab = document.createElement('div');
  lab.className = 'ai-label';
  // 2.0: 회사가 고른 AI 회사 이름과 처리 장소(회사 계약 키로 이 PC에서 바로 갔는지)
  const who = route && route.provider ? ({ anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini' }[route.provider] || 'AI') : 'AI';
  lab.textContent = `AI 생성 (${who}) · 검토 전 참고 자료${route && route.where ? ` · 처리: ${route.where}${route.via === 'direct' ? ' · 회사 키로 직접' : ''}` : ''}`;
  el.appendChild(lab);
}

// 엑셀 저장 결과 알림 (폴더 열기 단추)
function showSaved(res) {
  if (!res || res.canceled) return;
  if (!res.ok) { addMsg('note', res.message || '저장하지 못했습니다.'); return; }
  fileCard({ name: res.name, path: res.path, text: res.message });
  persist({ role: 'file', name: res.name, path: res.path, text: res.message || '' });
}

async function ask(req, label, again) {
  let pending = again;
  if (!pending) {
    addMsg('user', label);
    persist({ role: 'user', text: label });
    pending = addMsg('ai', '…');
  }
  setBusy(true);
  try {
    const res = await api.ask(req);
    // AI 문(1.0): 처음 쓸 때 생성형 AI 사용 안내, 국외 처리 동의로 멈춘 회사, 꺼진 모듈
    if (!res.ok && window.handleGate && window.handleGate(pending, res, () => ask(req, label, pending))) return;
    if (res.ok) {
      showAnswer(pending, res.answer, req.mode === 'chat' ? req.question : '', res.route);
      persist({ role: 'ai', text: res.answer || '' });
    } else if (res.notConnected) {
      pending.className = 'msg note';
      const s = res.sent || {};
      pending.textContent = s.chars
        ? `${res.message}\n보낼 내용: 「${s.title || s.url}」 글 ${s.chars.toLocaleString()}자`
        : res.message;
    } else {
      pending.className = 'msg note';
      pending.textContent = res.message || '실패했습니다.';
      if (res.usageUrl) {
        const b = document.createElement('button');
        b.className = 'primary';
        b.textContent = 'Manage usage';
        b.style.marginLeft = '6px';
        b.addEventListener('click', () => api.chatgptUsage());
        pending.appendChild(b);
      }
    }
  } catch (err) {
    pending.className = 'msg note';
    pending.textContent = `오류: ${err.message || err}`;
  } finally {
    setBusy(false);
    if (pending.className === 'msg note' && pending.textContent) persist({ role: 'note', text: pending.textContent.slice(0, 2000) });
  }
}

function setBusy(b) {
  for (const id of ['summarize', 'explain', 'compare', 'reconcile', 'send']) $(id).disabled = b;
}

$('summarize').addEventListener('click', () => ask({ mode: 'summarize' }, '이 페이지 요약'));
$('explain').addEventListener('click', () => ask({ mode: 'explain_erp' }, 'ERP 화면 설명'));
$('compare').addEventListener('click', () => {
  const q = $('question').value.trim();
  $('question').value = '';
  ask({ mode: 'compare', question: q }, q ? `웹 ↔ ERP 비교: ${q}` : '웹 ↔ ERP 비교');
});
$('reconcile').addEventListener('click', () => {
  const q = $('question').value.trim();
  $('question').value = '';
  ask({ mode: 'reconcile', question: q }, q ? `연결 점검: ${q}` : '연결 점검 (ERP 화면)');
});

// ---------- 신고 안내(홈택스·위택스) ----------
// 안내 글은 이 PC 안의 정리본을 보여 줄 뿐 AI로 보내지 않는다. [이 화면 몇 단계?]를 누를 때만 지금 탭 글과 함께 AI에게 묻는다.
async function showTaxGuide() {
  const info = await api.guideList();
  const box = el('div', 'msg guide md');
  box.appendChild(el('div', 'guide-title', '신고 안내 · 세목을 고르세요'));
  const row = el('div', 'guide-row');
  const sel = document.createElement('select');
  for (const t of info.taxes) {
    const o = document.createElement('option');
    o.value = t.id;
    o.textContent = t.name;
    sel.appendChild(o);
  }
  if (info.suggest) sel.value = info.suggest;
  const show = el('button', 'primary', '안내 보기');
  row.append(sel, show);
  box.appendChild(row);
  const row2 = el('div', 'guide-row');
  const step = el('button', '', '✦ 이 화면 몇 단계? (AI)');
  step.title = '지금 탭의 홈택스·위택스 화면 글과 고른 세목 안내를 AI에게 보내 지금 단계와 다음에 누를 곳을 묻습니다';
  step.disabled = !info.site;
  const openH = el('button', 'ghost', '홈택스 열기');
  const openW = el('button', 'ghost', '위택스 열기');
  row2.append(step, openH, openW);
  box.appendChild(row2);
  box.appendChild(el('div', 'why', info.site ? `지금 탭: ${info.site === 'wetax' ? '위택스' : '홈택스'}` : '홈택스·위택스 탭을 보면서 누르면 AI가 지금 화면이 몇 단계인지 알려 줘요.'));
  const out = el('div', 'guide-body');
  box.appendChild(out);
  $('log').appendChild(box);
  $('log').scrollTop = $('log').scrollHeight;

  show.addEventListener('click', async () => {
    if (sel.value === 'asset') { box.remove(); showAssetTax(); return; }
    const g = await api.guideGet(sel.value);
    out.textContent = '';
    if (!g.ok) { out.textContent = g.message || '안내를 찾지 못했어요.'; return; }
    renderMarkdown(out, g.markdown);
    $('log').scrollTop = $('log').scrollHeight;
  });
  step.addEventListener('click', () => {
    const q = $('question').value.trim();
    $('question').value = '';
    const name = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent : '';
    ask({ mode: 'tax_step', taxId: sel.value, question: q }, `${name} · 이 화면 몇 단계?` + (q ? ` ${q}` : ''));
  });
  openH.addEventListener('click', () => api.guideOpen('hometax'));
  openW.addEventListener('click', () => api.guideOpen('wetax'));
}
// ---------- 양도·상속·증여 통합 메뉴 ----------
// 세목 → 신고 유형을 고르면 홈택스 경로·기한·단계(체크)·첨부서류·확인할 것을 보여 준다. 이 PC 안 정리본이라 AI로 보내지 않는다.
// 단계·첨부 체크는 이 창(이 PC)에만 기억한다. 개인 정보는 넣지 않는다.
const ASSET_LEVEL = { 오류: 'bad', 경고: 'warn', 정보: 'info' };
function assetChecks(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch (_) { return new Set(); }
}
function saveAssetChecks(key, set) {
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch (_) { /* 무시 */ }
}
async function showAssetTax(taxId, typeId) {
  const menu = await api.assetMenu();
  if (!menu || menu.locked) { addMsg('note', (menu && menu.message) || 'ERP에 로그인하면 양도·상속·증여 메뉴를 쓸 수 있어요.'); return; }
  const box = el('div', 'msg guide asset md');
  box.appendChild(el('div', 'guide-title', '양도·상속·증여 신고 도우미'));
  const taxRow = el('div', 'asset-taxes');
  const typeSel = document.createElement('select');
  const body = el('div', 'asset-body');
  let cur = { tax: taxId || menu[0].id, type: typeId || '' };

  function fillTypes() {
    const t = menu.find((x) => x.id === cur.tax) || menu[0];
    typeSel.textContent = '';
    for (const ty of t.types) {
      const o = document.createElement('option');
      o.value = ty.id;
      o.textContent = ty.name;
      typeSel.appendChild(o);
    }
    if (!t.types.some((x) => x.id === cur.type)) cur.type = t.types[0].id;
    typeSel.value = cur.type;
    for (const b of taxRow.children) b.classList.toggle('on', b.dataset.id === cur.tax);
  }

  for (const t of menu) {
    const b = el('button', 'asset-tax-btn');
    b.dataset.id = t.id;
    b.appendChild(el('b', '', t.name));
    b.appendChild(el('span', '', t.summary));
    b.addEventListener('click', () => { cur = { tax: t.id, type: '' }; fillTypes(); render(); });
    taxRow.appendChild(b);
  }
  const typeRow = el('div', 'guide-row');
  typeRow.append(el('span', 'small', '신고 유형'), typeSel);
  typeSel.addEventListener('change', () => { cur.type = typeSel.value; render(); });
  box.append(taxRow, typeRow, body);
  $('log').appendChild(box);

  async function render() {
    const v = await api.assetView(cur.tax, cur.type);
    body.textContent = '';
    if (!v) { body.textContent = '안내를 찾지 못했어요.'; return; }
    const sec = (title) => { const h = el('h4', '', title); body.appendChild(h); return h; };

    sec('홈택스 메뉴');
    body.appendChild(el('div', 'asset-path', v.path));

    sec('신고 기한');
    body.appendChild(el('div', 'why', v.dueText));
    const dueRow = el('div', 'guide-row');
    const date = document.createElement('input');
    date.type = 'date';
    const calc = el('button', '', '기한 계산');
    const dueOut = el('div', 'asset-due');
    dueRow.append(el('span', 'small', v.eventLabel), date, calc);
    body.append(dueRow, dueOut);
    calc.addEventListener('click', async () => {
      const r = await api.assetDue(v.tax, v.type, date.value);
      dueOut.textContent = '';
      if (!r.ok) { dueOut.textContent = r.message; return; }
      const left = r.daysLeft;
      const tag = left == null ? '' : left > 0 ? ` (D-${left})` : left === 0 ? ' (오늘까지)' : ` (${-left}일 지남, 기한후신고 대상인지 확인)`;
      dueOut.appendChild(el('b', left != null && left < 0 ? 'late' : '', `${r.date}까지${tag}`));
      if (r.shifted) dueOut.appendChild(el('div', 'why', `원래 기한 ${r.base}이 주말이나 공휴일이라 다음 영업일로 옮겼어요.`));
      dueOut.appendChild(el('div', 'why', r.note));
    });

    const key = `asset:${v.tax}:${v.type}`;
    const done = assetChecks(key);
    sec('화면 단계');
    const ol = el('ol', 'asset-steps');
    v.steps.forEach((s, i) => {
      const li = el('li', s.user ? 'user' : '');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = done.has(`s${i}`);
      cb.addEventListener('change', () => { cb.checked ? done.add(`s${i}`) : done.delete(`s${i}`); saveAssetChecks(key, done); });
      const label = el('label', '');
      label.append(cb, document.createTextNode(' ' + s.text));
      if (s.user) label.appendChild(el('span', 'risk risky', v.userOnly));
      li.appendChild(label);
      ol.appendChild(li);
    });
    body.appendChild(ol);

    sec('첨부서류');
    const ul = el('ul', 'asset-attach');
    v.attachments.forEach((a, i) => {
      const li = el('li');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = done.has(`a${i}`);
      cb.addEventListener('change', () => { cb.checked ? done.add(`a${i}`) : done.delete(`a${i}`); saveAssetChecks(key, done); });
      const label = el('label', '');
      label.append(cb, document.createTextNode(' ' + a));
      li.appendChild(label);
      ul.appendChild(li);
    });
    body.appendChild(ul);

    sec('제출 전 확인할 것');
    const cl = el('ul', 'asset-checks');
    for (const c of v.checks) {
      const li = el('li');
      li.appendChild(el('span', `lvl ${ASSET_LEVEL[c.level] || 'info'}`, c.level));
      li.appendChild(document.createTextNode(' ' + c.text));
      cl.appendChild(li);
    }
    body.appendChild(cl);

    if (v.rates) {
      sec(`${v.rates.title} (${v.rates.checkedOn} 현행 법령 대조)`);
      const tb = el('table', 'asset-rates');
      for (const r of v.rates.rows) {
        const tr = el('tr');
        tr.appendChild(el('th', '', r.name));
        const td = el('td', '', r.value);
        td.appendChild(el('div', 'basis', r.basis));
        if (!r.checked) td.appendChild(el('span', 'lvl warn', '확인 필요'));
        tr.appendChild(td);
        tb.appendChild(tr);
      }
      body.appendChild(tb);
    }

    if (v.pair) {
      const p = el('div', 'asset-pair');
      p.appendChild(el('div', '', v.pair.why));
      const go = el('button', 'link', `${v.pair.taxName} · ${v.pair.typeName} 보기`);
      go.addEventListener('click', () => { cur = { tax: v.pair.tax, type: v.pair.type }; fillTypes(); render(); });
      p.appendChild(go);
      body.appendChild(p);
    }
    if (v.help.length) {
      sec('도움 자료');
      const hl = el('ul');
      for (const h of v.help) hl.appendChild(el('li', '', `${h.name}: ${h.path}`));
      body.appendChild(hl);
    }

    const act = el('div', 'guide-row');
    const openH = el('button', 'ghost', '홈택스 열기');
    const agentGo = el('button', '', '✦ 홈택스에서 이 메뉴 찾아가기');
    agentGo.title = 'AI가 홈택스에서 이 신고 화면까지 메뉴를 눌러 찾아갑니다. 로그인·제출·납부·전자서명은 하지 않고 멈춥니다.';
    const step = el('button', '', '✦ 이 화면 몇 단계? (AI)');
    step.title = '홈택스 탭을 보면서 누르면 지금 화면 글과 이 세목 안내를 AI에게 보내 지금 단계와 다음에 누를 곳을 묻습니다';
    openH.addEventListener('click', () => api.guideOpen('hometax'));
    agentGo.addEventListener('click', async () => {
      const info = await api.guideList();
      if (info.site !== 'hometax') {
        api.guideOpen('hometax');
        await new Promise((r) => setTimeout(r, 1500));
      }
      startAgent(await api.assetGoal(v.tax, v.type));
    });
    step.addEventListener('click', async () => {
      const info = await api.guideList();
      if (info.site !== 'hometax' && info.site !== 'wetax') { toast('홈택스 탭을 띄운 뒤 그 탭을 보면서 눌러 주세요.'); return; }
      const q = $('question').value.trim();
      $('question').value = '';
      ask({ mode: 'tax_step', taxId: v.tax, question: `${v.typeName}. ${q}` }, `${v.taxName} ${v.typeName} · 이 화면 몇 단계?` + (q ? ` ${q}` : ''));
    });
    act.append(openH, agentGo, step);
    body.appendChild(act);
    body.appendChild(el('div', 'why', `근거: ${v.basis}. 화면이 바뀌었으면 홈택스 화면을 우선하세요. 신고서 제출·납부·전자서명은 직접 해 주세요.`));
    $('log').scrollTop = $('log').scrollHeight;
  }

  fillTypes();
  await render();
  box.scrollIntoView({ block: 'start' });
}
$('asset-tax').addEventListener('click', () => showAssetTax().catch((err) => addMsg('note', `오류: ${err.message || err}`)));

$('tax-guide').addEventListener('click', () => showTaxGuide().catch((err) => addMsg('note', `오류: ${err.message || err}`)));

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
  if (isActionRequest(q)) {
    // 화면을 움직이라는 요청은 거절하지 않고 맡기기로 넘긴다(안전장치는 맡기기와 같음).
    startAgent(q);
    return;
  }
  ask({ mode: 'chat', question: q, includePage: $('include-page').checked }, q);
});
$('question').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('ask-form').requestSubmit();
  }
});

// ---------- 물어보기 / 맡기기 전환 ----------
function showPane(which) {
  if (which === 'agent') which = 'ask'; // 0.9.0: 맡기기는 작업 화면 안에서 함께 보임
  $('pane-tasks').hidden = which !== 'tasks';
  if (which === 'tasks') renderTaskList();
  $('seg-ask').classList.toggle('on', which === 'ask');
  $('seg-agent').classList.toggle('on', which === 'agent');
  $('seg-routines').classList.toggle('on', which === 'routines');
  $('pane-ask').hidden = which !== 'ask';
  $('pane-agent').hidden = which !== 'agent';
  $('pane-routines').hidden = which !== 'routines';
  $('pane-guard').hidden = which !== 'guard';
  $('pane-modules').hidden = which !== 'modules';
  if (which === 'modules' && window.renderModulesPane) window.renderModulesPane();
  if (which === 'routines') api.routinesGet().then(renderRoutines).catch(() => {});
  if (which === 'ask') $('question').focus();
}
$('seg-ask').addEventListener('click', () => showPane('ask'));
$('seg-agent').addEventListener('click', () => showPane('agent'));
$('seg-routines').addEventListener('click', () => showPane('routines'));

// ---------- 맡기기 ----------
const STATUS_TEXT = { running: 'AI가 일하는 중', waiting: '확인을 기다려요', asking: '여쭤볼 것이 있어요', done: '끝', stopped: '멈춤', failed: '못 끝냄' };
const RISK_TEXT = { risky: '되돌리기 어려움', erp: 'ERP', input: '입력' };
const NOTE_BADGE = { overwrite: '덮어쓰기', closed: '마감 화면', confirm: '확인 창', tax: '직접 하실 단계', secret: '비밀 칸' };
let agentState = null;

function agentActive(st) {
  return !!st && ['running', 'waiting', 'asking'].includes(st.status);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderAgent(st) {
  agentState = st;
  const active = agentActive(st);
  $('agent-intro').hidden = !!st;
  $('agent-run').hidden = !st;
  $('agent-start').hidden = active;
  $('agent-stop').hidden = !active;
  $('agent-goal-input').disabled = active;
  $('agent-goal-input').placeholder = active ? 'AI가 일하는 중입니다. 멈추려면 [멈추기]' : st ? '이어서 맡길 일이나 새 일을 적어 주세요' : '맡길 일을 적어 주세요. 예) 국세청 사이트에서 이 거래처 사업자 상태 확인해 줘';
  if (!st) return;
  $('agent-auto').checked = !!st.autoSafe;
  $('agent-goal').textContent = st.goal;
  const badge = $('agent-badge');
  badge.className = `badge ${st.status}`;
  badge.textContent = STATUS_TEXT[st.status] || st.status;
  $('agent-show').hidden = !active;
  const undoN = (st.undo || []).length;
  const ub = $('agent-undo');
  ub.hidden = !undoN;
  ub.textContent = `↶ 되돌리기 (${undoN}/${st.undoMax || 10})`;
  ub.title = undoN ? `다음에 되돌릴 단계: ${st.undo[undoN - 1].label}` : '';

  const list = $('agent-steps');
  list.textContent = '';
  for (const s of st.steps) {
    const li = el('li', s.status);
    const dot = el('span', 'dot', s.status === 'ok' || s.status === 'done' ? '✓' : s.status === 'failed' || s.status === 'blocked' ? '!' : s.status === 'skipped' ? '–' : '');
    li.appendChild(dot);
    const lbl = el('div', 'lbl', s.label || s.action || '');
    if (s.undone) lbl.appendChild(el('span', 'risk undone', '되돌림'));
    else if (s.auto && s.status === 'ok') lbl.appendChild(el('span', 'risk auto', s.undoable ? '자동 · 되돌릴 수 있음' : '자동'));
    else if (s.note && NOTE_BADGE[s.note]) lbl.appendChild(el('span', 'risk risky', NOTE_BADGE[s.note]));
    else if (s.risk && RISK_TEXT[s.risk]) lbl.appendChild(el('span', `risk ${s.risk}`, RISK_TEXT[s.risk]));
    li.appendChild(lbl);
    if (s.thought && s.status !== 'thinking') li.appendChild(el('div', 'why', s.thought));
    if (s.error) li.appendChild(el('div', 'err', s.error));
    if (s.reply) li.appendChild(el('div', 'why', `답: ${s.reply}`));
    list.appendChild(li);
  }

  // 확인 카드
  const cardBox = $('agent-card');
  cardBox.textContent = '';
  const cur = st.steps[st.steps.length - 1];
  if (st.status === 'waiting' && cur) {
    const risky = cur.risk === 'risky';
    const card = el('div', `card${risky ? ' risky' : ''}`);
    card.appendChild(el('h4', '', risky ? '⚠ 이 단계는 되돌리기 어려울 수 있어요' : '이 단계를 실행할까요?'));
    card.appendChild(el('div', 'what', cur.action || cur.label));
    if (risky) card.appendChild(el('div', 'warn', cur.warn || '저장·삭제·제출·전송·결제 같은 동작으로 보여요. 화면의 빨간 상자를 확인한 뒤 눌러 주세요.'));
    else if (cur.risk === 'erp') card.appendChild(el('div', 'why', 'ERP 탭의 동작이라 먼저 여쭤봐요. 화면의 보라색 상자가 누를 곳이에요.'));
    if (cur.thought) card.appendChild(el('div', 'why', cur.thought));
    const memo = el('textarea');
    memo.rows = 2;
    memo.placeholder = '건너뛸 때 AI에게 줄 메모 (선택)';
    const btns = el('div', 'btns');
    const run = el('button', `primary run-btn${risky ? ' risky-btn' : ''}`, risky ? '확인했어요, 실행' : '실행');
    const skip = el('button', '', '건너뛰기');
    const stop = el('button', 'danger', '멈추기');
    run.addEventListener('click', () => api.agentDecide('run'));
    skip.addEventListener('click', () => api.agentDecide('skip', memo.value));
    stop.addEventListener('click', () => api.agentDecide('stop'));
    btns.append(run, skip, stop);
    card.append(btns, memo);
    cardBox.appendChild(card);
  } else if (st.status === 'asking' && cur) {
    const card = el('div', 'card');
    card.appendChild(el('h4', '', 'AI가 여쭤봐요'));
    card.appendChild(el('div', 'what', cur.question || cur.error || ''));
    const ans = el('textarea');
    ans.rows = 2;
    ans.placeholder = '답을 적어 주세요 (직접 처리하셨다면 비워 두고 [계속])';
    const btns = el('div', 'btns');
    const go = el('button', 'primary', '계속');
    const stop = el('button', 'danger', '멈추기');
    go.addEventListener('click', () => api.agentDecide('answer', ans.value));
    stop.addEventListener('click', () => api.agentDecide('stop'));
    btns.append(go, stop);
    card.append(ans, btns);
    cardBox.appendChild(card);
    setTimeout(() => ans.focus(), 0);
  }

  const res = $('agent-result');
  res.textContent = '';
  if (!active && st.result) {
    const box = el('div', `result msg ai md ${st.status}`);
    showAnswer(box, st.result);
    box.classList.add('result', st.status);
    res.appendChild(box);
  }
  $('agent-run').scrollTop = $('agent-run').scrollHeight;
}

api.onAgent((st) => {
  renderAgent(st);
  agentToTask(st);
  if (st.status === 'waiting' || st.status === 'asking') {
    if ($('pane-ask').hidden) showPane('ask');
    toast(st.status === 'waiting' ? 'AI가 다음 단계를 실행해도 될지 기다려요' : 'AI가 여쭤볼 것이 있어요');
  }
});

async function startAgent(goal) {
  goal = String(goal || '').trim();
  if (!goal) return false;
  showPane('agent');
  if (agentActive(agentState)) {
    toast('이미 맡긴 일이 있어요. 끝나거나 멈춘 뒤 새로 맡겨 주세요.');
    $('question').value = goal;
    return false;
  }
  $('agent-start').disabled = true;
  try {
    const res = await api.agentStart({ goal, autoSafe: $('agent-auto').checked });
    if (!res.ok && res.code && window.handleGate) {
      const holder = addMsg('note', '');
      if (window.handleGate(holder, res, () => { holder.remove(); startAgent(goal); })) return false;
      holder.remove();
    }
    if (!res.ok) {
      toast(res.message || '시작하지 못했습니다.');
      $('question').value = goal;
      return false;
    }
    addMsg('user', goal);
    persist({ role: 'user', text: goal });
    $('agent-goal-input').value = '';
    return true;
  } finally {
    $('agent-start').disabled = false;
  }
}

$('agent-form').addEventListener('submit', (e) => {
  e.preventDefault();
  startAgent($('agent-goal-input').value);
});
$('agent-goal-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('agent-form').requestSubmit();
  }
});
$('agent-stop').addEventListener('click', () => api.agentStop());
$('agent-show').addEventListener('click', () => api.agentShowTab());
$('agent-undo').addEventListener('click', async () => {
  const r = await api.agentUndo();
  if (r && r.message) toast(r.message);
});
$('agent-auto').addEventListener('change', () => api.agentAuto($('agent-auto').checked));
for (const b of document.querySelectorAll('.ex')) {
  b.addEventListener('click', () => {
    $('agent-goal-input').value = b.textContent;
    $('agent-goal-input').focus();
  });
}

// ---------- 북마크 ☆ · [북마크] 메뉴 ----------
let bmState = { ready: false, can: false, bookmarked: false };
api.onBookmarkState((st) => {
  bmState = st || bmState;
  const b = $('star');
  b.disabled = !bmState.can;
  b.textContent = bmState.bookmarked ? '★' : '☆';
  b.classList.toggle('on', !!bmState.bookmarked);
  b.title = !bmState.ready ? bmState.message || 'ERP에 로그인하면 쓸 수 있어요' : bmState.bookmarked ? '북마크에서 빼기' : '이 페이지 북마크';
  b.setAttribute('aria-label', bmState.bookmarked ? '북마크에서 빼기' : '이 페이지 북마크');
});
$('star').addEventListener('click', async () => {
  const r = await api.bookmarkToggle();
  if (r && r.message) toast(r.message);
});
// ---------- 알림 줄: 비밀번호 저장할까요? / 저장된 로그인 채우기 ----------
// 셸에는 비밀번호가 오지 않는다(사이트·아이디만).
function ibButton(label, cls, onClick) {
  const b = document.createElement('button');
  b.textContent = label;
  if (cls) b.className = cls;
  b.addEventListener('click', onClick);
  return b;
}
api.onInfobar((bar) => {
  const el = $('infobar');
  el.textContent = '';
  document.body.classList.toggle('has-bar', !!bar);
  if (!bar) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const icon = document.createElement('span');
  icon.className = 'ib-icon';
  icon.textContent = '🔐';
  const text = document.createElement('span');
  text.className = 'ib-text';
  const strong = (t) => {
    const b = document.createElement('b');
    b.textContent = t;
    return b;
  };
  const act = (a, id) => () => api.barAction(a, id);
  const buttons = [];
  if (bar.kind === 'save' || bar.kind === 'update') {
    text.append(strong(bar.host), bar.kind === 'update' ? ' 비밀번호가 바뀌었어요. 보관함에 바꿔 저장할까요? (' : ' 로그인을 보관함에 암호화해 저장할까요? (', bar.username || '아이디 없음', ')');
    buttons.push(ibButton(bar.kind === 'update' ? '바꿔 저장' : '저장', 'primary', act('save')));
    if (bar.kind === 'save') buttons.push(ibButton('이 사이트는 안 함', 'ghost', act('never')));
    buttons.push(ibButton('닫기', 'ghost', act('dismiss')));
  } else if (bar.kind === 'fill') {
    text.append(strong(bar.host), ` 에 저장된 로그인이 ${bar.count}개 있어요.`);
    if (bar.canFill) {
      for (const a of bar.accounts || []) buttons.push(ibButton(`채우기: ${a.username}`, 'primary', act('fill', a.id)));
    } else {
      text.append(' 보관함 비밀번호를 넣으면 채울 수 있어요.');
      buttons.push(ibButton('보관함 열고 채우기', 'primary', act('unlock')));
    }
    buttons.push(ibButton('닫기', 'ghost', act('dismiss')));
  }
  el.append(icon, text, ...buttons);
});


// ---------- 구글 탭 · [🔑 보관함] ----------
$('start-tabs').addEventListener('click', () => api.startTabsOpen());
$('start-tabs').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const r = e.currentTarget.getBoundingClientRect();
  api.startTabsMenu(r.left, r.bottom);
});
$('vault-quick').addEventListener('click', async (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  const res = await api.vaultQuick(r.left, r.bottom);
  if (res && res.message) toast(res.message);
});

// ---------- 탭 위 북마크 줄 ----------
// 북마크 이름·주소만 온다. 줄에 다 안 들어가면 » 메뉴로.
let bmBar = { ready: false, items: [] };
function bmButton(it) {
  const b = document.createElement('button');
  b.className = 'bm' + (it.type === 'folder' ? ' folder' : '');
  b.textContent = (it.type === 'folder' ? '📁 ' : '') + (it.title || it.url || '(이름 없음)');
  b.title = it.type === 'folder' ? `${it.title} (${it.count}개)` : `${it.title}\n${it.url}`;
  b.dataset.id = it.id;
  if (it.type === 'folder') {
    b.addEventListener('click', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      api.barFolder(it.id, r.left, r.bottom);
    });
  } else {
    b.addEventListener('click', (e) => api.barOpen(it.id, e.ctrlKey || e.metaKey));
    b.addEventListener('auxclick', (e) => {
      if (e.button === 1) api.barOpen(it.id, true);
    });
  }
  return b;
}
function fitBmBar() {
  const box = $('bmbar-items');
  const more = $('bmbar-more');
  const kids = Array.from(box.children);
  for (const k of kids) k.hidden = false;
  more.hidden = true;
  if (!bmBar.ready || !kids.length) return;
  if (kids[kids.length - 1].getBoundingClientRect().right <= box.getBoundingClientRect().right + 0.5) return; // 다 들어감
  more.hidden = false; // » 자리를 빼고 잰다
  const limit = box.getBoundingClientRect().right;
  let firstHidden = -1;
  kids.forEach((k, i) => {
    if (firstHidden >= 0 || k.getBoundingClientRect().right > limit + 0.5) {
      if (firstHidden < 0) firstHidden = i;
      k.hidden = true;
    }
  });
  if (firstHidden >= 0) {
    more.hidden = false;
    more.dataset.from = String(firstHidden);
  }
}
function renderBmBar() {
  const box = $('bmbar-items');
  box.textContent = '';
  if (!bmBar.ready) {
    const s = document.createElement('span');
    s.className = 'bm-note';
    s.textContent = bmBar.message || 'ERP에 로그인하면 내 북마크가 여기에 보여요.';
    box.append(s);
  } else if (!bmBar.items.length) {
    const s = document.createElement('span');
    s.className = 'bm-note';
    s.textContent = '아직 북마크가 없어요. ☆을 누르거나 오른쪽 [북마크 ▾ → 가져오기]로 다른 브라우저 북마크를 가져와 보세요.';
    box.append(s);
  } else {
    for (const it of bmBar.items) box.append(bmButton(it));
  }
  requestAnimationFrame(fitBmBar);
}
api.onBookmarkBar((st) => {
  bmBar = st || { ready: false, items: [] };
  renderBmBar();
});
window.addEventListener('resize', () => requestAnimationFrame(fitBmBar));
$('bmbar-more').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  api.barFolder('overflow', r.left, r.bottom, Number(e.currentTarget.dataset.from) || 0);
});
$('bmbar-tools').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  api.bookmarkMenu(r.left, r.bottom); // 관리·가져오기·내보내기·보관함 (북마크 목록은 줄에만 보임, 0.6.6)
});
renderBmBar();

// ---------- 로그인 상태 보호 ----------
let guardState = null;
api.onGuard((st) => {
  guardState = st;
  const locked = !!st.locked;
  document.body.classList.toggle('locked', locked);
  document.body.classList.toggle('lock-erp', locked && st.mode === 'erp');
  $('lock').hidden = !locked;
  if (locked) {
    $('lock-bar-text').textContent = st.mode === 'erp' ? 'ERP에 다시 로그인하면 잠금이 풀려요. 다른 화면은 그동안 가려 둡니다.' : 'ERP AI Browser가 잠겨 있어요';
    $('lock-card').hidden = st.mode === 'erp';
    $('lock-reason').textContent = st.reason ? `${st.reason} 잠갔어요.` : '';
    $('lock-who').textContent = st.role ? `지금 설정: ${st.roleName} · ${st.summary}` : '';
    $('unlock-hello').hidden = st.unlock === 'erp_relogin';
    $('unlock-hello').textContent = st.helloAvail === false ? 'Windows Hello 다시 시도' : 'Windows Hello로 열기';
    $('unlock-pin-form').hidden = !(st.hasPin && st.unlock !== 'erp_relogin' && st.helloAvail === false);
    $('unlock-erp').classList.toggle('primary', st.unlock === 'erp_relogin');
    showAwayCountdown(st);
  } else {
    showAwayCountdown(null);
    $('lock-msg').textContent = '';
    $('unlock-pin').value = '';
  }
  if (!$('pane-guard').hidden) renderGuard();
});

// 여러 사람이 쓰는 PC(0.9.1): 자리를 뜬 것 같으면 남은 초를 보여 주고, 본인 확인이 없으면 모두 로그아웃
let awayTick = null;
function showAwayCountdown(st) {
  clearInterval(awayTick);
  const box = $('lock-away');
  if (!st || !st.awayDeadline) { box.hidden = true; return; }
  box.hidden = false;
  const draw = () => {
    const left = Math.max(0, Math.ceil((st.awayDeadline - Date.now()) / 1000));
    $('lock-away-text').textContent = left > 0
      ? `${left}초 안에 본인 확인으로 잠금을 풀지 않으면 ERP와 구글 등 모든 로그인을 지워요. 자리를 뜨셨으면 지금 지워 주세요.`
      : '모든 로그인을 지우는 중이에요…';
  };
  draw();
  awayTick = setInterval(draw, 1000);
}
$('lock-away-logout').addEventListener('click', () => api.guardLogoutAll());

async function tryUnlock(method, pin) {
  $('lock-msg').textContent = method === 'hello' ? 'Windows 확인 창을 띄웠어요…' : '';
  const r = await api.guardUnlock(method, pin);
  if (r && r.ok) return;
  $('lock-msg').textContent = (r && r.message) || '열지 못했어요.';
  if (r && r.fallback === 'pin') {
    $('unlock-pin-form').hidden = false;
    $('unlock-pin').focus();
  }
}
$('unlock-hello').addEventListener('click', () => tryUnlock('hello'));
$('unlock-erp').addEventListener('click', () => {
  if (confirm('ERP 로그인을 지우고 ERP 로그인 화면만 엽니다. 다시 로그인하면 잠금이 풀려요. 다른 사람이 로그인하면 앞 사람의 일반 탭 로그인은 설정대로 지워집니다.')) tryUnlock('erp');
});
$('unlock-pin-form').addEventListener('submit', (e) => {
  e.preventDefault();
  tryUnlock('pin', $('unlock-pin').value);
  $('unlock-pin').value = '';
});

// 설정 창(옆 창 안)
let guardView = null;
let guardRole = null;
async function openGuard() {
  if (document.body.classList.contains('no-sidebar')) api.toggleSidebar();
  showPane('guard');
  await renderGuard();
}
async function renderGuard() {
  guardView = await api.guardGet();
  if (!guardView || guardView.locked) return;
  const v = guardView;
  $('guard-me').textContent = v.role ? `지금 로그인: ${v.roleName} · ${v.summary}` : `ERP 로그인 전이에요(직원 기준 적용) · ${v.summary}`;
  renderShared(v);
  guardRole = guardRole || v.role || 'owner';
  const roles = $('guard-roles');
  roles.textContent = '';
  for (const r of v.options.roles) {
    const b = el('button', r.id === guardRole ? 'on' : '', r.name + (r.id === v.role ? ' (나)' : ''));
    b.addEventListener('click', () => { guardRole = r.id; renderGuard(); });
    roles.appendChild(b);
  }
  const p = v.roles[guardRole];
  const form = $('guard-form');
  form.textContent = '';
  const row = (label, input) => { const d = el('label', 'g-row'); d.append(el('span', '', label), input); form.appendChild(d); return input; };
  const select = (opts, cur) => {
    const s = document.createElement('select');
    for (const o of opts) { const op = document.createElement('option'); op.value = String(o.id); op.textContent = o.name; s.appendChild(op); }
    s.value = String(cur);
    s.disabled = !v.canEdit;
    return s;
  };
  form.appendChild(el('h4', '', '자리를 비울 때'));
  const idle = row('안 쓰고 지나면', select(v.options.idleMinutes.map((m) => ({ id: m, name: m ? `${m}분` : '감지 끔' })), p.idleMinutes));
  const act = row('할 일', select(v.options.idleActions, p.idleAction));
  const sys = document.createElement('input');
  sys.type = 'checkbox';
  sys.checked = !!p.onSystemLock;
  sys.disabled = !v.canEdit;
  row('Windows 잠금·절전 때도', sys);
  form.appendChild(el('h4', '', '잠금을 풀 때'));
  const unl = row('본인 확인', select(v.options.unlockMethods, p.unlock));
  form.appendChild(el('h4', '', '다시 로그인할 때'));
  const rel = row('앞 사람 로그인', select(v.options.relogin, p.relogin));
  const btns = el('div', 'guard-actions');
  const save = el('button', 'primary', '저장');
  const reset = el('button', '', '기본값으로');
  save.disabled = reset.disabled = !v.canEdit;
  btns.append(save, reset);
  form.appendChild(btns);
  if (!v.canEdit) form.appendChild(el('div', 'why', '보기만 할 수 있어요. 대표·관리자·운영자로 ERP에 로그인하면 바꿀 수 있어요.'));
  const out = el('div', 'why');
  form.appendChild(out);
  // 모든 역할 공통: 브라우저를 켤 때 ERP 로그인 지우기(0.6.4)
  form.appendChild(el('h4', '', '브라우저를 켤 때 (모든 역할 공통)'));
  const fresh = document.createElement('input');
  fresh.type = 'checkbox';
  fresh.checked = v.startFresh !== false;
  fresh.disabled = !v.canEdit;
  row('앞 사람 ERP 로그인 지우고 시작', fresh);
  form.appendChild(el('div', 'why', '켜면 브라우저를 켤 때마다 ERP 로그인이 지워져 켠 사람이 새로 로그인해요. 다른 사람으로 로그인하면 앞 사람의 일반 탭 로그인과 보관함도 닫혀요.'));
  fresh.addEventListener('change', async () => {
    const r = await api.guardStartFresh(fresh.checked);
    out.textContent = r.message || '';
    if (!r.ok) fresh.checked = !fresh.checked;
  });
  save.addEventListener('click', async () => {
    const r = await api.guardSave(guardRole, { idleMinutes: Number(idle.value), idleAction: act.value, onSystemLock: sys.checked, unlock: unl.value, relogin: rel.value });
    out.textContent = r.message || '';
    if (r.ok) setTimeout(renderGuard, 600);
  });
  reset.addEventListener('click', async () => {
    const r = await api.guardReset(guardRole);
    out.textContent = r.message || '';
    if (r.ok) setTimeout(renderGuard, 600);
  });
}
// 이 PC를 여러 사람이 쓰는지(0.9.1): 위험 알림과 고르기
function renderShared(v) {
  const box = $('guard-shared');
  box.textContent = '';
  box.classList.toggle('warn', v.sharedPc !== false);
  box.appendChild(el('h4', '', '이 PC를 여러 사람이 쓰나요?'));
  if (v.sharedPc === null) box.appendChild(el('div', 'why', '아직 정하지 않았어요. 같은 PC를 다른 사람과 같이 쓰면 아래 위험이 있어요.'));
  const ul = document.createElement('ul');
  for (const t of v.options.sharedRisk) ul.appendChild(el('li', '', t));
  box.appendChild(ul);
  for (const c of v.options.sharedChoices) {
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = 'guard-shared';
    r.checked = (c.id === 'shared' && v.sharedPc === true) || (c.id === 'solo' && v.sharedPc === false);
    r.addEventListener('change', async () => {
      const res = await api.guardShared(c.id === 'shared');
      toast((res && res.message) || '');
      renderGuard();
    });
    const lab = el('label', '');
    lab.append(r, el('span', '', c.name));
    box.appendChild(lab);
  }
  if (v.sharedPc === true) box.appendChild(el('div', 'why', `자리 비움 보호는 끌 수 없어요(감지 끔이면 역할 기본 시간). Windows 잠금·절전 때는 묻지 않고 바로 모두 지워요. 자리를 뜬 것 같을 때는 ${v.options.sharedGraceSec}초 동안 기다려요.`));
}

$('guard-btn').addEventListener('click', () => openGuard().catch((err) => toast(`오류: ${err.message || err}`)));
$('guard-close').addEventListener('click', () => showPane('ask'));
$('guard-lock-now').addEventListener('click', () => api.guardLock());
$('pcsec-open').addEventListener('click', () => api.pcsecOpen());
$('guard-clear-web').addEventListener('click', async () => {
  if (!confirm('일반 탭을 모두 닫고 일반 탭 로그인(구글 등 쿠키)을 지울까요? ERP 로그인은 그대로입니다.')) return;
  const r = await api.guardClearWeb();
  toast((r && r.message) || '지웠어요.');
});

// ---------- 업무 지시함·루틴(0.8.0) ----------
const RT_DAYS = ['일', '월', '화', '수', '목', '금', '토'];
let rtState = null;
let rtEditBlock = '';
let rtEditSet = '';
let rtPicked = [];

function rtTrigText(t) {
  if (!t || t.type === 'none') return '직접 실행';
  if (t.type === 'daily') {
    const days = Array.isArray(t.days) && t.days.length && t.days.length < 7 ? t.days.map((d) => RT_DAYS[d]).join('·') : '매일';
    return `${days} ${t.at}`;
  }
  if (t.type === 'every') return `${t.minutes}분마다`;
  if (t.type === 'site') return `${t.host} 열면`;
  return '직접 실행';
}
function rtWhen(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function rtBtn(label, cls, fn, title) {
  const b = el('button', cls || 'link', label);
  if (title) b.title = title;
  b.addEventListener('click', (e) => {
    e.preventDefault();
    fn();
  });
  return b;
}
function rtModeTag(mode) {
  return el('span', `rt-tag ${mode}`, mode === 'ask' ? '물어보기' : '맡기기');
}
function rtResult(res) {
  if (res && res.error) toast(res.error);
  if (res) renderRoutines(res);
}
function rtRunText(text, mode) {
  if (mode === 'ask') {
    showPane('ask');
    $('question').value = text;
    $('ask-form').requestSubmit();
  } else startAgent(text);
}

function renderRoutines(st) {
  rtState = st;
  const off = !st || !st.ok;
  $('rt-off').hidden = !off;
  $('rt-body').hidden = off;
  if (off) {
    $('rt-off').textContent = (st && st.message) || '지시함을 불러오지 못했어요.';
    return;
  }
  // 도는 중
  const run = st.running;
  $('rt-running').hidden = !run;
  if (run) $('rt-running').textContent = `루틴 '${run.name}' 도는 중 (${run.step}/${run.total}). 확인할 단계가 오면 [맡기기]에서 기다려요.`;
  // 최근 지시
  const hl = $('rt-history');
  hl.textContent = '';
  $('rt-h-count').textContent = st.history.length ? String(st.history.length) : '';
  $('rt-h-clear').hidden = !st.history.length;
  if (!st.history.length) hl.appendChild(el('li', 'rt-empty', '아직 내린 지시가 없어요.'));
  for (const h of st.history.slice(0, 50)) {
    const li = el('li', 'rt-item');
    const top = el('div', 'rt-top');
    top.appendChild(rtModeTag(h.mode));
    top.appendChild(el('span', 'rt-meta', `${rtWhen(h.at)}${h.host ? ' · ' + h.host : ''}${h.count > 1 ? ` · ${h.count}번` : ''}`));
    li.appendChild(top);
    const txt = el('div', 'rt-text', h.text);
    li.appendChild(txt);
    const acts = el('div', 'rt-acts');
    acts.appendChild(rtBtn('다시 실행', 'link', () => rtRunText(h.text, h.mode)));
    acts.appendChild(rtBtn('고쳐서 실행', 'link', () => {
      if (h.mode === 'ask') {
        showPane('ask');
        $('question').value = h.text;
        $('question').focus();
      } else {
        showPane('agent');
        $('agent-goal-input').value = h.text;
      }
    }));
    acts.appendChild(rtBtn('마디로 저장', 'link', async () => rtResult(await api.routinesBlockSave({ fromHistory: h.id }))));
    acts.appendChild(rtBtn('삭제', 'link danger', async () => rtResult(await api.routinesHistoryDel(h.id))));
    li.appendChild(acts);
    hl.appendChild(li);
  }
  // 마디
  const bl = $('rt-blocks');
  bl.textContent = '';
  $('rt-b-count').textContent = st.blocks.length ? String(st.blocks.length) : '';
  if (!st.blocks.length) bl.appendChild(el('li', 'rt-empty', '저장한 마디가 없어요. 최근 지시에서 [마디로 저장]하거나 새로 만드세요.'));
  for (const b of st.blocks) {
    const li = el('li', 'rt-item');
    const top = el('div', 'rt-top');
    top.appendChild(rtModeTag(b.mode));
    top.appendChild(el('b', 'rt-name', b.name));
    li.appendChild(top);
    li.appendChild(el('div', 'rt-text', b.text));
    const acts = el('div', 'rt-acts');
    acts.appendChild(rtBtn('실행', 'link', () => rtRunText(b.text, b.mode)));
    acts.appendChild(rtBtn('고치기', 'link', () => rtOpenBlockForm(b)));
    acts.appendChild(rtBtn('삭제', 'link danger', async () => {
      const used = st.sets.filter((s) => s.blockIds.includes(b.id)).map((s) => s.name);
      if (!confirm(used.length ? `'${b.name}' 마디를 지울까요? 세트(${used.join(', ')})에서도 빠져요.` : `'${b.name}' 마디를 지울까요?`)) return;
      rtResult(await api.routinesBlockDel(b.id));
    }));
    li.appendChild(acts);
    bl.appendChild(li);
  }
  // 세트
  const sl = $('rt-sets');
  sl.textContent = '';
  $('rt-s-count').textContent = st.sets.length ? String(st.sets.length) : '';
  if (!st.sets.length) sl.appendChild(el('li', 'rt-empty', '세트가 없어요. 마디를 묶어 [+ 새 세트]로 만드세요.'));
  const byId = new Map(st.blocks.map((b) => [b.id, b]));
  for (const s of st.sets) {
    const li = el('li', 'rt-item');
    const top = el('div', 'rt-top');
    top.appendChild(el('b', 'rt-name', s.name));
    const trig = el('span', `rt-trig${s.trigger.type !== 'none' && s.enabled ? ' on' : ''}`, rtTrigText(s.trigger) + (s.trigger.type !== 'none' && !s.enabled ? ' (꺼짐)' : ''));
    top.appendChild(trig);
    li.appendChild(top);
    li.appendChild(el('div', 'rt-text', s.blockIds.map((id, i) => `${i + 1}. ${(byId.get(id) || {}).name || '(지운 마디)'}`).join('  ')));
    if (s.lastRun) li.appendChild(el('div', 'rt-meta', `마지막 ${rtWhen(s.lastRun)} · ${s.lastResult || ''}`));
    const acts = el('div', 'rt-acts');
    acts.appendChild(rtBtn('지금 실행', 'link', async () => {
      const r = await api.routinesRun(s.id);
      if (r && r.message) toast(r.ok ? `'${s.name}' 끝` : r.message);
    }));
    if (s.trigger.type !== 'none') acts.appendChild(rtBtn(s.enabled ? '끄기' : '켜기', 'link', async () => rtResult(await api.routinesSetEnable(s.id, !s.enabled))));
    acts.appendChild(rtBtn('고치기', 'link', () => rtOpenSetForm(s)));
    acts.appendChild(rtBtn('삭제', 'link danger', async () => {
      if (!confirm(`'${s.name}' 세트를 지울까요? 마디는 남아요.`)) return;
      rtResult(await api.routinesSetDel(s.id));
    }));
    li.appendChild(acts);
    sl.appendChild(li);
  }
  if (!$('rt-s-form').hidden) rtRenderPicker();
}

function rtOpenBlockForm(b) {
  rtEditBlock = b ? b.id : '';
  $('rt-b-name').value = b ? b.name : '';
  $('rt-b-text').value = b ? b.text : '';
  for (const r of document.querySelectorAll('input[name="rt-b-mode"]')) r.checked = r.value === (b ? b.mode : 'agent');
  $('rt-b-form').hidden = false;
  $('rt-b-name').focus();
}
$('rt-b-new').addEventListener('click', (e) => {
  e.preventDefault();
  rtOpenBlockForm(null);
});
$('rt-b-cancel').addEventListener('click', () => ($('rt-b-form').hidden = true));
$('rt-b-save').addEventListener('click', async () => {
  const mode = (document.querySelector('input[name="rt-b-mode"]:checked') || {}).value || 'agent';
  const res = await api.routinesBlockSave({ id: rtEditBlock, name: $('rt-b-name').value, text: $('rt-b-text').value, mode });
  if (res && res.error) return toast(res.error);
  $('rt-b-form').hidden = true;
  rtResult(res);
});

function rtRenderPicker() {
  const byId = new Map((rtState?.blocks || []).map((b) => [b.id, b]));
  rtPicked = rtPicked.filter((id) => byId.has(id));
  const ol = $('rt-s-picked');
  ol.textContent = '';
  if (!rtPicked.length) ol.appendChild(el('li', 'rt-empty', '아래에서 마디를 골라 넣으세요.'));
  rtPicked.forEach((id, i) => {
    const li = el('li', 'rt-pick');
    li.appendChild(el('span', '', byId.get(id).name));
    if (i > 0) li.appendChild(rtBtn('▲', 'link', () => {
      [rtPicked[i - 1], rtPicked[i]] = [rtPicked[i], rtPicked[i - 1]];
      rtRenderPicker();
    }, '앞으로'));
    li.appendChild(rtBtn('빼기', 'link danger', () => {
      rtPicked.splice(i, 1);
      rtRenderPicker();
    }));
    ol.appendChild(li);
  });
  const sel = $('rt-s-add');
  sel.textContent = '';
  for (const b of rtState?.blocks || []) {
    const o = el('option', '', `${b.name} (${b.mode === 'ask' ? '물어보기' : '맡기기'})`);
    o.value = b.id;
    sel.appendChild(o);
  }
  $('rt-s-add-btn').disabled = !sel.options.length;
}
function rtShowTrig() {
  const t = $('rt-s-trig').value;
  $('rt-s-daily').hidden = t !== 'daily';
  $('rt-s-every').hidden = t !== 'every';
  $('rt-s-site').hidden = t !== 'site';
}
function rtOpenSetForm(s) {
  rtEditSet = s ? s.id : '';
  rtPicked = s ? [...s.blockIds] : [];
  $('rt-s-name').value = s ? s.name : '';
  $('rt-s-url').value = s ? s.startUrl : '';
  const t = s ? s.trigger : { type: 'none' };
  $('rt-s-trig').value = t.type;
  $('rt-s-at').value = t.type === 'daily' ? t.at : '09:00';
  $('rt-s-min').value = t.type === 'every' ? t.minutes : 60;
  $('rt-s-host').value = t.type === 'site' ? t.host : '';
  const days = t.type === 'daily' && Array.isArray(t.days) && t.days.length ? t.days : [1, 2, 3, 4, 5];
  const box = $('rt-s-days');
  box.textContent = '';
  RT_DAYS.forEach((d, i) => {
    const lab = el('label', 'rt-day');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = String(i);
    cb.checked = days.includes(i);
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(d));
    box.appendChild(lab);
  });
  $('rt-s-on').checked = s ? s.enabled : true;
  rtShowTrig();
  rtRenderPicker();
  $('rt-s-form').hidden = false;
  $('rt-s-name').focus();
}
$('rt-s-new').addEventListener('click', (e) => {
  e.preventDefault();
  rtOpenSetForm(null);
});
$('rt-s-trig').addEventListener('change', rtShowTrig);
$('rt-s-add-btn').addEventListener('click', () => {
  const id = $('rt-s-add').value;
  if (id) {
    rtPicked.push(id);
    rtRenderPicker();
  }
});
$('rt-s-cancel').addEventListener('click', () => ($('rt-s-form').hidden = true));
$('rt-s-save').addEventListener('click', async () => {
  const type = $('rt-s-trig').value;
  let trigger = { type: 'none' };
  if (type === 'daily') trigger = { type, at: $('rt-s-at').value, days: [...$('rt-s-days').querySelectorAll('input:checked')].map((c) => Number(c.value)) };
  else if (type === 'every') trigger = { type, minutes: Number($('rt-s-min').value) };
  else if (type === 'site') trigger = { type, host: $('rt-s-host').value };
  const res = await api.routinesSetSave({ id: rtEditSet, name: $('rt-s-name').value, blockIds: rtPicked, trigger, startUrl: $('rt-s-url').value, enabled: $('rt-s-on').checked });
  if (res && res.error) return toast(res.error);
  $('rt-s-form').hidden = true;
  rtResult(res);
});
$('rt-h-clear').addEventListener('click', async (e) => {
  e.preventDefault();
  if (!confirm('최근 지시를 모두 지울까요? 마디와 세트는 남아요.')) return;
  rtResult(await api.routinesHistoryClear());
});
api.onRoutines((st) => renderRoutines(st));
api.onRoutineStep((s) => toast(`루틴 '${s.set}' ${s.step}/${s.total}: ${s.block}`));
api.onRoutineAnswer((a) => {
  addMsg('note', `루틴 '${a.set}' · ${a.block}`);
  const m = addMsg('ai', '');
  if (a.ok) showAnswer(m, a.text);
  else m.textContent = a.text;
});
api.routinesGet().then(renderRoutines).catch(() => {});

// ---------- AI 도우미 작업(0.9.0, "Aside처럼") ----------
// 한 작업 = 한 주제의 대화. 질문·답·AI가 직접 한 일·만든 파일이 차례로 쌓이고 ERP 사용자별로 이 PC에만 암호화해 저장된다.
// 위: 작업 제목 ▾(지난 작업: 오늘·어제·지난 7일…), ✎ 새 작업, ◨ 창 접기. 아래: 지금 탭 카드, 입력칸, ＋ 빠른 작업, 권한(먼저 묻기/모두 허용하기).
let curTask = null; // { id, title }
let persistChain = Promise.resolve();
let agentSavedRun = '';
const PERM_KEY = 'erpai-perm';

$('agent-slot').appendChild($('agent-run')); // 맡기기 진행 카드는 작업 대화 아래에

function setTaskTitle(t) {
  $('task-title').textContent = t || '새 작업';
}

// 작업에 한 줄 남기기(순서대로). ERP에 로그인하지 않았으면 이 창에만 남는다.
function persist(msg) {
  persistChain = persistChain
    .then(async () => {
      if (!curTask) {
        const r = await api.tasksNew();
        if (!r || !r.ok) return;
        curTask = { id: r.data.id, title: r.data.title };
      }
      const r = await api.tasksAppend(curTask.id, msg);
      if (r && r.ok) {
        curTask.title = r.data.title;
        setTaskTitle(r.data.title);
      }
    })
    .catch(() => {});
  return persistChain;
}

function fileCard(f) {
  const box = el('div', 'msg filecard');
  box.appendChild(el('div', 'fc-cap', '생성한 파일'));
  const row = el('div', 'fc-row');
  row.appendChild(el('span', 'fc-icon', '📄'));
  row.appendChild(el('span', 'fc-name', f.name || '(파일)'));
  if (f.path) {
    const open = el('button', 'link', '폴더 열기');
    open.addEventListener('click', () => api.showFile(f.path));
    row.appendChild(open);
  }
  box.appendChild(row);
  $('log').appendChild(box);
  $('log').scrollTop = $('log').scrollHeight;
  return box;
}

const AGENT_DONE = { done: '끝냈어요', stopped: '멈췄어요', failed: '끝내지 못했어요' };
function agentCard(m, live) {
  const box = el('div', `msg agentcard ${m.status || ''}`);
  const head = el('div', 'ac-head');
  head.appendChild(el('span', 'ac-badge', `✦ AI가 직접 · ${AGENT_DONE[m.status] || m.status || ''}`));
  box.appendChild(head);
  if (m.steps && m.steps.length) {
    const det = document.createElement('details');
    det.appendChild(el('summary', '', `한 일 ${m.steps.length}단계`));
    const ol = el('ol', 'ac-steps');
    for (const s of m.steps) ol.appendChild(el('li', '', s));
    det.appendChild(ol);
    box.appendChild(det);
  }
  if (m.text) {
    const body = el('div', 'md');
    renderMarkdown(body, m.text);
    box.appendChild(body);
  }
  if (live && live.undo && live.undo.length) {
    const ub = el('button', 'link', `↶ 되돌리기 (${live.undo.length})`);
    ub.title = 'AI가 한 단계를 하나씩 되돌립니다(최근 10번까지)';
    ub.addEventListener('click', () => api.agentUndo());
    box.appendChild(ub);
  }
  $('log').appendChild(box);
  $('log').scrollTop = $('log').scrollHeight;
  return box;
}

// 맡기기가 끝나면 작업 대화에 결과 카드로 남기고, 진행 카드는 내린다
function agentToTask(st) {
  const active = agentActive(st);
  $('task-stop').hidden = !active;
  $('send').hidden = active;
  if (!st || active || !st.runId) return;
  if (agentSavedRun === st.runId) {
    $('agent-run').hidden = true;
    return;
  }
  agentSavedRun = st.runId;
  const steps = (st.steps || []).filter((s) => s.label || s.action).map((s) => `${s.label || s.action}${s.status === 'failed' || s.status === 'blocked' ? ' (안 됨)' : s.status === 'skipped' ? ' (건너뜀)' : ''}`);
  const m = { role: 'agent', goal: st.goal, status: st.status, steps, text: st.result || '' };
  agentCard(m, st);
  persist(m);
  $('agent-run').hidden = true;
}
$('task-stop').addEventListener('click', () => api.agentStop());

function clearLog() {
  $('log').textContent = '';
}

function renderTaskMsgs(msgs) {
  clearLog();
  for (const m of msgs) {
    if (m.role === 'user') addMsg('user', m.text);
    else if (m.role === 'ai') showAnswer(addMsg('ai', ''), m.text);
    else if (m.role === 'note') addMsg('note', m.text);
    else if (m.role === 'agent') agentCard(m);
    else if (m.role === 'file') fileCard(m);
  }
  $('log').scrollTop = $('log').scrollHeight;
}

function newTask() {
  if (agentActive(agentState)) return toast('AI가 일하는 중이에요. 끝나거나 멈춘 뒤 새 작업을 시작해 주세요.');
  curTask = null;
  clearLog();
  $('agent-run').hidden = true;
  setTaskTitle('새 작업');
  hideMenus();
  showPane('ask');
}

async function openTask(id) {
  if (agentActive(agentState)) return toast('AI가 일하는 중이에요. 끝나거나 멈춘 뒤 다른 작업을 열어 주세요.');
  const r = await api.tasksGet(id);
  if (!r || !r.ok) return toast((r && r.message) || '작업을 열지 못했어요');
  curTask = { id: r.data.id, title: r.data.title };
  setTaskTitle(r.data.title);
  $('agent-run').hidden = true;
  renderTaskMsgs(r.data.msgs);
  hideMenus();
  showPane('ask');
}

$('task-new').addEventListener('click', newTask);
$('tasks-new2').addEventListener('click', newTask);
$('task-collapse').addEventListener('click', () => api.toggleSidebar());
$('tasks-back').addEventListener('click', () => showPane('ask'));
$('rt-back').addEventListener('click', () => showPane('ask'));
api.onTasksUser(() => {
  // 다른 사람이 로그인했거나 로그아웃: 앞 사람 대화가 보이지 않게 새 작업으로
  curTask = null;
  clearLog();
  setTaskTitle('새 작업');
});

// ---------- 작업 제목 ▾: 지난 작업 ----------
function hideMenus() {
  for (const id of ['task-menu', 'plus-menu', 'perm-menu']) $(id).hidden = true;
}
document.addEventListener('mousedown', (e) => {
  for (const [menu, btn] of [['task-menu', 'task-title-btn'], ['plus-menu', 'plus-btn'], ['perm-menu', 'perm-btn']]) {
    if (!$(menu).hidden && !$(menu).contains(e.target) && !$(btn).contains(e.target)) $(menu).hidden = true;
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenus(); });

function menuItem(label, fn, cls) {
  const b = el('button', `mi${cls ? ' ' + cls : ''}`, label);
  b.addEventListener('click', (e) => {
    e.preventDefault();
    fn();
  });
  return b;
}

$('task-title-btn').addEventListener('click', async () => {
  const m = $('task-menu');
  if (!m.hidden) return (m.hidden = true);
  hideMenus();
  m.textContent = '';
  m.appendChild(menuItem('✎ 새 작업', newTask));
  const r = await api.tasksList();
  if (!r || !r.ok) {
    m.appendChild(el('div', 'mi-note', (r && r.message) || '작업을 불러오지 못했어요'));
  } else {
    const { tasks, projects } = r.data;
    if (projects.length) {
      m.appendChild(el('div', 'mi-group', '프로젝트'));
      for (const p of projects) m.appendChild(menuItem(`📁 ${p.name}  ${p.count ? '· ' + p.count : ''}`, () => { taskFilter = p.id; showPane('tasks'); hideMenus(); }));
    }
    let g = '';
    let n = 0;
    for (const t of tasks) {
      if (n >= 30) break;
      if (t.group !== g) {
        g = t.group;
        m.appendChild(el('div', 'mi-group', g));
      }
      m.appendChild(menuItem(t.title, () => openTask(t.id), curTask && curTask.id === t.id ? 'on' : ''));
      n++;
    }
    if (!tasks.length) m.appendChild(el('div', 'mi-note', '아직 작업이 없어요. 물어보면 작업이 생겨요.'));
  }
  m.appendChild(el('div', 'mi-sep'));
  m.appendChild(menuItem('모두 보기', () => { taskFilter = ''; showPane('tasks'); hideMenus(); }));
  m.appendChild(menuItem('📋 지시함 (마디·세트·루틴)', () => { showPane('routines'); hideMenus(); }));
  m.hidden = false;
});

// ---------- 모든 작업 화면: 프로젝트, 작업, 이름 바꾸기·옮기기·지우기 ----------
let taskFilter = '';
async function renderTaskList() {
  const body = $('tasks-body');
  body.textContent = '';
  const r = await api.tasksList();
  if (!r || !r.ok) return body.appendChild(el('p', 'rt-off', (r && r.message) || '작업을 불러오지 못했어요'));
  const { tasks, projects } = r.data;
  // 프로젝트 줄
  const prow = el('div', 'proj-row');
  const chip = (id, label) => {
    const b = el('button', `chip${taskFilter === id ? ' on' : ''}`, label);
    b.addEventListener('click', () => { taskFilter = id; renderTaskList(); });
    return b;
  };
  prow.appendChild(chip('', `전체 ${tasks.length}`));
  for (const p of projects) prow.appendChild(chip(p.id, `📁 ${p.name} ${p.count}`));
  const addP = el('button', 'chip', '＋ 프로젝트');
  addP.addEventListener('click', () => {
    const inp = document.createElement('input');
    inp.placeholder = '프로젝트 이름 (Enter)';
    inp.className = 'proj-input';
    inp.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        const x = await api.tasksProjectAdd(inp.value);
        if (!x.ok) return toast(x.message);
        taskFilter = x.data.id;
        renderTaskList();
      } else if (e.key === 'Escape') renderTaskList();
    });
    addP.replaceWith(inp);
    inp.focus();
  });
  prow.appendChild(addP);
  body.appendChild(prow);
  const proj = projects.find((p) => p.id === taskFilter);
  if (proj) {
    const pa = el('div', 'rt-acts');
    pa.appendChild(rtBtn('이 프로젝트에 새 작업', 'link', async () => {
      const x = await api.tasksNew(proj.id);
      if (x.ok) { curTask = { id: x.data.id, title: '' }; clearLog(); setTaskTitle('새 작업'); showPane('ask'); }
    }));
    pa.appendChild(rtBtn('프로젝트 지우기', 'link danger', async () => {
      if (!confirm(`'${proj.name}' 프로젝트를 지울까요? 작업은 지우지 않고 묶음만 풀어요.`)) return;
      await api.tasksProjectDel(proj.id);
      taskFilter = '';
      renderTaskList();
    }));
    body.appendChild(pa);
  }
  const q = el('input', 'proj-input');
  q.placeholder = '작업 찾기';
  body.appendChild(q);
  const list = el('div', 'task-list');
  body.appendChild(list);
  const draw = () => {
    list.textContent = '';
    const kw = q.value.trim();
    const xs = tasks.filter((t) => (!taskFilter || t.project === taskFilter) && (!kw || t.title.includes(kw)));
    if (!xs.length) list.appendChild(el('div', 'rt-empty', '작업이 없어요.'));
    let g = '';
    for (const t of xs) {
      if (t.group !== g) {
        g = t.group;
        list.appendChild(el('div', 'mi-group', g));
      }
      const row = el('div', `task-row${curTask && curTask.id === t.id ? ' on' : ''}`);
      const name = el('button', 'task-name', t.title);
      name.addEventListener('click', () => openTask(t.id));
      row.appendChild(name);
      const sel = document.createElement('select');
      sel.className = 'task-proj';
      sel.title = '프로젝트로 옮기기';
      sel.appendChild(new Option('프로젝트 없음', ''));
      for (const p of projects) sel.appendChild(new Option(p.name, p.id));
      sel.value = t.project || '';
      sel.addEventListener('change', async () => { await api.tasksSetProject(t.id, sel.value); renderTaskList(); });
      row.appendChild(sel);
      const ren = el('button', 'link', '이름');
      ren.addEventListener('click', () => {
        const inp = document.createElement('input');
        inp.value = t.title;
        inp.className = 'proj-input';
        inp.addEventListener('keydown', async (e) => {
          if (e.key === 'Enter') {
            await api.tasksRename(t.id, inp.value);
            if (curTask && curTask.id === t.id) setTaskTitle(inp.value);
            renderTaskList();
          } else if (e.key === 'Escape') renderTaskList();
        });
        name.replaceWith(inp);
        inp.focus();
        inp.select();
      });
      row.appendChild(ren);
      const del = el('button', 'link danger', '지우기');
      del.addEventListener('click', async () => {
        if (!confirm(`'${t.title}' 작업을 지울까요? 대화 기록이 지워져요.`)) return;
        await api.tasksRemove(t.id);
        if (curTask && curTask.id === t.id) newTask();
        renderTaskList();
      });
      row.appendChild(del);
      list.appendChild(row);
    }
  };
  q.addEventListener('input', draw);
  draw();
}

// ---------- ＋ 빠른 작업 ----------
$('plus-btn').addEventListener('click', () => {
  const m = $('plus-menu');
  if (!m.hidden) return (m.hidden = true);
  hideMenus();
  m.textContent = '';
  const click = (id) => () => { hideMenus(); $(id).click(); };
  const on = (id) => !window.moduleOn || window.moduleOn(id);
  m.appendChild(menuItem('이 페이지 요약', click('summarize')));
  if (on('erp')) {
    m.appendChild(menuItem('ERP 화면 설명', click('explain')));
    m.appendChild(menuItem('웹 ↔ ERP 비교 (입력칸에 볼 것을 적으면 그 기준)', click('compare')));
    m.appendChild(menuItem('연결 점검 (ERP 화면)', click('reconcile')));
  }
  m.appendChild(menuItem('표 → 엑셀 (AI로 보내지 않음)', click('excel')));
  if (on('docs')) m.appendChild(menuItem('📄 문서 열기: 엑셀·워드·PDF·글 → 요약·표 (이 PC 안)', () => { hideMenus(); window.pickDocs && window.pickDocs(); }));
  if (on('tax')) {
    m.appendChild(el('div', 'mi-sep'));
    m.appendChild(menuItem('홈택스 신고 절차 도움말 (세목 6개)', () => { hideMenus(); window.showHometaxHelp && window.showHometaxHelp(); }));
    m.appendChild(menuItem('신고 안내 (홈택스·위택스)', click('tax-guide')));
    if (on('erp') && !$('asset-tax').hidden) m.appendChild(menuItem('양도·상속·증여', click('asset-tax')));
  }
  if (on('erp') && !$('fund-menu').hidden) {
    m.appendChild(el('div', 'mi-sep'));
    m.appendChild(menuItem('투자·운용 (펀드·출자자·관리보수·미수 보수·투자자산)', click('fund-menu')));
  }
  m.appendChild(el('div', 'mi-sep'));
  m.appendChild(menuItem('📋 지시함 (마디·세트·루틴)', () => { hideMenus(); showPane('routines'); }));
  m.appendChild(menuItem('🗂 모든 작업', () => { hideMenus(); taskFilter = ''; showPane('tasks'); }));
  m.appendChild(menuItem('⚙ 모듈 켜고 끄기', () => { hideMenus(); showPane('modules'); }));
  m.hidden = false;
});

// ---------- 권한: 먼저 묻기 / 모두 허용하기 ----------
// 모두 허용하기 = 되돌릴 수 있는 단계(입력·고르기·평범한 누르기·이동)는 묻지 않고 실행, 최근 10번 되돌리기.
// 어느 쪽이든 저장·삭제·제출·결제·발송·서명·덮어쓰기는 꼭 여쭤보고, 비밀번호·카드 칸과 홈택스 제출·납부·서명은 하지 않는다.
function setPerm(auto) {
  $('agent-auto').checked = !!auto;
  $('perm-label').textContent = auto ? '모두 허용하기' : '먼저 묻기';
  try { localStorage.setItem(PERM_KEY, auto ? 'auto' : 'ask'); } catch (_) { /* 무시 */ }
  if (agentActive(agentState)) api.agentAuto(!!auto);
}
$('perm-btn').addEventListener('click', () => {
  const m = $('perm-menu');
  if (!m.hidden) return (m.hidden = true);
  hideMenus();
  m.textContent = '';
  const auto = $('agent-auto').checked;
  m.appendChild(menuItem(`먼저 묻기${auto ? '' : '  ✓'}`, () => { setPerm(false); hideMenus(); }));
  m.appendChild(el('div', 'mi-note', 'AI가 누르거나 입력하기 전에 한 단계씩 여쭤봐요.'));
  m.appendChild(menuItem(`모두 허용하기${auto ? '  ✓' : ''}`, () => { setPerm(true); hideMenus(); }));
  m.appendChild(el('div', 'mi-note', '되돌릴 수 있는 단계는 묻지 않고 해요. 저장·삭제·제출·결제·발송·서명은 그래도 꼭 여쭤봐요.'));
  m.hidden = false;
});
{
  let saved = null;
  try { saved = localStorage.getItem(PERM_KEY); } catch (_) { /* 무시 */ }
  setPerm(saved ? saved === 'auto' : $('agent-auto').checked);
}

// ---------- 지금 탭 카드(‘지금 탭 내용 함께 보내기’ 대신) ----------
function renderTabCard() {
  const t = activeTab();
  const ok = t && t.url && t.url !== 'about:blank';
  const inc = $('include-page').checked;
  $('tab-card').hidden = !ok || !inc;
  $('tc-add').hidden = !ok || inc;
  if (!ok) return;
  let host = '';
  try { host = new URL(t.url).hostname.replace(/^www\./, ''); } catch (_) { host = ''; }
  $('tc-title').textContent = t.kind === 'erp' ? 'ERP 화면' : t.title || host;
  $('tc-host').textContent = t.kind === 'erp' ? 'ERP 전용 탭' : host;
  $('tc-icon').textContent = t.kind === 'erp' ? 'E' : (host[0] || '?').toUpperCase();
  $('tc-icon').className = `tc-icon${t.kind === 'erp' ? ' erp' : ''}`;
}
$('tc-x').addEventListener('click', () => { $('include-page').checked = false; renderTabCard(); });
$('tc-add').addEventListener('click', () => { $('include-page').checked = true; renderTabCard(); });
api.onTabs(() => renderTabCard());
renderTabCard();
