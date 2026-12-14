'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ErpPopups, wantsDetach, placeFor } = require('../src/main/erp-popups');

const config = { erpUrl: 'https://erp.example/', erpAllowedOrigins: [] };

test('0.9.1 ERP 보조 창 떼어 내기: 창 이름 erp-detach…와 ERP 주소·빈 창만', () => {
  assert.ok(wantsDetach({ frameName: 'erp-detach-1', url: 'about:blank' }, config));
  assert.ok(wantsDetach({ frameName: 'ERP-DETACH', url: '' }, config));
  assert.ok(wantsDetach({ frameName: 'erp-detach-ledger', url: 'https://erp.example/?tab=ledger' }, config));
  assert.ok(!wantsDetach({ frameName: '_blank', url: 'https://erp.example/' }, config), '보통 새 창은 지금처럼 탭');
  assert.ok(!wantsDetach({ frameName: 'erp-detach-x', url: 'https://evil.example/' }, config), 'ERP 밖 주소는 안 됨');
});

test('0.9.1 ERP 보조 창 자리: 다른 모니터 전체(오른쪽 우선), 없으면 오른쪽 55%', () => {
  const main = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const right = { id: 2, workArea: { x: 1920, y: 0, width: 2560, height: 1400 } };
  const left = { id: 3, workArea: { x: -1600, y: 0, width: 1600, height: 860 } };
  const mb = { x: 100, y: 50, width: 1400, height: 900 };
  const a = placeFor(mb, 1, [main, left, right]);
  assert.deepEqual(a, { x: 1920, y: 0, width: 2560, height: 1400, otherDisplay: true });
  const b = placeFor(mb, 1, [main, left]);
  assert.equal(b.x, -1600, '오른쪽이 없으면 다른 모니터');
  const c = placeFor(mb, 1, [main]);
  assert.equal(c.otherDisplay, false);
  assert.equal(c.width, Math.round(1920 * 0.55));
  assert.equal(c.x + c.width, 1920, '화면 오른쪽에 붙음');
  const d = placeFor(mb, 1, [main], 2);
  assert.ok(d.x < c.x && d.y > c.y, '여러 개면 조금씩 비켜 놓음');
});

function fakeWin() {
  const ev = {};
  const wcEv = {};
  const w = {
    shown: true, destroyed: false,
    isDestroyed: () => w.destroyed,
    on: (n, f) => { (ev[n] = ev[n] || []).push(f); },
    hide: () => { w.shown = false; },
    show: () => { w.shown = true; },
    destroy: () => { w.destroyed = true; (ev.closed || []).forEach((f) => f()); },
    webContents: { setWindowOpenHandler: (f) => { w.openHandler = f; }, on: (n, f) => { (wcEv[n] = wcEv[n] || []).push(f); } },
    fire: (n, ...a) => (wcEv[n] || []).forEach((f) => f(...a)),
  };
  return w;
}

test('0.9.1 ERP 보조 창: 잠금 때 숨김, 로그아웃 때 닫음, 보조 창의 보조 창, ERP 밖 주소는 일반 탭으로', async () => {
  const opened = [];
  let locked = false;
  const p = new ErpPopups({ config, partition: 'persist:erp', screen: null, mainWindow: () => null, isLocked: () => locked, openInMain: (u) => opened.push(['erp', u]), openWeb: (u) => opened.push(['web', u]) });
  const o = p.options();
  assert.equal(o.action, 'allow');
  assert.equal(o.overrideBrowserWindowOptions.webPreferences.partition, 'persist:erp', 'ERP 로그인 그대로');
  const w1 = fakeWin();
  p.adopt(w1);
  assert.equal(p.count(), 1);
  // 보조 창의 보조 창
  assert.equal(w1.openHandler({ frameName: 'erp-detach-2', url: 'about:blank' }).action, 'allow');
  const w2 = fakeWin();
  w1.fire('did-create-window', w2);
  assert.equal(p.count(), 2);
  // 다른 새 창 요청은 메인 창 탭으로
  assert.equal(w1.openHandler({ frameName: '', url: 'https://www.google.com/' }).action, 'deny');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(opened, [['web', 'https://www.google.com/']]);
  // ERP 밖으로 이동하려 하면 막음
  let prevented = false;
  w1.fire('will-navigate', { preventDefault: () => { prevented = true; } }, 'https://bank.example/');
  assert.ok(prevented);
  prevented = false;
  w1.fire('will-navigate', { preventDefault: () => { prevented = true; } }, 'https://erp.example/?x=1');
  assert.ok(!prevented, 'ERP 안 이동은 그대로');
  // 잠금
  p.setHidden(true);
  assert.ok(!w1.shown && !w2.shown);
  locked = true;
  const w3 = fakeWin();
  p.adopt(w3);
  assert.ok(!w3.shown, '잠금 중에 새로 열린 창도 숨김');
  locked = false;
  p.setHidden(false);
  assert.ok(w1.shown && w3.shown);
  // 로그아웃
  p.closeAll();
  assert.equal(p.count(), 0);
  assert.ok(w1.destroyed && w2.destroyed && w3.destroyed);
});

test('0.9.1 ERP 화면을 새 창으로(ERP 탭 메뉴): ERP 주소만', () => {
  const made = [];
  class FakeBW { constructor(o) { Object.assign(this, fakeWin()); this.opts = o; this.loadURL = async (u) => { this.url = u; }; made.push(this); } }
  const p = new ErpPopups({ config, partition: 'persist:erp', screen: null, mainWindow: () => null, BrowserWindow: FakeBW, openInMain: () => {}, openWeb: () => {} });
  assert.equal(p.openUrl('https://evil.example/'), null);
  const w = p.openUrl('https://erp.example/#ledger');
  assert.ok(w && w.url === 'https://erp.example/#ledger');
  assert.equal(made[0].opts.webPreferences.partition, 'persist:erp');
  assert.equal(p.count(), 1);
});
