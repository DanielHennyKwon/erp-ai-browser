'use strict';
// ⚙ 설정(2.0): 내 ERP 연결(회사 자기 ERP·DB)과 내 AI(회사가 계약한 AI 회사·API 키).
// core-modules.js 다음에 읽힌다(같은 전역: $, api, el, toast). API 키는 보내기만 하고 화면으로 돌려받지 않는다(끝 4자리만).
/* global $, api, el, toast */

let connState = null;
let aikState = null;
let aikModels = {}; // provider -> [모델]

function setMsg(id, text, tone) {
  const m = $(id);
  m.textContent = text || '';
  m.className = `set-msg${tone ? ` ${tone}` : ''}`;
}

// ---------- 내 ERP 연결 ----------
function connForm() {
  return { id: $('conn-id').value, name: $('conn-name').value, erpUrl: $('conn-erp').value, supabaseUrl: $('conn-sb').value, publishableKey: $('conn-key').value };
}
function fillConn(c) {
  $('conn-id').value = c ? c.id : '';
  $('conn-name').value = c ? c.name : '';
  $('conn-erp').value = c ? c.erpUrl : '';
  $('conn-sb').value = c ? c.supabaseUrl : '';
  $('conn-key').value = '';
  $('conn-key').placeholder = c ? `공개 키 (지금: ${c.keyShort}, 바꿀 때만 넣기)` : 'Supabase 공개 키 (sb_publishable_…)';
  setMsg('conn-msg', '');
}
function renderConn(st) {
  connState = st || connState;
  if (!connState) return;
  const st2 = connState;
  const act = (st2.list || []).find((c) => c.id === st2.active) || null;
  $('conn-now').textContent = act ? act.name : st2.moduleOn === false ? 'ERP·회계 모듈 꺼짐' : '아직 없음';
  const legacy = $('conn-legacy');
  legacy.hidden = !(act && act.legacy);
  legacy.textContent = act && act.legacy ? st2.legacyNote : '';
  const ul = $('conn-list');
  ul.textContent = '';
  for (const c of st2.list || []) {
    const li = document.createElement('li');
    li.className = `conn-item${c.id === st2.active ? ' on' : ''}`;
    li.appendChild(el('b', '', `${c.name}${c.id === st2.active ? ' · 쓰는 중' : ''}${c.legacy ? ' · 옮기기 전' : ''}`));
    li.appendChild(el('div', 'mod-desc', `${c.erpUrl}\nDB ${c.supabaseUrl}`));
    const row = el('div', 'rt-row');
    if (c.id !== st2.active) {
      const use = document.createElement('button');
      use.textContent = '이 ERP 쓰기';
      use.addEventListener('click', async () => {
        use.disabled = true;
        const r = await api.connActivate(c.id);
        use.disabled = false;
        if (r && r.connection) renderConn(r.connection);
        if (r && !r.ok) toast((r.errors || []).join(' '));
      });
      row.appendChild(use);
    }
    if (!c.legacy) {
      const edit = document.createElement('button');
      edit.className = 'link';
      edit.textContent = '고치기';
      edit.addEventListener('click', () => fillConn(c));
      row.appendChild(edit);
    }
    const del = document.createElement('button');
    del.className = 'link danger';
    del.textContent = '지우기';
    del.addEventListener('click', async () => {
      if (!window.confirm(`'${c.name}' 연결을 지울까요? 회사 ERP와 자료는 그대로 있고, 이 PC의 등록만 지워요.`)) return;
      const r = await api.connRemove(c.id);
      if (r && r.connection) renderConn(r.connection);
    });
    row.appendChild(del);
    li.appendChild(row);
    ul.appendChild(li);
  }
}
async function loadConn() {
  try {
    renderConn(await api.connGet());
  } catch (_) {
    /* 지난 상태로 */
  }
}
$('conn-test').addEventListener('click', async () => {
  const f = connForm();
  setMsg('conn-msg', '시험하는 중…');
  const r = await api.connTest(f);
  if (r.errors && r.errors.length) return setMsg('conn-msg', r.errors.join('\n'), 'bad');
  setMsg('conn-msg', (r.checks || []).map((c) => `${c.ok ? '✓' : '✗'} ${c.name}: ${c.detail}`).join('\n'), r.ok ? 'good' : 'bad');
});
$('conn-save').addEventListener('click', async () => {
  const f = connForm();
  if (f.id && !f.publishableKey && connState) {
    setMsg('conn-msg', '고칠 때도 공개 키를 다시 넣어 주세요(이 PC에서 확인하려고요).', 'bad');
    return;
  }
  setMsg('conn-msg', '저장하는 중…');
  const r = await api.connSave({ ...f, activate: true });
  if (!r.ok) return setMsg('conn-msg', (r.errors || ['저장하지 못했어요.']).join('\n'), 'bad');
  if (r.connection) renderConn(r.connection);
  setMsg('conn-msg', r.restarted === false ? '저장했어요. 다음에 브라우저를 켤 때 이 ERP로 열려요.' : '저장했어요.', 'good');
});
$('conn-new').addEventListener('click', () => fillConn(null));
for (const b of document.querySelectorAll('#conn-sec [data-site]')) b.addEventListener('click', () => api.connOpenSite(b.dataset.site));

// ---------- 내 AI ----------
function curProvider() {
  return $('aik-provider').value;
}
function renderModelSelect(provider, chosen) {
  const sel = $('aik-model');
  sel.textContent = '';
  const list = aikModels[provider] || [];
  const want = chosen || '';
  const opts = list.length ? list : want ? [want] : [];
  if (!opts.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = '키 시험 뒤 골라요';
    sel.appendChild(o);
  }
  for (const id of opts) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = id;
    if (id === want) o.selected = true;
    sel.appendChild(o);
  }
}
function renderAik(st) {
  aikState = st || aikState;
  if (!aikState) return;
  const s = aikState;
  $('aik-off').hidden = !!s.ok;
  $('aik-off').textContent = s.ok ? '' : s.message || '';
  $('aik-body').hidden = !s.ok;
  const cur = s.current || {};
  const pname = (id) => (id === 'erp_server' ? '회사 ERP 서버 AI' : ((s.providers || []).find((p) => p.id === id) || {}).name || id);
  $('aik-now').textContent = cur.ok ? `${pname(cur.provider)}${cur.model ? ` · ${cur.model}` : ''}` : '아직 없음';
  if (!s.ok) return;
  const sel = $('aik-provider');
  const keep = sel.value;
  sel.textContent = '';
  for (const p of s.providers || []) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = `${p.name} · ${p.where}`;
    sel.appendChild(o);
  }
  const keys = (s.keys && s.keys.list) || [];
  sel.value = keep || (s.keys && s.keys.provider && s.keys.provider !== 'erp_server' ? s.keys.provider : 'anthropic');
  const k = keys.find((x) => x.id === sel.value) || {};
  $('aik-has').textContent = k.hasKey ? `저장된 키: …${k.last4}${s.keys.provider === sel.value ? ' · 쓰는 중' : ''}` : '저장된 키 없음';
  $('aik-key').placeholder = k.hasKey ? '새 키로 바꿀 때만 넣기' : `API 키 (${k.keyHint || ''})`;
  renderModelSelect(sel.value, k.model);
  $('aik-ack').checked = false;
  $('aik-ack-text').textContent = `${((s.providers || []).find((p) => p.id === sel.value) || {}).where || 'AI 회사'}로 보내는 것은 회사의 개인정보 국외 이전이에요. 회사 개인정보처리방침에 알렸거나 알릴 거예요.`;
  $('aik-clear').hidden = !k.hasKey;
  $('aik-erp-wrap').hidden = !s.erpServerAllowed;
  $('aik-erp').checked = cur.provider === 'erp_server';
}
async function loadAik() {
  try {
    renderAik(await api.aiKeysGet());
  } catch (_) {
    /* 지난 상태로 */
  }
}
$('aik-provider').addEventListener('change', () => {
  aikState && renderAik(aikState);
  setMsg('aik-msg', '');
});
$('aik-test').addEventListener('click', async () => {
  const p = curProvider();
  setMsg('aik-msg', '키를 시험하는 중(모델 목록만 받아 봐요)…');
  const r = await api.aiKeysTest(p, $('aik-key').value);
  if (!r.ok) return setMsg('aik-msg', r.message || '키를 시험하지 못했어요.', 'bad');
  aikModels[p] = r.models || [];
  renderModelSelect(p, r.suggested);
  setMsg('aik-msg', `키가 맞아요. 모델 ${aikModels[p].length}개를 받았어요.`, 'good');
});
$('aik-save').addEventListener('click', async () => {
  const p = curProvider();
  const key = $('aik-key').value;
  const model = $('aik-model').value;
  let r;
  if (key.trim()) {
    r = await api.aiKeysSet(p, key, model, $('aik-ack').checked);
  } else {
    // 키는 그대로, 모델만 바꾸거나 이 AI 회사로 바꾸기
    r = model ? await api.aiKeysModel(p, model) : { ok: true };
    if (r.ok) r = await api.aiKeysUse(p);
  }
  if (!r.ok) return setMsg('aik-msg', r.message || '저장하지 못했어요.', 'bad');
  $('aik-key').value = '';
  renderAik(r.state);
  setMsg('aik-msg', '저장했어요. 이제 AI 옆 창이 이 AI로 답해요.', 'good');
});
$('aik-clear').addEventListener('click', async () => {
  const p = curProvider();
  if (!window.confirm('이 PC에 저장한 이 AI 회사의 키를 지울까요?')) return;
  const r = await api.aiKeysClear(p);
  if (r && r.state) renderAik(r.state);
  setMsg('aik-msg', '지웠어요.');
});
$('aik-console').addEventListener('click', () => {
  api.connOpenSite(`key-${curProvider()}`);
});
$('aik-erp').addEventListener('change', async (e) => {
  const r = e.target.checked ? await api.aiKeysUse('erp_server') : await api.aiKeysUse(curProvider());
  if (!r.ok) {
    e.target.checked = !e.target.checked;
    setMsg('aik-msg', r.message || '', 'bad');
  } else renderAik(r.state);
});
api.onAiKeys((st) => renderAik(st));

window.loadSettings = function loadSettings() {
  loadConn();
  loadAik();
};
api.onInit((info) => {
  if (info && info.connection) renderConn(info.connection);
});
