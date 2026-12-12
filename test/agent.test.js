'use strict';
const test = require('node:test');
const assert = require('node:assert');
const A = require('../src/main/agent');

test('AI 답에서 한 단계 꺼내기', () => {
  const r = A.parseReply('좋아요.\n```json\n{"thought":"검색칸이 보여요","action":{"type":"type","id":3,"text":"123-45-67890","enter":true},"label":"검색칸에 번호 입력"}\n```');
  assert.equal(r.error, undefined);
  assert.deepEqual(r.action, { type: 'type', id: 3, text: '123-45-67890', enter: true });
  assert.equal(r.label, '검색칸에 번호 입력');
  // 블록 없이 JSON만
  assert.equal(A.parseReply('{"action":{"type":"scroll","direction":"up"}}').action.direction, 'up');
  assert.equal(A.parseReply('{"action":{"type":"done","answer":"끝"}}').action.answer, '끝');
});

test('AI 답이 틀리면 실행하지 않음', () => {
  assert.ok(A.parseReply('모르겠어요').error);
  assert.ok(A.parseReply('```json\n{"action":{"type":"rm -rf"}}\n```').error);
  assert.ok(A.parseReply('{"action":{"type":"click"}}').error, '번호 없는 클릭');
  assert.ok(A.parseReply('{"action":{"type":"click","id":"abc"}}').error);
  assert.ok(A.parseReply('{"action":{"type":"navigate","url":"javascript:alert(1)"}}').error);
  assert.ok(A.parseReply('{"action":{"type":"navigate","url":"file:///C:/x"}}').error);
  assert.equal(A.parseReply('{"action":{"type":"navigate","url":"https://www.nts.go.kr/"}}').action.url, 'https://www.nts.go.kr/');
});

const btn = (label, extra = {}) => ({ tag: 'button', type: '', autocomplete: '', name: '', label, href: '', disabled: false, inForm: false, formSubmit: '', ...extra });
const input = (extra = {}) => ({ tag: 'input', type: 'text', autocomplete: '', name: '', label: '', href: '', disabled: false, inForm: true, formSubmit: '조회', ...extra });

test('위험 판정: 저장·삭제·제출 단추는 어느 탭이든 risky', () => {
  for (const l of ['저장', '삭제하기', '신고서 제출', '결제', 'Submit', '이체 실행', '전표 확정']) {
    assert.equal(A.classify({ type: 'click', id: 1 }, btn(l), 'web'), 'risky', l);
    assert.equal(A.classify({ type: 'click', id: 1 }, btn(l), 'erp'), 'risky', l);
  }
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('조회', { type: 'submit' }), 'web'), 'input', '일반 탭 조회 단추는 확인만');
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('다음', { type: 'submit' }), 'erp'), 'risky', 'ERP 제출 단추');
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('', { inForm: true, formSubmit: '저장' }), 'web'), 'risky');
});

test('위험 판정: ERP 탭은 평범한 클릭도 확인', () => {
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('매출 보기'), 'erp'), 'erp');
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('매출 보기'), 'web'), 'safe');
  assert.equal(A.classify({ type: 'type', id: 1, text: 'a' }, input(), 'erp'), 'erp');
  assert.equal(A.classify({ type: 'type', id: 1, text: 'a', enter: true }, input(), 'erp'), 'risky');
  assert.equal(A.classify({ type: 'type', id: 1, text: 'a' }, input(), 'web'), 'input');
  assert.equal(A.classify({ type: 'navigate', url: 'https://x.kr' }, null, 'erp'), 'erp');
  assert.equal(A.classify({ type: 'scroll' }, null, 'erp'), 'safe');
  assert.equal(A.classify({ type: 'click', id: 9 }, null, 'web'), 'risky', '요소를 못 읽으면 조심');
});

test('비밀 칸에는 입력하지 않음', () => {
  assert.equal(A.classify({ type: 'type', id: 1, text: 'x' }, input({ type: 'password' }), 'web'), 'blocked');
  assert.equal(A.classify({ type: 'type', id: 1, text: 'x' }, input({ autocomplete: 'cc-number' }), 'web'), 'blocked');
  assert.equal(A.classify({ type: 'type', id: 1, text: 'x' }, input({ label: '카드번호' }), 'web'), 'blocked');
  assert.equal(A.classify({ type: 'type', id: 1, text: 'x' }, input({ name: 'resident_no', label: '주민등록번호' }), 'web'), 'blocked');
});

test('언제 묻는가', () => {
  assert.equal(A.needsApproval('risky', { type: 'click' }, true), true);
  assert.equal(A.needsApproval('erp', { type: 'click' }, true), true);
  assert.equal(A.needsApproval('input', { type: 'type' }, true), true);
  assert.equal(A.needsApproval('safe', { type: 'click' }, false), true, '기본은 단계마다 확인');
  assert.equal(A.needsApproval('safe', { type: 'click' }, true), false, '안전한 단계는 묻지 않기');
  assert.equal(A.needsApproval('safe', { type: 'scroll' }, false), false);
  assert.equal(A.needsApproval('blocked', { type: 'type' }, false), false, '막힌 단계는 실행 자체를 안 함');
});

test('질문은 서버 한도(4000자) 안', () => {
  const q = A.buildQuestion({ goal: '가'.repeat(5000), history: Array(30).fill('나'.repeat(300)), tabKind: 'erp', stepNo: 3, note: '다'.repeat(900) });
  assert.ok(q.length <= 4000);
  assert.match(q, /JSON/);
  assert.match(A.buildQuestion({ goal: 'x', history: [], tabKind: 'web', stepNo: 1 }), /일반 웹/);
});

test('탭 읽은 결과를 글로', () => {
  const snap = { url: 'https://a.kr/', title: 'A', scroll: '0/100', count: 2, total: 5, elements: ['[1] 단추 "조회"', '[2] 링크 "도움말"'], text: '본문'.repeat(20000) };
  const t = A.snapshotToText(snap, 24000);
  assert.ok(t.length <= 24500);
  assert.match(t, /\[1\] 단추 "조회"/);
  assert.match(t, /화면에 더 있음 3개/);
});
