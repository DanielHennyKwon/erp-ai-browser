'use strict';
// 장부 금고 사본을 직원 PC에도(2026-12-18 사용자 요청): 직원은 잠긴 파일만 받고 열 수 없음, 파기는 모든 사본에서 빠짐, 끄면 지워짐
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const L = require('../src/main/ledger-safe');
const VC = require('../src/main/vault-copies');

const CHAIN = '11111111-2222-3333-4444-555555555555';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vcopy-'));
const KEY = L.deriveKey(Buffer.alloc(32, 7));
const OTHER = L.deriveKey(Buffer.alloc(32, 9));

// 029와 같은 식으로 사슬을 만든다(시험용 가짜 자료)
function mk(rows, prev = L.ZERO, start = 1) {
  const out = [];
  let p = prev;
  rows.forEach((r, i) => {
    const seq = start + i * 3; // 회사가 여럿이면 번호가 건너뜀
    const row_text = r.text;
    const e = { seq, at: '2026-12-18T00:00:00Z', at_us: 1766016000000000 + seq, tbl: r.tbl || 'employees', row_id: r.id || `r${seq}`, op: r.op || 'insert', row_text, row_hash: L.sha256(row_text), prev_hash: p, redacted: false };
    e.hash = L.entryHash(e);
    out.push(e);
    p = e.hash;
  });
  return out;
}

function memApi() {
  const files = new Map(); // path → { data, updated }
  let tick = 0;
  return {
    files,
    async list(chain) {
      return { ok: true, files: [...files.entries()].filter(([k]) => k.startsWith(`${chain}/`)).map(([k, v]) => ({ name: k.slice(chain.length + 1), size: v.data.length, updated: v.updated })) };
    },
    async get(p) {
      return files.has(p) ? { ok: true, data: Buffer.from(files.get(p).data) } : { ok: true, missing: true };
    },
    async put(p, buf) {
      files.set(p, { data: Buffer.from(buf), updated: `t${++tick}` });
      return { ok: true };
    },
    async remove(paths) {
      paths.forEach((p) => files.delete(p));
      return { ok: true };
    },
  };
}

function ownerSafeWithRedaction() {
  const safe = new L.LedgerSafe({ dir: tmp() });
  safe.create(KEY);
  const first = mk([{ text: '{"name":"홍길동","rrn":"800101-1******"}' }, { text: '{"name":"김철수"}' }]);
  assert.equal(safe.append(CHAIN, KEY, first).ok, true);
  // 나중에 대표가 첫 줄 내용을 파기(029 vault_redact가 남기는 'redact' 줄)
  const later = mk([{ op: 'redact', tbl: 'employees', id: first[0].row_id, text: JSON.stringify({ seq: first[0].seq, note: '정보주체 삭제 요구' }) }], first[1].hash, 10);
  const a = safe.append(CHAIN, KEY, later);
  assert.equal(a.ok, true);
  return { safe, first, later, a };
}

test('파기 기록을 받으면 대표 PC 사본에서도 그 내용을 빼고, 사슬은 그대로 통과', () => {
  const { safe, first, a } = ownerSafeWithRedaction();
  assert.deepEqual(a.redacts, [first[0].seq]);
  const before = safe.readAll(CHAIN, KEY);
  assert.equal(before.entries[0].row_text.includes('홍길동'), true);
  const sc = VC.scrubChain({ safe, key: KEY, chain: CHAIN, seqs: a.redacts });
  assert.equal(sc.ok, true);
  assert.equal(sc.files.length, 1);
  const after = safe.readAll(CHAIN, KEY);
  assert.equal(after.ok, true);
  assert.equal(after.head, before.head);
  assert.equal(after.entries[0].row_text, null);
  assert.equal(after.entries[1].row_text, '{"name":"김철수"}');
  for (const f of safe.segments(CHAIN)) assert.equal(fs.readFileSync(f).includes(Buffer.from('홍길동')), false);
  // 처음 한 번 전체 훑기도 같은 결과(이미 뺐으면 바꾸지 않음)
  assert.deepEqual(VC.scrubAll({ safe, key: KEY, chain: CHAIN }).files, []);
});

test('직원 PC는 잠긴 파일만 받아 보관하고, 키가 없어 열 수 없음', async () => {
  const { safe, a } = ownerSafeWithRedaction();
  const api = memApi();
  const up = await VC.pushChain({ safe, chain: CHAIN, api, on: true });
  assert.equal(up.ok, true);
  assert.equal(up.uploaded, 2);
  assert.deepEqual([...api.files.keys()].sort(), [`${CHAIN}/policy.json`, `${CHAIN}/safe.json`, ...safe.segments(CHAIN).map((f) => `${CHAIN}/${path.basename(f)}`)].sort());
  assert.equal(JSON.parse(api.files.get(`${CHAIN}/safe.json`).data).check, L.keyCheck(KEY)); // 키 확인값만, 키·문구 없음
  assert.equal(JSON.stringify([...api.files.values()].map((v) => v.data.toString('latin1'))).includes(KEY.toString('hex')), false);

  const root = tmp();
  const got = await VC.pullChain({ root, chain: CHAIN, api });
  assert.equal(got.ok, true);
  assert.equal(got.got, 2);
  const staff = new L.LedgerSafe({ dir: path.join(root) });
  // 직원 PC 파일은 대표 PC 파일과 같은 바이트
  for (const f of safe.segments(CHAIN)) assert.deepEqual(fs.readFileSync(path.join(root, CHAIN, path.basename(f))), fs.readFileSync(f));
  // 다른 키로는 열리지 않음(직원 PC에는 키가 없음)
  assert.throws(() => staff.readAll(CHAIN, OTHER));
  assert.equal(staff.readAll(CHAIN, KEY).ok, true); // 대표가 복구 문구로 열면 되살아남
  assert.equal(fs.readdirSync(path.join(root, CHAIN)).some((n) => /key/i.test(n)), false);

  // 파기를 반영하면 같은 이름 파일이 바뀌고, 직원 PC도 바꿔 받음
  VC.scrubChain({ safe, key: KEY, chain: CHAIN, seqs: a.redacts });
  const up2 = await VC.pushChain({ safe, chain: CHAIN, api, on: true });
  assert.equal(up2.uploaded, 1);
  const got2 = await VC.pullChain({ root, chain: CHAIN, api });
  assert.equal(got2.got, 1);
  for (const f of fs.readdirSync(path.join(root, CHAIN)).filter((n) => n.endsWith('.els'))) {
    assert.equal(fs.readFileSync(path.join(root, CHAIN, f)).includes(Buffer.from('홍길동')), false);
  }
  assert.equal(staff.readAll(CHAIN, KEY).entries[0].row_text, null);
  // 바뀐 것이 없으면 다시 받지 않음
  assert.equal((await VC.pullChain({ root, chain: CHAIN, api })).got, 0);
});

test('대표가 끄면 회사 저장소 사본을 지우고, 직원 PC도 다음에 지움', async () => {
  const { safe } = ownerSafeWithRedaction();
  const api = memApi();
  await VC.pushChain({ safe, chain: CHAIN, api, on: true });
  const root = tmp();
  await VC.pullChain({ root, chain: CHAIN, api });
  assert.equal(fs.existsSync(path.join(root, CHAIN)), true);
  const off = await VC.pushChain({ safe, chain: CHAIN, api, on: false });
  assert.equal(off.ok, true);
  assert.deepEqual([...api.files.keys()], [`${CHAIN}/policy.json`]);
  const r = await VC.pullChain({ root, chain: CHAIN, api });
  assert.equal(r.off, true);
  assert.equal(r.removed, true);
  assert.equal(fs.existsSync(path.join(root, CHAIN)), false);
  // 대표가 한 번도 안 올렸으면(정책 없음) 받지 않음
  const r2 = await VC.pullChain({ root, chain: CHAIN, api: memApi() });
  assert.equal(r2.off, true);
});

test('그만둔 직원(구성원 아님)의 사슬은 지우고, 한도를 넘으면 받지 않고, 빠진 파일은 머리글로 알아챔', async () => {
  const root = tmp();
  const gone = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  fs.mkdirSync(path.join(root, gone), { recursive: true });
  fs.mkdirSync(path.join(root, CHAIN), { recursive: true });
  assert.deepEqual(VC.pruneChains(root, [CHAIN]), [gone]);
  assert.equal(fs.existsSync(path.join(root, CHAIN)), true);

  const { safe } = ownerSafeWithRedaction();
  const api = memApi();
  await VC.pushChain({ safe, chain: CHAIN, api, on: true });
  const small = await VC.pullChain({ root: tmp(), chain: CHAIN, api, capBytes: 10 });
  assert.equal(small.ok, false);
  assert.match(small.message, /한도/);

  // 대표 저장소에서 앞 파일이 빠지면 이어지지 않는다고 알림
  const first = [...api.files.keys()].filter((k) => k.endsWith('.els')).sort()[0];
  api.files.delete(first);
  const r = await VC.pullChain({ root: tmp(), chain: CHAIN, api });
  assert.equal(r.ok, false);
  assert.match(r.message, /이어지지 않아요/);
});

test('회사 Supabase Storage로만, 로그인한 사람 토큰으로 묻는다', async () => {
  const calls = [];
  const fetchImpl = async (url, opt = {}) => {
    calls.push({ url, opt });
    if (url.includes('/object/list/')) return new Response(JSON.stringify([{ name: 'seg-000000000001-000000000004.els', metadata: { size: 9 }, updated_at: 'x' }]), { status: 200 });
    if (url.includes('/rpc/vault_member_chains')) return new Response(JSON.stringify([{ chain_key: CHAIN }, { chain_key: 'nope' }]), { status: 200 });
    return new Response('ok', { status: 200 });
  };
  const base = { fetchImpl, supabaseUrl: 'https://abc.supabase.co/', publishableKey: 'pk', token: 'tok' };
  const api = VC.storageApi(base);
  const l = await api.list(CHAIN);
  assert.equal(l.files[0].size, 9);
  await api.put(`${CHAIN}/seg-000000000001-000000000004.els`, Buffer.from('x'));
  const mc = await VC.memberChains(base);
  assert.deepEqual(mc.chains, [CHAIN]);
  assert.equal(calls[0].url, 'https://abc.supabase.co/storage/v1/object/list/vault');
  assert.equal(JSON.parse(calls[0].opt.body).prefix, `${CHAIN}/`);
  assert.equal(calls[1].url, `https://abc.supabase.co/storage/v1/object/vault/${CHAIN}/seg-000000000001-000000000004.els`);
  assert.equal(calls[1].opt.headers['x-upsert'], 'true');
  for (const c of calls) {
    assert.equal(new URL(c.url).host, 'abc.supabase.co');
    assert.equal(c.opt.headers.Authorization, 'Bearer tok');
  }
  await assert.rejects(() => api.list('../etc'), /사슬 id/);
});

test('본체 연결: 기본 켬, 대표만 올리고 직원만 받으며 직원 PC에는 키를 두지 않음', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const sync = main.slice(main.indexOf('function staffCopyMaybe'), main.indexOf('function safeDir() {'));
  assert.match(sync, /id\.role === 'owner'\) return;/);
  assert.doesNotMatch(sync, /safeKey|deriveKey|safeStoreKey/);
  assert.match(main, /return JSON\.parse\(fs\.readFileSync\(staffCopyFile\(\), 'utf8'\)\)\.on !== false;\r?\n  \} catch \{\r?\n    return true;/);
  assert.match(main, /if \(!safeOwner\(\)\) return \{ ok: false, message: '대표로 ERP에 로그인했을 때 바꿀 수 있어요\.' \};/);
  const backup = main.slice(main.indexOf('async function safeBackup'), main.indexOf('// 대표가 로그인해 있으면 30분마다'));
  assert.match(backup, /VC\.scrubChain\(\{ safe, key, chain: c\.chain_key, seqs: r\.redacts \}\)/);
  assert.match(backup, /VC\.pushChain\(\{ safe, chain: c\.chain_key, api, on \}\)/);
});

test('파기 대상 번호 읽기는 형식이 다른 줄을 건너뜀', () => {
  assert.deepEqual(L.redactTargets([{ op: 'redact', row_text: '{"seq":5}' }, { op: 'redact', row_text: 'x' }, { op: 'redact', row_text: null }, { op: 'insert', row_text: '{"seq":9}' }, { op: 'redact', row_text: '{"seq":-1}' }]), [5]);
});
