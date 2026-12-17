'use strict';
// 끊겨도 PC에서 쓰기(2.0, 2026-12-18)
// 회사 ERP 화면이 '마지막으로 맞춘 장부 + 끊긴 동안 고친 것'을 이 PC에 맡기면, Windows 암호화(DPAPI)로 잠가 사용자 폴더에 둔다.
// 운영사에는 아무것도 가지 않는다. 열쇠 이름은 ERP 화면이 정하지만, 메인이 지금 연결한 회사 클라우드 주소로 시작하는지 확인한다.
// 사본도 없고 클라우드에도 닿지 못하면, 대표가 이 PC에 만든 장부 금고(복구 문구로 잠근 사본)에서 장부를 다시 만들어 화면에 건넨다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const LS = require('./ledger-safe');

const MAX_BYTES = 200 * 1024 * 1024;
// 장부 금고 사슬에 담기는 표 중 ERP 화면이 장부를 만드는 데 쓰는 것
const TABLES = ['companies', 'taxpayers', 'tax_workbooks', 'transactions', 'employees', 'payrolls', 'filings', 'notices'];

function normBase(u) {
  return String(u || '').trim().replace(/\/+$/, '');
}
// ERP가 쓰는 열쇠: erp-off:<회사 클라우드 주소>:<사용자 id>
function keyAllowed(key, supabaseUrl) {
  const base = normBase(supabaseUrl);
  if (!base || typeof key !== 'string' || key.length > 300) return false;
  const pre = `erp-off:${base}:`;
  if (!key.startsWith(pre) && !key.startsWith(`erp-off:${base}/:`)) return false;
  return /^[0-9a-f-]{36}$/.test(key.slice(key.lastIndexOf(':') + 1));
}

class OfflineCopies {
  constructor({ dir, cipher, fsImpl = fs }) {
    this.dir = dir;
    this.cipher = cipher;
    this.fs = fsImpl;
  }
  _file(key) {
    return path.join(this.dir, crypto.createHash('sha256').update(key).digest('hex').slice(0, 40) + '.enc');
  }
  available() {
    return !!(this.cipher && this.cipher.available());
  }
  save(key, text) {
    if (!this.available()) return { ok: false, message: '이 PC에서는 암호화 저장을 쓸 수 없어요' };
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) return { ok: false, message: '사본이 너무 커요' };
    this.fs.mkdirSync(this.dir, { recursive: true });
    const f = this._file(key);
    const tmp = f + '.tmp';
    this.fs.writeFileSync(tmp, this.cipher.encrypt(text), { mode: 0o600 });
    this.fs.renameSync(tmp, f); // 쓰다가 꺼져도 앞 사본은 남게
    return { ok: true };
  }
  load(key) {
    const f = this._file(key);
    if (!this.available() || !this.fs.existsSync(f)) return null;
    try {
      return this.cipher.decrypt(this.fs.readFileSync(f));
    } catch {
      return null;
    }
  }
  clear(key) {
    const f = this._file(key);
    try {
      if (this.fs.existsSync(f)) this.fs.unlinkSync(f);
    } catch {
      /* 이미 없음 */
    }
    return { ok: true };
  }
}

// 장부 금고(대표 PC 사본)에서 표마다 '지금 모습'을 다시 만든다. 파기된 줄은 넣지 않는다.
function rowsFromSafe(safe, key, chains, atUs) {
  const rows = Object.fromEntries(TABLES.map((t) => [t, []]));
  let last = 0;
  const seen = new Set();
  for (const chain of chains) {
    const r = safe.readAll(chain, key);
    if (!r.ok) return { ok: false, message: r.message };
    for (const e of r.entries) last = Math.max(last, Number(e.at_us) || 0);
    for (const t of TABLES) {
      for (const [id, row] of LS.stateAt(r.entries, t, atUs)) {
        if (row.redacted) continue;
        const k = t + ':' + id;
        if (seen.has(k)) continue; // 회사 줄이 두 사슬에 보일 때 한 번만
        seen.add(k);
        const { __seq, ...clean } = row;
        rows[t].push(clean);
      }
    }
  }
  const at = last ? new Date(Math.floor(last / 1000)).toISOString() : null;
  return { ok: true, rows, at };
}

module.exports = { OfflineCopies, keyAllowed, rowsFromSafe, TABLES, normBase };
