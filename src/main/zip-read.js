'use strict';
// 작은 zip 읽기(엑셀 .xlsx·워드 .docx용). 중앙 디렉터리를 읽어 이름 → 내용을 돌려준다.
// - 지원: 저장(0)·deflate(8). 암호 걸린 zip, zip64, 여러 조각은 읽지 않는다.
// - 너무 큰 압축 풀기(압축 폭탄)를 막으려고 항목 하나·전체 크기에 한도를 둔다.

const zlib = require('node:zlib');

const MAX_ENTRY = 60 * 1024 * 1024;
const MAX_TOTAL = 150 * 1024 * 1024;
const MAX_ENTRIES = 5000;

function findEocd(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

// 돌려줌: { names: [...], read(name) -> Buffer|null }
function openZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('zip 파일이 아니에요');
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('zip 파일이 아니에요');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new Error('항목이 너무 많아요');
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('zip 목록이 깨졌어요');
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', off + 46, off + 46 + nlen);
    entries.set(name, { flags, method, csize, usize, local });
    off += 46 + nlen + elen + clen;
  }
  let total = 0;
  return {
    names: Array.from(entries.keys()),
    has: (name) => entries.has(name),
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      if (e.flags & 1) throw new Error('암호가 걸린 파일은 읽지 않아요');
      if (e.usize > MAX_ENTRY) throw new Error('파일 안 항목이 너무 커요');
      total += e.usize;
      if (total > MAX_TOTAL) throw new Error('파일이 너무 커요');
      const lh = e.local;
      if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) throw new Error('zip 항목이 깨졌어요');
      const start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
      const data = buf.subarray(start, start + e.csize);
      if (e.method === 0) return Buffer.from(data);
      if (e.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY });
      throw new Error('지원하지 않는 압축 방식이에요');
    },
    text(name) {
      const b = this.read(name);
      return b ? b.toString('utf8') : null;
    },
  };
}

module.exports = { openZip, MAX_ENTRY, MAX_TOTAL };
