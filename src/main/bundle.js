'use strict';
// ERP 설치 묶음 파일(2.0, 2026-12-18 사용자 결정 '설치 묶음 파일')
// 운영사가 버전마다 화면 파일과 DB 설치 SQL을 묶어 서명(Ed25519)해 주면, 이 브라우저가
//  1) 서명과 파일 지문을 검사하고(운영사 공개 키는 config.json bundleKeys),
//  2) 회사 설정(Supabase 주소·공개 키)을 넣은 erp-config.js로 바꿔 폴더로 풀고,
//  3) 원하면 회사 Vercel에 바로 올리고, 회사 Supabase에 설치 SQL을 돌린다.
// 2·3에 쓰는 회사 토큰은 한 번 쓰고 버린다(저장·기록하지 않음). 운영사로는 아무것도 가지 않는다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FORMAT = 'erp-bundle/1';
const MAX_FILES = 200;
const MAX_BYTES = 60 * 1024 * 1024;
const VERCEL_API = 'https://api.vercel.com';
const SUPABASE_API = 'https://api.supabase.com';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const okPath = (p) => typeof p === 'string' && p.length <= 200 && /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(p) && !p.split('/').some((s) => s === '..' || s === '.');

function pubFromRaw(b64) {
  const raw = Buffer.from(String(b64 || ''), 'base64');
  if (raw.length !== 32) return null;
  // Ed25519 SPKI 머리(12바이트) + 원래 키 32바이트
  return crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
}
function keyIdOf(pub) {
  return sha(pub.export({ format: 'der', type: 'spki' }).subarray(-32)).slice(0, 16);
}

// 지문: 목록(manifest) 글자 그대로의 sha256. 목록에 파일마다 sha256·크기가 있어 파일 하나만 바뀌어도 달라진다
function fingerprint(manifest) {
  return sha(Buffer.from(String(manifest), 'utf8'));
}
const HEX64 = /^[0-9a-f]{64}$/;
// 공개 저장소 bundle-hashes.json 읽기: { v:1, hashes:[{ sha256, version }] }
function parseHashList(text) {
  try {
    const j = JSON.parse(text);
    if (!j || j.v !== 1 || !Array.isArray(j.hashes)) return [];
    return j.hashes.map((h) => String((h && h.sha256) || '').toLowerCase()).filter((h) => HEX64.test(h)).slice(0, 500);
  } catch {
    return [];
  }
}

// 묶음 읽기·검사. trust: 운영사 공개 키 목록(옛 방식) 또는 { keys, hashes }
// 서명 키 없이(2026-12-18 사용자 결정 '둘 다 만들기'): 지문이 허용 목록에 있으면 서명 없이도 설치. 없으면 서명으로만.
function verify(text, trust = []) {
  const trustedKeys = Array.isArray(trust) ? trust : (trust && trust.keys) || [];
  const hashes = new Set((Array.isArray(trust) ? [] : (trust && trust.hashes) || []).map((h) => String(h).toLowerCase()).filter((h) => HEX64.test(h)));
  if (typeof text !== 'string' || text.length > MAX_BYTES * 1.4) return { ok: false, message: '묶음 파일이 너무 크거나 형식이 아니에요.' };
  let b;
  try {
    b = JSON.parse(text);
  } catch {
    return { ok: false, message: 'ERP 설치 묶음 파일이 아니에요.' };
  }
  if (!b || b.format !== FORMAT || typeof b.manifest !== 'string' || !b.files || typeof b.files !== 'object') return { ok: false, message: 'ERP 설치 묶음 파일이 아니에요.' };
  let m;
  try {
    m = JSON.parse(b.manifest);
  } catch {
    return { ok: false, message: '묶음 목록을 읽지 못했어요.' };
  }
  const fp = fingerprint(b.manifest);
  let via = 'fingerprint';
  if (!hashes.has(fp)) {
    // 지문 목록에 없으면 운영사 서명으로만
    via = 'signature';
    const keys = (trustedKeys || []).map(pubFromRaw).filter(Boolean);
    const sigOk = b.sig && b.sig.alg === 'ed25519' && typeof b.sig.value === 'string';
    if (!sigOk && !keys.length) return { ok: false, signed: false, fingerprint: fp, message: '운영사 지문 목록에 없는 묶음이에요. 운영사가 올린 묶음인지 확인할 수 없어 설치하지 않아요.' };
    if (!sigOk) return { ok: false, signed: false, fingerprint: fp, message: '운영사 지문 목록에도 없고 서명도 없는 묶음이에요. 설치하지 않아요.' };
    if (!keys.length) return { ok: false, signed: true, fingerprint: fp, message: '운영사 지문 목록에 없는 묶음이에요(이 브라우저에는 서명 키도 없어요). 설치하지 않아요.' };
    const key = keys.find((k) => keyIdOf(k) === b.sig.keyId);
    if (!key) return { ok: false, signed: true, fingerprint: fp, message: '모르는 서명 키로 만든 묶음이에요. 설치하지 않아요.' };
    if (!crypto.verify(null, Buffer.from(b.manifest, 'utf8'), key, Buffer.from(b.sig.value, 'base64'))) return { ok: false, signed: true, fingerprint: fp, message: '운영사 서명이 맞지 않아요(중간에 바뀐 파일). 설치하지 않아요.' };
  }
  // 목록과 파일
  if (m.name !== 'smb-tax-erp' || !Array.isArray(m.files) || !m.files.length || m.files.length > MAX_FILES) return { ok: false, message: '묶음 목록이 이상해요.' };
  if (Object.keys(b.files).length !== m.files.length) return { ok: false, message: '목록에 없는 파일이 들어 있어요.' };
  const files = [];
  let total = 0;
  for (const f of m.files) {
    if (!okPath(f.path) || typeof b.files[f.path] !== 'string') return { ok: false, message: `파일 이름이 이상해요: ${String(f.path).slice(0, 60)}` };
    const buf = Buffer.from(b.files[f.path], 'base64');
    total += buf.length;
    if (total > MAX_BYTES) return { ok: false, message: '묶음이 너무 커요.' };
    if (buf.length !== f.size || sha(buf) !== f.sha256) return { ok: false, message: `파일 지문이 맞지 않아요: ${f.path}` };
    files.push({ path: f.path, buf });
  }
  if (!files.some((f) => f.path === 'index.html') || !files.some((f) => f.path === 'erp-config.js')) return { ok: false, message: '화면 파일이 빠졌어요.' };
  return { ok: true, version: String(m.version), schema: String(m.schema || ''), built: String(m.built || ''), keyId: via === 'signature' ? b.sig.keyId : '', via, fingerprint: fp, files, installSql: m.sql && m.sql.install ? m.sql.install : null };
}

// 회사 설정을 넣은 erp-config.js(공개 값뿐: 주소·공개 키). 서비스(비밀) 키는 연결 검사에서 이미 거절됨
function configJs(conn, { siteUrl = '' } = {}) {
  const host = (() => {
    try {
      return new URL(siteUrl || conn.erpUrl).hostname;
    } catch {
      return '';
    }
  })();
  const cfg = {
    supabaseUrl: String(conn.supabaseUrl || '').replace(/\/+$/, ''),
    supabaseKey: String(conn.publishableKey || ''),
    selfHosted: true,
    idDomain: host ? `id.${host}` : 'id.selfhost.erp',
    siteUrl: /^https:\/\//.test(siteUrl || conn.erpUrl || '') ? String(siteUrl || conn.erpUrl).replace(/\/+$/, '') : '',
    appName: String(conn.name || '').slice(0, 40),
    storageKey: conn.storageKey || 'smb-tax-erp-auth',
  };
  return `// ERP AI 브라우저 설치 도우미가 만든 파일. 공개 값뿐이에요.\nwindow.ERP_CONFIG = ${JSON.stringify(cfg, null, 1)};\n`;
}

// 배포할 화면 파일(설치 SQL은 빼고, erp-config.js는 회사 설정으로)
function siteFiles(v, conn, opts) {
  return v.files.filter((f) => !f.path.startsWith('sql/')).map((f) => (f.path === 'erp-config.js' ? { path: f.path, buf: Buffer.from(configJs(conn, opts), 'utf8') } : f));
}

// 폴더로 풀기: <out>/site/... (올릴 화면), <out>/install.sql (DB에 한 번)
function unpack(v, conn, outDir, { fsImpl = fs, siteUrl = '' } = {}) {
  const site = path.join(outDir, 'site');
  for (const f of siteFiles(v, conn, { siteUrl })) {
    const to = path.join(site, ...f.path.split('/'));
    if (!to.startsWith(site + path.sep)) throw new Error('파일 경로가 이상해요');
    fsImpl.mkdirSync(path.dirname(to), { recursive: true });
    fsImpl.writeFileSync(to, f.buf);
  }
  const sql = v.files.find((f) => f.path === v.installSql);
  if (sql) fsImpl.writeFileSync(path.join(outDir, 'install.sql'), sql.buf);
  fsImpl.writeFileSync(path.join(outDir, '읽어 보세요.txt'), `ERP ${v.version} 설치 묶음(운영사 서명 ${v.keyId} 확인됨)\n\n1. install.sql: 회사 Supabase > SQL Editor에 붙여 넣고 한 번 실행(처음 설치 때만). 맨 끝 설치 코드를 적어 두세요.\n2. site 폴더: 회사 Vercel·Cloudflare Pages 등에 그대로 올리기(빌드 명령 없음).\n3. ERP 주소에서 가입 → 로그인 → '이 ERP 관리자 되기'에 설치 코드.\n`);
  return { ok: true, dir: outDir, site, sql: !!sql };
}

// 회사 Vercel에 바로 올리기(회사 토큰, 한 번만 씀). 프로젝트 이름은 회사가 정함
async function deployVercel({ token, project, v, conn, teamId = '', fetchImpl = fetch }) {
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(String(token || ''))) return { ok: false, message: 'Vercel 토큰 모양이 아니에요.' };
  if (!/^[a-z0-9][a-z0-9-]{1,98}$/.test(String(project || ''))) return { ok: false, message: '프로젝트 이름은 영문 소문자·숫자·-로 넣어 주세요.' };
  const files = siteFiles(v, conn, {}).map((f) => ({ file: f.path, data: f.buf.toString('base64'), encoding: 'base64' }));
  const q = teamId && /^team_[A-Za-z0-9]+$/.test(teamId) ? `?teamId=${teamId}` : '';
  let res;
  try {
    res = await fetchImpl(`${VERCEL_API}/v13/deployments${q}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: project, target: 'production', files, projectSettings: { framework: null, buildCommand: null, installCommand: null, outputDirectory: null } }),
    });
  } catch (err) {
    return { ok: false, message: `Vercel에 닿지 못했어요: ${err.message || err}` };
  }
  let j = null;
  try {
    j = await res.json();
  } catch {
    j = null;
  }
  if (!res.ok) return { ok: false, message: `Vercel이 거절했어요(${res.status}): ${String((j && j.error && j.error.message) || '').slice(0, 200)}` };
  const alias = j && Array.isArray(j.alias) && j.alias[0];
  const url = alias ? `https://${alias}` : j && j.url ? `https://${j.url}` : '';
  return { ok: true, url, id: j && j.id, state: j && (j.readyState || j.status) };
}

// 회사 Supabase에 설치 SQL 돌리기(회사 개인 토큰, 한 번만 씀). 프로젝트 ref는 회사 Supabase 주소에서
function projectRef(supabaseUrl) {
  try {
    const h = new URL(supabaseUrl).hostname;
    const m = h.match(/^([a-z0-9]{10,40})\.supabase\.co$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}
async function runInstallSql({ token, conn, v, fetchImpl = fetch }) {
  if (!/^sbp_[A-Za-z0-9]{20,}$/.test(String(token || ''))) return { ok: false, message: 'Supabase 개인 토큰(sbp_…) 모양이 아니에요.' };
  const ref = projectRef(conn.supabaseUrl);
  if (!ref) return { ok: false, message: '회사 Supabase 주소에서 프로젝트를 찾지 못했어요(https://xxxx.supabase.co 모양만).' };
  const sql = v.files.find((f) => f.path === v.installSql);
  if (!sql) return { ok: false, message: '묶음에 설치 SQL이 없어요.' };
  let res;
  try {
    res = await fetchImpl(`${SUPABASE_API}/v1/projects/${ref}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql.buf.toString('utf8') }),
    });
  } catch (err) {
    return { ok: false, message: `Supabase에 닿지 못했어요: ${err.message || err}` };
  }
  let j = null;
  try {
    j = await res.json();
  } catch {
    j = null;
  }
  if (!res.ok) return { ok: false, message: `Supabase가 거절했어요(${res.status}): ${String((j && (j.message || j.error)) || '').slice(0, 200)}` };
  // 설치 SQL 맨 끝 select가 설치 코드를 돌려줌
  const rows = Array.isArray(j) ? j : [];
  const last = rows[rows.length - 1] || {};
  const hit = Object.values(last).map((x) => String(x == null ? '' : x).match(/\b([0-9a-f]{12})\b/)).find(Boolean);
  const code = hit ? hit[1] : null;
  return { ok: true, code };
}

module.exports = { FORMAT, verify, fingerprint, parseHashList, configJs, siteFiles, unpack, deployVercel, runInstallSql, projectRef, pubFromRaw, keyIdOf, okPath };
