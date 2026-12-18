'use strict';
// 장부 금고 사본을 직원 PC에도(2.0, 2026-12-18 사용자 요청 "문제없으면 직원 PC에도 백업")
// - 대표 PC: 자기가 만든 암호화 사본 파일(.els)을 회사 Supabase Storage 'vault'(회사 DB 안, 운영사 없음)에 올린다.
// - 직원 PC: 그 파일을 받아 '보관만' 한다. 키(대표 복구 문구에서 나옴)가 없어 열 수 없고, 원본 기록(vault_log)도 못 읽는다.
// - 대표가 끄면 <사슬>/policy.json이 staff:false가 되고 올린 파일을 지운다. 직원 PC는 다음에 받을 때 자기 사본을 지운다.
// - 파기(개인정보 삭제 요구): 대표 PC가 파기 기록을 받으면 그 내용을 사본 파일에서 빼고 다시 잠가 같은 이름으로 올린다 → 직원 PC도 바꿔 받는다.
const fs = require('node:fs');
const path = require('node:path');
const LS = require('./ledger-safe');

const BUCKET = 'vault';
const SEG_RE = /^seg-\d{12}-\d{12}\.els$/;
const CHAIN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEFAULT_CAP = 2 * 1024 * 1024 * 1024; // 직원 PC 한 회사 사본 최대 2GB

function checkChain(chain) {
  if (!CHAIN_RE.test(String(chain))) throw new Error('사슬 id가 맞지 않아요');
  return String(chain);
}

// 회사 Supabase Storage(로그인한 사람 토큰으로, 회사 프로젝트에만)
function storageApi({ fetchImpl = fetch, supabaseUrl, publishableKey, token }) {
  const base = `${String(supabaseUrl).replace(/\/+$/, '')}/storage/v1/object`;
  const h = (extra = {}) => ({ apikey: publishableKey, Authorization: `Bearer ${token}`, ...extra });
  const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
  return {
    async list(chain) {
      const out = [];
      for (let offset = 0; offset < 200000; offset += 1000) {
        const res = await fetchImpl(`${base}/list/${BUCKET}`, {
          method: 'POST',
          headers: h({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ prefix: `${checkChain(chain)}/`, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
          signal: AbortSignal.timeout(30000),
        });
        if (res.status === 400 || res.status === 404) return { ok: false, code: 'no_bucket', message: '회사 ERP에 금고 사본 통(설치판 031)이 아직 없어요.' };
        if (!res.ok) return { ok: false, message: `사본 목록을 받지 못했어요(${res.status})` };
        const rows = await res.json();
        for (const r of Array.isArray(rows) ? rows : []) {
          if (!r || typeof r.name !== 'string') continue;
          out.push({ name: r.name, size: Number((r.metadata && r.metadata.size) || 0), updated: String(r.updated_at || r.created_at || '') });
        }
        if (!Array.isArray(rows) || rows.length < 1000) break;
      }
      return { ok: true, files: out };
    },
    async get(p) {
      const res = await fetchImpl(`${base}/authenticated/${BUCKET}/${enc(p)}`, { headers: h(), signal: AbortSignal.timeout(120000) });
      if (res.status === 400 || res.status === 404) return { ok: true, missing: true };
      if (!res.ok) return { ok: false, message: `사본 파일을 받지 못했어요(${res.status})` };
      return { ok: true, data: Buffer.from(await res.arrayBuffer()) };
    },
    async put(p, buf, type = 'application/octet-stream') {
      const res = await fetchImpl(`${base}/${BUCKET}/${enc(p)}`, {
        method: 'POST',
        headers: h({ 'Content-Type': type, 'x-upsert': 'true', 'cache-control': 'no-cache' }),
        body: buf,
        signal: AbortSignal.timeout(120000),
      });
      if (!res.ok) return { ok: false, message: `사본을 올리지 못했어요(${res.status})` };
      return { ok: true };
    },
    async remove(paths) {
      if (!paths.length) return { ok: true };
      const res = await fetchImpl(`${base}/${BUCKET}`, {
        method: 'DELETE',
        headers: h({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ prefixes: paths }),
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) return { ok: false, message: `사본을 지우지 못했어요(${res.status})` };
      return { ok: true };
    },
  };
}

// ---------- 대표 PC: 파기한 내용을 사본에서도 빼기 ----------
// 파기 기록이 가리키는 번호의 내용(row_text)을 null로 바꾸고 다시 잠근다. 지문(row_hash)·사슬은 그대로라 검사는 통과.
function scrubChain({ safe, key, chain, seqs }) {
  const want = new Set((seqs || []).map(Number).filter((n) => n > 0));
  if (!want.size) return { ok: true, files: [] };
  const changed = [];
  for (const f of safe.segments(checkChain(chain))) {
    const buf = safe.fs.readFileSync(f);
    const { header } = LS.readHeader(buf);
    if (![...want].some((n) => n >= Number(header.from) && n <= Number(header.to))) continue;
    const { entries } = LS.openSegment(key, buf);
    let hit = 0;
    for (const e of entries) {
      if (want.has(Number(e.seq)) && e.row_text != null) {
        e.row_text = null;
        hit += 1;
      }
    }
    if (!hit) continue;
    const h2 = { ...header, redacted: entries.filter((e) => e.row_text == null).length, scrubbedAt: new Date(safe.now()).toISOString() };
    const tmp = `${f}.tmp`;
    safe.fs.writeFileSync(tmp, LS.sealSegment(key, h2, entries), { mode: 0o600 });
    safe.fs.renameSync(tmp, f);
    changed.push(path.basename(f));
  }
  if (changed.length) {
    const v = safe.readAll(chain, key);
    if (!v.ok) return { ok: false, message: `파기 반영 뒤 사슬 검사에 실패했어요: ${v.message}`, files: changed };
  }
  return { ok: true, files: changed };
}

// 처음 한 번: 이미 쌓인 사본 전체에서 파기 기록을 찾아 반영(이 기능 전에 쌓인 것)
function scrubAll({ safe, key, chain }) {
  const all = safe.readAll(checkChain(chain), key);
  if (!all.ok) return all;
  return scrubChain({ safe, key, chain, seqs: LS.redactTargets(all.entries) });
}

// ---------- 대표 PC: 올리기 / 끄면 지우기 ----------
async function pushChain({ safe, chain, api, on, now = Date.now }) {
  checkChain(chain);
  const policy = Buffer.from(JSON.stringify({ v: 1, staff: !!on, at: new Date(now()).toISOString() }));
  const listed = await api.list(chain);
  if (!listed.ok) return listed;
  if (!on) {
    const p = await api.put(`${chain}/policy.json`, policy, 'application/json');
    if (!p.ok) return p;
    const rm = listed.files.filter((f) => f.name !== 'policy.json').map((f) => `${chain}/${f.name}`);
    const r = await api.remove(rm);
    return r.ok ? { ok: true, uploaded: 0, removed: rm.length } : r;
  }
  const remote = new Map(listed.files.map((f) => [f.name, f.size]));
  let uploaded = 0;
  let bytes = 0;
  for (const f of safe.segments(chain)) {
    const name = path.basename(f);
    const buf = safe.fs.readFileSync(f);
    if (remote.get(name) === buf.length) continue;
    const r = await api.put(`${chain}/${name}`, buf);
    if (!r.ok) return { ...r, uploaded };
    uploaded += 1;
    bytes += buf.length;
  }
  const meta = safe.meta();
  if (meta && !remote.has('safe.json')) {
    const r = await api.put(`${chain}/safe.json`, Buffer.from(JSON.stringify({ v: meta.v, check: meta.check, shares: meta.shares || 0 })), 'application/json');
    if (!r.ok) return { ...r, uploaded };
  }
  const p = await api.put(`${chain}/policy.json`, policy, 'application/json');
  if (!p.ok) return { ...p, uploaded };
  return { ok: true, uploaded, bytes };
}

// ---------- 직원 PC: 받아서 보관만 ----------
// 키 없이 할 수 있는 검사: 파일 머리글끼리 앞뒤 지문이 이어지는지(빠지거나 바뀐 파일 감지)
function verifyHeaders(dir, names, fsImpl = fs) {
  let prev = LS.ZERO;
  let last = 0;
  for (const n of names) {
    const { header } = LS.readHeader(fsImpl.readFileSync(path.join(dir, n)));
    if (header.prev !== prev) return { ok: false, message: `사본 파일이 이어지지 않아요: ${n}` };
    if (!(Number(header.from) > last) || Number(header.to) < Number(header.from)) return { ok: false, message: `사본 파일 번호가 맞지 않아요: ${n}` };
    prev = header.head;
    last = Number(header.to);
  }
  return { ok: true, head: prev, lastSeq: last, files: names.length };
}

function rmChainDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 다음에 */
  }
}

async function pullChain({ root, chain, api, capBytes = DEFAULT_CAP, fsImpl = fs, now = Date.now }) {
  checkChain(chain);
  const dir = path.join(root, chain);
  const pol = await api.get(`${chain}/policy.json`);
  if (!pol.ok) return pol;
  let on = false;
  try {
    on = !pol.missing && JSON.parse(pol.data.toString('utf8')).staff === true;
  } catch {
    on = false;
  }
  if (!on) {
    const had = fsImpl.existsSync(dir);
    if (had) rmChainDir(dir);
    return { ok: true, off: true, removed: had };
  }
  const listed = await api.list(chain);
  if (!listed.ok) return listed;
  const segs = listed.files.filter((f) => SEG_RE.test(f.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  const total = segs.reduce((n, f) => n + f.size, 0);
  if (total > capBytes) return { ok: false, message: `사본이 이 PC 한도(${Math.round(capBytes / 1048576)}MB)보다 커서 받지 않았어요.` };
  fsImpl.mkdirSync(dir, { recursive: true });
  const idxFile = path.join(dir, 'remote.json');
  let idx = {};
  try {
    idx = JSON.parse(fsImpl.readFileSync(idxFile, 'utf8')) || {};
  } catch {
    idx = {};
  }
  const keep = new Set(segs.map((f) => f.name));
  let got = 0;
  for (const f of segs) {
    const local = path.join(dir, f.name);
    const same = idx[f.name] && idx[f.name].size === f.size && idx[f.name].updated === f.updated && fsImpl.existsSync(local);
    if (same) continue;
    const r = await api.get(`${chain}/${f.name}`);
    if (!r.ok) return { ...r, got };
    if (r.missing) continue;
    LS.readHeader(r.data); // 금고 파일 모양인지
    const tmp = `${local}.tmp`;
    fsImpl.writeFileSync(tmp, r.data, { mode: 0o600 });
    fsImpl.renameSync(tmp, local);
    idx[f.name] = { size: f.size, updated: f.updated };
    got += 1;
  }
  // 대표가 지운(바꾼) 파일은 이 PC에서도 뺀다
  for (const n of fsImpl.readdirSync(dir)) {
    if (SEG_RE.test(n) && !keep.has(n)) {
      fsImpl.rmSync(path.join(dir, n), { force: true });
      delete idx[n];
    }
  }
  const meta = await api.get(`${chain}/safe.json`);
  if (meta.ok && !meta.missing) fsImpl.writeFileSync(path.join(dir, 'safe.json'), meta.data);
  fsImpl.writeFileSync(idxFile, JSON.stringify(idx));
  const names = fsImpl.readdirSync(dir).filter((n) => SEG_RE.test(n)).sort();
  const v = verifyHeaders(dir, names, fsImpl);
  fsImpl.writeFileSync(path.join(dir, 'last.json'), JSON.stringify({ at: new Date(now()).toISOString(), ok: v.ok, files: names.length, bytes: total, head: v.head || null }));
  if (!v.ok) return { ok: false, message: v.message, got };
  return { ok: true, got, files: names.length, bytes: total, head: v.head };
}

// 직원 PC에 남은 사슬 중 이제 구성원이 아닌 것(그만둠·사업장 빠짐)은 지운다
function pruneChains(root, keepChains, fsImpl = fs) {
  const keep = new Set(keepChains.map(String));
  const removed = [];
  let names = [];
  try {
    names = fsImpl.readdirSync(root);
  } catch {
    return removed;
  }
  for (const n of names) {
    if (CHAIN_RE.test(n) && !keep.has(n)) {
      rmChainDir(path.join(root, n));
      removed.push(n);
    }
  }
  return removed;
}

function copyState(root, fsImpl = fs) {
  const out = { chains: 0, files: 0, bytes: 0, last: null };
  let names = [];
  try {
    names = fsImpl.readdirSync(root).filter((n) => CHAIN_RE.test(n));
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const l = JSON.parse(fsImpl.readFileSync(path.join(root, n, 'last.json'), 'utf8'));
      out.chains += 1;
      out.files += Number(l.files) || 0;
      out.bytes += Number(l.bytes) || 0;
      if (!out.last || l.at > out.last) out.last = l.at;
    } catch {
      /* 받는 중 */
    }
  }
  return out;
}

async function memberChains({ fetchImpl = fetch, supabaseUrl, publishableKey, token }) {
  const res = await fetchImpl(`${String(supabaseUrl).replace(/\/+$/, '')}/rest/v1/rpc/vault_member_chains`, {
    method: 'POST',
    headers: { apikey: publishableKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 404) return { ok: false, code: 'no_vault', message: '회사 ERP에 금고 사본 기능(설치판 031)이 아직 없어요.' };
  if (!res.ok) return { ok: false, message: `사슬 목록을 받지 못했어요(${res.status})` };
  const rows = await res.json();
  return { ok: true, chains: (Array.isArray(rows) ? rows : []).map((r) => String(r.chain_key)).filter((c) => CHAIN_RE.test(c)) };
}

module.exports = { BUCKET, SEG_RE, DEFAULT_CAP, storageApi, scrubChain, scrubAll, pushChain, pullChain, verifyHeaders, pruneChains, copyState, memberChains };
