'use strict';
// 장부 금고 2층: 회사 DB 변경 사슬(ERP 설치판 029)을 대표 PC에 암호화 사본으로. 지울 수 없는 기록·시점 되살리기·대표만 쥐는 키.
// fixtures/vault-chain.json은 로컬 PostgreSQL에서 install.sql(029)로 만든 실제 사슬(넣기·고치기·지우기·되살리기·내용 파기, 시험용 가짜 자료).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const L = require('../src/main/ledger-safe');

const chain = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'vault-chain.json'), 'utf8'));
const CHAIN_ID = '11111111-2222-3333-4444-555555555555';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const clone = (x) => JSON.parse(JSON.stringify(x));

test('DB가 만든 사슬을 이 PC에서 똑같이 다시 계산해 맞춰 봄(내용 파기한 기록 포함)', () => {
  const v = L.verifyEntries(chain);
  assert.equal(v.ok, true, v.why);
  assert.equal(v.count, chain.length);
  assert.equal(v.head, chain[chain.length - 1].hash);
  assert.equal(v.redacted, 1, '파기한 내용은 없지만 사슬은 이어짐');
  assert.deepEqual(chain.map((e) => e.op), ['insert', 'insert', 'insert', 'update', 'delete', 'restore', 'redact']);
});

test('누가 DB 기록을 고치면 어느 기록인지 짚어 냄', () => {
  const a = clone(chain);
  a[3].row_text = a[3].row_text.replace('220000', '990000');
  assert.equal(L.verifyEntries(a).brokenAt, a[3].seq);
  assert.match(L.verifyEntries(a).why, /내용이 지문과 달라요/);
  const b = clone(chain);
  b.splice(2, 1);
  assert.equal(L.verifyEntries(b).brokenAt, chain[3].seq, '기록 하나를 빼도 걸림');
  const c = clone(chain);
  c[1].tbl = 'transactions';
  assert.match(L.verifyEntries(c).why, /기록 지문/);
});

test('복구 문구: 256비트, 종이에 옮겨 적기 쉬운 글자, 한 글자 틀려도 알아챔', () => {
  const { phrase, secret } = L.newPhrase();
  assert.equal(secret.length, 32);
  assert.match(phrase, /^S[0-9A-Z]{3}(-[0-9A-Z]{1,4})+$/);
  const d = L.decodePhrase(phrase.toLowerCase().replace(/-/g, ' '));
  assert.equal(d.ok, true);
  assert.ok(d.secret.equals(secret));
  const typo = phrase.slice(0, 6) + (phrase[6] === 'A' ? 'B' : 'A') + phrase.slice(7);
  assert.equal(L.decodePhrase(typo).ok, false);
  assert.equal(L.decodePhrase(phrase.replace(/0/g, 'O')).ok, true, 'O와 0을 헷갈려도 됨');
});

test('나눠 쥐기: 3조각 중 아무 2조각이면 되살리고, 1조각으로는 안 됨', () => {
  const { secret } = L.newPhrase();
  const sh = L.splitSecret(secret, 3, 2);
  assert.equal(sh.length, 3);
  for (const pair of [[0, 1], [0, 2], [1, 2]]) {
    const r = L.combineShares(pair.map((i) => sh[i]));
    assert.equal(r.ok, true);
    assert.ok(r.secret.equals(secret), `조각 ${pair}`);
  }
  assert.equal(L.combineShares([sh[0]]).ok, false);
  assert.equal(L.combineShares([sh[0], sh[0]]).ok, false);
  const one = L.decodePhrase(sh[0]).secret;
  assert.ok(!one.equals(secret), '조각 하나는 비밀이 아님');
});

test('금고: 대표 키로 암호화해 덧붙이기만, 끝은 키 없이 알고, 키가 다르면 못 씀', () => {
  const dir = tmp();
  const key = L.deriveKey(L.newPhrase().secret);
  const safe = new L.LedgerSafe({ dir });
  safe.create(key);
  const r1 = safe.append(CHAIN_ID, key, chain.slice(0, 4));
  assert.equal(r1.ok, true);
  assert.equal(r1.added, 4);
  const r2 = safe.append(CHAIN_ID, key, chain); // 겹치는 것은 빼고 새것만
  assert.equal(r2.added, chain.length - 4);
  assert.equal(safe.tail(CHAIN_ID).lastSeq, chain[chain.length - 1].seq);
  assert.equal(safe.tail(CHAIN_ID).head, chain[chain.length - 1].hash);
  assert.equal(safe.segments(CHAIN_ID).length, 2);
  const raw = fs.readFileSync(safe.segments(CHAIN_ID)[0]);
  assert.ok(!raw.includes(Buffer.from('가나상사')), '파일에는 내용이 암호문으로만');
  const other = L.deriveKey(L.newPhrase().secret);
  assert.equal(safe.append(CHAIN_ID, other, chain).ok, false);
  assert.throws(() => safe.readAll(CHAIN_ID, other));
  const all = safe.readAll(CHAIN_ID, key);
  assert.equal(all.ok, true);
  assert.equal(all.entries.length, chain.length);
  assert.equal(fs.readFileSync(path.join(dir, 'heads.log'), 'utf8').trim().split('\n').length, 2, '사슬 끝 지문 기록');
  assert.ok(!JSON.stringify(safe.meta()).includes(key.toString('hex')), '키는 남기지 않음(확인값만)');
});

test('금고: DB 사슬이 금고와 이어지지 않으면(DB를 고침) 저장하지 않고 알림', () => {
  const dir = tmp();
  const key = L.deriveKey(L.newPhrase().secret);
  const safe = new L.LedgerSafe({ dir });
  safe.create(key);
  safe.append(CHAIN_ID, key, chain.slice(0, 3));
  const bad = clone(chain.slice(3));
  bad[0].prev_hash = 'f'.repeat(64);
  const r = safe.append(CHAIN_ID, key, bad);
  assert.equal(r.ok, false);
  assert.match(r.message, /누가 DB 기록을 고쳤을 수 있어요/);
  assert.equal(safe.segments(CHAIN_ID).length, 1);
});

test('금고 파일을 한 바이트라도 고치면 열 때 걸림', () => {
  const dir = tmp();
  const key = L.deriveKey(L.newPhrase().secret);
  const safe = new L.LedgerSafe({ dir });
  safe.create(key);
  safe.append(CHAIN_ID, key, chain);
  const f = safe.segments(CHAIN_ID)[0];
  const buf = fs.readFileSync(f);
  buf[buf.length - 3] ^= 1;
  fs.writeFileSync(f, buf);
  assert.throws(() => safe.readAll(CHAIN_ID, key));
});

test('시점 되살리기: DB 없이 금고만으로 어느 시점 장부든 다시 만듦', () => {
  const tx = chain.find((e) => e.tbl === 'transactions' && e.op === 'update');
  const del = chain.find((e) => e.tbl === 'transactions' && e.op === 'delete');
  const before = L.stateAt(chain, 'transactions', Number(del.at_us) - 1);
  assert.equal(before.get(tx.row_id).total, 220000, '지우기 직전엔 고친 모습');
  const afterDel = L.stateAt(chain, 'transactions', Number(del.at_us));
  assert.equal(afterDel.has(tx.row_id), false, '지운 뒤엔 없음');
  const now = L.stateAt(chain, 'transactions');
  assert.equal(now.get(tx.row_id).total, 220000, '되살린 뒤 다시 있음');
  const first = L.stateAt(chain, 'transactions', Number(tx.at_us) - 1);
  assert.equal(first.get(tx.row_id).redacted, true, '내용 파기한 처음 모습은 되살리지 않음');
});

test('회사 DB에서 가져오기: 회사 Supabase 주소로만, 대표 로그인 토큰으로, 끝까지 이어서', async () => {
  const dir = tmp();
  const key = L.deriveKey(L.newPhrase().secret);
  const safe = new L.LedgerSafe({ dir });
  safe.create(key);
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    const after = JSON.parse(opts.body).p_after;
    return { ok: true, status: 200, json: async () => chain.filter((e) => e.seq > after).slice(0, 3) };
  };
  const pull = (c, after) => L.pullSince({ fetchImpl, supabaseUrl: 'https://abcd.supabase.co', publishableKey: 'sb_publishable_x', token: 'tok', chain: c, after });
  const r = await L.backupChain({ safe, key, chain: CHAIN_ID, pull });
  assert.equal(r.ok, true);
  assert.equal(r.added, chain.length);
  assert.ok(calls.every((c) => c.url === 'https://abcd.supabase.co/rest/v1/rpc/vault_since'));
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok');
  const again = await L.backupChain({ safe, key, chain: CHAIN_ID, pull });
  assert.equal(again.added, 0, '두 번째는 새것만(없음)');
});
