'use strict';
// 사이트 로그인(아이디·비밀번호) 목록 다루기. 저장·암호화는 store.js, 잠금은 lock.js가 맡는다.
// 비밀번호는 이 PC 밖(ERP 서버·AI)으로 보내지 않는다.

const crypto = require('node:crypto');

const MAX_ENTRIES = 5000;
const MAX_USER = 300;
const MAX_PASS = 1000;
const MAX_NOTE = 1000;

const newId = () => crypto.randomBytes(8).toString('hex');

// 저장 단위: 사이트 원점(https://example.com:443 → https://example.com). https만 저장한다.
function originOf(url, { allowHttp = false } = {}) {
  try {
    const u = new URL(String(url || '').trim());
    if (u.protocol === 'https:') return u.origin;
    if (allowHttp && u.protocol === 'http:') return u.origin;
    return null;
  } catch {
    return null;
  }
}

// www.example.com 과 example.com 은 같은 사이트로 본다(같은 프로토콜·포트일 때만).
function sameSite(a, b) {
  if (a === b) return true;
  try {
    const x = new URL(a);
    const y = new URL(b);
    if (x.protocol !== y.protocol || x.port !== y.port) return false;
    const strip = (h) => h.replace(/^www\./, '');
    return strip(x.hostname) === strip(y.hostname);
  } catch {
    return false;
  }
}

function hostLabel(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return String(origin || '');
  }
}

// 로그인 화면 주소(0.8.1): 같은 사이트의 https 주소만, 물음표·# 뒤는 뺀다(토큰이 들어갈 수 있어서).
function cleanLoginUrl(url, origin) {
  try {
    const u = new URL(String(url || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (!sameSite(u.origin, origin)) return '';
    return (u.origin + u.pathname).slice(0, 500);
  } catch {
    return '';
  }
}

function cleanEntry(raw, now = Date.now()) {
  const origin = originOf(raw && (raw.origin || raw.url), { allowHttp: true });
  const password = String((raw && raw.password) || '').slice(0, MAX_PASS);
  if (!origin || !password) return null;
  return {
    id: String((raw && raw.id) || newId()),
    origin,
    username: String((raw && raw.username) || '').slice(0, MAX_USER),
    password,
    note: String((raw && raw.note) || '').slice(0, MAX_NOTE),
    loginUrl: cleanLoginUrl(raw && raw.loginUrl, origin),
    created: Number(raw && raw.created) || now,
    updated: Number(raw && raw.updated) || now,
    lastUsed: Number(raw && raw.lastUsed) || null,
  };
}

function sanitizeList(raw) {
  const list = raw && Array.isArray(raw.entries) ? raw.entries : [];
  const out = [];
  for (const e of list) {
    const c = cleanEntry(e);
    if (c) out.push(c);
    if (out.length >= MAX_ENTRIES) break;
  }
  const never = raw && Array.isArray(raw.never) ? raw.never.map((o) => originOf(o, { allowHttp: true })).filter(Boolean).slice(0, 2000) : [];
  return { version: 1, entries: out, never: [...new Set(never)] };
}

function forOrigin(data, origin) {
  return data.entries.filter((e) => sameSite(e.origin, origin));
}

// 저장 요청을 어떻게 처리할지: 새로 저장 / 비밀번호 바꾸기 / 이미 같음
function classify(data, { origin, username, password }) {
  const hit = data.entries.find((e) => sameSite(e.origin, origin) && e.username === username);
  if (!hit) return { kind: 'new' };
  if (hit.password === password) return { kind: 'same', id: hit.id };
  return { kind: 'update', id: hit.id };
}

function upsert(data, { origin, username, password, note, loginUrl }, now = Date.now()) {
  const o = originOf(origin, { allowHttp: true });
  if (!o) throw new Error('사이트 주소를 확인해 주세요');
  if (!password) throw new Error('비밀번호가 비어 있어요');
  const user = String(username || '').slice(0, MAX_USER);
  const hit = data.entries.find((e) => sameSite(e.origin, o) && e.username === user);
  if (hit) {
    const lu = loginUrl ? cleanLoginUrl(loginUrl, hit.origin) : '';
    if (lu) hit.loginUrl = lu;
    if (hit.password === password && (note === undefined || note === hit.note)) return { action: 'same', entry: hit };
    hit.password = String(password).slice(0, MAX_PASS);
    if (note !== undefined) hit.note = String(note).slice(0, MAX_NOTE);
    hit.updated = now;
    return { action: 'updated', entry: hit };
  }
  if (data.entries.length >= MAX_ENTRIES) throw new Error('저장한 로그인이 너무 많아요');
  const e = cleanEntry({ origin: o, username: user, password, note, loginUrl }, now);
  data.entries.push(e);
  data.never = data.never.filter((n) => !sameSite(n, o));
  return { action: 'added', entry: e };
}

function edit(data, id, { origin, username, password, note }, now = Date.now()) {
  const e = data.entries.find((x) => x.id === id);
  if (!e) throw new Error('항목을 찾지 못했어요');
  if (origin !== undefined) {
    const o = originOf(origin, { allowHttp: true });
    if (!o) throw new Error('사이트 주소를 확인해 주세요');
    e.origin = o;
  }
  if (username !== undefined) e.username = String(username).slice(0, MAX_USER);
  if (password !== undefined) {
    if (!password) throw new Error('비밀번호가 비어 있어요');
    e.password = String(password).slice(0, MAX_PASS);
  }
  if (note !== undefined) e.note = String(note).slice(0, MAX_NOTE);
  e.updated = now;
  return e;
}

function removeEntry(data, id) {
  const before = data.entries.length;
  data.entries = data.entries.filter((e) => e.id !== id);
  return data.entries.length < before;
}

// 잠긴 동안 화면에 보낼 수 있는 것: 개수만
function lockedView(data) {
  return { count: data.entries.length };
}

// 잠금이 풀린 뒤 화면용. 비밀번호는 [보기]를 눌렀을 때 따로 받는다.
function unlockedView(data) {
  return data.entries
    .map((e) => ({ id: e.id, origin: e.origin, host: hostLabel(e.origin), username: e.username, note: e.note, updated: e.updated, lastUsed: e.lastUsed, loginUrl: e.loginUrl || '' }))
    .sort((a, b) => a.host.localeCompare(b.host) || a.username.localeCompare(b.username));
}

// ---------- CSV (크롬·엣지·웨일·파이어폭스 비밀번호 내보내기 파일) ----------

function parseCsv(text) {
  const s = String(text || '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x !== ''));
}

// 머리줄 이름으로 열을 찾는다: 크롬(name,url,username,password,note), 파이어폭스(url,username,password,...)
function parsePasswordCsv(text) {
  if (String(text || '').length > 20 * 1024 * 1024) throw new Error('파일이 너무 커요');
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('빈 파일이에요');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const iUrl = col('url', 'origin', 'website', 'login_uri', 'origin_url');
  const iUser = col('username', 'login', 'user', 'login_username', 'username_value');
  const iPass = col('password', 'login_password', 'password_value');
  const iNote = col('note', 'notes', 'comment');
  if (iUrl < 0 || iPass < 0) throw new Error('비밀번호 CSV 형식이 아니에요 (url, username, password 열이 필요해요)');
  const items = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const origin = originOf(r[iUrl], { allowHttp: true });
    const password = r[iPass] || '';
    if (!origin || !password) {
      skipped++;
      continue;
    }
    items.push({ origin, username: iUser >= 0 ? r[iUser] || '' : '', password, note: iNote >= 0 ? r[iNote] || '' : '' });
    if (items.length >= MAX_ENTRIES) break;
  }
  return { items, skipped };
}

function csvField(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// 크롬이 읽는 형식으로 쓴다.
function toPasswordCsv(data) {
  const lines = ['name,url,username,password,note'];
  for (const e of data.entries) lines.push([hostLabel(e.origin), e.origin + '/', e.username, e.password, e.note].map(csvField).join(','));
  return lines.join('\r\n') + '\r\n';
}

module.exports = {
  cleanLoginUrl,
  originOf,
  sameSite,
  hostLabel,
  sanitizeList,
  forOrigin,
  classify,
  upsert,
  edit,
  removeEntry,
  lockedView,
  unlockedView,
  parseCsv,
  parsePasswordCsv,
  toPasswordCsv,
  emptyList: () => ({ version: 1, entries: [], never: [] }),
};
