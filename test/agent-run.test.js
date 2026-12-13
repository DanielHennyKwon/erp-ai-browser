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

// 되돌리기 시험용 탭: 칸 값·주소를 흉내 낸다
function undoTab(id, url, elInfo) {
  const st = { url, value: 'old', restored: [], loads: [] };
  return {
    id,
    kind: elInfo.kind || 'web',
    st,
    wc: {
      isLoading: () => false,
      getURL: () => st.url,
      loadURL: async (u) => {
        st.loads.push(u);
        st.url = u;
      },
      navigationHistory: { canGoBack: () => false },
      executeJavaScript: async (code) => {
        if (code.includes("querySelectorAll('[data-erpai]').forEach")) return { title: 'T', url: st.url, frame: '', elements: ['[1] 칸'], count: 1, last: 1, total: 1, text: '화면', scroll: '0/0', canvases: 0, grid: '' };
        if (code.includes('nth-of-type')) return { path: '#q', tag: 'input', type: 'text', editable: false, value: st.value, checked: false };
        if (code.includes('되돌릴 칸을 화면에서')) {
          st.restored.push(code);
          st.value = /"value":"([^"]*)"/.exec(code)[1];
          return { ok: true };
        }
        if (code.includes('e.form || e.closest')) return { tag: elInfo.tag || 'input', type: elInfo.type || 'text', autocomplete: '', name: 'q', label: elInfo.label || '검색어', href: elInfo.href || '', disabled: false, inForm: false, formSubmit: '' };
        if (code.includes('const a = {')) {
          const m = /"text":"([^"]*)"/.exec(code);
          if (m && /"type":"type"/.test(code)) st.value = m[1];
          if (/"type":"click"/.test(code) && elInfo.goes) st.url = elInfo.goes;
          return { ok: true };
        }
        return true;
      },
    },
  };
}

test('묻지 않고 판단해서 실행: 칸 입력은 바로 하고 되돌리면 앞 값으로', async () => {
  const tab = undoTab(1, 'https://shop.example/', { type: 'text' });
  const d = deps({ 1: tab }, ['{"action":{"type":"type","id":1,"text":"새 값"}}', '{"action":{"type":"done","answer":"넣었어요"}}']);
  const run = new AgentRun(d, { goal: '검색어 넣어 줘', tabId: 1, autoSafe: true });
  const st = await run.run();
  assert.equal(st.status, 'done');
  assert.equal(tab.st.value, '새 값');
  assert.equal(st.undo.length, 1);
  assert.equal(run.steps[0].auto, true);
  const r = await run.undo();
  assert.equal(r.ok, true);
  assert.equal(tab.st.value, 'old');
  assert.equal(run.steps[0].undone, true);
  assert.ok(run.history.some((h) => /되돌림/.test(h)));
  assert.equal((await run.undo()).ok, false, '더 되돌릴 것이 없음');
});

test('누르기로 주소가 바뀌면 되돌리기는 앞 주소로, 기록은 최근 10개까지', async () => {
  const tab = undoTab(1, 'https://a.example/0', { tag: 'a', type: '', label: '다음', href: 'https://a.example/x' });
  let n = 0;
  tab.wc.executeJavaScript = ((orig) => async (code) => {
    if (code.includes('const a = {') && /"type":"click"/.test(code)) {
      n++;
      tab.st.url = `https://a.example/${n}`;
      return { ok: true };
    }
    return orig(code);
  })(tab.wc.executeJavaScript);
  const answers = Array.from({ length: 12 }, () => '{"action":{"type":"click","id":1}}');
  answers.push('{"action":{"type":"done","answer":"끝"}}');
  const d = deps({ 1: tab }, answers);
  const run = new AgentRun(d, { goal: '다음 다음', tabId: 1, autoSafe: true });
  const st = await run.run();
  assert.equal(st.status, 'done');
  assert.equal(st.undo.length, 10, '최근 10개만');
  await run.undo();
  assert.equal(tab.st.url, 'https://a.example/11');
  assert.deepEqual(tab.st.loads, ['https://a.example/11']);
});

test('ERP 탭의 단추는 자동이어도 물어봄(누르면 저장될 수 있음)', async () => {
  const tab = undoTab(1, 'https://erp.example/', { kind: 'erp', tag: 'button', type: '', label: '행 추가' });
  const d = deps({ 1: tab }, ['{"action":{"type":"click","id":1}}']);
  const run = new AgentRun(d, { goal: '행 추가', tabId: 1, autoSafe: true });
  const p = run.run();
  await until(() => run.status === 'waiting');
  assert.equal(run.steps[0].risk, 'erp');
  run.decide('stop');
  await p;
});
