'use strict';
// AI 문(2.0): 모든 모듈이 AI로 보내기 전에 같은 확인(모듈·내 AI·사전 고지·회사 서버 동의)을 거친다.
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/modules');
const { AiGate, NOTICE_VERSION, NOTICE_LINES, hashId } = require('../src/main/ai-gate');

const mem = () => {
  let d = null;
  return { load: () => d, save: (v) => { d = JSON.parse(JSON.stringify(v)); }, peek: () => d };
};
// 2.0: AI는 회사가 계약한 AI 회사·키(ai). 운영사 서버 없음.
const CLAUDE = { ok: true, provider: 'anthropic' };
const ctx = (over = {}) => ({ mods: M.defaults(), request: { mode: 'chat' }, profileId: 'u-1', companyId: 'c-1', ai: CLAUDE, ...over });

test('사전 고지: 사람마다·AI 회사마다 한 번, 확인하면 이 PC에 저장(원래 ID는 남기지 않음)', () => {
  const s = mem();
  const g = new AiGate(s);
  const r = g.before(ctx());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'ai_notice');
  assert.ok(r.notice.lines.some((l) => /생성형 인공지능/.test(l)), '제31조 제1항: 생성형 AI임을 알림');
  assert.ok(r.notice.lines.some((l) => /운영사 서버는 거치지 않/.test(l)), '운영사 서버를 거치지 않음을 알림');
  assert.ok(r.notice.lines.some((l) => /국외 이전/.test(l) && /회사 몫/.test(l)), '국외 이전 고지는 회사 몫');
  g.ack('u-1', 'anthropic');
  assert.equal(g.before(ctx()).ok, true);
  assert.ok(!JSON.stringify(s.peek()).includes('u-1'));
  const g2 = new AiGate(s); // 다시 켜도 기억
  assert.equal(g2.before(ctx()).ok, true);
  assert.equal(g2.before(ctx({ profileId: 'u-2' })).code, 'ai_notice', '다른 사람은 다시');
  const other = g2.before(ctx({ ai: { ok: true, provider: 'openai' } }));
  assert.equal(other.code, 'ai_notice', 'AI 회사를 바꾸면 다시');
  assert.ok(other.notice.lines.some((l) => /OpenAI/.test(l)));
});

test('사전 고지 문구가 바뀌면 다시 보여 줌', () => {
  const s = mem();
  const g = new AiGate(s);
  g.acks[hashId('u-1', 'anthropic')] = '2020-01-01';
  assert.equal(g.noticeNeeded('u-1', 'anthropic'), true);
  g.ack('u-1', 'anthropic');
  assert.equal(g.acks[hashId('u-1', 'anthropic')], NOTICE_VERSION);
});

test('로그인·본인 확인 전이면 이번 실행 동안만 기억', () => {
  const s = mem();
  const g = new AiGate(s);
  assert.equal(g.before(ctx({ profileId: null })).code, 'ai_notice');
  assert.equal(g.ack(null, 'anthropic').saved, false);
  assert.equal(g.before(ctx({ profileId: null })).ok, true);
  assert.equal(s.peek(), null);
});

test('모든 모듈이 같은 문을 지남: 꺼진 모듈은 막고, 켜진 모듈은 같은 고지', () => {
  const g = new AiGate(mem());
  for (const module of ['core', 'erp', 'docs', 'tax']) {
    const r = g.before(ctx({ request: { module, mode: 'chat' } }));
    assert.equal(r.code, 'ai_notice', `${module}도 사전 고지`);
    assert.equal(r.module, module);
  }
  const off = g.before(ctx({ mods: M.normalize({ tax: false }), request: { module: 'tax' } }));
  assert.equal(off.code, 'module_off');
});

test('2.0: 내 AI가 없으면 보내지 않고, ERP를 꺼도 회사 키가 있으면 보냄', () => {
  const g = new AiGate(mem());
  g.ack('local-1', 'anthropic');
  const none = g.before(ctx({ request: { module: 'docs' }, profileId: 'local-1', ai: { ok: false, code: 'no_ai', message: '내 AI에서 키를 넣어 주세요.' } }));
  assert.equal(none.ok, false);
  assert.equal(none.code, 'no_ai');
  assert.match(none.message, /이 PC 안에서 하는 일은 그대로/);
  const off = g.before(ctx({ mods: M.normalize({ erp: false }), request: { module: 'docs' }, profileId: 'local-1' }));
  assert.equal(off.ok, true, 'ERP를 꺼도 회사 키로');
});

test('회사 ERP 서버 AI(옛 연결)가 국외 처리 동의로 막으면 그 회사는 이 PC에서 먼저 멈춤, 내 AI 키는 상관없음', () => {
  const g = new AiGate(mem());
  const ES = { ok: true, provider: 'erp_server' };
  g.ack('u-1', 'erp_server');
  g.ack('u-1', 'anthropic');
  const c = ctx({ ai: ES });
  assert.equal(g.before(c).ok, true);
  g.after(c, { ok: false, code: 'consent', message: "대표나 관리자가 'AI 설정'에서 국외 처리에 동의해야 해요" });
  for (const module of ['core', 'erp', 'docs', 'tax']) {
    const r = g.before({ ...c, request: { module } });
    assert.equal(r.code, 'consent', `${module}도 같이 멈춤`);
    assert.equal(r.gate, true);
  }
  assert.equal(g.before(ctx()).ok, true, '회사 키(Claude 직접)는 막지 않음');
  assert.equal(g.before(ctx({ ai: ES, companyId: 'c-2' })).ok, true, '다른 회사는 그대로');
  g.recheck('c-1');
  assert.equal(g.before(c).ok, true, '동의 뒤 다시 확인');
  g.after(c, { ok: false, code: 'kr_only', message: '국내에서만' });
  assert.equal(g.before(c).code, 'kr_only');
  g.after(c, { ok: true, route: { overseas: false, where: '대한민국' } });
  assert.equal(g.before(c).ok, true, '성공하면 풀림');
  assert.equal(g.state(c).route.overseas, false);
});

test('다른 오류(한도·서버 오류)는 막아 두지 않음', () => {
  const g = new AiGate(mem());
  g.ack('u-1', 'anthropic');
  g.after(ctx(), { ok: false, code: 'quota', message: '한도' });
  assert.equal(g.before(ctx()).ok, true);
});

test('고지 문구에 자료 가리기·가명 처리 안내가 들어 있음', () => {
  assert.ok(NOTICE_LINES.some((l) => /주민/.test(l) && /카드/.test(l) && /가명/.test(l) && /이름은 그대로/.test(l)));
});

test('AI로 가는 길은 하나: 모든 모듈의 요청이 askVia → AI 문을 지남(코드 구조 확인)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  // 서버로 보내는 askAI와 ChatGPT 묻기는 askViaRaw 안에서만
  const raw = main.slice(main.indexOf('async function askViaRaw('), main.indexOf('// ---------- 이 PC 사용자 프로필'));
  assert.equal((main.match(/\baskAI\(/g) || []).length, 1);
  assert.ok(raw.includes('askAI('));
  assert.equal((main.match(/chatgpt\.ask\(/g) || []).length, 1);
  assert.ok(raw.includes('chatgpt.ask('));
  assert.equal((main.match(/AD\.ask\(/g) || []).length, 1, '회사 키로 바로 묻는 곳도 하나');
  assert.ok(raw.includes('AD.ask('));
  assert.ok(raw.indexOf('pseudonymizeRequest(') < raw.indexOf('AD.ask('), '보내기 전에 이 PC에서 가명 처리');
  assert.ok(raw.includes('pseudo.restore('), '답은 이 PC에서 되돌림');
  assert.equal((main.match(/askViaRaw\(/g) || []).length, 2, '정의 하나 + askVia에서 부르는 곳 하나');
  const via = main.slice(main.indexOf('async function askVia('), main.indexOf('async function askViaRaw('));
  assert.ok(via.indexOf('aiGate.before') < via.indexOf('askViaRaw('), '보내기 전에 문');
  assert.ok(via.includes('aiGate.after'), '받은 뒤 동의 막힘 기록');
  // 모듈별 들어오는 곳: 물어보기·ERP 설명/비교/점검·홈택스 단계(ai:ask), 문서(docs:ai), 맡기기·루틴(agentDeps), 지시함 세트
  for (const tag of ["handle('ai:ask'", "handle('docs:ai'", 'function agentDeps(', 'async function runRoutineSet(']) {
    const at = main.indexOf(tag);
    assert.ok(at > 0, tag);
  }
  assert.ok(/module: 'docs'/.test(main) && /want === 'tax_step' \? 'tax'/.test(main), '문서·세무 요청은 모듈 이름을 달고 감');
  assert.ok(/handle\('agent:start'[\s\S]{0,600}aiGate\.before/.test(main), '맡기기는 시작 전에도 문');
});
