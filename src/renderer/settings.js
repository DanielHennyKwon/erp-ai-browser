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

// ---------- 설치 묶음 파일 ----------
// 토큰 칸은 버튼을 누르면 바로 비운다(이 화면에도 남기지 않음)
function bundleReq(extra) {
  const f = connForm();
  return { name: f.name, supabaseUrl: f.supabaseUrl, publishableKey: f.publishableKey, erpUrl: f.erpUrl, ...extra };
}
function bundleReady(on) {
  for (const id of ['bdl-unpack', 'bdl-sql', 'bdl-deploy']) $(id).disabled = !on;
}
$('bdl-pick').addEventListener('click', async () => {
  setMsg('bdl-msg', '묶음을 검사하는 중…');
  const r = await api.bundlePick();
  if (!r.ok) {
    bundleReady(false);
    $('bdl-info').textContent = '';
    return setMsg('bdl-msg', r.message || '', r.message ? 'bad' : '');
  }
  bundleReady(true);
  $('bdl-info').textContent = `ERP ${r.version} · DB ${r.schema} · 파일 ${r.files}개 · ${r.via === 'signature' ? `운영사 서명 ${r.keyId} 확인됨` : `운영사 지문 목록에서 확인됨(${String(r.fingerprint || '').slice(0, 12)}…)`}`;
  setMsg('bdl-msg', '운영사 서명과 모든 파일 지문이 맞아요.', 'good');
});
$('bdl-unpack').addEventListener('click', async () => {
  const r = await api.bundleUnpack(bundleReq());
  setMsg('bdl-msg', r.ok ? `풀었어요: ${r.dir} (site 폴더는 회사 설정을 넣었어요)` : r.message, r.ok ? 'good' : 'bad');
});
$('bdl-sql').addEventListener('click', async () => {
  const token = $('bdl-sbtoken').value;
  $('bdl-sbtoken').value = '';
  if (!confirm('회사 Supabase(위 칸 주소)의 빈 프로젝트에 ERP 설치 SQL을 실행할까요? 이미 설치된 DB면 하지 않아요.')) return;
  setMsg('bdl-msg', '설치 SQL을 실행하는 중…');
  const r = await api.bundleSql(bundleReq({ token }));
  setMsg('bdl-msg', r.ok ? `DB에 설치했어요.${r.code ? ` 설치 코드: ${r.code} (처음 관리자 만들 때 한 번, 적어 두세요)` : ' 설치 코드는 Supabase SQL Editor에서 확인해 주세요.'}` : r.message, r.ok ? 'good' : 'bad');
});
$('bdl-deploy').addEventListener('click', async () => {
  const token = $('bdl-vtoken').value;
  $('bdl-vtoken').value = '';
  const project = $('bdl-project').value.trim();
  if (!confirm(`회사 Vercel의 '${project}' 프로젝트에 ERP 화면을 올릴까요? 같은 이름이 있으면 그 프로젝트에 새 버전으로 올라가요.`)) return;
  setMsg('bdl-msg', 'Vercel에 올리는 중…');
  const r = await api.bundleDeploy(bundleReq({ token, project }));
  if (!r.ok) return setMsg('bdl-msg', r.message, 'bad');
  if (r.url && !$('conn-erp').value) $('conn-erp').value = r.url;
  setMsg('bdl-msg', `올렸어요${r.url ? `: ${r.url}` : ''}. 위 칸 ERP 주소를 확인하고 [연결 시험]을 눌러 주세요.`, 'good');
});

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

// ---------- 장부 금고 ----------
function renderSafe(st) {
  const s = st || {};
  $('safe-create').hidden = !(s.ok && s.owner && !s.created && !s.pending);
  $('safe-open').hidden = !(s.ok && s.owner && !s.unlocked && !s.pending);
  $('safe-backup').hidden = !(s.ok && s.owner && s.unlocked);
  $('safe-folder').hidden = !(s.ok && s.created);
  $('safe-anchor-row').hidden = !(s.ok && s.created);
  $('safe-anchor').checked = !!s.anchorOn;
  $('safe-staff-row').hidden = !(s.ok && s.owner && s.created);
  $('safe-staff').checked = !!s.staffCopies;
  // 직원 PC: 대표가 올린 잠긴 사본을 보관만(열 수 없음)
  const cp = s.copy || {};
  $('safe-copy').hidden = !(s.ok && !s.owner);
  if (s.ok && !s.owner) {
    const size = cp.bytes ? `${(cp.bytes / 1048576).toFixed(1)}MB` : '0MB';
    const head = cp.chains ? `이 PC에 장부 금고 사본 ${cp.files}개 파일(${size}) 보관 중 · 마지막 받음 ${new Date(cp.last).toLocaleString()}` : '이 PC에 보관 중인 장부 금고 사본이 없어요(대표가 켜면 로그인할 때 받아요).';
    const lc = s.copyLast && !s.copyLast.ok ? `받지 못했어요: ${s.copyLast.message}` : '';
    setMsg('safe-copy-msg', [head, '이 사본은 대표의 복구 문구로만 열려서 이 PC에서는 내용을 볼 수 없어요. 대표 PC를 잃었을 때 되살리는 데 써요.', lc].filter(Boolean).join('\n'), lc ? 'bad' : '');
  }
  if (!s.ok) {
    $('safe-now').textContent = '쓸 수 없음';
    setMsg('safe-msg', s.message || '');
    return;
  }
  const n = (s.chains || []).reduce((a, c) => a + (Number(c.lastSeq) || 0), 0);
  $('safe-now').textContent = s.unlocked ? `기록 ${n.toLocaleString()}개 보관` : s.created ? '잠김' : '아직 없음';
  const last = s.last ? (s.last.ok ? `마지막 백업: ${new Date(s.last.at).toLocaleString()} · 새 기록 ${s.last.added}개 · 사슬 검사 통과` : `마지막 백업이 멈췄어요: ${s.last.message}`) : '';
  const cpl = s.owner && s.copyLast ? (s.copyLast.ok ? (s.copyLast.on ? `직원 PC 사본: 회사 저장소에 올림(새 파일 ${s.copyLast.uploaded}개)` : '직원 PC 사본: 꺼짐(회사 저장소 사본 지움)') : `직원 PC 사본을 올리지 못했어요: ${s.copyLast.message}`) : '';
  const anc = s.anchorOn && s.anchorLast ? (s.anchorLast.ok ? `공개 타임스탬프: ${new Date(s.anchorLast.at).toLocaleString()} · 사슬 ${s.anchorLast.done}개 고정(몇 시간 뒤 비트코인 블록에 묶여요, 금고 폴더 anchors)` : `공개 타임스탬프를 보내지 못했어요(다음 백업 때 다시): ${s.anchorLast.message}`) : '';
  setMsg('safe-msg', [!s.owner ? '장부 금고는 회사 대표가 ERP에 로그인했을 때 써요.' : '', s.unlocked ? `폴더: ${s.dir}` : '', last, anc, cpl].filter(Boolean).join('\n'), s.last && !s.last.ok ? 'bad' : '');
}
$('safe-staff').addEventListener('change', async () => {
  const on = $('safe-staff').checked;
  if (!on && !confirm('직원 PC 사본을 끄면 회사 저장소와 직원 PC의 사본이 지워져요. 대표 PC 금고는 그대로예요. 끌까요?')) {
    $('safe-staff').checked = true;
    return;
  }
  const r = await api.safeStaffCopies(on);
  if (r && r.ok) renderSafe(r.state);
  else {
    $('safe-staff').checked = !on;
    setMsg('safe-msg', (r && r.message) || '', 'bad');
  }
});
$('safe-copy-sync').addEventListener('click', async () => {
  setMsg('safe-copy-msg', '사본을 받는 중…');
  await api.safeCopySync();
});
$('safe-copy-folder').addEventListener('click', () => api.safeOpenCopyFolder());
$('safe-anchor').addEventListener('change', async () => {
  const r = await api.safeAnchor($('safe-anchor').checked);
  if (r && r.ok) renderSafe(r.state);
  else setMsg('safe-msg', (r && r.message) || '', 'bad');
});
async function loadSafe() {
  try {
    renderSafe(await api.safeState());
  } catch (_) {
    /* 지난 상태로 */
  }
}
$('safe-make').addEventListener('click', async () => {
  const r = await api.safeCreate($('safe-shares').checked);
  if (!r.ok) return setMsg('safe-msg', r.message || '', 'bad');
  $('safe-phrase').textContent = r.shares && r.shares.length ? r.shares.map((p, i) => `조각 ${i + 1}: ${p}`).join('\n\n') : r.phrase;
  $('safe-typed').placeholder = `${r.check} (예: AB12CD34)`;
  $('safe-create').hidden = true;
  $('safe-show').hidden = false;
});
$('safe-ok').addEventListener('click', async () => {
  setMsg('safe-msg', '금고를 만들고 첫 백업을 하는 중…');
  const r = await api.safeConfirm($('safe-typed').value);
  if (!r.ok) return setMsg('safe-msg', r.message || '', 'bad');
  $('safe-phrase').textContent = '';
  $('safe-typed').value = '';
  $('safe-show').hidden = true;
  renderSafe(r.state);
});
$('safe-unlock').addEventListener('click', async () => {
  const r = await api.safeUnlock([$('safe-p1').value, $('safe-p2').value]);
  $('safe-p1').value = '';
  $('safe-p2').value = '';
  if (!r.ok) return setMsg('safe-msg', r.message || '', 'bad');
  renderSafe(r.state);
});
$('safe-backup').addEventListener('click', async () => {
  setMsg('safe-msg', '새 기록을 가져와 사슬을 검사하는 중…');
  await api.safeBackup();
  loadSafe();
});
$('safe-folder').addEventListener('click', () => api.safeOpenFolder());
api.onSafe((st) => renderSafe(st));

window.loadSettings = function loadSettings() {
  loadConn();
  loadAik();
  loadSafe();
};
api.onInit((info) => {
  if (info && info.connection) renderConn(info.connection);
});
