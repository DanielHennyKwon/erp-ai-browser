'use strict';
const test = require('node:test');
const assert = require('node:assert');
const AT = require('../src/main/asset-tax');

test('통합 메뉴: 양도·상속·증여와 신고 유형', () => {
  const m = AT.menu();
  assert.deepEqual(m.map((t) => t.id), ['yangdo', 'sangsok', 'jeungyeo']);
  assert.deepEqual(m[0].types.map((x) => x.id), ['pre-re', 'pre-stock', 'pre-debt', 'final']);
  assert.deepEqual(m[2].types.map((x) => x.id), ['cash', 'house', 'stock', 'startup']);
});

test('유형마다 경로·단계·첨부·확인할 것', () => {
  for (const t of AT.menu()) {
    for (const ty of t.types) {
      const v = AT.view(t.id, ty.id);
      assert.ok(v.path.startsWith('세금신고 → '), `${t.id}/${ty.id} 경로`);
      assert.ok(v.steps.length >= 5, `${t.id}/${ty.id} 단계`);
      assert.ok(v.steps.some((s) => s.user && /제출/.test(s.text)), `${t.id}/${ty.id} 제출은 사용자 몫`);
      assert.ok(v.attachments.length && v.checks.length);
    }
  }
  // 확정신고에만 예정신고 불러오기 단계
  assert.ok(AT.view('yangdo', 'final').steps.some((s) => /예정신고 내역 불러오기/.test(s.text)));
  assert.ok(!AT.view('yangdo', 'pre-re').steps.some((s) => /예정신고 내역 불러오기/.test(s.text)));
  // 증여 유형별 단계가 다름
  assert.ok(AT.view('jeungyeo', 'house').steps.some((s) => /등기자료 불러오기/.test(s.text)));
  assert.ok(AT.view('jeungyeo', 'startup').steps.some((s) => /5억원 공제/.test(s.text)));
  // 부담부증여 짝
  assert.equal(AT.view('yangdo', 'pre-debt').pair.tax, 'jeungyeo');
  assert.equal(AT.view('jeungyeo', 'house').pair.type, 'pre-debt');
  // 모르는 유형은 첫 유형, 모르는 세목은 null
  assert.equal(AT.view('sangsok', 'x').type, 'general');
  assert.equal(AT.view('nope', 'x'), null);
});

test('신고 기한 계산', () => {
  // 부동산 예정: 2026-03-15 양도 → 3월 말일부터 2개월 → 2026-05-31(일) → 2026-06-01(월)
  let r = AT.dueDate('yangdo', 'pre-re', '2026-03-15');
  assert.equal(r.base, '2026-05-31');
  assert.equal(r.date, '2026-06-01');
  assert.equal(r.shifted, true);
  // 12월 양도 → 다음 해 2월 말일
  assert.equal(AT.dueDate('yangdo', 'pre-re', '2026-12-10').base, '2027-02-28');
  // 주식 예정: 상반기 → 8월 말일, 하반기 → 다음 해 2월 말일
  assert.equal(AT.dueDate('yangdo', 'pre-stock', '2026-04-01').base, '2026-08-31');
  assert.equal(AT.dueDate('yangdo', 'pre-stock', '2026-07-01').base, '2027-02-28');
  // 부담부증여 3개월
  assert.equal(AT.dueDate('yangdo', 'pre-debt', '2026-01-20').base, '2026-04-30');
  // 확정: 2025년 양도 → 2026-05-31(일) → 6.1. (설계서 기재와 같음)
  r = AT.dueDate('yangdo', 'final', '2025-09-01');
  assert.equal(r.date, '2026-06-01');
  // 상속 6개월 / 국외 9개월
  assert.equal(AT.dueDate('sangsok', 'general', '2026-01-05').base, '2026-07-31');
  assert.equal(AT.dueDate('sangsok', 'abroad', '2026-01-05').base, '2026-10-31');
  // 증여 3개월, 2월 말일 처리(윤년 2028)
  assert.equal(AT.dueDate('jeungyeo', 'cash', '2027-11-30').base, '2028-02-29');
  // 토요일은 월요일로: 2026-10-31(토) → 2026-11-02
  assert.equal(AT.dueDate('sangsok', 'abroad', '2026-01-05').date, '2026-11-02');
  // 공휴일: 2027-02-28(일) → 3-01(삼일절) → 3-02
  assert.equal(AT.dueDate('jeungyeo', 'house', '2026-11-30').date, '2027-03-02');
  // 잘못된 날짜
  assert.equal(AT.dueDate('jeungyeo', 'cash', '2026-02-30').ok, false);
  assert.equal(AT.dueDate('jeungyeo', 'cash', '').ok, false);
});

test('남은 날과 맡기기 목표', () => {
  assert.equal(AT.daysLeft('2026-12-20', '2026-12-13'), 7);
  assert.equal(AT.daysLeft('2026-12-10', '2026-12-13'), -3);
  const g = AT.agentGoal('jeungyeo', 'cash');
  assert.match(g, /맞춤신고 찾기/);
  assert.match(g, /제출·납부·전자서명은 하지 말고/);
});
