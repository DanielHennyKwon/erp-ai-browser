'use strict';
// 장부 금고 2층(2.0): 회사 ERP DB의 변경 사슬(vault_log, ERP 설치판 029)을 대표 PC로 가져와
// 대표만 아는 복구 문구로 암호화해 덧붙이기만 하는 파일로 쌓는다. DB가 망가지거나 사라져도 이 사본으로 어느 시점이든 되살린다.
// - 사슬 검사: 가져올 때마다 hash = sha256(prev|seq|at_us|tbl|row_id|op|row_hash)와 row_hash = sha256(row_text)를 다시 계산(DB와 같은 식)
// - 암호화: AES-256-GCM. 키는 복구 문구(256비트 무작위, 종이에 적음)에서 scrypt로. 운영사는 문구·키·자료를 모른다.
// - 나눠 쥐기: 복구 비밀을 샤미르 방식으로 3조각 중 2조각이면 되살리게 나눌 수 있다(대표·배우자·세무대리인 봉투 등).
// - 3층(사슬 끝 지문 고정): heads.log에 사슬 끝 지문을 남긴다. 지문(32바이트)만 밖에 두면 개인정보 없이 '그때 이 사슬이었음'을 증명한다.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ZERO = '0'.repeat(64);
const sha256 = (s) => crypto.createHash('sha256').update(Buffer.isBuffer(s) ? s : Buffer.from(String(s), 'utf8')).digest('hex');

// ---------- 사슬 검사 ----------
function entryHash(e) {
  return sha256(`${e.prev_hash}|${e.seq}|${e.at_us}|${e.tbl}|${e.row_id}|${e.op}|${e.row_hash}`);
}

// entries: seq 순서. prev: 바로 앞 지문(처음이면 0×64). 돌려줌: { ok, count, head, lastSeq, redacted, brokenAt, why }
function verifyEntries(entries, prev = ZERO) {
  let p = prev;
  let redacted = 0;
  let lastSeq = null;
  for (const e of entries || []) {
    if (!e || e.prev_hash !== p) return { ok: false, brokenAt: e ? e.seq : null, why: '앞 기록과 이어지지 않아요', head: p, lastSeq };
    if (e.row_text === null || e.row_text === undefined) redacted += 1;
    else if (sha256(e.row_text) !== e.row_hash) return { ok: false, brokenAt: e.seq, why: '내용이 지문과 달라요', head: p, lastSeq };
    if (entryHash(e) !== e.hash) return { ok: false, brokenAt: e.seq, why: '기록 지문이 맞지 않아요', head: p, lastSeq };
    if (lastSeq !== null && !(Number(e.seq) > Number(lastSeq))) return { ok: false, brokenAt: e.seq, why: '순서가 맞지 않아요', head: p, lastSeq };
    p = e.hash;
    lastSeq = e.seq;
  }
  return { ok: true, count: (entries || []).length, head: p, lastSeq, redacted };
}

// ---------- 복구 문구(종이에 적는 256비트) ----------
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32 (I L O U 없음)
function toB32(buf) {
  let bits = 0;
  let val = 0;
  let out = '';
  for (const b of buf) {
    val = (val << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
    val &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function fromB32(str, nbytes) {
  let bits = 0;
  let val = 0;
  const out = [];
  for (const ch of str) {
    const i = B32.indexOf(ch);
    if (i < 0) return null;
    val = (val << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
      val &= (1 << bits) - 1;
    }
  }
  return out.length >= nbytes ? Buffer.from(out.slice(0, nbytes)) : null;
}
const norm = (s) => String(s || '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

// 비밀(바이트) → 문구. 앞 1글자는 종류(S: 전체, 1~9: 조각 번호), 끝 4글자는 확인 글자.
function encodePhrase(kind, secret) {
  const body = kind + toB32(secret);
  const check = toB32(crypto.createHash('sha256').update(body).digest()).slice(0, 4);
  return (body + check).match(/.{1,4}/g).join('-');
}
function decodePhrase(phrase, nbytes = 32) {
  const s = norm(phrase);
  if (s.length < 10) return { ok: false, message: '복구 문구가 너무 짧아요' };
  const body = s.slice(0, -4);
  const check = toB32(crypto.createHash('sha256').update(body).digest()).slice(0, 4);
  if (check !== s.slice(-4)) return { ok: false, message: '복구 문구가 맞지 않아요(한 글자라도 틀렸는지 보세요)' };
  const kind = body[0];
  const secret = fromB32(body.slice(1), kind === 'S' ? nbytes : nbytes + 0);
  if (!secret) return { ok: false, message: '복구 문구가 맞지 않아요' };
  return { ok: true, kind, secret };
}
function newPhrase() {
  const secret = crypto.randomBytes(32);
  return { phrase: encodePhrase('S', secret), secret };
}

// ---------- 나눠 쥐기: 샤미르 비밀 나누기(GF(256)), k조각이면 되살림 ----------
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x ^= x << 1; // ×3 (생성원 3)
    if (x & 0x100) x ^= 0x11b;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
const gmul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
const gdiv = (a, b) => {
  if (b === 0) throw new Error('0으로 나눔');
  return a === 0 ? 0 : EXP[(LOG[a] + 255 - LOG[b]) % 255];
};

function splitSecret(secret, n = 3, k = 2) {
  if (k < 2 || n < k || n > 9) throw new Error('조각 수가 맞지 않아요');
  const shares = Array.from({ length: n }, (_, i) => ({ x: i + 1, y: Buffer.alloc(secret.length) }));
  for (let b = 0; b < secret.length; b++) {
    const coef = [secret[b], ...crypto.randomBytes(k - 1)];
    for (const s of shares) {
      let y = 0;
      let xp = 1;
      for (const c of coef) {
        y ^= gmul(c, xp);
        xp = gmul(xp, s.x);
      }
      s.y[b] = y;
    }
  }
  return shares.map((s) => encodePhrase(String(s.x), s.y));
}

function combineShares(phrases, nbytes = 32) {
  const pts = [];
  for (const p of phrases) {
    const d = decodePhrase(p, nbytes);
    if (!d.ok) return d;
    const x = Number(d.kind);
    if (!(x >= 1 && x <= 9)) return { ok: false, message: '조각 문구가 아니에요' };
    if (pts.some((q) => q.x === x)) return { ok: false, message: '같은 조각이 두 번 들어갔어요' };
    pts.push({ x, y: d.secret });
  }
  if (pts.length < 2) return { ok: false, message: '조각이 2개 이상 있어야 해요' };
  const out = Buffer.alloc(nbytes);
  for (let b = 0; b < nbytes; b++) {
    let acc = 0;
    for (let i = 0; i < pts.length; i++) {
      let num = 1;
      let den = 1;
      for (let j = 0; j < pts.length; j++) {
        if (i === j) continue;
        num = gmul(num, pts[j].x);
        den = gmul(den, pts[i].x ^ pts[j].x);
      }
      acc ^= gmul(pts[i].y[b], gdiv(num, den));
    }
    out[b] = acc;
  }
  return { ok: true, secret: out };
}

// ---------- 키와 암호화 ----------
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function deriveKey(secret) {
  return crypto.scryptSync(secret, 'erp-ledger-safe:v1', 32, SCRYPT);
}
const keyCheck = (key) => crypto.createHmac('sha256', key).update('erp-ledger-safe:check').digest('hex').slice(0, 16);

const MAGIC = Buffer.from('ELS1');
function sealSegment(key, header, entries) {
  const h = Buffer.from(JSON.stringify(header), 'utf8');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(h);
  const body = Buffer.concat([c.update(Buffer.from(JSON.stringify(entries), 'utf8')), c.final()]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(h.length);
  return Buffer.concat([MAGIC, len, h, iv, c.getAuthTag(), body]);
}
function readHeader(buf) {
  if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error('금고 파일 형식이 아니에요');
  const n = buf.readUInt32BE(4);
  return { header: JSON.parse(buf.subarray(8, 8 + n).toString('utf8')), at: 8 + n, raw: buf.subarray(8, 8 + n) };
}
function openSegment(key, buf) {
  const { header, at, raw } = readHeader(buf);
  const iv = buf.subarray(at, at + 12);
  const tag = buf.subarray(at + 12, at + 28);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(raw);
  d.setAuthTag(tag);
  const entries = JSON.parse(Buffer.concat([d.update(buf.subarray(at + 28)), d.final()]).toString('utf8'));
  return { header, entries };
}

// 파기 기록(op 'redact', 내용 {seq})이 가리키는 앞 기록 번호들. 이 PC 사본에서도 그 내용을 빼야 한다
function redactTargets(entries) {
  const out = [];
  for (const e of entries || []) {
    if (e.op !== 'redact' || e.row_text == null) continue;
    try {
      const n = Number(JSON.parse(e.row_text).seq);
      if (Number.isSafeInteger(n) && n > 0) out.push(n);
    } catch {
      /* 형식이 다르면 건너뜀 */
    }
  }
  return out;
}

// ---------- 시점 되살리기(이 PC에서, DB 없이) ----------
// entries(복호화한 사슬)로 at_us 시점에 한 표가 어떤 모습이었는지. DB의 vault_rows_at과 같은 규칙.
function stateAt(entries, tbl, atUs = Number.MAX_SAFE_INTEGER) {
  const rows = new Map();
  for (const e of entries || []) {
    if (e.tbl !== tbl || Number(e.at_us) > Number(atUs)) continue;
    if (e.op === 'delete') rows.delete(e.row_id);
    else if (['insert', 'update', 'restore'].includes(e.op)) rows.set(e.row_id, e.row_text == null ? { redacted: true, seq: e.seq } : { ...JSON.parse(e.row_text), __seq: e.seq });
  }
  return rows;
}

// ---------- 금고 폴더 ----------
// <폴더>/<사슬 id>/seg-<처음 seq>-<끝 seq>.els, <폴더>/heads.log(사슬 끝 지문을 줄마다 덧붙임), <폴더>/safe.json(키 확인값만)
class LedgerSafe {
  constructor({ dir, fsImpl = fs, now = Date.now } = {}) {
    this.dir = dir;
    this.fs = fsImpl;
    this.now = now;
  }

  _chainDir(chain) {
    if (!/^[0-9a-f-]{36}$/.test(String(chain))) throw new Error('사슬 id가 맞지 않아요');
    return path.join(this.dir, chain);
  }

  meta() {
    try {
      return JSON.parse(this.fs.readFileSync(path.join(this.dir, 'safe.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  // 처음 만들기: 키 확인값만 남긴다(키·문구는 남기지 않음)
  create(key, { shares = 0 } = {}) {
    this.fs.mkdirSync(this.dir, { recursive: true });
    const m = { v: 1, check: keyCheck(key), createdAt: new Date(this.now()).toISOString(), shares };
    this.fs.writeFileSync(path.join(this.dir, 'safe.json'), JSON.stringify(m, null, 1));
    return m;
  }

  keyMatches(key) {
    const m = this.meta();
    return !!(m && m.check === keyCheck(key));
  }

  segments(chain) {
    const d = this._chainDir(chain);
    let names = [];
    try {
      names = this.fs.readdirSync(d).filter((n) => /^seg-\d{12}-\d{12}\.els$/.test(n)).sort();
    } catch {
      names = [];
    }
    return names.map((n) => path.join(d, n));
  }

  // 키 없이 끝을 안다(머리글은 암호화하지 않음, 대신 AAD로 묶여 고치면 열 때 걸림)
  tail(chain) {
    const segs = this.segments(chain);
    if (!segs.length) return { lastSeq: 0, head: ZERO, segments: 0 };
    const { header } = readHeader(this.fs.readFileSync(segs[segs.length - 1]));
    return { lastSeq: header.to, head: header.head, segments: segs.length };
  }

  // 새 기록을 덧붙인다. 앞 끝과 이어지는지, 사슬이 맞는지 먼저 본다.
  append(chain, key, entries) {
    if (!entries || !entries.length) return { ok: true, added: 0, ...this.tail(chain) };
    if (!this.keyMatches(key)) return { ok: false, message: '금고 키가 맞지 않아요' };
    const t = this.tail(chain);
    const fresh = entries.filter((e) => Number(e.seq) > Number(t.lastSeq));
    if (!fresh.length) return { ok: true, added: 0, redacts: [], ...t };
    const v = verifyEntries(fresh, t.head);
    if (!v.ok) return { ok: false, message: `DB의 사슬이 금고와 이어지지 않아요(seq ${v.brokenAt}: ${v.why}). 누가 DB 기록을 고쳤을 수 있어요. 이번 사본은 저장하지 않았어요.`, brokenAt: v.brokenAt };
    const from = fresh[0].seq;
    const header = { v: 1, chain, from, to: v.lastSeq, prev: t.head, head: v.head, count: fresh.length, redacted: v.redacted, at: new Date(this.now()).toISOString() };
    const d = this._chainDir(chain);
    this.fs.mkdirSync(d, { recursive: true });
    const file = path.join(d, `seg-${String(from).padStart(12, '0')}-${String(v.lastSeq).padStart(12, '0')}.els`);
    const tmp = `${file}.tmp`;
    this.fs.writeFileSync(tmp, sealSegment(key, header, fresh), { mode: 0o600 });
    this.fs.renameSync(tmp, file);
    this.fs.appendFileSync(path.join(this.dir, 'heads.log'), `${JSON.stringify({ chain, seq: v.lastSeq, head: v.head, at: header.at })}\n`);
    return { ok: true, added: fresh.length, redacts: redactTargets(fresh), lastSeq: v.lastSeq, head: v.head, segments: t.segments + 1 };
  }

  // 전부 열어 이어 붙이고 처음부터 다시 검사(복원 전에)
  readAll(chain, key) {
    const all = [];
    let prev = ZERO;
    for (const f of this.segments(chain)) {
      const { header, entries } = openSegment(key, this.fs.readFileSync(f));
      if (header.prev !== prev) return { ok: false, message: `금고 파일이 이어지지 않아요: ${path.basename(f)}` };
      all.push(...entries);
      prev = header.head;
    }
    const v = verifyEntries(all);
    return v.ok ? { ok: true, entries: all, head: v.head, lastSeq: v.lastSeq } : { ok: false, message: `금고 사슬이 seq ${v.brokenAt}에서 끊겼어요(${v.why})` };
  }
}

// ---------- 회사 DB에서 가져오기(대표 로그인 토큰으로, 회사 Supabase에만) ----------
async function pullSince({ fetchImpl = fetch, supabaseUrl, publishableKey, token, chain, after = 0, limit = 1000 }) {
  const res = await fetchImpl(`${String(supabaseUrl).replace(/\/+$/, '')}/rest/v1/rpc/vault_since`, {
    method: 'POST',
    headers: { apikey: publishableKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ p_chain: chain, p_after: after, p_limit: limit }),
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 404) return { ok: false, code: 'no_vault', message: '이 ERP에는 장부 금고(설치판 029)가 아직 없어요.' };
  if (!res.ok) return { ok: false, message: `가져오지 못했어요(${res.status})` };
  const rows = await res.json();
  return { ok: true, rows: Array.isArray(rows) ? rows : [] };
}

async function listChains({ fetchImpl = fetch, supabaseUrl, publishableKey, token }) {
  const res = await fetchImpl(`${String(supabaseUrl).replace(/\/+$/, '')}/rest/v1/rpc/vault_chains`, {
    method: 'POST',
    headers: { apikey: publishableKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 404) return { ok: false, code: 'no_vault', message: '이 ERP에는 장부 금고(설치판 029)가 아직 없어요.' };
  if (!res.ok) return { ok: false, message: `사슬 목록을 받지 못했어요(${res.status})` };
  const rows = await res.json();
  return { ok: true, chains: (Array.isArray(rows) ? rows : []).filter((r) => /^[0-9a-f-]{36}$/.test(String(r.chain_key))) };
}

// 사슬 하나를 끝까지 가져와 금고에 덧붙인다
async function backupChain({ safe, key, chain, pull }) {
  let total = 0;
  const redacts = [];
  for (let i = 0; i < 200; i++) {
    const t = safe.tail(chain);
    const r = await pull(chain, t.lastSeq);
    if (!r.ok) return { ...r, added: total, redacts };
    if (!r.rows.length) return { ok: true, added: total, redacts, ...safe.tail(chain) };
    const a = safe.append(chain, key, r.rows);
    if (!a.ok) return { ...a, added: total, redacts };
    total += a.added;
    redacts.push(...(a.redacts || []));
    if (!a.added) return { ok: true, added: total, redacts, ...safe.tail(chain) }; // 더 새것이 없으면 끝
  }
  return { ok: true, added: total, redacts, ...safe.tail(chain) };
}

module.exports = { ZERO, sha256, entryHash, verifyEntries, newPhrase, encodePhrase, decodePhrase, splitSecret, combineShares, deriveKey, keyCheck, sealSegment, openSegment, readHeader, stateAt, redactTargets, LedgerSafe, pullSince, listChains, backupChain, toB32, fromB32 };
