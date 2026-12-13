'use strict';
const test = require('node:test');
const assert = require('node:assert');
const RT = require('../src/main/tax-rates');
const AT = require('../src/main/asset-tax');

test('기본세율 누진 계산 (소득세법 제55조)', () => {
  assert.strictEqual(RT.progressive(14e6, RT.BASIC), 840000);
  assert.strictEqual(RT.progressive(50e6, RT.BASIC), 6240000);
  assert.strictEqual(RT.progressive(1e9, RT.BASIC), 384060000);
});

test('상속·증여세 누진 계산 (상증법 제26조)', () => {
  assert.strictEqual(RT.progressive(1e8, RT.INHG), 10000000);
  assert.strictEqual(RT.progressive(5e8, RT.INHG), 90000000);
  assert.strictEqual(RT.progressive(3e9, RT.INHG), 1040000000);
});

test('주식 세율 (소득세법 제104조① 11호·12호)', () => {
  assert.strictEqual(RT.stockRate({ kind: 'big', sme: false, holdYears: 0.5 }).rate, 0.3);
  assert.strictEqual(RT.stockRate({ kind: 'big', sme: true, holdYears: 0.5 }).rate, 'big');
  assert.strictEqual(RT.stockRate({ kind: 'big', sme: false, holdYears: 2 }).rate, 'big');
  assert.strictEqual(RT.stockRate({ kind: 'small', sme: true }).rate, 0.1);
  assert.strictEqual(RT.stockRate({ kind: 'small', sme: false }).rate, 0.2);
  assert.strictEqual(RT.stockRate({ kind: 'foreign', sme: false }).rate, 0.2);
  assert.strictEqual(RT.bigTax(3e8), 6e7);
  assert.strictEqual(RT.bigTax(4e8), 6e7 + 2.5e7);
});

test('세율 표가 세목 화면에 붙고, 질문에서 세목을 고른다', () => {
  const v = AT.view('yangdo', 'pre-stock');
  assert.ok(v.rates && v.rates.rows.some((r) => /대주주/.test(r.name) && /25%/.test(r.value)));
  assert.ok(v.rates.rows.every((r) => r.basis));
  assert.strictEqual(RT.taxFor('비상장 주식 양도세율이 몇 %야?'), 'yangdo');
  assert.strictEqual(RT.taxFor('증여재산공제 얼마야'), 'jeungyeo');
  assert.strictEqual(RT.taxFor('홈택스 메뉴 어디야'), null);
  assert.ok(RT.compact('sangsok').includes('상증법 제26조'));
});
