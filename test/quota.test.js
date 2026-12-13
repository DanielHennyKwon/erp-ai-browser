'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normQuota } = require('../src/main/ai');

test('회사별 ERP AI 남은 사용량 정리 (0.6.6)', () => {
  assert.strictEqual(normQuota(null), null);
  const q = normQuota({ show: true, limit: 10000, used: 2680.4, remaining: 7319.6, month: '2026-12', over: false });
  assert.deepStrictEqual(q, { show: true, limit: 10000, used: 2680, remaining: 7320, month: '2026-12', over: false });
  assert.strictEqual(normQuota({ show: false }).show, false);
  assert.strictEqual(normQuota({ show: true, remaining: -5 }).remaining, 0);
});
