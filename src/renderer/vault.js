'use strict';
// 북마크·비밀번호 관리 창. 화면은 글자를 innerHTML로 넣지 않고 요소를 만들어 넣는다(북마크 제목 등은 남이 쓴 글일 수 있음).
const api = window.vaultApi;
const main = document.getElementById('main');

let section = new URLSearchParams(location.search).get('section') || 'bookmarks';
let editing = null; // 고치는 중인 항목 id
let lockTimer = null;

// ---------- 작은 도구 ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
// null·false는 빼고 본문을 바꾼다
function put(...kids) {
  main.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
}
let toastTimer;
function toast(t) {
  const el = document.getElementById('toast');
  el.textContent = t;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3500);
}
async function call(p) {
  const r = await p;
  if (!r || !r.ok) {
    if (r && r.code === 'locked') {
      render();
    }
    throw new Error((r && r.message) || '요청에 실패했어요');
  }
  return r.data;
}
async function act(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    return await fn();
  } catch (e) {
    toast(e.message || String(e));
    return undefined;
  } finally {
    if (btn) btn.disabled = false;
  }
}

function setNav() {
  for (const b of document.querySelectorAll('.nav-btn')) b.classList.toggle('on', b.dataset.sec === section || ((section === 'unlock-fill' || section === 'add-login') && b.dataset.sec === 'passwords'));
}
for (const b of document.querySelectorAll('.nav-btn')) b.addEventListener('click', () => go(b.dataset.sec));
function go(s) {
  section = s;
  editing = null;
  render();
}
api.onSection(go);
api.onChanged(() => {
  if (!editing) render();
});

// ---------- 그리기 ----------
async function render() {
  setNav();
  clearInterval(lockTimer);
  let st;
  try {
    st = await call(api.status());
  } catch (e) {
    put(h('p', { class: 'warn' }, e.message));
    return;
  }
  document.getElementById('who').textContent = st.ready ? `ERP 사용자: ${st.user || '로그인됨'}` : '';
  if (!st.ready) {
    put(h('h2', {}, '내 보관함'), h('div', { class: 'card' }, st.message));
    return;
  }
  if (section === 'bookmarks') return renderBookmarks();
  if (section === 'settings') return renderSettings(st);
  if (section === 'usage') return renderUsage(st.lock);
  return renderPasswords(st.lock);
}

// ---------- 사용 기록(2.0.1) ----------
// 언제 어느 사이트에 채우거나 보거나 복사했는지. 아이디·비밀번호 값은 적지 않아요.
async function renderUsage(lock) {
  if (!lock.unlocked) return renderLocked(lock);
  let data;
  try {
    data = await call(api.usageList());
  } catch (e) {
    return render();
  }
  const fmt = (ms) => new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const rows = data.items.map((x) => h('div', { class: 'usage-row' }, h('span', { class: 'when' }, fmt(x.at)), h('b', { class: 'site' }, x.host), h('span', { class: 'what' + (x.action === 'copy' || x.action === 'reveal' || x.action === 'export' ? ' strong' : '') }, x.label)));
  put(
    h('h2', {}, '사용 기록'),
    h('p', { class: 'muted' }, `언제 어느 사이트에 아이디·비밀번호를 채우거나 보거나 복사했는지 보여 줘요. 사이트와 시각만 적고 아이디·비밀번호는 적지 않아요. 최근 ${data.keepDays}일, 최대 ${data.max}개까지 이 PC에만 암호화해 둬요. 모르는 기록이 있으면 그 사이트 비밀번호를 바꿔 주세요.`),
    h('div', { class: 'bar' }, h('button', { class: 'danger', onclick: async (e) => { if (confirm('사용 기록을 모두 지울까요? 비밀번호는 그대로예요.')) { await act(e.currentTarget, () => call(api.usageClear())); render(); } } }, '기록 지우기')),
    h('div', { class: 'card' }, ...(rows.length ? rows : [h('p', { class: 'muted' }, '아직 기록이 없어요.')])),
  );
}

// ---------- 북마크 ----------
async function renderBookmarks() {
  let list;
  let browsers = [];
  try {
    [list, browsers] = await Promise.all([call(api.bmList()), call(api.bmBrowsers()).catch(() => [])]);
  } catch (e) {
    put(h('p', { class: 'warn' }, e.message));
    return;
  }
  const after = (p) => async (e) => {
    const r = await act(e.currentTarget, () => call(p()));
    if (r && r.message) toast(r.message);
    render();
  };
  const bar = h(
    'div',
    { class: 'bar' },
    h('button', { onclick: async (e) => { const name = prompt('새 폴더 이름'); if (name) await act(e.currentTarget, () => call(api.bmOp('folder', { title: name }))); render(); } }, '＋ 새 폴더'),
    ...browsers.map((b) => h('button', { onclick: after(() => api.bmImportBrowser(b.id)), title: '이 PC에 설치된 브라우저의 북마크 파일을 읽어 옵니다' }, `${b.label}에서 가져오기`)),
    h('button', { onclick: after(() => api.bmImportHtml()) }, 'HTML 파일 가져오기'),
    h('span', { class: 'sp' }),
    h('button', { onclick: after(() => api.bmExport()) }, 'HTML 파일로 내보내기'),
  );
  const items = list.items;
  const ul = h('ul', { class: 'tree' });
  if (!items.length) ul.append(h('li', { class: 'empty' }, '아직 북마크가 없어요. 위에서 다른 브라우저의 북마크를 가져오거나, 페이지에서 ☆를 눌러 넣어 보세요.'));
  for (const it of items) ul.append(bookmarkRow(it));
  put(
    h('h2', {}, '☆ 북마크'),
    h('p', { class: 'sub' }, `북마크 ${list.urls}개 · 폴더 ${list.folders}개. ERP 로그인한 사람마다 따로 저장돼요.`),
    bar,
    ul,
  );
}

function bookmarkRow(it) {
  const li = h('li', { style: `padding-left:${10 + it.depth * 22}px` });
  if (editing === it.id) {
    li.classList.add('editing');
    const title = h('input', { value: it.title, placeholder: '이름' });
    const url = it.type === 'url' ? h('input', { value: it.url, placeholder: 'https://' }) : null;
    li.append(
      h('span', {}, it.type === 'folder' ? '📁' : '🔗'),
      title,
      url,
      h('div', { class: 'acts' },
        h('button', { class: 'pri sm', onclick: async (e) => { await act(e.currentTarget, () => call(api.bmOp('update', { id: it.id, title: title.value, ...(url ? { url: url.value } : {}) }))); editing = null; render(); } }, '저장'),
        h('button', { class: 'sm', onclick: () => { editing = null; render(); } }, '취소'),
      ),
    );
    setTimeout(() => title.focus(), 0);
    return li;
  }
  const op = (name, args) => async (e) => {
    await act(e.currentTarget, () => call(api.bmOp(name, { id: it.id, ...args })));
    render();
  };
  const text =
    it.type === 'folder'
      ? h('span', { class: 't' }, h('b', {}, it.title))
      : h('span', { class: 't' }, h('a', { class: 'open', title: '새 탭에서 열기', onclick: () => act(null, () => call(api.bmOpen(it.url))) }, it.title), h('span', { class: 'u' }, it.url));
  li.append(
    h('span', {}, it.type === 'folder' ? '📁' : '🔗'),
    text,
    h('div', { class: 'acts' },
      h('button', { class: 'sm', title: '위로', onclick: op('move', { dir: 'up' }) }, '↑'),
      h('button', { class: 'sm', title: '아래로', onclick: op('move', { dir: 'down' }) }, '↓'),
      h('button', { class: 'sm', onclick: () => { editing = it.id; render(); } }, '고치기'),
      h('button', { class: 'sm danger', onclick: async (e) => { if (confirm(it.type === 'folder' ? `'${it.title}' 폴더와 그 안의 북마크를 모두 지울까요?` : `'${it.title}' 북마크를 지울까요?`)) await op('remove', {})(e); } }, '지우기'),
    ),
  );
  return li;
}

// ---------- 비밀번호 ----------
async function renderPasswords(lock) {
  if (!lock.unlocked) return renderLocked(lock);
  let data;
  try {
    data = await call(api.pwList());
  } catch (e) {
    return render();
  }
  // 잠금 풀린 동안 20초마다 확인해서, 5분 동안 아무것도 안 하면 다시 잠긴 화면으로
  lockTimer = setInterval(async () => {
    const s = await api.lockState();
    if (s && s.ok && !s.data.unlocked) render();
  }, 20000);
  const reload = () => render();
  const pinMode = lock.mode === 'pin';
  const bar = h(
    'div',
    { class: 'bar' },
    h('button', { class: 'pri', onclick: () => addForm() }, '＋ 직접 추가'),
    h('button', { onclick: async (e) => { const r = await act(e.currentTarget, () => call(api.pwImport())); if (r && !r.canceled) toast(`${r.file}: 새로 ${r.added}개, 바꾼 것 ${r.updated}개, 같은 것 ${r.same}개` + (r.skipped ? `, 건너뜀 ${r.skipped}개` : '')); reload(); } }, 'CSV 가져오기'),
    h('button', { onclick: async (e) => { const r = await act(e.currentTarget, () => call(api.pwExport())); if (r && r.saved) toast(`${r.saved}로 저장했어요. 옮긴 뒤에는 파일을 지워 주세요`); } }, 'CSV 내보내기'),
    h('span', { class: 'sp' }),
    pinMode ? h('button', { onclick: async (e) => { await act(e.currentTarget, () => call(api.lockNow())); render(); } }, '🔒 지금 잠그기') : null,
    h('button', { onclick: () => go('settings') }, '⚙ 설정'),
  );
  const rows = data.entries.map((e) => pwRow(e));
  const table = h(
    'table',
    {},
    h('thead', {}, h('tr', {}, h('th', {}, '사이트'), h('th', {}, '아이디'), h('th', {}, '비밀번호'), h('th', {}, ''))),
    h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: '4', class: 'empty' }, '저장한 로그인이 없어요. 사이트에서 로그인하면 저장할지 여쭤봐요.'))),
  );
  const never = data.never.length
    ? h('div', { class: 'card' }, h('h3', {}, '저장을 묻지 않는 사이트'), ...data.never.map((host) => h('div', { class: 'row' }, h('span', {}, host), h('button', { class: 'sm', onclick: async (e) => { await act(e.currentTarget, () => call(api.pwOp('unnever', { host }))); reload(); } }, '다시 묻기'))))
    : null;
  put(
    h('h2', {}, '🔒 비밀번호 보관함'),
    h('p', { class: 'sub' }, `저장한 로그인 ${data.entries.length}개. 사이트 이름이나 [로그인]을 누르면 그 사이트를 새 탭으로 열고 자동으로 로그인해요. ` + (pinMode ? '보관함 비밀번호로 열었어요. 5분 동안 아무것도 안 하면 다시 잠겨요.' : 'ERP 로그인으로 확인된 내 보관함이라 따로 비밀번호가 없어요.')),
    section === 'unlock-fill' ? h('div', { class: 'okbox' }, '보관함을 열었어요. 탭으로 돌아가 아이디 칸을 누르거나 [🔑 보관함]을 누르면 채워져요.') : null,
    bar,
    h('div', { id: 'addbox' }),
    table,
    never,
  );
  if (section === 'add-login') addForm(true);
}

function pwRow(e) {
  const pwCell = h('td', { class: 'pw' }, '••••••••');
  if (editing === e.id) {
    const user = h('input', { value: e.username, placeholder: '아이디' });
    const pass = h('input', { type: 'password', placeholder: '새 비밀번호 (비워 두면 그대로)' });
    const site = h('input', { value: e.origin, placeholder: 'https://' });
    return h('tr', {},
      h('td', {}, site),
      h('td', {}, user),
      h('td', {}, pass),
      h('td', {},
        h('button', { class: 'pri sm', onclick: async (ev) => { const args = { id: e.id, origin: site.value, username: user.value }; if (pass.value) args.password = pass.value; await act(ev.currentTarget, () => call(api.pwOp('edit', args))); editing = null; render(); } }, '저장'),
        ' ',
        h('button', { class: 'sm', onclick: () => { editing = null; render(); } }, '취소'),
      ),
    );
  }
  let shown = false;
  const showBtn = h('button', { class: 'sm', onclick: async (ev) => {
    if (shown) { pwCell.textContent = '••••••••'; shown = false; showBtn.textContent = '보기'; return; }
    const pw = await act(ev.currentTarget, () => call(api.pwReveal(e.id)));
    if (pw == null) return;
    pwCell.textContent = pw;
    shown = true;
    showBtn.textContent = '숨기기';
    setTimeout(() => { if (shown) { pwCell.textContent = '••••••••'; shown = false; showBtn.textContent = '보기'; } }, 20000);
  } }, '보기');
  const login = async (ev) => {
    const r = await act(ev.currentTarget, () => call(api.pwLogin(e.id)));
    if (r) toast(`${r.host}를 열었어요. 로그인 화면이 뜨면 채우고 로그인해요`);
  };
  return h('tr', {},
    h('td', { title: (e.loginUrl || e.origin) + ' · 누르면 열고 로그인' }, h('a', { href: '#', class: 'site', onclick: (ev) => { ev.preventDefault(); login(ev); } }, e.host)),
    h('td', {}, e.username || h('span', { class: 'muted' }, '(없음)')),
    pwCell,
    h('td', {},
      h('button', { class: 'pri sm', onclick: login, disabled: !/^https:/.test(e.origin) }, '로그인'), ' ',
      showBtn, ' ',
      h('button', { class: 'sm', title: '30초 뒤 클립보드에서 지워요', onclick: async (ev) => { if (await act(ev.currentTarget, () => call(api.pwCopy(e.id)))) toast('복사했어요. 30초 뒤 클립보드에서 지워요'); } }, '복사'), ' ',
      h('button', { class: 'sm', onclick: () => { editing = e.id; render(); } }, '고치기'), ' ',
      h('button', { class: 'sm danger', onclick: async (ev) => { if (confirm(`${e.host}의 ${e.username || '이'} 로그인을 지울까요?`)) { await act(ev.currentTarget, () => call(api.pwOp('remove', { id: e.id }))); render(); } } }, '지우기'),
    ),
  );
}

async function addForm(fromTab) {
  const box = document.getElementById('addbox');
  if (!box) return;
  // 지금 보고 있는 탭의 사이트를 미리 넣어 준다(https 웹 탭일 때만)
  let cur = null;
  try {
    cur = await call(api.currentSite());
  } catch {
    cur = null;
  }
  const site = h('input', { placeholder: 'https://사이트주소', value: cur ? cur.origin : '' });
  const user = h('input', { placeholder: '아이디' });
  const pass = h('input', { type: 'password', placeholder: '비밀번호' });
  box.replaceChildren(
    h('div', { class: 'card' },
      h('h3', {}, cur ? `로그인 직접 추가 (지금 탭: ${cur.host})` : '로그인 직접 추가'),
      h('div', { class: 'row' }, site, user, pass,
        h('button', { class: 'pri', onclick: async (e) => { const r = await act(e.currentTarget, () => call(api.pwOp('add', { origin: site.value, username: user.value, password: pass.value }))); if (r) { toast(r === 'updated' ? '비밀번호를 바꿨어요' : '저장했어요'); render(); } } }, '저장'),
        h('button', { onclick: () => box.replaceChildren() }, '취소'),
      ),
    ),
  );
  (cur ? user : site).focus();
  if (fromTab) section = 'passwords';
}

// 잠긴 화면(보관함 비밀번호 방식일 때만): 보관함 비밀번호를 넣으면 열린다.
function renderLocked(lock) {
  const parts = [h('h2', {}, '🔒 비밀번호 보관함'), h('p', { class: 'sub' }, `저장한 로그인 ${lock.count}개. 보관함 비밀번호를 정해 두셔서, 넣어야 열려요.`)];
  if (section === 'unlock-fill') parts.push(h('div', { class: 'okbox' }, lock.canFill ? '자동 채우기가 켜졌어요. 탭으로 돌아가 아이디 칸을 누르세요.' : '탭에서 저장된 로그인을 채우려면, 이번에 앱을 켠 뒤 한 번 보관함 비밀번호를 넣어야 해요. 그 뒤로는 앱을 끄거나 ERP에서 로그아웃할 때까지 채워져요.'));
  const card = h('div', { class: 'card' }, h('h3', {}, '보관함 비밀번호'));
  if (lock.pinWait) card.append(h('div', { class: 'warn' }, `여러 번 틀려서 ${lock.pinWait}초 뒤에 다시 할 수 있어요.`));
  const pin = h('input', { type: 'password', placeholder: '보관함 비밀번호', autocomplete: 'off' });
  const go2 = async (e) => { const r = await act(e.currentTarget || null, () => call(api.pcPin(pin.value))); if (r && !r.ok) toast(r.message); render(); };
  pin.addEventListener('keydown', (e) => { if (e.key === 'Enter') go2(e); });
  card.append(h('div', { class: 'row' }, pin, h('button', { class: 'pri', onclick: go2 }, '열기')));
  card.append(h('p', { class: 'muted' }, '잊으셨으면 ERP에서 로그아웃했다가 다시 로그인해도 비밀번호는 풀리지 않아요. 보관함 비밀번호는 이 PC에만 있어 되찾을 수 없어요.'));
  parts.push(card);
  setTimeout(() => pin.focus(), 0);
  put(...parts);
}

// 보관함 비밀번호 정하기·바꾸기·없애기
function pinForm(lock) {
  const has = lock.mode === 'pin';
  const cur = has ? h('input', { type: 'password', placeholder: '지금 보관함 비밀번호' }) : null;
  const a = h('input', { type: 'password', placeholder: has ? '새 보관함 비밀번호 (6자 이상)' : '보관함 비밀번호 (6자 이상)' });
  const b = h('input', { type: 'password', placeholder: '한 번 더' });
  const setBtn = h('button', { class: 'pri', onclick: async (e) => {
    if (a.value !== b.value) return toast('두 칸이 서로 달라요');
    const r = await act(e.currentTarget, () => call(api.setLockMode('pin', a.value, cur ? cur.value : '')));
    if (r && !r.ok) return toast(r.message);
    if (r) { toast(has ? '보관함 비밀번호를 바꿨어요' : '이제 보관함을 열 때 보관함 비밀번호를 받아요'); render(); }
  } }, has ? '바꾸기' : '정하기');
  const rows = [h('div', { class: 'row' }, cur, a, b, setBtn)];
  if (has) {
    rows.push(h('div', { class: 'row' }, h('button', { onclick: async (e) => {
      if (!cur.value) { toast('지금 보관함 비밀번호를 넣어 주세요'); cur.focus(); return; }
      if (!confirm('보관함 비밀번호를 없앨까요? 그러면 ERP에 로그인만 하면 보관함이 열려요.')) return;
      const r = await act(e.currentTarget, () => call(api.setLockMode('login', '', cur.value)));
      if (r && !r.ok) return toast(r.message);
      if (r) { toast('보관함 비밀번호를 없앴어요. ERP 로그인으로 열려요'); render(); }
    } }, '보관함 비밀번호 없애기')));
  }
  return rows;
}

// ---------- 잠금 설정 ----------
function renderSettings(st) {
  const lock = st.lock;
  const pinMode = lock.mode === 'pin';
  const parts = [h('h2', {}, '⚙ 보관함 설정'), h('p', { class: 'sub' }, `암호화: ${st.crypto}. 파일은 이 PC의 앱 데이터 폴더에 ERP 사용자별로 따로 있어요.`)];
  // 편하게 쓰기(0.8.1): 자동 채우기, 자동 로그아웃
  const easy = h('div', { class: 'card' }, h('h3', {}, '편하게 쓰기'));
  parts.push(easy);
  call(api.prefsGet()).then((p) => {
    if (!p) return;
    const fill = h('input', { type: 'checkbox' });
    fill.checked = !!p.autoFill;
    fill.addEventListener('change', async () => { const r = await call(api.prefsSet({ autoFill: fill.checked })); if (r) toast(fill.checked ? '저장된 사이트에 가면 아이디·비밀번호를 바로 채워요' : '아이디 칸을 누를 때만 채워요'); });
    const sel = h('select', {}, ...[[0, '끄기'], [10, '10분'], [30, '30분'], [60, '1시간'], [120, '2시간'], [240, '4시간']].map(([m, t]) => { const o = h('option', { value: String(m) }, t); if (m === p.logoutMin) o.selected = true; return o; }));
    sel.addEventListener('change', async () => { const r = await call(api.prefsSet({ logoutMin: Number(sel.value) })); if (r) toast(r.logoutMin ? `보관함으로 로그인한 사이트는 ${sel.options[sel.selectedIndex].text} 뒤 자동 로그아웃해요` : '자동 로그아웃을 껐어요'); });
    const keepG = h('input', { type: 'checkbox' });
    keepG.checked = p.keepGoogle !== false;
    keepG.addEventListener('change', async () => { const r = await call(api.prefsSet({ keepGoogle: keepG.checked })); if (r) toast(keepG.checked ? '구글은 자동 로그아웃하지 않고 로그인을 유지해요' : '구글도 정한 시간 뒤 자동 로그아웃해요'); });
    easy.append(
      h('label', { class: 'row' }, fill, ' 저장된 사이트에 가면 아이디·비밀번호 자동 입력 (계정이 여럿이면 고르는 줄이 떠요)'),
      h('label', { class: 'row' }, keepG, ' 구글은 크롬처럼 로그인 유지 (자동 로그아웃 빼기, 껐다 켜도 그대로)'),
      h('p', { class: 'muted' }, p.sharedPc
        ? '이 PC는 [보호]에서 여러 사람이 쓰는 PC로 정해져 있어요. 그래서 구글도 자동 로그아웃에 들어가고, 자리를 뜨거나 창을 닫을 때 모든 로그인을 지울지 확인해요.'
        : '주의: 이 PC를 여러 사람이 쓰면 구글 로그인이 남아 다음 사람이 앞 사람의 메일·드라이브를 볼 수 있어요. 그럴 때는 위쪽 [보호]에서 \'여러 사람이 써요\'를 골라 주세요.'),
      h('div', { class: 'row' }, h('span', {}, '보관함 계정으로 로그인한 사이트 자동 로그아웃: '), sel),
      h('p', { class: 'muted' }, '로그인하고 정한 시간이 지나면 그 사이트의 로그인 정보(쿠키)를 지우고 탭을 새로 고쳐요. 다른 사이트는 그대로예요. 아이디·비밀번호를 넣으면 저장할지 늘 여쭤봐요(저장을 묻지 않기로 한 사이트는 빼고).'),
    );
    if (p.timers && p.timers.length) {
      easy.append(h('h3', {}, '로그아웃 예정'), ...p.timers.map((x) => h('div', { class: 'row' }, h('span', {}, `${x.host} · ${new Date(x.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`), h('button', { class: 'sm', onclick: async (ev) => { await act(ev.currentTarget, () => call(api.logoutNow(x.host))); render(); } }, '지금 로그아웃'))));
    }
  });
  parts.push(
    h('div', { class: 'card' },
      h('h3', {}, '보관함을 여는 방법 (기본: 비밀번호 없음)'),
      h('p', {}, h('b', {}, pinMode ? '지금: ERP 로그인 + 보관함 비밀번호' : '지금: ERP 로그인만')),
      h('p', { class: 'muted' }, 'ERP에 로그인해서 서버가 누구인지 확인해 준 뒤에만 그 사람의 보관함이 열려요. 로그아웃하거나 다른 사람이 로그인하면 바로 닫혀요.'),
      pinMode
        ? h('p', { class: 'muted' }, '보관함 비밀번호를 정해 두셔서, 로그인 뒤에도 보관함을 볼 때(5분마다)와 앱을 켠 뒤 처음 자동 채우기를 할 때 보관함 비밀번호를 받아요.')
        : h('p', { class: 'muted' }, '따로 비밀번호 없이 ERP 로그인만으로 열려요. 여럿이 같은 Windows 계정을 쓰는 것처럼 특별한 사정이 있을 때만 아래에서 보관함 비밀번호를 정하세요.'),
    ),
  );
  const pinCard = h('details', { class: 'card', ...(pinMode ? { open: '' } : {}) }, h('summary', {}, pinMode ? '보관함 비밀번호 바꾸기·없애기' : '보관함 비밀번호 정하기 (선택, 특별한 사정이 있을 때만)'));
  pinCard.append(h('p', { class: 'muted' }, 'ERP 비밀번호와 다르게 정해 주세요. 이 PC에만 저장해(되돌릴 수 없게 바꿔서) 잊으면 되찾을 수 없어요.'));
  if (lock.pinWait) pinCard.append(h('div', { class: 'warn' }, `여러 번 틀려서 ${lock.pinWait}초 뒤에 다시 할 수 있어요.`));
  pinCard.append(...pinForm(lock));
  parts.push(pinCard);
  parts.push(
    h('div', { class: 'card' },
      h('h3', {}, '지키는 방법'),
      h('ul', {},
        h('li', {}, '비밀번호는 이 PC에만 암호화해 저장하고 ERP 서버·AI로 보내지 않아요. AI 옆 창과 맡기기는 이 창을 읽지 못해요.'),
        h('li', {}, 'Windows 암호화(DPAPI)라 다른 Windows 계정이나 다른 PC로 파일을 옮기면 열리지 않아요.'),
        h('li', {}, '사이트에서 로그인하면 저장할지 묻고, 저장된 사이트에 가면 아이디·비밀번호를 채워요(빈 칸에만). 보관함 목록에서 사이트를 누르면 열고 로그인까지 해요.'),
        h('li', {}, '다른 브라우저의 비밀번호 저장소를 직접 열지는 않아요. 옮기려면 그 브라우저에서 비밀번호 CSV를 내보낸 뒤 가져오기를 쓰세요.'),
        h('li', {}, 'ERP 로그인 화면(ERP 탭)의 비밀번호는 저장하지 않아요.'),
      ),
    ),
  );
  put(...parts);
}

render();
