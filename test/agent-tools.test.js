'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const T = require('../src/main/agent-tools');
const A = require('../src/main/agent');
const { AgentRun } = require('../src/main/agent-run');
const DOC = require('../scripts/build-agent-tools-doc');

const ROOT = path.join(__dirname, '..');
// 동작마다 맞는 값의 보기
const GOOD = {
  click: { id: 1 }, type: { id: 1, text: 'a' }, select: { id: 1, option: '1월' }, enter: { id: 1 }, scroll: {}, navigate: { url: 'https://a.example/' },
  back: {}, wait: {}, done: {}, ask: {}, read_tables: {}, tax_guide: { tax: 'vat' }, tax_due: { tax: 'jeungyeo', filing: 'cash', date: '2026-01-02' },
};

test('목록의 모든 동작: 검사 통과, AI에게 보내는 설명·사람에게 보일 설명·위험 판정이 있음', () => {
  assert.deepEqual(Object.keys(GOOD).sort(), [...T.ACTIONS].sort(), '동작을 더하면 여기에도 보기를 더할 것');
  const q = A.buildQuestion({ goal: 'x', history: [], tabKind: 'web', stepNo: 1 });
  for (const t of T.TOOLS) assert.ok(!('type' in t.params), `${t.name}: 값 이름 type은 동작 이름과 겹침`);
  const known = new Set(['safe', 'input', 'erp', 'risky', 'blocked']);
  for (const name of T.ACTIONS) {
    const r = T.validate({ type: name, ...GOOD[name] });
    assert.equal(r.code, undefined, name);
    assert.ok(q.includes(`- ${name}: `), `${name}: 질문에 설명이 있어야 함`);
    assert.notEqual(A.describe(r.action, null), name, `${name}: describe에 설명을 더할 것`);
    assert.ok(known.has(A.classify(r.action, null, 'erp')), name);
  }
});

test('모든 오류에 고치는 법이 있고, 모르는 코드는 failed로', () => {
  const doc = DOC.render();
  for (const [code, e] of Object.entries(T.ERRORS)) {
    const f = T.fail(code);
    assert.ok(f.message && f.fix && ['fixed', 'no'].includes(f.retry), code);
    assert.equal(f.docs, `docs/agent-tools.md#${code}`);
    assert.ok(doc.includes(`<a id="${code}"></a>`), `${code}: 문서에 자리가 있어야 함`);
    assert.equal(f.ok, false);
    assert.match(T.toAiLine(f), new RegExp(`^\\[${code}\\] .+고치는 법: .+`));
  }
  assert.equal(T.fail('nope').code, 'failed');
  assert.equal(T.fail('toString').code, 'failed');
});

test('AI 답이 틀리면 무엇이 틀렸는지 코드로 알림', () => {
  const code = (s) => A.parseReply(s).code;
  assert.equal(code('모르겠어요'), 'no_json');
  assert.equal(code('{"action":{"type":"click",}}'), 'bad_json');
  assert.equal(code('{"action":{"type":"rm"}}'), 'unknown_action');
  assert.equal(code('{"thought":"x"}'), 'unknown_action');
  assert.equal(code('null {}'), 'unknown_action');
  assert.equal(code('{"action":{"type":"click"}}'), 'no_ref');
  assert.equal(code('{"action":{"type":"navigate"}}'), 'missing_param');
  assert.equal(code('{"action":{"type":"navigate","url":"네이버"}}'), 'bad_url');
  assert.equal(code('{"action":{"type":"navigate","url":"javascript:alert(1)"}}'), 'not_web_url');
});

test('값이 빠진 입력·고르기는 실행하지 않음(칸을 지우거나 첫 보기를 고르지 않게)', () => {
  assert.equal(T.validate({ type: 'type', id: 1 }).code, 'missing_param');
  assert.equal(T.validate({ type: 'select', id: 1 }).code, 'missing_param');
  assert.equal(T.validate({ type: 'select', id: 1, option: ' ' }).code, 'missing_param');
  assert.equal(T.validate({ type: 'type', id: 1, text: '' }).action.text, '', '빈 글을 일부러 넣는 것은 지우기');
});

// 고르기 칸 하나만 있는 흉내 화면에서 실제 스크립트를 돌린다.
function runSelect(option, texts) {
  const e = {
    tagName: 'SELECT', disabled: false, value: '처음', options: texts.map((t) => ({ text: t, value: `v-${t}` })),
    scrollIntoView() {}, dispatchEvent() {}, getAttribute: () => '',
  };
  const out = vm.runInNewContext(A.actScript({ type: 'select', id: 1, option }), { document: { querySelector: () => e }, Event: class {} });
  return { out: { ...out }, value: e.value };
}

test('고르기: 같은 글이 먼저, 비슷한 것이 여러 개면 고르지 않고 보기를 알려 줌', () => {
  const months = ['1월', '10월', '11월', '12월'];
  assert.equal(runSelect('1월', months).value, 'v-1월');
  assert.equal(runSelect('12', months).value, 'v-12월', '하나만 비슷하면 그것');
  const many = runSelect('1월', ['11월분', '21월분']);
  assert.equal(many.out.code, 'option_ambiguous');
  assert.match(many.out.detail, /11월분 \/ 21월분/);
  assert.equal(many.value, '처음');
  const none = runSelect('사과', months);
  assert.equal(none.out.code, 'option_not_found');
  assert.match(none.out.detail, /10월/);
  assert.equal(none.value, '처음');
});

test('질문이 길어도 규칙·사용자 메모·고칠 점은 잘리지 않음', () => {
  const history = Array.from({ length: 30 }, (_, i) => `${i + 1}번째 ${'나'.repeat(500)} 끝${i + 1}`);
  const q = A.buildQuestion({ goal: '가'.repeat(1200), history, tabKind: 'erp', stepNo: 9, note: `메모시작 ${'다'.repeat(480)} 메모끝`, retry: T.fail('no_ref'), site: 'hometax', guide: '라'.repeat(900) });
  assert.ok(q.length <= A.MAX_QUESTION, String(q.length));
  assert.match(q, /메모시작[\s\S]*메모끝/);
  assert.match(q, /지난 답은 실행하지 않았어요\. \[no_ref\]/);
  assert.match(q, /끝30/, '가장 최근 단계는 남음');
  assert.match(q, /앞의 29단계는 뺌/);
});

const until = async (fn) => {
  for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 10));
};

function runDeps(answers, act) {
  const asked = [];
  const tab = {
    id: 1, kind: 'web',
    wc: {
      isLoading: () => false,
      executeJavaScript: async (code) => {
        if (code.includes("querySelectorAll('[data-erpai]').forEach")) return { title: 'T', url: 'https://a.example/', frame: '', elements: ['[1] 고르기 "월"'], count: 1, last: 1, total: 1, text: '', scroll: '0/0', canvases: 0, grid: '' };
        if (code.includes('e.form || e.closest')) return { tag: 'select', type: '', autocomplete: '', name: '', label: '월', href: '', disabled: false, inForm: false, formSubmit: '' };
        if (code.includes('const a = {')) return act();
        return true;
      },
    },
  };
  return {
    asked,
    getTab: () => tab, openWebTab: () => null, erpTab: () => null, isErpUrl: () => false, isErpAppUrl: () => false, textRoot: () => '', emit: () => {},
    ask: async ({ question }) => {
      asked.push(question);
      return { ok: true, answer: answers.shift() || '{"action":{"type":"done","answer":"끝"}}' };
    },
  };
}

test('형식이 틀린 답은 까닭을 붙여 한 번 다시 묻고, 실행 실패는 고치는 법과 함께 다음 질문에 들어감', async () => {
  const d = runDeps(['{"action":{"type":"select","id":1}}', '{"action":{"type":"select","id":1,"option":"1월"}}'], () => ({ ok: false, code: 'option_ambiguous', detail: '"1월" → 11월분 / 21월분' }));
  const run = new AgentRun(d, { goal: '1월 고르기', tabId: 1, autoSafe: true });
  const st = await run.run();
  assert.equal(st.status, 'done');
  assert.equal(d.asked.length, 3);
  assert.match(d.asked[1], /지난 답은 실행하지 않았어요\. \[missing_param\] .*option/);
  assert.match(d.asked[2], /실패 \[option_ambiguous\] .*11월분 \/ 21월분.*고치는 법/);
  assert.doesNotMatch(d.asked[2], /지난 답은 실행하지 않았어요/);
  assert.equal(st.steps[0].code, 'option_ambiguous');
  assert.doesNotMatch(st.steps[0].error, /고치는 법/, '사람 화면에는 짧은 문장만');
});

test('다시 물을 때도 사용자 메모가 남아 있음', async () => {
  const d = runDeps(['{"action":{"type":"select","id":1,"option":"1월"}}', '형식이 틀린 답'], () => ({ ok: true }));
  const run = new AgentRun(d, { goal: '월 고르기', tabId: 1, autoSafe: false });
  const p = run.run();
  await until(() => run.status === 'waiting');
  run.decide('skip', '2월로 해 주세요');
  await p;
  assert.equal(d.asked.length, 3);
  assert.match(d.asked[2], /사용자 메모: 2월로 해 주세요/);
  assert.match(d.asked[2], /\[no_json\]/);
});

test('확인 절차: 저장은 늘 사람 확인, 신고 제출·비밀 칸은 AI가 하지 않음', () => {
  const by = Object.fromEntries(DOC.CASES.map(([name, ...rest]) => [name, [DOC.verdict(...rest, false), DOC.verdict(...rest, true)]]));
  assert.deepEqual(by['저장·삭제·이체·승인 단추'], ['사람이 확인한 뒤', '사람이 확인한 뒤']);
  const save = DOC.CASES.find((c) => c[0].startsWith('저장·삭제'));
  for (const label of ['저장', '삭제', '이체', '승인']) assert.equal(DOC.verdict(save[1], { ...save[2], label }, save[3], save[4], true), '사람이 확인한 뒤', label);
  assert.deepEqual(by['ERP의 단추 누르기'], ['사람이 확인한 뒤', '사람이 확인한 뒤']);
  assert.deepEqual(by['홈택스·위택스 신고서 제출·납부·서명'], ['AI가 하지 않음(사람이 직접)', 'AI가 하지 않음(사람이 직접)']);
  assert.deepEqual(by['비밀번호·카드번호·주민번호 칸에 입력'], ['AI가 하지 않음(사람이 직접)', 'AI가 하지 않음(사람이 직접)']);
});

test('docs/agent-tools.md가 코드와 같음', () => {
  const now = fs.readFileSync(DOC.OUT, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(now, DOC.render(), 'node scripts/build-agent-tools-doc.js 를 돌려 새로 만들 것');
});

test('AGENTS.md에 적은 파일이 모두 있음', () => {
  const md = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
  const paths = [...md.matchAll(/`((?:src|test|scripts|docs|\.github)\/[^`\s]+)`/g)].map((m) => m[1]);
  assert.ok(paths.length > 15);
  for (const p of paths) assert.ok(fs.existsSync(path.join(ROOT, p)), p);
});
