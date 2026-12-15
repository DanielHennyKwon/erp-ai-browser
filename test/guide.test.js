'use strict';
const test = require('node:test');
const assert = require('node:assert');
const TG = require('../src/main/tax-guide');
const EG = require('../src/main/erp-guide');

test('홈택스·위택스 주소 알아보기', () => {
  assert.equal(TG.taxSiteOf('https://hometax.go.kr/websquare/websquare.html'), 'hometax');
  assert.equal(TG.taxSiteOf('https://www.hometax.go.kr/'), 'hometax');
  assert.equal(TG.taxSiteOf('https://www.wetax.go.kr/main.do'), 'wetax');
  assert.equal(TG.taxSiteOf('https://hometax.go.kr.evil.example/'), null, '비슷한 가짜 주소');
  assert.equal(TG.taxSiteOf('https://nothometax.go.kr/'), null);
  assert.equal(TG.taxSiteOf('not a url'), null);
});

test('세목 찾기와 안내 글', () => {
  assert.equal(TG.match('홈택스에서 원천세 신고 화면까지 찾아가 줘').id, 'wonchun');
  assert.equal(TG.match('아파트 팔았는데 양도세 예정신고').id, 'yangdo');
  assert.equal(TG.match('5월 종소세').id, 'jongso');
  assert.equal(TG.match('부가세 2기 확정').id, 'vat');
  assert.equal(TG.match('법인지방소득세 안분').id, 'jibang');
  assert.equal(TG.match('점심 메뉴'), null);
  const items = TG.list();
  assert.equal(items[0].id, 'asset', '양도·상속·증여 통합 메뉴가 맨 앞');
  assert.ok(!items.some((t) => ['yangdo', 'sangsok', 'jeungyeo'].includes(t.id)), '세 세목은 통합 메뉴로 묶임');
  for (const t of items.filter((x) => !x.integrated)) {
    const md = TG.toMarkdown(TG.get(t.id));
    assert.match(md, /메뉴 경로/, t.id);
    assert.match(md, /직접/, `${t.id}: 사용자 몫 안내`);
  }
  assert.ok(TG.compact(TG.get('yangdo'), 500).length <= 501);
  const q = TG.stepQuestion(TG.get('vat'), '다음에 뭐 눌러?');
  assert.ok(q.length <= 4000);
  assert.match(q, /부가가치세 신고/);
  assert.match(q, /사용자가 직접/);
  assert.match(TG.stepQuestion(null, ''), /공통 단계/);
});

test('ERP 화면 종류 알아보기', () => {
  assert.equal(EG.screenKind('연결 점검 R1 급여 계정 = 급여대장 일치 / 차이'), 'reconcile');
  assert.equal(EG.screenKind('법인세 계산 당기순이익 과세표준 1,000 산출세액 90 차감납부할세액'), 'calc');
  assert.equal(EG.screenKind('원천징수이행상황신고서 귀속 2026-11 신고구분 정기'), 'form');
  assert.equal(EG.screenKind('전표 입력 차변 대변 합계'), 'input');
  assert.equal(EG.screenKind('급여 입력 지급액계 3,000,000 공제액계 300,000 차인지급액'), 'input');
  assert.equal(EG.screenKind('거래와 분개 118건 확인 필요 6건'), 'list');
  assert.match(EG.explainHint('거래와 분개 118건', '2026년 · 제28기'), /목록.*건수[\s\S]*2026년 · 제28기/);
});

test('연결 점검 질문은 화면에 걸린 R번호만', () => {
  const q = EG.reconcileQuestion('급여·4대보험 12월 급여대장 지급액계', '', null);
  assert.match(q, /R1 /);
  assert.match(q, /R3 /);
  assert.match(q, /R6 /);
  assert.doesNotMatch(q, /R13 /);
  const w = EG.reconcileQuestion('원천징수 A01 인원 3', '왜 안 맞아?', '2026년');
  assert.match(w, /R2 [\s\S]*R4 [\s\S]*R5 /);
  assert.match(w, /사용자 질문: 왜 안 맞아\?/);
  assert.ok(EG.reconcileQuestion('법인세 '.repeat(5000), 'x'.repeat(5000), 'y').length <= 4000);
  assert.equal(Object.keys(EG.RULES).length, 20);
});

test('주민등록번호 뒤 7자리 가리기', () => {
  assert.equal(EG.maskRrn('홍길동 900101-1234567 사원'), '홍길동 900101-******* 사원');
  assert.equal(EG.maskRrn('9001011234567'), '9001011234567', '붙여 쓴 13자리는 다른 번호일 수 있어 그대로');
  assert.equal(EG.maskRrn('사업자 123-45-67890'), '사업자 123-45-67890');
  assert.equal(EG.maskRrn('금액 1,234,567'), '금액 1,234,567');
  assert.equal(EG.maskRrn('외국인 900101-5234567'), '외국인 900101-*******');
  assert.equal(EG.maskRrn('카드 1234-5678-9012-3456 승인'), '카드 1234-****-****-3456 승인');
  assert.equal(EG.maskRrn('카드 1234567890123456'), '카드 1234********3456');
  assert.equal(EG.maskRrn('계좌 110-123-456789'), '계좌 110-123-456789', '계좌는 서버에서 가명 코드로');
});
