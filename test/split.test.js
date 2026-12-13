'use strict';
// 화면 2분할·탭 떼어 내기(0.7.0): TabManager 배치 시험(electron 없이 가짜 창·가짜 뷰로)
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

class FakeWc {
  constructor() { this.url = 'about:blank'; this.handlers = {}; this.navigationHistory = { canGoBack: () => false, canGoForward: () => false }; }
  loadURL(u) { this.url = u; return Promise.resolve(); }
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); }
  setWindowOpenHandler() {}
  getURL() { return this.url; }
  getTitle() { return ''; }
  focus() {}
  close() { this.closed = true; }
}
class FakeView {
  constructor() { this.webContents = new FakeWc(); this.bounds = null; }
  setBounds(b) { this.bounds = b; }
}
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { WebContentsView: FakeView };
  return origLoad.call(this, req, ...rest);
};
const { TabManager } = require('../src/main/tabs');
Module._load = origLoad;

function make() {
  const children = [];
  const window = { contentView: { children, addChildView: (v) => children.push(v), removeChildView: (v) => children.splice(children.indexOf(v), 1) } };
  const config = { erpUrl: 'https://erp.example.com/', erpHosts: ['erp.example.com'] };
  const tm = new TabManager({ window, config, onChange: () => {} });
  tm.setContentBounds({ x: 0, y: 100, width: 1000, height: 600 });
  return { tm, children };
}

test('2분할: 왼쪽 ERP, 오른쪽 일반 탭, 가운데 줄', () => {
  const { tm, children } = make();
  const erp = tm.createErpTab();
  tm.activate(erp.id);
  const web = tm.createWebTab('https://example.com/');
  assert.strictEqual(children.length, 1);
  assert.strictEqual(tm.setSplit(true), true);
  assert.strictEqual(tm.rightId, web.id);
  assert.strictEqual(children.length, 2);
  assert.deepStrictEqual(erp.view.bounds, { x: 0, y: 100, width: 500, height: 600 });
  assert.deepStrictEqual(web.view.bounds, { x: 506, y: 100, width: 494, height: 600 });
  const info = tm.splitInfo();
  assert.strictEqual(info.x, 500);
  assert.strictEqual(info.hasRight, true);
  // ERP를 눌러도 오른쪽은 그대로
  tm.activate(erp.id);
  assert.strictEqual(children.length, 2);
  assert.strictEqual(tm.activeId, erp.id);
  // 다른 일반 탭을 누르면 오른쪽이 바뀜
  const web2 = tm.createWebTab('https://example.org/');
  assert.strictEqual(tm.rightId, web2.id);
  assert.ok(!children.includes(web.view));
  // 너비 바꾸기(20~80%)
  tm.setSplitRatio(0.95);
  assert.strictEqual(tm.splitRatio, 0.8);
  assert.strictEqual(erp.view.bounds.width, 794); // 오른쪽은 적어도 200
  // 오른쪽 탭을 닫으면 다른 일반 탭으로
  tm.close(web2.id);
  assert.strictEqual(tm.rightId, web.id);
  // 끄면 하나만
  tm.setSplit(false);
  assert.strictEqual(children.length, 1);
  assert.strictEqual(tm.splitInfo(), null);
});

test('2분할: 일반 탭이 없으면 false(새 탭은 main이 연다), 잠금 중에는 숨김', () => {
  const { tm, children } = make();
  const erp = tm.createErpTab();
  tm.activate(erp.id);
  assert.strictEqual(tm.setSplit(true), false);
  assert.strictEqual(children.length, 1);
  const web = tm.createWebTab('https://example.com/');
  assert.strictEqual(tm.rightId, web.id);
  assert.strictEqual(children.length, 2);
  tm.setLockMode('all');
  assert.strictEqual(children.length, 0);
  assert.strictEqual(tm.splitInfo(), null);
  tm.setLockMode('erp');
  assert.deepStrictEqual(children, [erp.view]);
  assert.strictEqual(erp.view.bounds.width, 1000);
  tm.setLockMode('none');
  assert.strictEqual(children.length, 2);
});

test('떼어 내기·돌려보내기: 웹 내용은 그대로, ERP 탭은 안 됨', () => {
  const { tm, children } = make();
  const erp = tm.createErpTab();
  tm.activate(erp.id);
  const web = tm.createWebTab('https://example.com/');
  assert.strictEqual(tm.detach(erp.id), null);
  const t = tm.detach(web.id);
  assert.strictEqual(t, web);
  assert.strictEqual(t.view.webContents.closed, undefined);
  assert.ok(!tm.tabs.has(web.id));
  assert.ok(!children.includes(web.view));
  assert.strictEqual(tm.activeId, erp.id);
  tm.adopt(t);
  assert.ok(tm.tabs.has(web.id));
  assert.strictEqual(tm.activeId, web.id);
  assert.ok(children.includes(web.view));
  assert.strictEqual(tm.snapshot().tabs.length, 2);
});

test('2분할: 왼쪽 ERP 접기·펴기(0.7.2)', () => {
  const { tm, children } = make();
  const erp = tm.createErpTab();
  tm.activate(erp.id);
  const web = tm.createWebTab('https://example.com/');
  tm.setSplit(true);
  assert.strictEqual(tm.setErpShrunk(true), true);
  assert.ok(!children.includes(erp.view));
  assert.deepStrictEqual(web.view.bounds, { x: 30, y: 100, width: 970, height: 600 });
  const info = tm.splitInfo();
  assert.strictEqual(info.shrunk, true);
  assert.strictEqual(info.width, 30);
  assert.strictEqual(tm.snapshot().erpShrunk, true);
  // ERP 탭을 누르면 다시 펴짐
  tm.activate(erp.id);
  assert.strictEqual(tm.erpShrunk, false);
  assert.ok(children.includes(erp.view));
  // 2분할을 끄면 접힘도 풀림
  tm.setErpShrunk(true);
  tm.setSplit(false);
  assert.strictEqual(tm.erpShrunk, false);
  // 2분할이 아니면 접지 않음
  assert.strictEqual(tm.setErpShrunk(true), false);
});
