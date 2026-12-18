'use strict';
// 비밀값 모양 찾기. 찾은 값 자체는 절대 돌려주지 않고, 종류와 줄 번호만 돌려줍니다.

const PATTERNS = [
  { kind: 'GitHub 토큰', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b/ },
  { kind: 'GitHub 토큰', re: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/ },
  { kind: 'AWS 접근 키', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: 'Anthropic API 키', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: 'OpenAI API 키', re: /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/ },
  { kind: 'Slack 토큰', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { kind: 'Supabase 관리 토큰', re: /\bsbp_[a-f0-9]{40}\b/ },
  { kind: 'Google API 키', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: '개인키', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
];

const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{16,}/g;

function jwtRole(payloadB64) {
  try {
    const json = Buffer.from(payloadB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const obj = JSON.parse(json);
    return typeof obj.role === 'string' ? obj.role : null;
  } catch { return null; }
}

/**
 * 텍스트에서 비밀값 모양을 찾습니다.
 * @returns {{kind:string,line:number}[]} 값은 담지 않습니다.
 */
function findSecrets(text) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 4000) continue; // 압축된 번들 파일 같은 긴 줄은 건너뜀
    for (const p of PATTERNS) {
      if (p.re.test(line)) hits.push({ kind: p.kind, line: i + 1 });
    }
    JWT_RE.lastIndex = 0;
    let m;
    while ((m = JWT_RE.exec(line)) !== null) {
      if (jwtRole(m[1]) === 'service_role') hits.push({ kind: 'Supabase service_role 키', line: i + 1 });
    }
  }
  // 같은 줄 같은 종류는 한 번만
  const seen = new Set();
  return hits.filter(h => { const k = h.kind + ':' + h.line; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** 값이 비밀값처럼 보이는지 (설정 파일의 env 값 등) */
function looksSecret(value) {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (!v || v.startsWith('${') || /^<.*>$/.test(v) || /^(your|xxx|changeme|example)/i.test(v)) return false;
  if (findSecrets(v).length) return true;
  return v.length >= 24 && /[A-Za-z]/.test(v) && /\d/.test(v) && !/\s/.test(v) && !/^[a-z]+:\/\//i.test(v);
}

module.exports = { findSecrets, looksSecret, PATTERNS };
