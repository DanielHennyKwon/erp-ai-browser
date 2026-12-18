'use strict';
// 설치 묶음 파일(2.0): 운영사 서명·파일 지문 검사, 회사 설정 넣어 풀기, 회사 Vercel·Supabase로만 보내기(토큰 한 번)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const B = require('../src/main/bundle');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const PUB = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
// ERP 저장소의 scripts/build-bundle.mjs와 같은 모양으로 작은 묶음을 만든다
function make({ files, key = privateKey, version = '2026-12-18.4', tamper } = {}) {
  const fl = files || {
    'index.html': Buffer.from("<script>const APP_VER = '2026-12-18.4';</script>"),
    'erp-config.js': Buffer.from('window.ERP_CONFIG = window.ERP_CONFIG || null;\n'),
    'icons/icon-192.png': Buffer.from([1, 2, 3]),
    'sql/install.sql': Buffer.from("select '설치 코드: ' || 'abcdef012345';"),
  };
  const manifest = JSON.stringify({ name: 'smb-tax-erp', version, schema: '2026-12-18', built: '2026-12-18T00:00:00Z', sql: { install: 'sql/install.sql', upgrades: [] }, files: Object.entries(fl).map(([p, b]) => ({ path: p, sha256: sha(b), size: b.length })) });
  const kid = sha(crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32)).slice(0, 16);
  const b = { format: 'erp-bundle/1', manifest, sig: { alg: 'ed25519', keyId: kid, value: crypto.sign(null, Buffer.from(manifest), key).toString('base64') }, files: Object.fromEntries(Object.entries(fl).map(([p, x]) => [p, x.toString('base64')])) };
  if (tamper) tamper(b);
  return JSON.stringify(b);
}
const CONN = { name: '우리상사', supabaseUrl: 'https://abcdefghijklmnop.supabase.co', publishableKey: 'sb_publishable_abcdefghijk', erpUrl: '' };

test('운영사 키로 서명한 묶음만 통과(서명 없음·키 없음·모르는 키·서명 틀림·파일 바뀜·목록 밖 파일·이상한 경로는 거절)', () => {
  const v = B.verify(make(), [PUB]);
  assert.equal(v.ok, true, v.message);
  assert.equal(v.version, '2026-12-18.4');
  assert.equal(v.files.length, 4);
  assert.match(B.verify(make({ tamper: (b) => { b.sig = null; } }), [PUB]).message, /서명도 없는/);
  assert.match(B.verify(make(), []).message, /지문 목록에 없는/);
  const other = crypto.generateKeyPairSync('ed25519').privateKey;
  assert.match(B.verify(make({ key: other }), [PUB]).message, /모르는 서명 키/);
  assert.match(B.verify(make({ tamper: (b) => { b.manifest = b.manifest.replace('2026-12-18.4', '2026-12-18.5'); } }), [PUB]).message, /서명이 맞지 않아요/);
  assert.match(B.verify(make({ tamper: (b) => { b.files['index.html'] = Buffer.from('<script>evil()</script>').toString('base64'); } }), [PUB]).message, /지문이 맞지 않아요: index.html/);
  assert.match(B.verify(make({ tamper: (b) => { b.files['extra.js'] = 'AA=='; } }), [PUB]).message, /목록에 없는 파일/);
  const evil = { '../x.js': Buffer.from('x'), 'index.html': Buffer.from('a'), 'erp-config.js': Buffer.from('b') };
  assert.match(B.verify(make({ files: evil }), [PUB]).message, /파일 이름이 이상해요/);
  assert.equal(B.verify('not json', [PUB]).ok, false);
});

test('풀면 site 폴더엔 회사 설정(공개 값만)을 넣은 erp-config.js, install.sql은 따로', () => {
  const v = B.verify(make(), [PUB]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdl-'));
  const r = B.unpack(v, { ...CONN, erpUrl: 'https://uri-erp.vercel.app/' }, dir);
  assert.equal(r.ok, true);
  const cfg = fs.readFileSync(path.join(dir, 'site', 'erp-config.js'), 'utf8');
  assert.match(cfg, /"supabaseUrl": "https:\/\/abcdefghijklmnop\.supabase\.co"/);
  assert.match(cfg, /"selfHosted": true/);
  assert.match(cfg, /"idDomain": "id\.uri-erp\.vercel\.app"/);
  assert.equal(fs.existsSync(path.join(dir, 'site', 'sql')), false, '설치 SQL은 화면과 같이 올리지 않음');
  assert.equal(fs.readFileSync(path.join(dir, 'install.sql'), 'utf8'), "select '설치 코드: ' || 'abcdef012345';");
  assert.equal(fs.readFileSync(path.join(dir, 'site', 'icons', 'icon-192.png')).length, 3);
});

test('Vercel에 올리기: 회사 토큰으로 api.vercel.com에만, 화면 파일만, 토큰 모양 검사', async () => {
  const v = B.verify(make(), [PUB]);
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, o }); return { ok: true, status: 200, json: async () => ({ id: 'dpl_1', url: 'uri-erp-abc.vercel.app', alias: ['uri-erp.vercel.app'], readyState: 'QUEUED' }) }; };
  assert.match((await B.deployVercel({ token: 'x', project: 'uri-erp', v, conn: CONN, fetchImpl })).message, /토큰 모양/);
  assert.match((await B.deployVercel({ token: 'a'.repeat(24), project: 'Uri ERP', v, conn: CONN, fetchImpl })).message, /프로젝트 이름/);
  assert.equal(calls.length, 0);
  const r = await B.deployVercel({ token: 'a'.repeat(24), project: 'uri-erp', v, conn: CONN, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.url, 'https://uri-erp.vercel.app');
  assert.equal(calls[0].url, 'https://api.vercel.com/v13/deployments');
  const body = JSON.parse(calls[0].o.body);
  assert.deepEqual(body.files.map((f) => f.file).sort(), ['erp-config.js', 'icons/icon-192.png', 'index.html']);
  assert.match(Buffer.from(body.files.find((f) => f.file === 'erp-config.js').data, 'base64').toString(), /abcdefghijklmnop/);
  assert.equal(body.projectSettings.buildCommand, null, '빌드 없이 그대로');
});

test('Supabase에 설치 SQL: 회사 개인 토큰으로 api.supabase.com 그 프로젝트에만, 설치 코드 읽기', async () => {
  const v = B.verify(make(), [PUB]);
  assert.equal(B.projectRef('https://abcdefghijklmnop.supabase.co'), 'abcdefghijklmnop');
  assert.equal(B.projectRef('https://evil.example.com'), null);
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, o }); return { ok: true, status: 201, json: async () => [{ '설치 코드': '설치 코드: abcdef012345  (ERP 화면의 …)' }] }; };
  assert.match((await B.runInstallSql({ token: 'nope', conn: CONN, v, fetchImpl })).message, /sbp_/);
  assert.match((await B.runInstallSql({ token: 'sbp_' + 'a'.repeat(30), conn: { ...CONN, supabaseUrl: 'https://db.example.com' }, v, fetchImpl })).message, /프로젝트를 찾지 못했어요/);
  const r = await B.runInstallSql({ token: 'sbp_' + 'a'.repeat(30), conn: CONN, v, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'abcdef012345');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.supabase.com/v1/projects/abcdefghijklmnop/database/query');
});

test('서명 키 없이: 운영사 지문 목록에 있는 묶음만 통과, 파일이 하나라도 바뀌면 거절', () => {
  const unsigned = make({ tamper: (b) => { b.sig = null; } });
  const fp = B.fingerprint(JSON.parse(unsigned).manifest);
  assert.match(fp, /^[0-9a-f]{64}$/);
  const v = B.verify(unsigned, { keys: [], hashes: [fp] });
  assert.equal(v.ok, true, v.message);
  assert.equal(v.via, 'fingerprint');
  assert.equal(v.fingerprint, fp);
  // 목록에 없으면 거절(서명도 없음)
  assert.match(B.verify(unsigned, { keys: [], hashes: ['0'.repeat(64)] }).message, /지문 목록에 없는/);
  // 파일을 바꾸면: 목록 지문은 그대로라 파일 지문 검사에서 걸림
  assert.match(B.verify(make({ tamper: (b) => { b.sig = null; b.files['index.html'] = Buffer.from('<script>evil()</script>').toString('base64'); } }), { hashes: [fp] }).message, /지문이 맞지 않아요: index.html/);
  // 목록(버전)을 바꾸면 묶음 지문이 달라져 거절
  assert.match(B.verify(make({ tamper: (b) => { b.sig = null; b.manifest = b.manifest.replace('2026-12-18.4', '2026-12-18.5'); } }), { hashes: [fp] }).message, /지문 목록에 없는/);
  // 서명 키가 있으면 서명한 묶음도 계속 통과(옛 방식)
  const s2 = B.verify(make(), { keys: [PUB], hashes: [] });
  assert.equal(s2.via, 'signature');
  // 공개 저장소 목록 읽기: 형식이 틀린 줄은 버림
  assert.deepEqual(B.parseHashList(JSON.stringify({ v: 1, hashes: [{ sha256: fp.toUpperCase() }, { sha256: 'xyz' }, null] })), [fp]);
  assert.deepEqual(B.parseHashList('nope'), []);
  assert.deepEqual(B.parseHashList(JSON.stringify({ v: 2, hashes: [{ sha256: fp }] })), []);
});

test('지문 목록은 설치판 config.json과 운영사 공개 저장소(raw.githubusercontent.com)에서만', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const fn = main.slice(main.indexOf('async function bundleTrust'), main.indexOf('// 묶음을 풀 회사:'));
  assert.match(fn, /raw\\\.githubusercontent\\\.com/);
  assert.match(fn, /redirect: 'error'/);
  assert.match(fn, /!app\.isPackaged && process\.env\.ERPAI_BUNDLE_DEV_HASHES/);
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  assert.equal(cfg.bundleHashesUrl, 'https://raw.githubusercontent.com/DanielHennyKwon/erp-ai-browser/main/bundle-hashes.json');
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'bundle-hashes.json'), 'utf8'));
  assert.equal(list.v, 1);
  assert.ok(Array.isArray(list.hashes));
});

test('운영사 키는 앱과 함께 오는 config.json에서만, 토큰은 저장하지 않음', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const fn = main.slice(main.indexOf('function bundleKeys'), main.indexOf('function bundleTarget'));
  assert.match(fn, /path\.join\(__dirname, '\.\.', '\.\.', 'config\.json'\)/);
  assert.match(fn, /!app\.isPackaged && process\.env\.ERPAI_BUNDLE_DEV_KEYS/);
  const ipc = main.slice(main.indexOf("handle('bundle:pick'"), main.indexOf('// ---------- 내 AI(2.0)'));
  assert.doesNotMatch(ipc, /writeFileSync\([^)]*token|aiKeys|safeStorage|console\.log/);
  assert.match(ipc, /이미 ERP가 설치돼 있어요/, '설치된 DB에는 설치 SQL을 다시 돌리지 않음');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'settings.js'), 'utf8');
  assert.match(ui, /\$\('bdl-sbtoken'\)\.value = '';/);
  assert.match(ui, /\$\('bdl-vtoken'\)\.value = '';/);
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  assert.ok(Array.isArray(cfg.bundleKeys));
});
