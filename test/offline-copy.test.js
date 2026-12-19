'use strict';
// 끊겨도 PC에서 쓰기(2.0): ERP 화면 사본을 이 PC에 잠가 두기, 장부 금고에서 장부 다시 만들기, ERP 탭에만 붙는 통로
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const OC = require('../src/main/offline-copy');
const L = require('../src/main/ledger-safe');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'offcopy-'));
// 시험용 암호화(진짜는 Windows DPAPI): 뒤집기만 해도 '평문이 파일에 그대로 남지 않음'은 확인할 수 있다
const cipher = { available: () => true, encrypt: (t) => Buffer.from(Buffer.from(t, 'utf8').reverse()), decrypt: (b) => Buffer.from(b).reverse().toString('utf8') };
const SB = 'https://abcd.supabase.co';
const UID = '00000000-0000-4000-8000-000000000001';

test('열쇠는 지금 연결한 회사 클라우드 주소와 사용자 id 모양일 때만', () => {
  assert.equal(OC.keyAllowed(`erp-off:${SB}:${UID}`, SB), true);
  assert.equal(OC.keyAllowed(`erp-off:${SB}:${UID}`, SB + '/'), true, '끝 / 차이는 같게');
  assert.equal(OC.keyAllowed(`erp-off:https://other.supabase.co:${UID}`, SB), false, '다른 회사 주소');
  assert.equal(OC.keyAllowed(`erp-off:${SB}:../../x`, SB), false);
  assert.equal(OC.keyAllowed(`erp-off:${SB}:`, SB), false);
  assert.equal(OC.keyAllowed(`erp-off:${SB}:${UID}`, ''), false, 'ERP를 연결하지 않았으면 안 됨');
});

test('사본을 잠가 두고 꺼내고 지움(파일에 평문이 없음, 파일 이름에 열쇠가 드러나지 않음)', () => {
  const dir = tmp();
  const c = new OC.OfflineCopies({ dir, cipher });
  const key = `erp-off:${SB}:${UID}`;
  const text = JSON.stringify({ v: 1, S: { tx: [{ party: '가나상사', total: 110000 }] } });
  assert.equal(c.save(key, text).ok, true);
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.doesNotMatch(files[0], /supabase|0000/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, files[0]), 'utf8'), /가나상사/);
  assert.equal(c.load(key), text);
  assert.equal(c.load(`erp-off:${SB}:00000000-0000-4000-8000-000000000002`), null, '다른 사용자 사본은 없음');
  c.clear(key);
  assert.equal(c.load(key), null);
  const weak = new OC.OfflineCopies({ dir, cipher: { available: () => false } });
  assert.equal(weak.save(key, text).ok, false, '암호화를 못 쓰면 저장하지 않음');
});

test('장부 금고(대표 PC 사본)에서 표마다 지금 모습을 다시 만듦: 지운 뒤 되살린 전표는 있고, 파기한 내용은 없음', () => {
  const chain = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'vault-chain.json'), 'utf8'));
  const CH = '11111111-2222-3333-4444-555555555555';
  const dir = tmp();
  const { secret } = L.newPhrase();
  const key = L.deriveKey(secret);
  const safe = new L.LedgerSafe({ dir });
  safe.create(key);
  assert.equal(safe.append(CH, key, chain).ok, true);
  const r = OC.rowsFromSafe(safe, key, [CH]);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.rows.taxpayers.length, 1);
  assert.equal(r.rows.companies.length >= 1, true);
  const tx = r.rows.transactions;
  assert.equal(tx.length, 1, '지운 뒤 되살린 전표 하나');
  assert.equal(String(tx[0].total), '220000');
  assert.equal(Object.keys(tx[0]).includes('__seq'), false);
  assert.match(r.at, /^\d{4}-\d{2}-\d{2}T/);
  const wrong = L.deriveKey(L.newPhrase().secret);
  assert.throws(() => OC.rowsFromSafe(safe, wrong, [CH]), '다른 키로는 못 엶');
});

test('ERP 탭에만 작은 통로를 붙이고, 메인은 ERP 탭·메인 프레임·회사 ERP 주소를 다시 확인함', () => {
  const tabs = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'tabs.js'), 'utf8');
  assert.match(tabs, /kind === 'erp' && this\.erpPreload \? \{ preload: this\.erpPreload \}/);
  assert.doesNotMatch(tabs, /erpPreload[^\n]*nodeIntegrationInSubFrames/, '하위 프레임에는 안 붙임');
  const pre = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload', 'erp-preload.js'), 'utf8');
  assert.match(pre, /exposeInMainWorld\('erpaiOffline'/);
  assert.deepEqual([...pre.matchAll(/ipcRenderer\.invoke\('([a-z:]+)'/g)].map((m) => m[1]), ['erpoff:save', 'erpoff:load', 'erpoff:clear', 'erpoff:restore', 'erp:remember']);
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const fn = main.slice(main.indexOf('function senderIsErp'), main.indexOf('function registerOfflineIpc'));
  assert.match(fn, /event\.sender !== t\.view\.webContents/);
  assert.match(fn, /fr !== event\.sender\.mainFrame/);
  assert.match(fn, /new URL\(config\.erpUrl\)\.origin/);
  const reg = main.slice(main.indexOf('function registerOfflineIpc'));
  assert.match(reg, /guard && guard\.locked/, '자리비움 잠금 중엔 막음');
  assert.equal((reg.match(/OC\.keyAllowed\(key, config\.erpSupabaseUrl\)/g) || []).length, 3);
  assert.match(reg, /showMessageBox/, '장부 금고에서 열기 전에 사람에게 물음');
  assert.match(main, /registerOfflineIpc\(\);/);
  assert.match(reg, /ipcMain\.handle\('erp:remember', guardErp\(/, '이 PC 기억도 ERP 탭에서만 받음');
});
