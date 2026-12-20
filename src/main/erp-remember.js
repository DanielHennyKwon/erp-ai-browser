'use strict';
// 운영자 'ERP 이 PC 기억하기'(2026-12-20). ERP 화면이 2단계 인증을 마친 운영자 로그인을 이 PC에 최대 30일 기억하면,
// 보호 설정 '브라우저를 켤 때 ERP 로그인 지우기'가 그 기간에는 ERP 로그인을 남긴다(ERP는 잠금 화면으로 열려 비밀번호를 다시 묻는다).
// 여러 사람이 쓰는 PC로 정한 PC, 기간이 지난 기록, 다른 ERP 주소의 기록은 따르지 않는다.
const fs = require('fs');
const path = require('path');

const FILE = 'erp-remember.json';
const MAX_DAYS = 31;

function parseUntil(v, now = Date.now()) {
  if (typeof v !== 'string' || v.length > 40) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t <= now || t > now + MAX_DAYS * 864e5) return null;
  return new Date(t).toISOString();
}

function read(dir) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
    return r && typeof r.until === 'string' && typeof r.origin === 'string' ? r : null;
  } catch {
    return null;
  }
}

function write(dir, until, origin, now = Date.now()) {
  const p = path.join(dir, FILE);
  const u = until === null ? null : parseUntil(until, now);
  if (!u) {
    try { fs.unlinkSync(p); } catch { /* 없으면 그만 */ }
    return null;
  }
  const rec = { until: u, origin: String(origin || '') };
  fs.writeFileSync(p, JSON.stringify(rec), { mode: 0o600 });
  return rec;
}

// 켤 때 ERP 로그인을 남겨 둘지
function keepOnStart(rec, { now = Date.now(), sharedPc = false, erpOrigin = '' } = {}) {
  if (!rec || sharedPc === true) return false;
  if (!parseUntil(rec.until, now)) return false;
  return !!erpOrigin && rec.origin === erpOrigin;
}

module.exports = { FILE, MAX_DAYS, parseUntil, read, write, keepOnStart };
