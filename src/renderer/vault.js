'use strict';
// 북마크·비밀번호 관리 창. 화면은 글자를 innerHTML로 넣지 않고 요소를 만들어 넣는다(북마크 제목 등은 남이 쓴 글일 수 있음).
const api = window.vaultApi;
const main = document.getElementById('main');

let section = new URLSearchParams(location.search).get('section') || 'bookmarks';
let editing = null; // 고치는 중인 항목 id
let testCode = null; // 시험용 인증번호(화면 표시용)
let phoneSent = false;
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
  for (const b of document.querySelectorAll('.nav-btn')) b.classList.toggle('on', b.dataset.sec === section || (section === 'unlock-fill' && b.dataset.sec === 'passwords'));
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
  return renderPasswords(st.lock);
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
  const bar = h(
    'div',
    { class: 'bar' },
    h('button', { class: 'pri', onclick: () => addForm() }, '＋ 직접 추가'),
    h('button', { onclick: async (e) => { const r = await act(e.currentTarget, () => call(api.pwImport())); if (r && !r.canceled) toast(`${r.file}: 새로 ${r.added}개, 바꾼 것 ${r.updated}개, 같은 것 ${r.same}개` + (r.skipped ? `, 건너뜀 ${r.skipped}개` : '')); reload(); } }, 'CSV 가져오기'),
    h('button', { onclick: async (e) => { const r = await act(e.currentTarget, () => call(api.pwExport())); if (r && r.saved) toast(`${r.saved}로 저장했어요. 옮긴 뒤에는 파일을 지워 주세요`); } }, 'CSV 내보내기'),
    h('span', { class: 'sp' }),
    h('button', { onclick: async (e) => { await act(e.currentTarget, () => call(api.lockNow())); render(); } }, '🔒 지금 잠그기'),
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
    h('p', { class: 'sub' }, `저장한 로그인 ${data.entries.length}개. 5분 동안 아무것도 안 하면 다시 잠겨요.`),
    section === 'unlock-fill' ? h('div', { class: 'okbox' }, '본인 확인을 마쳤어요. 탭으로 돌아가 [채우기]를 누르세요.') : null,
    bar,
    h('div', { id: 'addbox' }),
    table,
    never,
  );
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
  return h('tr', {},
    h('td', { title: e.origin }, e.host),
    h('td', {}, e.username || h('span', { class: 'muted' }, '(없음)')),
    pwCell,
    h('td', {},
      showBtn, ' ',
      h('button', { class: 'sm', title: '30초 뒤 클립보드에서 지워요', onclick: async (ev) => { if (await act(ev.currentTarget, () => call(api.pwCopy(e.id)))) toast('복사했어요. 30초 뒤 클립보드에서 지워요'); } }, '복사'), ' ',
      h('button', { class: 'sm', onclick: () => { editing = e.id; render(); } }, '고치기'), ' ',
      h('button', { class: 'sm danger', onclick: async (ev) => { if (confirm(`${e.host}의 ${e.username || '이'} 로그인을 지울까요?`)) { await act(ev.currentTarget, () => call(api.pwOp('remove', { id: e.id }))); render(); } } }, '지우기'),
    ),
  );
}

function addForm() {
  const box = document.getElementById('addbox');
  const site = h('input', { placeholder: 'https://사이트주소' });
  const user = h('input', { placeholder: '아이디' });
  const pass = h('input', { type: 'password', placeholder: '비밀번호' });
  box.replaceChildren(
    h('div', { class: 'card' },
      h('h3', {}, '로그인 직접 추가'),
      h('div', { class: 'row' }, site, user, pass,
        h('button', { class: 'pri', onclick: async (e) => { const r = await act(e.currentTarget, () => call(api.pwOp('add', { origin: site.value, username: user.value, password: pass.value }))); if (r) { toast(r === 'updated' ? '비밀번호를 바꿨어요' : '저장했어요'); render(); } } }, '저장'),
        h('button', { onclick: () => box.replaceChildren() }, '취소'),
      ),
    ),
  );
  site.focus();
}

// 잠긴 화면: 휴대폰 본인인증 + (필요하면) PC 확인
function renderLocked(lock) {
  const parts = [h('h2', {}, '🔒 비밀번호 보관함'), h('p', { class: 'sub' }, `저장한 로그인 ${lock.count}개. 본인 확인을 마치면 열려요.`)];
  if (section === 'unlock-fill') parts.push(h('div', { class: 'okbox' }, lock.canFill ? '자동 채우기가 켜졌어요. 탭으로 돌아가 [채우기]를 누르세요.' : '탭에서 저장된 로그인을 채우려면, 이번에 앱을 켠 뒤 한 번 본인 확인이 필요해요. 아래 PC 확인만 해도 돼요.'));
  let n = 0;
  if (lock.hasPhone || lock.needPhone) parts.push(phoneStep(lock, ++n));
  else parts.push(h('div', { class: 'card' }, h('h3', {}, '휴대폰 본인인증'), h('p', { class: 'muted' }, 'ERP 계정에 휴대폰번호가 없어 휴대폰 인증을 쓸 수 없어요. ERP의 [본인인증 하기]를 먼저 해 주세요. 그때까지는 PC 확인으로만 열려요.')));
  if (lock.needPc || section === 'unlock-fill' || !lock.hasPhone) parts.push(pcStep(lock, ++n));
  put(...parts);
}

function phoneStep(lock, n) {
  const done = !lock.needPhone;
  const card = h('div', { class: 'card step' + (done ? ' done' : '') }, h('span', { class: 'num' }, done ? '✓' : String(n)));
  const body = h('div', { style: 'flex:1' }, h('h3', {}, `휴대폰 본인인증 ${lock.phoneMasked ? `(${lock.phoneMasked})` : ''}`));
  card.append(body);
  if (done) {
    body.append(h('p', { class: 'muted' }, '인증했어요.'));
    return card;
  }
  if (lock.phoneIsTest) {
    body.append(h('div', { class: 'warn' }, '지금 ERP 본인인증은 시험용이라 문자를 보내지 않고 인증번호를 화면에 보여 줘요. 그래서 아래 PC 확인도 함께 받아요. 본인인증 업체 계약이 끝나면 실제 문자·인증 앱으로 바뀌어요.'));
  }
  body.append(h('p', { class: 'muted' }, 'ERP 계정에 저장된 휴대폰번호로 인증해요. 다른 번호로는 열리지 않아요.'));
  if (!phoneSent) {
    body.append(h('div', { class: 'row' }, h('button', { class: 'pri', onclick: async (e) => {
      const r = await act(e.currentTarget, () => call(api.phoneStart()));
      if (!r) return;
      if (r.provider === 'portone') { phoneSent = false; toast('휴대폰 본인인증을 마쳤어요'); render(); return; }
      phoneSent = true;
      testCode = r.testCode || null;
      render();
    } }, lock.phoneProvider === 'portone' ? '본인인증 창 열기' : '인증번호 받기')));
    return card;
  }
  const code = h('input', { inputmode: 'numeric', maxlength: '6', placeholder: '인증번호 6자리', autocomplete: 'one-time-code' });
  if (testCode) body.append(h('div', { class: 'warn' }, '시험용 인증번호: ', h('span', { class: 'code' }, testCode)));
  body.append(
    h('div', { class: 'row' }, code,
      h('button', { class: 'pri', onclick: async (e) => { const r = await act(e.currentTarget, () => call(api.phoneConfirm(code.value))); if (r) { phoneSent = false; testCode = null; toast('휴대폰 본인인증을 마쳤어요'); render(); } } }, '확인'),
      h('button', { onclick: () => { phoneSent = false; testCode = null; render(); } }, '다시 받기'),
    ),
  );
  setTimeout(() => code.focus(), 0);
  return card;
}

function pcStep(lock, n) {
  const done = !lock.needPc && !(section === 'unlock-fill' && !lock.canFill);
  const card = h('div', { class: 'card step' + (done ? ' done' : '') }, h('span', { class: 'num' }, done ? '✓' : String(n)));
  const body = h('div', { style: 'flex:1' }, h('h3', {}, 'PC 확인'));
  card.append(body);
  if (done) {
    body.append(h('p', { class: 'muted' }, '확인했어요.'));
    return card;
  }
  if (lock.pcMethod === 'hello') {
    body.append(
      h('p', { class: 'muted' }, 'Windows Hello(PIN·지문·얼굴)로 이 PC 주인인지 확인해요. 창이 뒤에 뜨면 작업 표시줄을 봐 주세요.'),
      h('div', { class: 'row' }, h('button', { class: 'pri', onclick: async (e) => { const r = await act(e.currentTarget, () => call(api.pcHello())); if (r && !r.ok) toast(r.message); render(); } }, 'Windows Hello로 확인')),
    );
    return card;
  }
  if (lock.pcMethod === 'pin-setup') {
    body.append(h('p', { class: 'muted' }, '이 PC에서는 Windows Hello를 쓸 수 없어 보관함 비밀번호로 확인해요. 먼저 정해 주세요(6자 이상). ERP 비밀번호와 다르게 정하는 것을 권해요.'));
    body.append(pinSetupForm(false));
    return card;
  }
  if (lock.pinWait) body.append(h('div', { class: 'warn' }, `여러 번 틀려서 ${lock.pinWait}초 뒤에 다시 할 수 있어요.`));
  const pin = h('input', { type: 'password', placeholder: '보관함 비밀번호', autocomplete: 'off' });
  const go = async (e) => { const r = await act(e.currentTarget || null, () => call(api.pcPin(pin.value))); if (r && !r.ok) toast(r.message); render(); };
  pin.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(e); });
  body.append(h('p', { class: 'muted' }, '보관함 비밀번호를 넣어 주세요.'), h('div', { class: 'row' }, pin, h('button', { class: 'pri', onclick: go }, '확인')));
  setTimeout(() => pin.focus(), 0);
  return card;
}

function pinSetupForm(change) {
  const cur = change ? h('input', { type: 'password', placeholder: '지금 보관함 비밀번호' }) : null;
  const a = h('input', { type: 'password', placeholder: '새 보관함 비밀번호 (6자 이상)' });
  const b = h('input', { type: 'password', placeholder: '한 번 더' });
  return h('div', { class: 'row' }, cur, a, b, h('button', { class: 'pri', onclick: async (e) => {
    if (a.value !== b.value) return toast('두 칸이 서로 달라요');
    const r = await act(e.currentTarget, () => call(api.setPin(a.value, cur ? cur.value : '')));
    if (r && !r.ok) return toast(r.message);
    if (r) { toast('보관함 비밀번호를 정했어요'); render(); }
  } }, change ? '바꾸기' : '정하기'));
}

// ---------- 잠금 설정 ----------
function renderSettings(st) {
  const lock = st.lock;
  const parts = [h('h2', {}, '⚙ 잠금 설정'), h('p', { class: 'sub' }, `암호화: ${st.crypto}. 파일은 이 PC의 앱 데이터 폴더에 ERP 사용자별로 따로 있어요.`)];
  parts.push(
    h('div', { class: 'card' },
      h('h3', {}, '보관함을 열 때 받는 확인'),
      h('p', {}, '보기·고치기·지우기·가져오기·내보내기: ', lock.hasPhone ? `휴대폰 본인인증(${lock.phoneMasked})` : '휴대폰 인증 못 씀(ERP 계정에 번호 없음)', lock.needPc || lock.phoneIsTest || !lock.hasPhone ? ' + PC 확인' : ''),
      h('p', {}, '탭에서 자동 채우기: 앱을 켠 뒤 처음 한 번 본인 확인(PC 확인만으로도 돼요). 앱을 끄거나 ERP에서 로그아웃하면 다시 받아요.'),
      lock.phoneIsTest ? h('div', { class: 'warn' }, '지금 ERP 휴대폰 본인인증은 시험용이에요. 화면에 번호가 떠서 누구나 통과할 수 있으므로, PC 확인을 함께 받아 보관함을 지켜요.') : null,
    ),
  );
  const pinCard = h('div', { class: 'card' }, h('h3', {}, '보관함 비밀번호'));
  if (lock.pcMethod === 'hello') pinCard.append(h('p', { class: 'muted' }, '이 PC는 Windows Hello로 확인해요. 보관함 비밀번호는 Windows Hello를 쓸 수 없는 PC에서만 써요.'));
  else if (lock.pcMethod === 'pin-setup') pinCard.append(h('p', { class: 'muted' }, '아직 정하지 않았어요. 비밀번호를 저장하려면 먼저 정해 주세요.'), pinSetupForm(false));
  else pinCard.append(h('p', { class: 'muted' }, '정해 두었어요. 바꾸려면 먼저 보관함 잠금을 풀어 주세요.'), lock.unlocked ? pinSetupForm(true) : h('button', { onclick: () => go('passwords') }, '잠금 풀러 가기'));
  parts.push(pinCard);
  parts.push(
    h('div', { class: 'card' },
      h('h3', {}, '지키는 방법'),
      h('ul', {},
        h('li', {}, '비밀번호는 이 PC에만 암호화해 저장하고 ERP 서버·AI로 보내지 않아요. AI 옆 창과 맡기기는 이 창을 읽지 못해요.'),
        h('li', {}, 'Windows 암호화(DPAPI)라 다른 Windows 계정이나 다른 PC로 파일을 옮기면 열리지 않아요.'),
        h('li', {}, '다른 브라우저의 비밀번호 저장소를 직접 열지는 않아요. 옮기려면 그 브라우저에서 비밀번호 CSV를 내보낸 뒤 가져오기를 쓰세요.'),
        h('li', {}, 'ERP 로그인 화면(ERP 탭)의 비밀번호는 저장하지 않아요.'),
      ),
    ),
  );
  put(...parts);
}

render();
