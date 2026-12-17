'use strict';
// 1.0.1 (2026-12-18 사용자 요청: ERP 쉬운 입력과 같은 취지로 브라우저도): 통장 내역 점검(같은 줄 두 번, 잔액 흐름, 외화),
// ERP '돈 기록' 화면 알아보기, 맡기기에서 모르는 돈은 '모르겠어요'로.
const test = require('node:test');
const assert = require('node:assert');
const D = require('../src/main/docs');
const EG = require('../src/main/erp-guide');
const A = require('../src/main/agent');

const csv = (rows) => Buffer.from(rows.map((r) => r.map((c) => (/[,"]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\n'));
const H = ['거래일자', '적요', '입금액', '출금액', '거래후잔액'];

test('통장 내역: 오래된 순, 잔액 흐름이 맞으면 ✓', async () => {
  const r = await D.analyze('통장.csv', csv([H, ['2026-11-01', '월세', 0, '880,000', '1,120,000'], ['2026-11-02', '가나상사', '500,000', 0, '1,620,000'], ['2026-11-05', '한국전력', 0, '54,320', '1,565,680']]));
  const b = D.bankCheck(r.tables[0]);
  assert.equal(b.order, 'asc');
  assert.equal(b.breaks.length, 0);
  assert.equal(b.inSum, 500000);
  assert.equal(b.outSum, 934320);
  assert.deepEqual(b.last, { bal: 1565680, date: '2026-11-05' });
  assert.match(r.markdown, /통장 내역 점검/);
  assert.match(r.markdown, /모든 줄이 앞 잔액 \+ 입금 − 출금과 맞아요/);
});

test('통장 내역: 최근 순 파일도 잔액 흐름을 맞춰 보고, 끊긴 곳을 찾음', async () => {
  const r = await D.analyze('통장.csv', csv([H, ['2026-11-05', '한국전력', 0, '54,320', '1,500,000'], ['2026-11-02', '가나상사', '500,000', 0, '1,620,000'], ['2026-11-01', '월세', 0, '880,000', '1,120,000']]));
  const b = D.bankCheck(r.tables[0]);
  assert.equal(b.order, 'desc');
  assert.equal(b.breaks.length, 1, '11-05 줄: 1,620,000 − 54,320 = 1,565,680인데 1,500,000');
  assert.equal(b.breaks[0].want, 1565680);
  assert.deepEqual(b.last, { bal: 1500000, date: '2026-11-05' }, '최근 순이면 맨 위가 마지막 잔액');
  assert.match(r.markdown, /잔액 흐름이 끊긴 곳\*\* 1군데/);
  assert.match(r.markdown, /차이 -65,680/);
});

test('통장 내역: 잔액까지 같은 줄은 두 번 받은 것, 같은 날 같은 금액이라도 잔액이 다르면 정상', async () => {
  const twice = await D.analyze('통장.csv', csv([H, ['2026-11-02', '가나상사', '500,000', 0, '1,620,000'], ['2026-11-02', '가나상사', '500,000', 0, '1,620,000']]));
  assert.equal(D.bankCheck(twice.tables[0]).dups.length, 1);
  assert.match(twice.markdown, /같은 줄이 두 번\*\* 1건/);
  const legit = await D.analyze('통장.csv', csv([H, ['2026-11-02', '가나상사', '500,000', 0, '1,620,000'], ['2026-11-02', '가나상사', '500,000', 0, '2,120,000']]));
  assert.equal(D.bankCheck(legit.tables[0]).dups.length, 0);
  const noBal = await D.analyze('통장.csv', csv([['일자', '내용', '맡기신금액', '찾으신금액'], ['2026-11-02', '가나상사', '500,000', 0], ['2026-11-02', '가나상사', '500,000', 0]]));
  assert.match(noBal.markdown, /같아 보이는 줄\*\* 1건/);
});

test('통장 내역: 외화 통화 칸이 있으면 알려 줌, 통장 아닌 표는 건너뜀', async () => {
  const fx = await D.analyze('외화.csv', csv([['날짜', '내용', '통화', '입금', '출금', '잔액'], ['2026-11-25', 'ACME', 'USD', '1,000.50', 0, '1,000.50'], ['2026-11-26', '수수료', 'USD', 0, '10', '990.50']]));
  const b = D.bankCheck(fx.tables[0]);
  assert.deepEqual(b.curs, ['USD']);
  assert.equal(b.breaks.length, 0, '소수 둘째 자리까지 맞춤');
  assert.match(fx.markdown, /\*\*외화\*\*: USD/);
  const sale = await D.analyze('매출.csv', csv([['월', '거래처', '공급가액', '부가세'], ['1', '가', '100', '10']]));
  assert.equal(D.bankCheck(sale.tables[0]), null);
  assert.doesNotMatch(sale.markdown, /통장 내역 점검/);
});

test("ERP '돈 기록' 화면: 위 메뉴에 종소세·부가세가 있어도 돈 기록으로, 연결 점검은 R8·R9", () => {
  const t = '돈 기록 세금계산서 부가세 종소세 일정\n돈 기록\n1. 어떤 돈인가요?\n나중에 정할 돈 2건';
  assert.equal(EG.screenName(t).name, '쉬운 돈 기록');
  assert.match(EG.reconcileQuestion(t, '', ''), /R8 통장 잔액 = 장부 예금/);
  assert.equal(EG.screenName('부가세 · 2026년 1기').name, '부가세', '다른 화면은 그대로');
});

test('맡기기: ERP 탭에서는 모르는 돈을 짐작으로 정하지 않게', () => {
  const q = A.buildQuestion({ goal: '통장 내역 적어 줘', history: [], tabKind: 'erp', stepNo: 1 });
  assert.match(q, /'모르겠어요'를 골라 나중에 정하게/);
  assert.ok(q.length <= 3950);
  assert.doesNotMatch(A.buildQuestion({ goal: 'x', history: [], tabKind: 'web', stepNo: 1 }), /모르겠어요/);
});
