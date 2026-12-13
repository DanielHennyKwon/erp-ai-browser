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
  assert.equal(A.needsApproval('erp', { type: 'click' }, true, { tag: 'button', type: '' }), true, 'ERP 단추는 저장될 수 있어 늘 물음');
  assert.equal(A.needsApproval('erp', { type: 'click' }, true, { tag: 'a', href: 'https://erp.example/#/tax' }), false, 'ERP 메뉴 링크는 자동');
  assert.equal(A.needsApproval('erp', { type: 'click' }, true, { tag: 'input', type: 'checkbox' }), false, '체크 칸은 되돌릴 수 있어 자동');
  assert.equal(A.needsApproval('erp', { type: 'type', text: 'x' }, true), false, 'ERP 칸 입력은 값을 되돌릴 수 있어 자동');
  assert.equal(A.needsApproval('erp', { type: 'type', text: 'x', enter: true }, true), true, 'ERP에서 입력 후 Enter는 물음');
  assert.equal(A.needsApproval('erp', { type: 'enter' }, true), true);
  assert.equal(A.needsApproval('input', { type: 'type' }, true), false, '일반 탭 입력은 자동(되돌리기 기록)');
  assert.equal(A.needsApproval('input', { type: 'type' }, false), true, '자동을 끄면 물음');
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

// ---------- 0.6.0: 설계서 4장 안전장치 ----------
const link = (label, href) => ({ tag: 'a', type: '', autocomplete: '', name: '', label, href, disabled: false, inForm: false, formSubmit: '' });

test('덮어쓰기 단추(위하고 이름)는 어느 탭이든 빨간 확인 + 문구', () => {
  for (const l of ['조정반영(F7)', '새로불러오기', '불러오기', '재계산', '완료', '전표추가', '전표삭제', '일괄 반영', '초기화', '마감취소', '이월', '전자신고', '파일 올리기', '데이터백업', '기수변경']) {
    const w = A.assess({ type: 'click', id: 1 }, btn(l), 'web');
    assert.equal(w.risk, 'risky', l);
    if (!/삭제|올리기|마감/.test(l)) assert.equal(w.note, 'overwrite', l);
    assert.equal(A.classify({ type: 'click', id: 1 }, btn(l), 'erp'), 'risky', l);
  }
  assert.match(A.NOTE_TEXT.overwrite, /이미 넣은 값이 바뀔 수 있습니다/);
  // 조회·검사는 덮어쓰기가 아님
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('검사시작(F3)'), 'web'), 'safe');
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('조회'), 'erp'), 'erp');
  // 메뉴 링크 이름(연말정산·전자신고 메뉴)은 덮어쓰기로 보지 않음
  assert.equal(A.classify({ type: 'click', id: 1 }, link('연말정산', 'https://erp.example/#/ye'), 'web'), 'safe');
  assert.equal(A.classify({ type: 'click', id: 1 }, link('연말정산', 'https://erp.example/#/ye'), 'erp'), 'erp');
});

test('확인 창의 [확인]은 앞 단계가 위험했으면 위험을 이어받음', () => {
  assert.deepEqual(A.assess({ type: 'click', id: 2 }, btn('확인'), 'web', { prevRisky: true }), { risk: 'risky', note: 'confirm' });
  assert.equal(A.classify({ type: 'click', id: 2 }, btn('확인'), 'web', { prevRisky: false }), 'safe');
  assert.equal(A.classify({ type: 'click', id: 2 }, btn('예'), 'erp', { prevRisky: true }), 'risky');
  assert.equal(A.classify({ type: 'click', id: 2 }, btn('확인하러 가기'), 'web', { prevRisky: true }), 'safe');
});

test('마감 화면에서는 입력·저장이 빨간 확인', () => {
  assert.ok(A.isClosedScreen('원천징수이행상황신고서 2026년 11월 [마감]'));
  assert.ok(A.isClosedScreen('서식 상태: 마감됨'));
  assert.ok(!A.isClosedScreen('마감해야 장부에 들어갑니다'), 'ERP 안내 문구는 마감 화면이 아님');
  const ctx = { closed: true };
  assert.deepEqual(A.assess({ type: 'type', id: 1, text: '1' }, input(), 'web', ctx), { risk: 'risky', note: 'closed' });
  assert.deepEqual(A.assess({ type: 'select', id: 1, option: 'x' }, input({ tag: 'select' }), 'erp', ctx), { risk: 'risky', note: 'closed' });
  assert.deepEqual(A.assess({ type: 'click', id: 1 }, btn('저장'), 'web', ctx), { risk: 'risky', note: 'closed' });
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('다음 달'), 'web', ctx), 'safe', '이동·조회는 그대로');
});

test('홈택스·위택스: 제출·납부·서명·로그인·동의는 AI가 누르지 않음', () => {
  const ctx = { site: 'hometax' };
  for (const l of ['신고서 제출하기', '납부하기', '전자서명', '공동·금융인증서 로그인', '간편인증 로그인', '카드 결제']) {
    assert.deepEqual(A.assess({ type: 'click', id: 1 }, btn(l), 'web', ctx), { risk: 'blocked', note: 'tax' }, l);
  }
  assert.deepEqual(A.assess({ type: 'click', id: 1 }, input({ type: 'checkbox', label: '위 내용을 확인하였으며 동의합니다' }), 'web', ctx), { risk: 'blocked', note: 'tax' });
  assert.deepEqual(A.assess({ type: 'enter', id: 1 }, input({ formSubmit: '제출' }), 'web', ctx), { risk: 'blocked', note: 'tax' });
  // 메뉴 이동·조회는 되고, 저장은 빨간 확인
  assert.equal(A.classify({ type: 'click', id: 1 }, link('양도소득세 신고', 'https://hometax.go.kr/x'), 'web', ctx), 'safe');
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('이대로 신고하기'), 'web', ctx), 'risky');
  // 다른 사이트에서는 막지 않음(빨간 확인)
  assert.equal(A.classify({ type: 'click', id: 1 }, btn('납부하기'), 'web', {}), 'risky');
});

test('캔버스 표는 숫자 없음 표시, 읽은 줄은 붙임', () => {
  const base = { url: 'https://x.kr/', title: 'X', scroll: '0/0', count: 0, total: 0, elements: [], text: '급여자료입력' };
  assert.match(A.snapshotToText({ ...base, canvases: 2 }), /표 글 없음\(캔버스 2개\)/);
  assert.match(A.snapshotToText({ ...base, canvases: 1, grid: '사원\t지급액\n홍길동\t3,000,000' }), /캔버스 표에서 읽은 줄[\s\S]*홍길동/);
  const merged = A.mergeSnapshots([{ ...base, canvases: 1 }, { ...base, frame: 'frame', canvases: 2, grid: 'a\tb' }]);
  assert.equal(merged.canvases, 3);
  assert.equal(merged.grid, 'a\tb');
});

test('질문에 홈택스 안내·마감 규칙이 들어가고 한도 안', () => {
  const q = A.buildQuestion({ goal: '원천세 신고 화면 찾아 줘', history: [], tabKind: 'web', stepNo: 1, site: 'hometax', guide: '[원천세] 경로: 세금신고 → 원천세 신고', closed: true });
  assert.match(q, /일반 웹\(홈택스\)/);
  assert.match(q, /마감 표시 있음/);
  assert.match(q, /세금신고 → 원천세 신고/);
  assert.match(q, /사용자가 직접/);
  const big = A.buildQuestion({ goal: '가'.repeat(5000), history: Array(30).fill('나'.repeat(300)), tabKind: 'web', stepNo: 3, note: '다'.repeat(900), site: 'wetax', guide: '라'.repeat(3000) });
  assert.ok(big.length <= 4000);
});

test('되돌리기 종류', () => {
  assert.equal(A.undoKind({ type: 'type', text: 'a' }), 'value');
  assert.equal(A.undoKind({ type: 'select', option: 'b' }), 'value');
  assert.equal(A.undoKind({ type: 'type', text: 'a', enter: true }), 'nav');
  assert.equal(A.undoKind({ type: 'click' }, { tag: 'input', type: 'radio' }), 'check');
  assert.equal(A.undoKind({ type: 'click' }, { tag: 'button' }), 'nav');
  assert.equal(A.undoKind({ type: 'navigate', url: 'https://a/' }), 'nav');
  assert.equal(A.undoKind({ type: 'scroll' }), null);
  assert.equal(A.UNDO_MAX, 10);
  assert.match(A.restoreScript({ path: '#q', value: '옛 값', kind: 'value' }), /옛 값/);
});
