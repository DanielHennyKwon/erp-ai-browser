'use strict';
// 내 ERP 연결(2.0): ERP 주소와 데이터베이스는 각 회사의 것이다. 운영사 주소는 앱에 들어 있지 않다.
// - 회사가 자기 Supabase(DB)와 자기 Vercel 등(화면)에 ERP를 설치하고, 그 주소와 공개 키를 여기에 등록한다.
// - 공개 키(publishable·anon)만 받는다. 서비스 키(service_role·sb_secret)는 화면에 들어가면 안 되는 키라 거절한다.
// - 설정은 이 PC의 앱 데이터 폴더 connections.json에만 둔다(공개 값뿐이라 암호화하지 않음).
// - 옛 연결(옮기는 동안): 1.x에서 운영사 ERP를 쓰던 PC는 처음 한 번 '옛 운영사 ERP' 연결을 만들어 끊기지 않게 한다.
//   새로 설치한 PC에는 만들지 않는다. 운영사 DB에서 회사 DB로 옮기기가 끝나면 다음 판에서 없앤다.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE = 'connections.json';
const MAX = 20;

// 1.x 설치본이 쓰던 운영사 ERP. 새 연결의 기본값이 아니고, 1.x에서 올라온 PC의 옮기는 동안 연결로만 쓴다.
const LEGACY = Object.freeze({
  id: 'legacy',
  name: '옛 운영사 ERP (옮기기 전)',
  erpUrl: 'https://smb-tax-erp.vercel.app/',
  supabaseUrl: 'https://lfbctqzntqhmpsxlxjxo.supabase.co',
  publishableKey: 'sb_publishable_WKaDw1B9up00BsRet2UPGA_LAv5xfgi',
  storageKey: 'smb-tax-erp-auth',
  legacy: true,
});
const LEGACY_NOTE = '이 ERP의 자료는 아직 운영사 서버에 있어요. 회사 DB로 옮기면 운영사는 자료를 볼 수 없게 돼요.';

const isLocalDev = (u) => u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);

function parseHttps(v, { allowDev = false } = {}) {
  let u;
  try {
    u = new URL(String(v || '').trim());
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  if (u.protocol === 'https:' || (allowDev && isLocalDev(u))) return u;
  return null;
}

function b64json(part) {
  try {
    return JSON.parse(Buffer.from(String(part).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

// 키 종류: publishable(sb_publishable_), anon(JWT role=anon) 은 받는다. secret(sb_secret_), service(JWT role=service_role) 은 거절.
function classifyKey(key) {
  const k = String(key || '').trim();
  if (!k) return 'empty';
  if (/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(k)) return 'publishable';
  if (/^sb_secret_/.test(k)) return 'secret';
  const parts = k.split('.');
  if (parts.length === 3) {
    const p = b64json(parts[1]);
    if (p && p.role === 'anon') return 'anon';
    if (p && p.role === 'service_role') return 'service';
  }
  return 'unknown';
}

const slug = (s) => String(s || '').trim().replace(/[\u0000-\u001f<>"`\\]/g, '').slice(0, 40);

// 받은 값을 고른다. 돌려줌: { ok, value, errors: [] }
function validate(input, { allowDev = false } = {}) {
  const c = input && typeof input === 'object' ? input : {};
  const errors = [];
  const erp = parseHttps(c.erpUrl, { allowDev });
  if (!erp) errors.push('ERP 주소는 https://로 시작하는 주소여야 해요(예: https://우리회사-erp.vercel.app).');
  const sb = parseHttps(c.supabaseUrl, { allowDev });
  if (!sb) errors.push('데이터베이스(Supabase) 주소는 https://로 시작해야 해요(예: https://abcd1234.supabase.co).');
  const kind = classifyKey(c.publishableKey);
  if (kind === 'secret' || kind === 'service') errors.push('이 키는 서비스(비밀) 키예요. 화면에 넣으면 누구나 DB 전체를 볼 수 있어요. Supabase의 공개 키(Publishable 또는 anon)를 넣어 주세요.');
  else if (kind !== 'publishable' && kind !== 'anon') errors.push('공개 키가 맞지 않아요. Supabase 대시보드 > Project Settings > API Keys의 Publishable key(sb_publishable_…)를 넣어 주세요.');
  const storageKey = String(c.storageKey || 'smb-tax-erp-auth').trim();
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(storageKey)) errors.push('로그인 저장 이름은 영문·숫자만 쓸 수 있어요.');
  if (errors.length) return { ok: false, errors };
  const value = {
    id: /^[a-z0-9-]{1,40}$/.test(String(c.id || '')) ? String(c.id) : `c-${crypto.randomBytes(4).toString('hex')}`,
    name: slug(c.name) || erp.hostname,
    erpUrl: erp.origin + (erp.pathname || '/'),
    supabaseUrl: sb.origin,
    publishableKey: String(c.publishableKey).trim(),
    storageKey,
    legacy: c.id === LEGACY.id && c.legacy === true,
  };
  return { ok: true, value, errors: [] };
}

function emptyBook() {
  return { v: 1, active: null, list: [] };
}

function normalizeBook(d) {
  const book = emptyBook();
  if (!d || typeof d !== 'object' || !Array.isArray(d.list)) return book;
  for (const raw of d.list.slice(0, MAX)) {
    const r = raw && raw.legacy === true && raw.id === LEGACY.id ? { ...LEGACY } : validate(raw, { allowDev: true }).value;
    if (r && !book.list.some((x) => x.id === r.id)) book.list.push(r);
  }
  book.active = book.list.some((x) => x.id === d.active) ? d.active : book.list[0] ? book.list[0].id : null;
  return book;
}

// 1.x에서 운영사 ERP를 쓴 흔적: ERP 로그인 저장소(Partitions/erp) 또는 1.x가 만든 사람별 보관함(profiles)이 있으면.
function usedLegacy(dir, fsImpl = fs) {
  try {
    if (fsImpl.existsSync(path.join(dir, 'Partitions', 'erp'))) return true;
    if (fsImpl.existsSync(path.join(dir, 'profiles'))) return true;
  } catch {
    /* 모르면 아님 */
  }
  return false;
}

function load(dir, { fsImpl = fs } = {}) {
  let d = null;
  try {
    d = JSON.parse(fsImpl.readFileSync(path.join(dir, FILE), 'utf8'));
  } catch {
    d = null;
  }
  if (d) return normalizeBook(d);
  // 처음 켠 2.0: 1.x를 쓰던 PC면 옛 연결 하나로 시작(끊기지 않게). 새 PC는 빈 채로.
  const book = emptyBook();
  if (usedLegacy(dir, fsImpl)) {
    book.list.push({ ...LEGACY });
    book.active = LEGACY.id;
    try {
      save(dir, book, { fsImpl });
    } catch {
      /* 저장 못 하면 다음에 다시 */
    }
  }
  return book;
}

function save(dir, book, { fsImpl = fs } = {}) {
  const b = normalizeBook(book);
  fsImpl.writeFileSync(path.join(dir, FILE), JSON.stringify(b, null, 1));
  return b;
}

function active(book) {
  const b = book || emptyBook();
  return b.list.find((x) => x.id === b.active) || null;
}

// 연결 하나를 넣거나 바꾼다. 돌려줌: { ok, book, conn, errors }
function upsert(book, input) {
  const b = normalizeBook(book);
  const r = validate(input);
  if (!r.ok) return { ok: false, errors: r.errors, book: b };
  const i = b.list.findIndex((x) => x.id === r.value.id);
  if (i >= 0) b.list[i] = { ...r.value, legacy: false };
  else {
    if (b.list.length >= MAX) return { ok: false, errors: [`연결은 ${MAX}개까지 등록할 수 있어요.`], book: b };
    b.list.push({ ...r.value, legacy: false });
  }
  return { ok: true, book: b, conn: r.value, errors: [] };
}

function remove(book, id) {
  const b = normalizeBook(book);
  b.list = b.list.filter((x) => x.id !== id);
  if (!b.list.some((x) => x.id === b.active)) b.active = b.list[0] ? b.list[0].id : null;
  return b;
}

function activate(book, id) {
  const b = normalizeBook(book);
  if (!b.list.some((x) => x.id === id)) return { ok: false, book: b };
  const changed = b.active !== id;
  b.active = id;
  return { ok: true, book: b, changed };
}

// 앱 설정에 연결을 입힌다. 연결이 없으면 ERP 관련 값은 비운다(ERP 탭 없이 시작).
function applyToConfig(base, conn) {
  const cfg = { ...base };
  delete cfg.aiEndpoint; // 2.0: 운영사 AI 서버 함수 없음. AI는 회사 키로 이 PC에서(ai-direct)
  if (!conn) {
    cfg.erpUrl = '';
    cfg.erpSupabaseUrl = '';
    cfg.erpPublishableKey = '';
    cfg.erpSessionKeys = [];
    cfg.erpConnection = null;
    return cfg;
  }
  cfg.erpUrl = conn.erpUrl;
  cfg.erpSupabaseUrl = conn.supabaseUrl;
  cfg.erpPublishableKey = conn.publishableKey;
  cfg.erpSessionKeys = [conn.storageKey || 'smb-tax-erp-auth'];
  cfg.erpConnection = { id: conn.id, name: conn.name, legacy: !!conn.legacy };
  // Supabase를 회사 도메인으로 쓰면(…supabase.co가 아니면) 그 호스트도 ERP 탭 안 주소로 본다.
  try {
    const h = new URL(conn.supabaseUrl).host;
    if (!/\.supabase\.co$/.test(h)) cfg.erpLoginHosts = Array.from(new Set([...(base.erpLoginHosts || []), h]));
  } catch {
    /* 검사를 지난 주소라 여기 오지 않음 */
  }
  // 회사 ERP 서버에 ai-browser 함수를 배포해 두었다면(확장 단계) 고를 수 있게 그 주소만 알려 둔다. 기본으로 쓰지 않는다.
  cfg.erpAiFunction = `${conn.supabaseUrl}/functions/v1/ai-browser`;
  return cfg;
}

// 셸 화면에 보낼 목록(공개 키는 앞뒤만)
function publicState(book) {
  const b = normalizeBook(book);
  const short = (k) => (k.length > 18 ? `${k.slice(0, 15)}…${k.slice(-4)}` : k);
  return {
    active: b.active,
    list: b.list.map((c) => ({ id: c.id, name: c.name, erpUrl: c.erpUrl, supabaseUrl: c.supabaseUrl, keyShort: short(c.publishableKey), storageKey: c.storageKey, legacy: !!c.legacy })),
    legacyNote: LEGACY_NOTE,
  };
}

// 연결 시험: ERP 화면이 열리는지, 공개 키로 Supabase 인증 설정을 읽을 수 있는지. 회사 자료는 읽지 않는다.
async function test(input, fetchImpl = fetch) {
  const r = validate(input);
  if (!r.ok) return { ok: false, errors: r.errors, checks: [] };
  const c = r.value;
  const checks = [];
  const one = async (name, url, opts, okFn, hint) => {
    try {
      const res = await fetchImpl(url, { ...opts, redirect: 'follow', signal: AbortSignal.timeout(12000) });
      const ok = await okFn(res);
      checks.push({ name, ok, detail: ok ? '됨' : `응답 ${res.status}. ${hint}` });
    } catch (err) {
      checks.push({ name, ok: false, detail: `연결 안 됨 (${(err && err.message) || err}). ${hint}` });
    }
  };
  await one('ERP 화면', c.erpUrl, { method: 'GET' }, async (res) => res.ok && /html/i.test(res.headers.get('content-type') || ''), 'ERP 주소가 맞는지, 배포가 끝났는지 보세요.');
  await one(
    '데이터베이스(Supabase) 공개 키',
    `${c.supabaseUrl}/auth/v1/settings`,
    { method: 'GET', headers: { apikey: c.publishableKey } },
    async (res) => res.ok,
    'Supabase 주소·공개 키가 맞는지, 무료 프로젝트가 멈추지 않았는지(대시보드에서 Restore) 보세요.'
  );
  return { ok: checks.every((x) => x.ok), checks, conn: { name: c.name, erpUrl: c.erpUrl, supabaseUrl: c.supabaseUrl } };
}

module.exports = { LEGACY, LEGACY_NOTE, FILE, classifyKey, validate, load, save, active, upsert, remove, activate, applyToConfig, publicState, test, usedLegacy, normalizeBook };
