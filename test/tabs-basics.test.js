'use strict';
// 2.0.1: 닫은 탭 다시 열기·연결 실패 안내 자리·찾기 줄 닫기(TabManager, electron 없이 가짜 뷰로)
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

class FakeWc {
  constructor() { this.url = 'about:blank'; this.handlers = {}; this.loads = []; this.navigationHistory = { canGoBack: () => false, canGoForward: () => false }; }
  loadURL(u) { this.url = u; this.loads.push(u); return Promise.resolve(); }
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); }
  emit(ev, ...args) { for (const fn of this.handlers[ev] || []) fn(...args); }
  setWindowOpenHandler() {}
  getURL() { return this.url; }
  getTitle() { return ''; }
  isLoading() { return !!this.loading; }
  stop() { this.stopped = true; }
  reload() { this.reloaded = true; }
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

test('닫은 탭 다시 열기: 닫은 순서 거꾸로, ERP 탭은 닫히지 않음', () => {
  const { tm } = make();
  const erp = tm.createErpTab();
  const a = tm.createWebTab('https://a.example/');
  const b = tm.createWebTab('https://b.example/');
  tm.close(a.id);
  tm.close(b.id);
  tm.close(erp.id);
  assert.equal(tm.closed.size, 2);
  const r1 = tm.reopenClosed();
  assert.equal(r1.view.webContents.url, 'https://b.example/');
  assert.equal(tm.activeId, r1.id);
  assert.equal(tm.reopenClosed().view.webContents.url, 'https://a.example/');
  assert.equal(tm.reopenClosed(), null);
});

test('닫은 탭 다시 열기: 잠그면·로그인 지우면 기록을 지움(다음 사람이 못 되살림)', () => {
  const { tm } = make();
  tm.createErpTab();
  const a = tm.createWebTab('https://mail.example/inbox');
  tm.close(a.id);
  tm.setLockMode('all');
  assert.equal(tm.closed.size, 0);
  assert.equal(tm.reopenClosed(), null, '잠금 중에는 열지 않음');
  tm.setLockMode('none');
  const b = tm.createWebTab('https://b.example/');
  tm.createWebTab('https://c.example/');
  tm.close(b.id);
  tm.closeAllWeb();
  assert.equal(tm.closed.size, 0, '로그아웃 때 모두 닫은 탭은 기억하지 않음');
});

test('연결 실패: 그 탭 화면을 빼고 안내 자리를 알림, 다시 시도하면 원래대로', () => {
  const { tm, children } = make();
  tm.createErpTab();
  const w = tm.createWebTab('https://down.example/');
  let failed = null;
  tm.onNetError = (list) => { failed = list; };
  const wc = w.view.webContents;
  wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://down.example/', true);
  assert.equal(w.error, undefined, '멈춤(-3)은 실패 아님');
  wc.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://down.example/', false);
  assert.equal(w.error, undefined, '안쪽 틀 실패는 무시');
  wc.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://down.example/', true);
  assert.equal(w.error.title, '사이트 주소를 찾지 못했어요');
  assert.equal(children.includes(w.view), false, '실패한 탭 화면은 빠짐');
  assert.equal(failed.length, 1);
  assert.deepEqual(failed[0].bounds, { x: 0, y: 100, width: 1000, height: 600 });
  assert.equal(failed[0].id, w.id);
  assert.equal(tm.snapshot().tabs.find((t) => t.id === w.id).error.code, -105);
  tm.retry(w.id);
  assert.equal(w.error, null);
  assert.equal(children.includes(w.view), true);
  assert.equal(wc.loads[wc.loads.length - 1], 'https://down.example/');
  assert.deepEqual(failed, []);
  // 다른 탭으로 가면 안내도 사라지고, 다시 오면 다시 보임
  wc.emit('did-fail-load', {}, -106, 'x', 'https://down.example/', true);
  tm.activate(tm.erpId);
  assert.deepEqual(failed, []);
  tm.activate(w.id);
  assert.equal(failed.length, 1);
  // 새 주소로 가기 시작하면 안내를 지움
  wc.emit('did-start-navigation', {}, 'https://ok.example/', false, true);
  assert.equal(w.error, null);
  assert.deepEqual(failed, []);
});

test('찾기 줄: 보는 탭이 바뀔 때만 알림, Esc는 불러오는 중에만 멈춤', () => {
  const { tm } = make();
  const erp = tm.createErpTab();
  tm.activate(erp.id);
  let changes = 0;
  tm.onActivated = () => { changes++; };
  tm.activate(erp.id);
  assert.equal(changes, 0);
  const w = tm.createWebTab('https://a.example/');
  assert.equal(changes, 1);
  const wc = w.view.webContents;
  wc.emit('before-input-event', {}, { type: 'keyDown', key: 'Escape' });
  assert.equal(wc.stopped, undefined, '다 불러온 페이지의 Esc는 페이지로');
  wc.loading = true;
  wc.emit('before-input-event', {}, { type: 'keyDown', key: 'Escape' });
  assert.equal(wc.stopped, true);
});
