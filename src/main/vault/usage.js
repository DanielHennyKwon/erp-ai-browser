'use strict';
// 보관함 사용 기록(2.0.1): 언제 어느 사이트에 비밀번호를 채우거나 보거나 복사했는지.
// 사이트(호스트)·하는 일·시각만 적는다. 아이디·비밀번호 값은 적지 않는다. 다른 보관 파일처럼 이 PC에만 암호화해 둔다.
// AI는 이 기록을 읽지 않는다(보관함 원칙 그대로).

const MAX_ITEMS = 300;
const KEEP_DAYS = 90;

const ACTIONS = {
  fill: '채움',
  auto: '자동으로 채움',
  login: '열고 로그인',
  reveal: '비밀번호 보기',
  copy: '비밀번호 복사',
  save: '저장',
  edit: '고침',
  remove: '지움',
  import: 'CSV 가져오기',
  export: 'CSV 내보내기',
};

function emptyLog() {
  return { v: 1, items: [] };
}

function hostOf(origin) {
  const s = String(origin || '');
  if (!s) return '';
  try {
    return new URL(s).host.replace(/^www\./, '').slice(0, 120);
  } catch {
    return '';
  }
}

function prune(log, now) {
  const cutoff = now - KEEP_DAYS * 24 * 60 * 60 * 1000;
  log.items = log.items.filter((x) => x.at >= cutoff);
  if (log.items.length > MAX_ITEMS) log.items.splice(0, log.items.length - MAX_ITEMS);
  return log;
}

function sanitize(raw, now = Date.now()) {
  const out = emptyLog();
  const items = raw && Array.isArray(raw.items) ? raw.items : [];
  for (const x of items) {
    if (!x || typeof x !== 'object') continue;
    const at = Number(x.at);
    if (!Number.isFinite(at) || !ACTIONS[x.action]) continue;
    out.items.push({ at, action: x.action, host: String(x.host || '').slice(0, 120) });
  }
  out.items.sort((a, b) => a.at - b.at);
  return prune(out, now);
}

// 기록 하나 더하기. 같은 사이트·같은 일이 3초 안에 겹치면(자동 채움이 두 번 도는 경우) 하나로.
function add(log, { action, origin }, now = Date.now()) {
  if (!ACTIONS[action]) return false;
  const host = hostOf(origin);
  const last = log.items[log.items.length - 1];
  if (last && last.action === action && last.host === host && now - last.at < 3000) {
    last.at = now;
    return true;
  }
  log.items.push({ at: now, action, host });
  prune(log, now);
  return true;
}

// 보관함 창에 보일 목록(새것 먼저)
function view(log) {
  return [...log.items].reverse().map((x) => ({ at: x.at, action: x.action, label: ACTIONS[x.action], host: x.host || '여러 사이트' }));
}

module.exports = { emptyLog, sanitize, add, view, ACTIONS, MAX_ITEMS, KEEP_DAYS };
