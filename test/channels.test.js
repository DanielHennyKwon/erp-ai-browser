'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { CHANNELS, EFFECTS, toMarkdown } = require('../src/main/channels');

const ROOT = path.join(__dirname, '..');
const sorted = (a) => [...a].sort();
const names = (how) => sorted(CHANNELS.filter((c) => c.how === how).map((c) => c.name));

// Electron 없이 main 쪽 파일을 읽는다: electron 자리에 무엇이든 받아 주는 가짜를 넣는다.
function withFakeElectron(fn) {
  const asked = new Map();
  const told = new Map();
  const anything = () => new Proxy(function fake() {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : anything()), apply: () => anything(), construct: () => anything() });
  const electron = {
    app: new Proxy({ requestSingleInstanceLock: () => false, whenReady: () => new Promise(() => {}), getPath: () => ROOT, isPackaged: false }, { get: (t, k) => (k in t ? t[k] : () => undefined) }),
    ipcMain: { handle: (n, h) => asked.set(n, h), on: (n, h) => told.set(n, h) },
  };
  const fakeModule = new Proxy(electron, { get: (t, k) => (k in t ? t[k] : anything()) });
  const load = Module._load;
  const { setInterval: every, setTimeout: later } = global;
  global.setInterval = () => ({ unref() {} }); // main.js가 거는 타이머가 시험을 붙잡지 않게
  global.setTimeout = () => ({ unref() {} });
  Module._load = function (request, ...rest) {
    return request === 'electron' ? fakeModule : load.call(this, request, ...rest);
  };
  try {
    fn();
  } finally {
    Module._load = load;
    global.setInterval = every;
    global.setTimeout = later;
  }
  return { asked, told };
}

test('목록: 이름이 겹치지 않고 하는 일과 미치는 곳이 있음', () => {
  assert.equal(new Set(CHANNELS.map((c) => c.name)).size, CHANNELS.length);
  for (const c of CHANNELS) {
    assert.match(c.name, /^[a-z-]+:[a-z-]+$/);
    assert.ok(['ask', 'tell'].includes(c.how) && EFFECTS[c.effect] && c.summary.length > 1, c.name);
  }
});

test('셸 preload가 부르는 통로와 목록이 같음', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/preload/shell-preload.js'), 'utf8');
  const used = (verb) => sorted(new Set([...src.matchAll(new RegExp(`ipcRenderer\\.${verb}\\('([^']+)'`, 'g'))].map((m) => m[1])));
  assert.deepEqual(used('invoke'), names('ask'));
  assert.deepEqual(used('send'), names('tell'));
});

test('main이 실제로 등록하는 통로와 목록이 같음', () => {
  const file = path.join(ROOT, 'src/main/main.js');
  const { asked, told } = withFakeElectron(() => {
    const m = new Module(file, null);
    m.filename = file;
    m.paths = Module._nodeModulePaths(path.dirname(file));
    m._compile(`${fs.readFileSync(file, 'utf8')}\n;module.exports = { setupIpc, handleShell };`, file);
    m.exports.setupIpc();
    const { VaultUi } = m.require('./vault-ui');
    VaultUi.prototype.setupShellIpc.call({}, m.exports.handleShell);
  });
  assert.deepEqual(sorted(asked.keys()), names('ask'));
  told.delete('dw:action'); // 떼어 낸 창(detached.js)의 통로
  assert.deepEqual(sorted(told.keys()), names('tell'));
});

test('docs/channels.md가 코드와 같음', () => {
  assert.equal(fs.readFileSync(path.join(ROOT, 'docs/channels.md'), 'utf8').replace(/\r\n/g, '\n'), toMarkdown(), 'node scripts/build-agent-tools-doc.js 를 돌려 새로 만들 것');
});

// 나눈 파일이 넘겨받은 상태를 부를 때마다 새로 읽는지, 막는 조건이 그대로인지
function collect(setup, c) {
  const h = {};
  setup({ handle: (n, f) => { h[n] = f; }, on: (n, f) => { h[n] = f; } }, c);
  return h;
}

test('세무 안내 통로: 모듈·로그인 조건이 바뀌면 바로 따름', () => {
  const { setupTaxIpc } = require('../src/main/ipc/tax');
  const st = { mods: { erp: true, docs: true, tax: true }, login: false, opened: [] };
  const h = collect(setupTaxIpc, {
    get mods() { return st.mods; }, get tabs() { return { active: () => null, createWebTab: (u) => st.opened.push(u) }; }, erpWatcher: null,
    erpConfirmed: () => st.login, fundOn: () => false, fundCtx: () => ({}), localToday: () => '2026-12-26',
  });
  assert.equal(h['guide:get']('vat').ok, true);
  assert.equal(h['asset:due']({ tax: 'jeungyeo', type: 'cash', date: '2026-12-01' }).locked, true);
  st.login = true;
  const due = h['asset:due']({ tax: 'jeungyeo', type: 'cash', date: '2026-12-01' });
  assert.equal(due.date, '2027-03-31');
  assert.equal(due.daysLeft, 95);
  assert.equal(h['fund:menu']().locked, true);
  h['guide:open']('wetax');
  h['guide:open']('https://evil.example/');
  assert.deepEqual(st.opened, ['https://www.wetax.go.kr/', 'https://hometax.go.kr/']);
  st.mods = { ...st.mods, tax: false };
  assert.equal(h['guide:get']('vat').ok, false);
  assert.equal(h['help:list']().ok, false);
});

test('보호·ChatGPT·작업 통로: 넘겨받은 객체를 그대로 부름', async () => {
  let setupGuardIpc;
  withFakeElectron(() => { ({ setupGuardIpc } = require('../src/main/ipc/guard')); });
  const { setupWorkIpc } = require('../src/main/ipc/work');
  const calls = [];
  const spy = (tag, ret) => new Proxy({}, { get: (_t, k) => (...a) => { calls.push(`${tag}.${String(k)}(${a.join(',')})`); return ret; } });
  let allowed = false;
  const h = collect(setupGuardIpc, { chatgpt: spy('gpt', { connected: true }), guard: spy('guard', { ok: true }), chatGptAllowed: () => allowed, erpConfirmed: () => true, sendChatGpt() {}, refreshQuota() {}, clearWebLogins: async () => calls.push('clearWeb') });
  assert.deepEqual(h['chatgpt:state'](), { connected: true, erp: true, allowed: false });
  assert.equal((await h['chatgpt:connect']()).ok, false, '꺼져 있으면 연결하지 않음');
  h['guard:unlock']({ method: 'pin', pin: '1' });
  h['guard:shared'](1);
  await h['guard:clear-web']();
  const book = spy('book');
  const w = collect(setupWorkIpc, { taskCall: (f) => f(book), routineCall: (f) => f(book), routinesState: () => ({ ok: true }), runRoutineSet: (id, why) => `${id}/${why}` });
  w['tasks:remove'](7);
  assert.equal(w['routines:run']('s1'), 's1/manual');
  assert.deepEqual(calls, ['gpt.state()', 'guard.unlock(pin,1)', 'guard.setSharedPc(true)', 'clearWeb', 'book.remove(7)']);
});
