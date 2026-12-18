'use strict';
// 장부 금고 3층(2026-12-18 사용자 결정 '고정 켜기'): 사슬 끝 지문 32바이트만 공개 달력 서버에, 표준 .ots 파일로 금고에
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const A = require('../src/main/anchor');
const L = require('../src/main/ledger-safe');

const chain = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'vault-chain.json'), 'utf8'));
const CH = '11111111-2222-3333-4444-555555555555';
function makeSafe() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anchor-'));
  const key = L.deriveKey(L.newPhrase().secret);
  const safe = new L.LedgerSafe({ dir });
  safe.create(key);
  safe.append(CH, key, chain);
  return { safe, dir };
}
const PENDING = Buffer.from('f010aabbccddeeff00112233445566778808f1045c8bb3f0ff0083dfe30d2ef90c8e2e2c68747470733a2f2f612e706f6f6c2e6f70656e74696d657374616d70732e6f7267', 'hex');

test('지문 32바이트만 공개 달력 서버 두 곳에, 표준 .ots 파일과 글 파일을 금고 anchors에', async () => {
  const { safe, dir } = makeSafe();
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, o }); return { ok: true, status: 200, arrayBuffer: async () => PENDING }; };
  const r = await A.anchorChains({ safe, chains: [CH], fetchImpl, now: Date.parse('2026-12-18T01:00:00Z') });
  assert.equal(r.ok, true);
  assert.deepEqual(calls.map((c) => c.url), ['https://a.pool.opentimestamps.org/digest', 'https://b.pool.opentimestamps.org/digest']);
  for (const c of calls) {
    assert.equal(Buffer.isBuffer(c.o.body) && c.o.body.length, 32, '지문 32바이트만');
  }
  const t = safe.tail(CH);
  const adir = path.join(dir, 'anchors', CH);
  const files = fs.readdirSync(adir).sort();
  assert.deepEqual(files, [`2026-12-18-${t.lastSeq}.txt`, `2026-12-18-${t.lastSeq}.txt.2.ots`, `2026-12-18-${t.lastSeq}.txt.ots`]);
  const txt = fs.readFileSync(path.join(adir, files[0]), 'utf8');
  assert.match(txt, new RegExp(`head ${t.head}`));
  assert.doesNotMatch(txt, /220000|김|우리상사/, '장부 내용은 없음');
  const ots = fs.readFileSync(path.join(adir, files[2]));
  assert.ok(ots.subarray(0, A.MAGIC.length).equals(A.MAGIC), '표준 .ots 머리');
  assert.equal(ots[A.MAGIC.length], 0x01, '판 1');
  assert.equal(ots[A.MAGIC.length + 1], 0x08, '파일 지문 sha256');
  const digest = crypto.createHash('sha256').update(txt, 'utf8').digest();
  assert.ok(ots.subarray(A.MAGIC.length + 2, A.MAGIC.length + 34).equals(digest), '글 파일 지문');
  assert.ok(calls[0].o.body.equals(digest));
  assert.ok(ots.subarray(A.MAGIC.length + 34).equals(PENDING), '달력 서버 증명 조각');
});

test('같은 날은 한 번만, 서버가 모두 실패하면 파일을 남기지 않고 다음에 다시', async () => {
  const { safe, dir } = makeSafe();
  let n = 0;
  const ok = async () => { n++; return { ok: true, status: 200, arrayBuffer: async () => PENDING }; };
  await A.anchorChains({ safe, chains: [CH], fetchImpl: ok, now: Date.parse('2026-12-18T01:00:00Z') });
  const again = await A.anchorChains({ safe, chains: [CH], fetchImpl: ok, now: Date.parse('2026-12-18T10:00:00Z') });
  assert.equal(n, 2, '같은 날(한국 날짜) 두 번째는 보내지 않음');
  assert.equal(again.results[0].skipped, true);
  const { safe: s2, dir: d2 } = makeSafe();
  const bad = async () => { throw new TypeError('fetch failed'); };
  const r = await A.anchorChains({ safe: s2, chains: [CH], fetchImpl: bad, now: Date.parse('2026-12-18T01:00:00Z') });
  assert.equal(r.ok, false);
  assert.match(r.results[0].message, /a\.pool\.opentimestamps\.org/);
  assert.deepEqual(fs.readdirSync(path.join(d2, 'anchors', CH)), []);
  assert.ok(fs.existsSync(dir));
});

test('백업이 끝나면 켜져 있을 때만 고정, 기본은 켜짐(사용자 결정), 실패해도 백업은 성공', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const fn = main.slice(main.indexOf('async function safeBackup'), main.indexOf('// 대표가 로그인해 있으면 30분마다'));
  assert.match(fn, /if \(anchorOn\(\)\) \{/);
  assert.match(fn, /ANCHOR\.anchorChains\(\{ safe, chains: cl\.chains\.map/);
  assert.match(main, /return JSON\.parse\(fs\.readFileSync\(anchorFile\(\), 'utf8'\)\)\.on !== false;\r?\n  \} catch \{\r?\n    return true;/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'anchor.js'), 'utf8');
  assert.deepEqual(A.CALENDARS, ['https://a.pool.opentimestamps.org', 'https://b.pool.opentimestamps.org']);
  assert.doesNotMatch(src, /row_text|row_data|companies/);
});
