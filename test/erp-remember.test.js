'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../src/main/erp-remember');

const day = 864e5, now = Date.parse('2026-12-20T00:00:00Z');
const iso = (d) => new Date(now + d * day).toISOString();

test('기억 기간: 지난 날·31일 넘는 날·이상한 값은 받지 않음', () => {
  assert.strictEqual(R.parseUntil(iso(30), now), iso(30));
  assert.strictEqual(R.parseUntil(iso(-1), now), null);
  assert.strictEqual(R.parseUntil(iso(40), now), null);
  assert.strictEqual(R.parseUntil('x', now), null);
  assert.strictEqual(R.parseUntil(12345, now), null);
});

test('켤 때 로그인 남기기: 같은 ERP·기간 안·여러 사람 PC 아님일 때만', () => {
  const rec = { until: iso(10), origin: 'https://erp.example.com' };
  assert.strictEqual(R.keepOnStart(rec, { now, erpOrigin: 'https://erp.example.com' }), true);
  assert.strictEqual(R.keepOnStart(rec, { now, erpOrigin: 'https://other.example.com' }), false);
  assert.strictEqual(R.keepOnStart(rec, { now, sharedPc: true, erpOrigin: 'https://erp.example.com' }), false);
  assert.strictEqual(R.keepOnStart({ ...rec, until: iso(-1) }, { now, erpOrigin: 'https://erp.example.com' }), false);
  assert.strictEqual(R.keepOnStart(null, { now, erpOrigin: 'https://erp.example.com' }), false);
});

test('기록 쓰기·지우기', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erprem-'));
  assert.deepStrictEqual(R.write(dir, iso(5), 'https://erp.example.com', now), { until: iso(5), origin: 'https://erp.example.com' });
  assert.strictEqual(R.read(dir).origin, 'https://erp.example.com');
  assert.strictEqual(R.write(dir, null, 'x', now), null);
  assert.strictEqual(R.read(dir), null);
  assert.strictEqual(R.write(dir, iso(90), 'https://erp.example.com', now), null); // 너무 긴 기간은 지움
  assert.strictEqual(R.read(dir), null);
});
