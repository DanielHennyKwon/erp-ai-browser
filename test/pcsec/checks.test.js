'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { evaluate, isOffered } = require('../../src/main/pcsec/lib/engine');
const { CHECKS } = require('../../src/main/pcsec/lib/checks');
const risky = require('./fixtures/risky-pc.json');
const clean = require('./fixtures/clean-pc.json');
const riskyFiles = require('./fixtures/risky-files.json');

const NOW = new Date('2026-12-19T00:00:00Z');
const emptyFiles = { secretFiles: [], tokenHits: [], npkiCopies: [], sshKeys: [], plainCreds: [], aiAgentSettings: [], aiConfigDirs: [], extensions: [], stats: { files: 10, truncated: false } };
const byId = rep => Object.fromEntries(rep.results.map(r => [r.id, r]));

test('점검 번호는 30개이고 겹치지 않는다', () => {
  assert.strictEqual(CHECKS.length, 30);
  assert.strictEqual(new Set(CHECKS.map(c => c.id)).size, 30);
});

test('깨끗한 PC는 위험·주의가 없다', () => {
  const rep = evaluate({ win: structuredClone(clean), files: emptyFiles, now: NOW });
  const bad = rep.results.filter(r => r.status === 'fail' || r.status === 'warn').map(r => `${r.id}:${r.summary}`);
  assert.deepStrictEqual(bad, []);
});

test('위험한 PC에서 기대한 판정이 나온다', () => {
  const r = byId(evaluate({ win: structuredClone(risky), files: riskyFiles, now: NOW }));
  const want = { 'SYS-01': 'fail', 'SYS-02': 'fail', 'SYS-03': 'fail', 'SYS-04': 'fail', 'SYS-05': 'warn', 'SYS-06': 'fail', 'SYS-07': 'unknown', 'SYS-08': 'fail', 'SYS-09': 'warn',
    'ACC-01': 'warn', 'ACC-02': 'fail', 'ACC-03': 'fail', 'ACC-04': 'fail', 'ACC-05': 'warn', 'NET-01': 'fail', 'NET-02': 'warn', 'NET-03': 'fail',
    'SHR-01': 'fail', 'SHR-02': 'warn', 'SEC-01': 'fail', 'SEC-02': 'fail', 'SEC-03': 'warn', 'SEC-04': 'fail', 'SEC-05': 'fail', 'BRW-01': 'warn',
    'BAK-01': 'warn', 'BAK-02': 'info', 'APP-01': 'fail', 'APP-02': 'fail', 'AI-01': 'info' };
  for (const [id, s] of Object.entries(want)) assert.strictEqual(r[id].status, s, `${id}: ${r[id].summary}`);
  assert.match(r['SYS-07'].summary, /관리자 권한/);
});

test('취약 판 비교: 경계값', () => {
  const win = structuredClone(clean);
  win.installed = [{ name: 'MagicLine4NX', version: '1.0.0.30' }, { name: 'WinRAR 7.12', version: '7.12.0' }, { name: 'TouchEn nxKey', version: '1.0.0.90' }];
  const r = byId(evaluate({ win, files: emptyFiles, now: NOW }));
  assert.strictEqual(r['APP-02'].status, 'fail');
  assert.strictEqual(r['APP-02'].details.length, 1);
  assert.strictEqual(r['APP-01'].status, 'fail');
});

test('Windows 11 24H2 Home/Pro는 2026-10-13 지난 지금 위험, Enterprise는 통과', () => {
  const win = structuredClone(clean);
  win.os = { ...win.os, build: '26100', displayVersion: '24H2', editionId: 'Professional' };
  assert.strictEqual(byId(evaluate({ win, files: emptyFiles, now: NOW }))['SYS-01'].status, 'fail');
  win.os.editionId = 'Enterprise';
  assert.strictEqual(byId(evaluate({ win, files: emptyFiles, now: NOW }))['SYS-01'].status, 'pass');
});

test('다른 백신이 켜져 있으면 Defender가 꺼져 있어도 통과', () => {
  const win = structuredClone(risky);
  win.avProducts.push({ name: 'V3 Lite', productState: 266240 });
  assert.strictEqual(byId(evaluate({ win, files: emptyFiles, now: NOW }))['SYS-03'].status, 'pass');
});

test('규칙 하나가 오류를 내도 전체 점검은 계속된다', () => {
  const win = structuredClone(clean);
  win.firewall = 'broken';
  const rep = evaluate({ win, files: emptyFiles, now: NOW });
  assert.strictEqual(byId(rep)['SYS-06'].status, 'unknown');
  assert.strictEqual(rep.results.length, 30);
});

test('점검 결과에 없는 고치기는 제안된 것으로 보지 않는다', () => {
  const rep = evaluate({ win: structuredClone(risky), files: riskyFiles, now: NOW });
  assert.ok(isOffered(rep, 'SHR-01', { share: '세무자료' }));
  assert.ok(!isOffered(rep, 'SHR-01', { share: 'ADMIN$' }));
  assert.ok(!isOffered(rep, 'SHR-01', { share: '다른공유' }));
  const ok = evaluate({ win: structuredClone(clean), files: emptyFiles, now: NOW });
  assert.ok(!isOffered(ok, 'NET-03', {}));
});

test('Windows Server 는 PC 지원 기간으로 판정하지 않는다(실제 Windows 시험 기계에서 찾은 오탐)', () => {
  const win = structuredClone(clean);
  win.os = { ...win.os, caption: 'Microsoft Windows Server 2025 Datacenter', build: '26100', editionId: 'ServerDatacenter', productType: 3 };
  assert.strictEqual(byId(evaluate({ win, files: emptyFiles, now: NOW }))['SYS-01'].status, 'info');
});
