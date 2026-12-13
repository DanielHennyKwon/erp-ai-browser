'use strict';
// ERP 사용자별 보관 폴더와 암호화 파일.
//  - 폴더: <앱 데이터>/profiles/<ERP 주소+사용자 id의 해시 앞 32자>/
//  - 파일: bookmarks.enc, logins.enc, lock.enc — 모두 암호화(Windows는 DPAPI: 이 Windows 계정에서만 풀림)
// 암호화가 안 되는 PC에서는 아무것도 저장하지 않는다.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAGIC = Buffer.from('EAV1');

function profileKey(erpBase, userId) {
  return crypto.createHash('sha256').update(`${String(erpBase || '').replace(/\/+$/, '')}|${userId}`).digest('hex').slice(0, 32);
}

// Electron safeStorage를 감싼다. Windows=DPAPI, macOS=키체인. 리눅스에서 키링이 없으면(basic_text) 쓰지 않는다.
function makeSafeStorageCipher(safeStorage, { platform = process.platform, allowWeak = false } = {}) {
  const weak = () => {
    if (platform !== 'linux' || typeof safeStorage.getSelectedStorageBackend !== 'function') return false;
    try {
      return safeStorage.getSelectedStorageBackend() === 'basic_text';
    } catch {
      return true;
    }
  };
  return {
    available() {
      try {
        return safeStorage.isEncryptionAvailable() && (allowWeak || !weak());
      } catch {
        return false;
      }
    },
    describe() {
      if (platform === 'win32') return 'Windows 계정 암호화(DPAPI)';
      if (platform === 'darwin') return 'macOS 키체인';
      return weak() ? '약한 암호화(시험용)' : '시스템 키링';
    },
    encrypt(text) {
      return Buffer.concat([MAGIC, safeStorage.encryptString(text)]);
    },
    decrypt(buf) {
      if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error('보관 파일 형식이 달라요');
      return safeStorage.decryptString(buf.subarray(4));
    },
  };
}

class ProfileStore {
  constructor({ baseDir, key, cipher }) {
    this.dir = path.join(baseDir, 'profiles', key);
    this.cipher = cipher;
  }

  _file(name) {
    if (!/^[a-z]+$/.test(name)) throw new Error('bad name');
    return path.join(this.dir, `${name}.enc`);
  }

  read(name, fallback) {
    let buf;
    try {
      buf = fs.readFileSync(this._file(name));
    } catch (err) {
      if (err.code === 'ENOENT') return fallback();
      throw err;
    }
    try {
      return JSON.parse(this.cipher.decrypt(buf));
    } catch {
      // 다른 Windows 계정·다른 PC에서 만든 파일이면 풀리지 않는다. 덮어쓰지 않게 옆에 남겨 둔다.
      const keep = `${this._file(name)}.unreadable-${Date.now()}`;
      try {
        fs.renameSync(this._file(name), keep);
      } catch {
        /* 그대로 둠 */
      }
      return fallback();
    }
  }

  write(name, obj) {
    if (!this.cipher.available()) throw new Error('이 PC에서는 암호화 저장을 쓸 수 없어요');
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this._file(name);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, this.cipher.encrypt(JSON.stringify(obj)), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}

// ---------- 보관함 비밀번호(Windows Hello를 못 쓰는 PC의 PC 확인용) ----------
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function hashPin(pin, salt = crypto.randomBytes(16)) {
  const h = crypto.scryptSync(String(pin), salt, 32, SCRYPT);
  return { salt: salt.toString('base64'), hash: h.toString('base64'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p };
}

function checkPin(pin, rec) {
  if (!rec || !rec.salt || !rec.hash) return false;
  const h = crypto.scryptSync(String(pin), Buffer.from(rec.salt, 'base64'), 32, { N: rec.N || SCRYPT.N, r: rec.r || SCRYPT.r, p: rec.p || SCRYPT.p, maxmem: SCRYPT.maxmem });
  const want = Buffer.from(rec.hash, 'base64');
  return want.length === h.length && crypto.timingSafeEqual(want, h);
}

function pinProblem(pin) {
  const s = String(pin || '');
  if (s.length < 6) return '6자 이상으로 정해 주세요';
  if (s.length > 128) return '너무 길어요';
  if (/^(.)\1+$/.test(s) || /^(?:0123456789|123456789|1234567890|987654321)/.test(s)) return '너무 쉬운 비밀번호예요';
  return null;
}

module.exports = { ProfileStore, profileKey, makeSafeStorageCipher, hashPin, checkPin, pinProblem };
