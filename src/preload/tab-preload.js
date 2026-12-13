'use strict';
// 일반 탭(그리고 그 안의 프레임)에만 붙는 작은 도우미. ERP 탭에는 붙지 않는다.
// 페이지의 스크립트와 떨어진 공간(격리된 세계)에서 돈다. 페이지는 이 코드와 통로를 볼 수 없다.
//  - 비밀번호 칸이 보이면 메인에 알린다(저장된 로그인이 있으면 [채우기]를 띄우려고).
//  - 로그인 폼을 보낼 때 아이디·비밀번호를 메인에 넘긴다(저장할지 묻는 데만 쓰고, 묻기 전에는 저장하지 않는다).
//  - 사용자가 [채우기]·[보관함]을 누르거나, 아이디·비밀번호 칸을 처음 누르면(0.6.3) 메인이 보낸 값을 칸에 넣는다.
//    칸을 눌렀을 때는 빈 칸에만 넣는다. 저장된 계정이 여럿이면 메인이 고르게 한다.
// 어느 사이트인지는 페이지가 말하는 값이 아니라 메인이 프레임 주소로 정한다.
const { ipcRenderer } = require('electron');

const MAX_USER = 300;
const MAX_PASS = 1000;

function visible(el) {
  if (!el || el.disabled) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const st = getComputedStyle(el);
  return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
}

function passwordFields() {
  return Array.from(document.querySelectorAll('input[type="password"]')).filter(visible);
}

const USER_TYPES = new Set(['text', 'email', 'tel', '']);
function userFieldFor(pw) {
  const scope = pw.form || document;
  const inputs = Array.from(scope.querySelectorAll('input')).filter((i) => USER_TYPES.has((i.getAttribute('type') || '').toLowerCase()) && visible(i));
  const byAc = inputs.find((i) => /username|email/i.test(i.getAttribute('autocomplete') || ''));
  if (byAc) return byAc;
  // 비밀번호 칸 바로 앞의 글 칸
  let pick = null;
  for (const i of inputs) {
    if (i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) pick = i;
  }
  return pick || inputs[0] || null;
}

// 새 비밀번호 만들기·바꾸기 폼(칸이 여럿): 마지막 두 칸이 같으면 그 값을, 아니면 묻지 않는다.
function pickPassword(fields) {
  const filled = fields.filter((f) => f.value);
  if (!filled.length) return null;
  if (filled.length === 1) return filled[0];
  const a = filled[filled.length - 1];
  const b = filled[filled.length - 2];
  return a.value === b.value ? a : null;
}

let lastSent = '';
let lastSentAt = 0;
let filledSig = ''; // 보관함에서 채운 값(그대로 보내면 '저장된 계정으로 로그인'만 알린다, 0.8.1)
let usedAt = 0;
function capture() {
  try {
    const pw = pickPassword(passwordFields());
    if (!pw) return;
    const user = userFieldFor(pw);
    const username = String((user && user.value) || '').slice(0, MAX_USER);
    const password = String(pw.value).slice(0, MAX_PASS);
    const sig = `${username}\u0000${password}`;
    if (filledSig && sig === filledSig) {
      if (Date.now() - usedAt > 5000) {
        usedAt = Date.now();
        ipcRenderer.send('vault:login-used');
      }
      return;
    }
    if (sig === lastSent && Date.now() - lastSentAt < 5000) return;
    lastSent = sig;
    lastSentAt = Date.now();
    ipcRenderer.send('vault:captured', { username, password });
  } catch {
    /* 페이지가 바뀌는 중 */
  }
}

// 보내는 순간을 여러 길로 잡는다: 폼 제출, 로그인 단추 클릭, 비밀번호 칸에서 Enter,
// 그리고 비밀번호를 넣은 채 페이지를 떠날 때(스크립트로 로그인하는 사이트, 0.8.1)
document.addEventListener('submit', capture, true);
window.addEventListener('pagehide', capture, true);
window.addEventListener('beforeunload', capture, true);
document.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'Enter' && e.target && e.target.type === 'password') capture();
  },
  true,
);
document.addEventListener(
  'click',
  (e) => {
    const t = e.target && e.target.closest && e.target.closest('button, input[type="submit"], input[type="image"], [role="button"], a');
    if (t && passwordFields().some((f) => f.value)) capture();
  },
  true,
);

// 비밀번호 칸이 보이면 한 번 알린다(칸 수가 바뀌면 다시).
let seen = 0;
let timer = null;
function check() {
  timer = null;
  const n = passwordFields().length;
  if (n && n !== seen) ipcRenderer.send('vault:form-seen', { count: n });
  seen = n;
}
function soon() {
  if (!timer) timer = setTimeout(check, 400);
}
window.addEventListener('DOMContentLoaded', () => {
  soon();
  try {
    new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'style', 'class', 'hidden'] });
  } catch {
    /* 무시 */
  }
});

// 아이디·비밀번호 칸을 누르면(0.6.3): 칸이 비어 있을 때 한 번 알린다. 채울지는 메인이 정한다.
let focusSentAt = 0;
let focusTarget = null;
function loginFieldFor(el) {
  if (!el || el.tagName !== 'INPUT' || !visible(el)) return null;
  const type = (el.getAttribute('type') || '').toLowerCase();
  if (type === 'password') return { pw: el, user: userFieldFor(el) };
  if (!USER_TYPES.has(type)) return null;
  const pw = passwordFields().find((p) => userFieldFor(p) === el);
  if (pw) return { pw, user: el };
  // 아이디를 먼저 받고 다음 화면에서 비밀번호를 받는 사이트
  if (/username|email/i.test(el.getAttribute('autocomplete') || '') || /^(id|user(name)?|login(id)?|email|userid|loginid|mb_id)$/i.test(el.name || el.id || '')) return { pw: null, user: el };
  return null;
}
document.addEventListener(
  'focusin',
  (e) => {
    try {
      const f = loginFieldFor(e.target);
      if (!f) return;
      if ((f.pw && f.pw.value) || (f.user && f.user.value)) return;
      if (Date.now() - focusSentAt < 3000) return;
      focusSentAt = Date.now();
      focusTarget = e.target;
      ipcRenderer.send('vault:field-focus', { hasPassword: !!f.pw });
    } catch {
      /* 무시 */
    }
  },
  true,
);

// [채우기]: 사용자가 셸에서 누른 뒤(또는 칸을 누른 뒤) 메인이 이 프레임으로만 보낸다.
function setValue(el, v) {
  const proto = Object.getPrototypeOf(el);
  const d = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  el.focus();
  if (d && d.set) d.set.call(el, v);
  else el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
ipcRenderer.on('vault:fill', (_e, data, opts) => {
  if (!data) return;
  const onlyEmpty = !!(opts && opts.onlyEmpty);
  const focused = focusTarget && focusTarget.isConnected ? loginFieldFor(focusTarget) : null;
  const pw = (focused && focused.pw) || passwordFields()[0] || null;
  const user = pw ? userFieldFor(pw) : focused && focused.user;
  if (!pw && !user) return;
  if (user && data.username && !(onlyEmpty && user.value)) setValue(user, String(data.username));
  if (pw && !(onlyEmpty && pw.value)) setValue(pw, String(data.password || ''));
  filledSig = `${data.username || ''}\u0000${data.password || ''}`; // 채운 값을 그대로 보내면 다시 묻지 않게
  // 보관함 목록에서 [열고 로그인]을 눌렀을 때만(0.8.1): 채운 뒤 로그인 단추를 누른다
  if (opts && opts.submit) setTimeout(() => submitLogin(pw, user), 250);
});

const SUBMIT_TEXT = /^(로그인|로그 인|login|log in|sign in|signin|확인|다음|next|continue|계속)$/i;
function submitLogin(pw, user) {
  try {
    const field = pw || user;
    if (!field || !field.isConnected) return;
    const form = field.form;
    const scope = form || document;
    const cands = Array.from(scope.querySelectorAll('button, input[type="submit"], input[type="image"], [role="button"], a')).filter(visible);
    const byType = cands.find((b) => (b.getAttribute('type') || '').toLowerCase() === 'submit' || (b.tagName === 'INPUT' && /submit|image/i.test(b.type)));
    const label = (b) => String(b.value || b.getAttribute('aria-label') || b.textContent || '').trim().replace(/\s+/g, ' ');
    const byText = cands.find((b) => SUBMIT_TEXT.test(label(b)));
    const btn = byType || byText;
    if (btn) return btn.click();
    if (form && form.requestSubmit) return form.requestSubmit();
    field.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) field.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  } catch {
    /* 무시 */
  }
}
