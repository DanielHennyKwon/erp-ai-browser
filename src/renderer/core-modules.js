'use strict';
// 코어와 모듈(1.0): 모듈 켜고 끄기, ERP 없이 쓸 때의 '이 PC 사용자' 본인 확인, AI 문(사전 고지·국외 처리 동의),
// 문서 끌어다 넣기(일반 업무 모듈), 홈택스 신고 절차 도움말(세무 실무 모듈).
// shell.js 다음에 읽힌다(같은 전역: $, api, addMsg, el, renderMarkdown, showPane, toast, persist).
/* global $, api, addMsg, el, renderMarkdown, showPane, toast, persist */

let modState = { erp: true, docs: true, tax: true };
let modList = [];
let profile = { kind: 'erp', ready: false };

window.moduleOn = (id) => modState[id] !== false;

function applyModules(info) {
  if (!info) return;
  if (Array.isArray(info.modules)) {
    modList = info.modules;
    for (const m of info.modules) modState[m.id] = !!m.on;
  }
  if (typeof info.erp === 'boolean') modState.erp = info.erp;
  if (info.profile) profile = info.profile;
  document.body.classList.toggle('no-erp', !modState.erp);
  document.body.classList.toggle('no-docs', !modState.docs);
  document.body.classList.toggle('no-tax', !modState.tax);
  if (!modState.erp) {
    $('asset-tax').hidden = true;
    const who = $('erp-who');
    who.className = `who ${profile.ready ? 'in' : 'out'}`;
    who.textContent = profile.ready ? '이 PC 사용자' : '본인 확인 전';
    who.title = profile.ready ? '이 PC 사용자(Windows 본인 확인)로 보관함·작업이 열려 있어요' : '[⚙ 모듈]에서 본인 확인을 하면 보관함·작업이 열려요';
    $('tc-x').title = '이 탭 내용 빼기';
  }
  if (!$('pane-modules').hidden) renderModulesPane();
}
api.onInit((info) => applyModules(info));
api.onModules((info) => applyModules(info));
api.onProfile((p) => applyModules({ profile: p }));

// ---------- 모듈 화면 ----------
function renderProfileBox() {
  const box = $('mod-profile');
  box.textContent = '';
  if (modState.erp) {
    box.appendChild(el('span', '', '보관함·작업·지시함은 ERP에 로그인한 사람별로 열려요.'));
    return;
  }
  box.appendChild(el('b', '', profile.ready ? '이 PC 사용자로 열려 있어요' : 'ERP 없이 쓰는 중'));
  box.appendChild(el('span', '', profile.ready ? '보관함·작업·지시함이 이 PC 사용자 것으로 열려 있어요.' : '보관함·작업·지시함을 쓰려면 Windows 본인 확인(Hello)을 해 주세요.'));
  const b = document.createElement('button');
  b.className = profile.ready ? 'link' : 'primary';
  b.textContent = profile.ready ? '닫기' : '본인 확인';
  b.addEventListener('click', async () => {
    b.disabled = true;
    const r = profile.ready ? await api.profileClose() : await api.profileConfirm();
    b.disabled = false;
    if (r && !r.ok && r.message) toast(r.message);
  });
  box.appendChild(b);
}

async function renderModulesPane() {
  try {
    const st = await api.modulesGet();
    applyModulesSilently(st);
  } catch (_) {
    /* 지난 상태로 그림 */
  }
  renderProfileBox();
  if (window.loadSettings) window.loadSettings(); // 내 ERP 연결·내 AI(2.0)
  const ul = $('mod-list');
  ul.textContent = '';
  for (const m of modList) {
    const li = document.createElement('li');
    const lab = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!m.on;
    cb.disabled = !!m.always;
    cb.addEventListener('change', async () => {
      cb.disabled = true;
      const r = await api.modulesSet(m.id, cb.checked).catch((err) => ({ ok: false, message: String(err && err.message || err) }));
      cb.disabled = !!m.always;
      if (!r.ok) {
        cb.checked = !cb.checked;
        if (r.message) toast(r.message);
      }
    });
    lab.appendChild(cb);
    lab.appendChild(el('span', '', m.name));
    if (m.always) lab.appendChild(el('span', 'mod-tag', '늘 켜짐'));
    else if (m.restart) lab.appendChild(el('span', 'mod-tag', '바꾸면 다시 시작'));
    else if (m.industry) lab.appendChild(el('span', 'mod-tag', '이 회사 업종')); // 업종 묶음 모듈(2026-12-18 초안)
    li.appendChild(lab);
    li.appendChild(el('div', 'mod-desc', m.desc));
    ul.appendChild(li);
  }
}
function applyModulesSilently(st) {
  if (!st) return;
  if (Array.isArray(st.modules)) {
    modList = st.modules;
    for (const m of st.modules) modState[m.id] = !!m.on;
  }
  if (typeof st.erp === 'boolean') modState.erp = st.erp; // 2.0: 모듈이 켜져 있어도 회사 ERP를 연결하지 않았으면 ERP 없이
  if (st.profile) profile = st.profile;
}
window.renderModulesPane = renderModulesPane;
$('modules-btn').addEventListener('click', () => {
  if (document.body.classList.contains('no-sidebar')) api.toggleSidebar();
  showPane($('pane-modules').hidden ? 'modules' : 'ask');
});
$('mod-back').addEventListener('click', () => showPane('ask'));

// ---------- AI 문: 사전 고지·국외 처리 동의·꺼진 모듈 ----------
// 처리했으면 true. retry: 안내를 확인한 뒤 같은 요청을 다시 보낸다.
window.handleGate = function handleGate(holder, res, retry) {
  if (!res || !res.code) return false;
  if (res.code === 'ai_notice') {
    const n = res.notice || {};
    holder.className = 'msg notice';
    holder.textContent = '';
    holder.appendChild(el('b', '', n.title || '생성형 AI 사용 안내'));
    const ul = document.createElement('ul');
    for (const line of n.lines || []) ul.appendChild(el('li', '', line));
    holder.appendChild(ul);
    const bar = el('div', 'msg-actions');
    const ok = document.createElement('button');
    ok.className = 'primary';
    ok.textContent = '알겠어요, 보내기';
    ok.addEventListener('click', async () => {
      ok.disabled = true;
      await api.aiNoticeAck();
      holder.className = 'msg ai';
      holder.textContent = '…';
      retry();
    });
    const no = document.createElement('button');
    no.textContent = '보내지 않기';
    no.addEventListener('click', () => {
      holder.className = 'msg note';
      holder.textContent = 'AI로 보내지 않았어요.';
    });
    bar.appendChild(ok);
    bar.appendChild(no);
    holder.appendChild(bar);
    return true;
  }
  if (res.code === 'consent' || res.code === 'kr_only') {
    holder.className = 'msg note';
    holder.textContent = res.message || '국외 처리 동의가 필요해요.';
    const bar = el('div', 'msg-actions');
    const again = document.createElement('button');
    again.textContent = '동의했어요, 다시 확인';
    again.title = '대표·관리자가 ERP의 AI 설정 > AI 처리 장소와 동의에서 동의한 뒤 눌러 주세요';
    again.addEventListener('click', async () => {
      again.disabled = true;
      await api.aiRecheck();
      holder.className = 'msg ai';
      holder.textContent = '…';
      retry();
    });
    bar.appendChild(again);
    holder.appendChild(bar);
    return true;
  }
  if (res.code === 'module_off' || res.code === 'no_account') {
    holder.className = 'msg note';
    holder.textContent = res.message || '';
    return true;
  }
  return false;
};

// ---------- 문서 끌어다 넣기(코어) → 일반 업무 모듈 ----------
const MAX_DOC = 20 * 1024 * 1024;
const DOC_RE = /\.(xlsx|xlsm|docx|pdf|txt|csv|tsv|md)$/i;

async function readDocs(files) {
  const list = Array.from(files || []).slice(0, 5);
  if (!list.length) return;
  if (!window.moduleOn('docs')) {
    toast('일반 업무 모듈이 꺼져 있어요. ⚙ 모듈에서 켜 주세요.');
    return;
  }
  showPane('ask');
  for (const f of list) {
    if (!DOC_RE.test(f.name)) {
      addMsg('note', `${f.name}: 엑셀(.xlsx)·워드(.docx)·PDF·글(.txt·.csv) 파일만 읽어요.`);
      continue;
    }
    if (f.size > MAX_DOC) {
      addMsg('note', `${f.name}: 20MB보다 큰 파일은 읽지 않아요.`);
      continue;
    }
    const card = addMsg('doc', `${f.name} 읽는 중…`);
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      const r = await api.docsRead(f.name, buf);
      renderDocCard(card, r, f.name);
    } catch (err) {
      card.className = 'msg note';
      card.textContent = `${f.name}: ${err.message || err}`;
    }
  }
}

function renderDocCard(card, r, name) {
  if (!r || !r.ok) {
    card.className = 'msg note';
    card.textContent = `${name}: ${(r && r.message) || '읽지 못했어요.'}`;
    return;
  }
  card.className = 'msg doc md';
  card.textContent = '';
  card.appendChild(el('div', 'doc-head', `📄 ${r.name}`));
  card.appendChild(el('div', 'doc-meta', r.meta || ''));
  const body = document.createElement('div');
  renderMarkdown(body, r.markdown || '');
  card.appendChild(body);
  const bar = el('div', 'msg-actions');
  if (r.tableCount) {
    const xl = document.createElement('button');
    xl.textContent = r.tableCount > 1 ? `표 ${r.tableCount}개 → 엑셀` : '표 → 엑셀';
    xl.addEventListener('click', async () => {
      const s = await api.docsExcel(r.id);
      if (s && s.ok) toast(s.message || '저장했어요.');
      else if (s && !s.canceled) toast(s.message || '저장하지 못했어요.');
    });
    bar.appendChild(xl);
  }
  const copy = document.createElement('button');
  copy.textContent = '요약 복사';
  copy.addEventListener('click', () => api.copy(r.markdown || ''));
  bar.appendChild(copy);
  {
    // 2.0: 회사가 넣은 AI 키가 있으면 ERP 없이도 쓴다(없으면 AI 문이 '내 AI에서 키를 넣어 주세요'로 알림)
    const more = document.createElement('button');
    more.textContent = '✦ AI로 더 자세히';
    more.title = '이 문서의 글을 회사가 고른 AI(내 AI)로 이 PC에서 바로 보내 요약합니다. 주민·카드번호는 지우고 연락처·번호는 가명 코드로 바꿔 보내요. 처음엔 생성형 AI 사용 안내를 보여 드려요.';
    more.addEventListener('click', () => askDocAi(r));
    bar.appendChild(more);
  }
  card.appendChild(bar);
  card.appendChild(el('div', 'local-label', '이 PC에서 처리 · AI 안 씀'));
  persist({ role: 'note', text: `문서 요약: ${r.name}\n${(r.markdown || '').slice(0, 1800)}` });
}

async function askDocAi(r, again) {
  const holder = again || addMsg('ai', '…');
  const q = $('question').value.trim();
  const res = await api.docsAi(r.id, q);
  if (!res.ok && window.handleGate(holder, res, () => askDocAi(r, holder))) return;
  if (res.ok) {
    // shell.js의 showAnswer는 전역 함수
    window.showAnswer ? window.showAnswer(holder, res.answer, '', res.route) : (holder.textContent = res.answer);
    persist({ role: 'ai', text: res.answer || '' });
  } else {
    holder.className = 'msg note';
    holder.textContent = res.message || '실패했어요.';
  }
}

window.pickDocs = function pickDocs() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.accept = '.xlsx,.xlsm,.docx,.pdf,.txt,.csv,.tsv,.md';
  inp.addEventListener('change', () => readDocs(inp.files));
  inp.click();
};

{
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  document.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    $('drop-hint').hidden = !window.moduleOn('docs');
  });
  document.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) $('drop-hint').hidden = true;
  });
  document.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    $('drop-hint').hidden = true;
    readDocs(e.dataTransfer.files);
  });
}

// ---------- 세무 실무 모듈: 홈택스 신고 절차 도움말 ----------
window.showHometaxHelp = async function showHometaxHelp(startId) {
  showPane('ask');
  const r = await api.helpList();
  if (!r || !r.ok) {
    addMsg('note', (r && r.message) || '도움말을 열지 못했어요.');
    return;
  }
  const card = addMsg('help', '');
  card.className = 'msg help md';
  card.textContent = '';
  card.appendChild(el('div', 'doc-head', '홈택스 신고 절차 도움말'));
  card.appendChild(el('div', 'doc-meta', '로그인·제출·납부·전자서명은 직접 하셔야 해요. 이 도움말은 안내만 하고 AI로 보내지 않아요.'));
  const tabsRow = el('div', 'help-tabs');
  const body = document.createElement('div');
  const draw = async (id) => {
    for (const b of tabsRow.children) b.classList.toggle('on', b.dataset.id === id);
    const h = await api.helpGet(id);
    if (!h || !h.ok) {
      body.textContent = (h && h.message) || '';
      return;
    }
    renderMarkdown(body, h.markdown);
    // [확인 필요] 표시는 눈에 띄게
    for (const node of body.querySelectorAll('li, p, td, h3, h4')) {
      if (/\[[^\]]*확인 필요[^\]]*\]|확인 필요/.test(node.textContent)) node.classList.add('has-check');
    }
  };
  for (const it of r.items) {
    const b = document.createElement('button');
    b.textContent = it.name;
    if (it.checks) b.title = `확인 필요 표시 ${it.checks}개`;
    b.dataset.id = it.id;
    b.addEventListener('click', () => draw(it.id));
    tabsRow.appendChild(b);
  }
  card.appendChild(tabsRow);
  card.appendChild(body);
  const bar = el('div', 'msg-actions');
  const open = document.createElement('button');
  open.textContent = '홈택스 열기';
  open.addEventListener('click', () => api.guideOpen('hometax'));
  bar.appendChild(open);
  card.appendChild(bar);
  card.appendChild(el('div', 'local-label', `이 PC 안의 정리본 · AI 안 씀${r.source ? ` · ${r.source}` : ''}`));
  if (r.items.length) await draw(startId && r.items.some((x) => x.id === startId) ? startId : r.items[0].id);
};

// ERP 없이 쓸 때 잠금 화면의 'ERP 다시 로그인으로 열기'는 '로그인 지우고 열기'로
api.onGuard((st) => {
  if (!st) return;
  $('unlock-erp').textContent = st.erpOff ? '로그인 지우고 열기' : 'ERP 다시 로그인으로 열기';
  $('unlock-erp').title = st.erpOff ? '일반 탭 로그인(구글 등)을 지우고 보관함·작업을 닫은 뒤 화면을 열어요' : '';
});
