'use strict';
// 맡기기 한 건을 가짜 탭으로 돌려 본다(Electron 없이).
const test = require('node:test');
const assert = require('node:assert');
const { AgentRun } = require('../src/main/agent-run');

function fakeTab(id, url, { label = '메뉴', text = '화면' } = {}) {
  const calls = [];
  return {
    id,
    kind: 'web',
    calls,
    wc: {
      isLoading: () => false,
      executeJavaScript: async (code) => {
        if (code.includes("querySelectorAll('[data-erpai]').forEach")) {
          return { title: 'T', url, frame: '', elements: [`[1] 단추 "${label}"`], count: 1, last: 1, total: 1, text, scroll: '0/0', canvases: 0, grid: '' };
        }
        if (code.includes('e.form || e.closest')) {
          return { tag: 'button', type: '', autocomplete: '', name: '', label, href: '', disabled: false, inForm: false, formSubmit: '' };
        }
        if (code.includes('const a = {')) {
          calls.push('act');
          return { ok: true };
        }
        return true;
      },
    },
  };
}

function deps(tabs, answers, extra = {}) {
  const states = [];
  return {
    states,
    getTab: (id) => tabs[id] || null,
    openWebTab: () => null,
    erpTab: () => null,
    isErpUrl: () => false,
    isErpAppUrl: () => false,
    textRoot: () => '',
    ask: async () => ({ ok: true, answer: answers.shift() || '{"action":{"type":"done","answer":"끝"}}' }),
    emit: (st) => states.push(st),
    ...extra,
  };
}

const until = async (fn) => {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 10));
};

test('홈택스에서 제출 단추는 누르지 않고 사용자에게 넘김', async () => {
  const tab = fakeTab(1, 'https://hometax.go.kr/websquare/websquare.html', { label: '신고서 제출하기' });
  const d = deps({ 1: tab }, ['{"action":{"type":"click","id":1}}']);
  const run = new AgentRun(d, { goal: '부가세 신고 마무리해 줘', tabId: 1, autoSafe: true });
  const p = run.run();
  await until(() => run.status === 'asking');
  const step = run.steps[run.steps.length - 1];
  assert.equal(step.status, 'blocked');
  assert.equal(step.note, 'tax');
  assert.match(step.question, /직접/);
  assert.equal(tab.calls.length, 0, '실행하지 않음');
  run.decide('stop');
  await p;
});

test('누른 뒤 새 창(새 탭)이 열리면 그 탭으로 따라감', async () => {
  const a = fakeTab(1, 'https://tax.example/menu', { label: '서식 열기' });
  const b = fakeTab(2, 'https://tax.example/form');
  const tabs = { 1: a, 2: b };
  let nextId = 1;
  const d = deps(tabs, ['{"action":{"type":"click","id":1}}', '{"action":{"type":"done","answer":"열었어요"}}'], {
    maxTabId: () => nextId,
    openedBy: (id, since) => (id === 1 && since < 2 ? (nextId = 2, b) : null),
  });
  const run = new AgentRun(d, { goal: '서식 열어 줘', tabId: 1, autoSafe: true });
  const st = await run.run();
  assert.equal(st.status, 'done');
  assert.equal(st.tabId, 2);
  assert.ok(run.history.some((h) => /새 탭/.test(h)));
});

test('위험한 단계 다음의 확인 창 [확인]은 다시 빨간 확인', async () => {
  const tab = fakeTab(1, 'https://tax.example/', { label: '조정반영(F7)' });
  const d = deps({ 1: tab }, ['{"action":{"type":"click","id":1}}', '{"action":{"type":"click","id":1}}']);
  const run = new AgentRun(d, { goal: '반영해 줘', tabId: 1, autoSafe: true });
  const p = run.run();
  await until(() => run.status === 'waiting');
  assert.equal(run.steps[run.steps.length - 1].note, 'overwrite');
  tab.wc.executeJavaScript = ((orig) => async (code) => {
    if (code.includes('e.form || e.closest')) return { tag: 'button', type: '', autocomplete: '', name: '', label: '확인', href: '', disabled: false, inForm: false, formSubmit: '' };
    return orig(code);
  })(tab.wc.executeJavaScript);
  run.decide('run');
  await until(() => run.status === 'waiting' && run.steps.length >= 2 && run.steps[run.steps.length - 1].note === 'confirm');
  assert.equal(run.steps[run.steps.length - 1].risk, 'risky');
  run.decide('stop');
  await p;
});
