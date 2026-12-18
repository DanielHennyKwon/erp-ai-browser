'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runFix, makeConfirmation, buildInvocation, appendLog } = require('../../src/main/pcsec/lib/fix/runner');
const { FIXES, validateParams } = require('../../src/main/pcsec/lib/fix/catalog');
const { CHECKS } = require('../../src/main/pcsec/lib/checks');
const risky = require('./fixtures/risky-pc.json');
const riskyFiles = require('./fixtures/risky-files.json');
const { evaluate } = require('../../src/main/pcsec/lib/engine');

test('사용자 확인 없이는 실행하지 않는다', async () => {
  await assert.rejects(runFix({ fixId: 'NET-03', dryRun: true }), /사용자 확인/);
  await assert.rejects(runFix({ fixId: 'NET-03', confirmation: { fixId: 'NET-03', paramsKey: '{}' }, dryRun: true }), /사용자 확인/);
  const c = makeConfirmation('SYS-06', {}, 'dialog');
  await assert.rejects(runFix({ fixId: 'NET-03', confirmation: c, dryRun: true }), /사용자 확인/, '다른 항목의 확인으로는 안 됨');
  const s = makeConfirmation('SHR-01', { share: '세무자료' }, 'dialog');
  await assert.rejects(runFix({ fixId: 'SHR-01', params: { share: '급여자료' }, confirmation: s, dryRun: true }), /사용자 확인/, '다른 대상으로는 안 됨');
});

test('확인은 화면 확인 창이나 명령 줄 질문으로만 만든다', () => {
  assert.throws(() => makeConfirmation('NET-03', {}, 'auto'));
});

test('확인이 있으면 실행 명령을 만들고, 실행 전에 실제로 띄우지 않는다(dryRun)', async () => {
  let spawned = false;
  const res = await runFix({ fixId: 'NET-03', confirmation: makeConfirmation('NET-03', {}, 'dialog'), dryRun: true, spawnImpl: () => { spawned = true; } });
  assert.ok(res.dryRun && !spawned);
  assert.strictEqual(res.invocation.file, 'powershell.exe');
  assert.ok(res.invocation.args.includes('-EncodedCommand'));
});

test('관리자 실행 명령: RunAs, 고정 스크립트, 값은 base64 로만', () => {
  const inv = buildInvocation('SHR-01', { share: "세무'자료" }, 'C:\\Temp\\r.json', 'C:\\Program Files\\PCSC\\fixes\\fix.ps1');
  assert.match(inv.outer, /-Verb RunAs -Wait/);
  assert.ok(inv.outer.includes("'\"C:\\Program Files\\PCSC\\fixes\\fix.ps1\"'"));
  assert.ok(!inv.outer.includes('세무'), '공유 이름이 명령에 그대로 들어가면 안 됨');
  const b64 = inv.outer.match(/'-ParamsB64','([^']+)'/)[1];
  assert.deepStrictEqual(JSON.parse(Buffer.from(b64, 'base64').toString('utf8')), { share: "세무'자료" });
  const decoded = Buffer.from(inv.args[inv.args.length - 1], 'base64').toString('utf16le');
  assert.strictEqual(decoded, inv.outer);
});

test('명령 주입이 될 만한 공유 이름·계정·번호는 거절한다', () => {
  for (const bad of ['a";Remove-Item C:\\ -Recurse;"', 'ADMIN$', 'a|b', '', 'x'.repeat(81), 'a\nb']) {
    assert.throws(() => validateParams('SHR-01', { share: bad }), undefined, bad);
  }
  assert.throws(() => validateParams('ACC-02', { account: 'kim' }));
  assert.throws(() => validateParams('../../evil', {}));
  assert.throws(() => validateParams('toString', {}));
  assert.deepStrictEqual(validateParams('SHR-01', { share: '세무자료', extra: 'x' }), { share: '세무자료' });
});

test('점검이 제안하는 고치기는 모두 목록에 있고, 목록의 바꾸는 고치기는 모두 fix.ps1 에 있다', () => {
  const rep = evaluate({ win: structuredClone(risky), files: riskyFiles, now: new Date('2026-12-19') });
  for (const r of rep.results) for (const f of r.fixes) assert.ok(FIXES[f.fixId], f.fixId);
  const ps = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'pcsec', 'fixes', 'fix.ps1'), 'utf8');
  for (const [id, fix] of Object.entries(FIXES)) {
    if (fix.kind === 'change') assert.ok(ps.includes(`'${id}' {`), `fix.ps1 에 ${id} 없음`);
    else assert.match(fix.uri, /^(ms-settings:|windowsdefender:\/\/)/);
  }
  assert.strictEqual(Object.values(FIXES).filter(f => f.kind === 'change').length, 13);
  assert.ok(CHECKS.length);
});

test('고치기 기록은 PC 안 파일에 한 줄씩 쌓인다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-'));
  appendLog({ fixId: 'NET-03', ok: true }, dir);
  appendLog({ fixId: 'SYS-06', ok: false }, dir);
  const lines = fs.readFileSync(path.join(dir, 'fix-log.jsonl'), 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 2);
});

test('Windows 가 아니면 실제 실행은 하지 않는다', { skip: process.platform === 'win32' }, async () => {
  await assert.rejects(runFix({ fixId: 'NET-03', confirmation: makeConfirmation('NET-03', {}, 'cli') }), /Windows/);
});
