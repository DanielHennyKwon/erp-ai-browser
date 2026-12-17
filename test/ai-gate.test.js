'use strict';
// AI 문(1.0): 모든 모듈이 AI로 보내기 전에 같은 확인(모듈·사전 고지·국외 처리 동의·AI 계정)을 거친다.
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/modules');
const { AiGate, NOTICE_VERSION, NOTICE_LINES } = require('../src/main/ai-gate');

const mem = () => {
  let d = null;
  return { load: () => d, save: (v) => { d = JSON.parse(JSON.stringify(v)); }, peek: () => d };
};
const ctx = (over = {}) => ({ mods: M.defaults(), request: { mode: 'chat' }, profileId: 'u-1', companyId: 'c-1', erpOn: true, ...over });

test('사전 고지: 사람마다 한 번, 확인하면 이 PC에 저장(원래 ID는 남기지 않음)', () => {
  const s = mem();
  const g = new AiGate(s);
  const r = g.before(ctx());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'ai_notice');
  assert.ok(r.notice.lines.some((l) => /생성형 인공지능/.test(l)), '제31조 제1항: 생성형 AI임을 알림');
  assert.ok(r.notice.lines.some((l) => /국외/.test(l) && /동의/.test(l)), '국외 처리 동의 안내');
  g.ack('u-1');
  assert.equal(g.before(ctx()).ok, true);
  assert.ok(!JSON.stringify(s.peek()).includes('u-1'));
  const g2 = new AiGate(s); // 다시 켜도 기억
  assert.equal(g2.before(ctx()).ok, true);
  assert.equal(g2.before(ctx({ profileId: 'u-2' })).code, 'ai_notice', '다른 사람은 다시');
});

test('사전 고지 문구가 바뀌면 다시 보여 줌', () => {
  const s = mem();
  s.save({ v: 1, acks: { x: 'old' } });
  const g = new AiGate(s);
  g.acks[require('../src/main/ai-gate').hashId('u-1')] = '2020-01-01';
  assert.equal(g.noticeNeeded('u-1'), true);
  g.ack('u-1');
  assert.equal(g.acks[require('../src/main/ai-gate').hashId('u-1')], NOTICE_VERSION);
});

test('로그인·본인 확인 전이면 이번 실행 동안만 기억', () => {
  const s = mem();
  const g = new AiGate(s);
  assert.equal(g.before(ctx({ profileId: null })).code, 'ai_notice');
  assert.equal(g.ack(null).saved, false);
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

test('ERP·회계 모듈이 꺼져 있으면 AI로 보내지 않음(보낼 계정이 없음)', () => {
  const g = new AiGate(mem());
  g.ack('local-1');
  const r = g.before(ctx({ mods: M.normalize({ erp: false }), request: { module: 'docs' }, profileId: 'local-1', erpOn: false }));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'no_account');
  assert.match(r.message, /이 PC 안에서 하는 일은 그대로/);
});

test('국외 처리 동의가 없어 서버가 막으면(409 consent) 그 회사는 이 PC에서 먼저 멈춤', () => {
  const g = new AiGate(mem());
  g.ack('u-1');
  const c = ctx();
  assert.equal(g.before(c).ok, true);
  g.after(c, { ok: false, code: 'consent', message: "AI 기능을 쓰려면 대표나 관리자가 'AI 설정 > AI 처리 장소와 동의'에서 국외 처리에 동의해야 해요" });
  for (const module of ['core', 'erp', 'docs', 'tax']) {
    const r = g.before({ ...c, request: { module } });
    assert.equal(r.code, 'consent', `${module}도 같이 멈춤`);
    assert.equal(r.gate, true);
  }
  assert.equal(g.before(ctx({ companyId: 'c-2' })).ok, true, '다른 회사는 그대로');
  g.recheck('c-1');
  assert.equal(g.before(c).ok, true, '동의 뒤 다시 확인');
  g.after(c, { ok: false, code: 'kr_only', message: '국내에서만' });
  assert.equal(g.before(c).code, 'kr_only');
  g.after(c, { ok: true, route: { overseas: false, where: '대한민국 (Amazon Bedrock ap-northeast-2)' } });
  assert.equal(g.before(c).ok, true, '성공하면 풀림');
  assert.equal(g.state(c).route.overseas, false);
});

test('다른 오류(한도·서버 오류)는 막아 두지 않음', () => {
  const g = new AiGate(mem());
  g.ack('u-1');
  g.after(ctx(), { ok: false, code: 'quota', message: '한도' });
  assert.equal(g.before(ctx()).ok, true);
});

test('고지 문구에 자료 가리기 안내가 들어 있음', () => {
  assert.ok(NOTICE_LINES.some((l) => /주민/.test(l) && /카드/.test(l)));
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
