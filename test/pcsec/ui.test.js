'use strict';
// 브라우저에 붙인 PC 보안 점검 창(src/main/pcsec-ui.js)의 지킴: 다른 창의 요청 거절, 잠금 중 거절,
// 지금 결과에 없는 고치기 거절, 확인 창에서 취소하면 실행 안 함, 설치본에서 PowerShell 파일을 풀어 둠.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PcSecUi, parseFixRequest, ALLOWED_URIS } = require('../../src/main/pcsec-ui');
const { evaluate, isOffered } = require('../../src/main/pcsec/lib/engine');
const catalog = require('../../src/main/pcsec/lib/fix/catalog');
const risky = require('./fixtures/risky-pc.json');
const riskyFiles = require('./fixtures/risky-files.json');

const repo = path.join(__dirname, '..', '..');

function fakeElectron({ dialogResponse = 0 } = {}) {
  const calls = { dialog: 0, open: [] };
  return {
    calls,
    electron: {
      dialog: {
        showMessageBox: async () => { calls.dialog++; return { response: dialogResponse }; },
        showSaveDialog: async () => ({ canceled: true }),
      },
      shell: { openExternal: async (u) => { calls.open.push(u); } },
      ipcMain: { handle: () => {} },
    },
  };
}

function makeUi({ locked = false, platform = 'win32', dialogResponse = 0 } = {}) {
  const f = fakeElectron({ dialogResponse });
  const ran = [];
  const report = evaluate({ win: structuredClone(risky), files: riskyFiles, now: new Date('2026-12-19') });
  const lib = {
    scan: async () => ({ report }),
    html: { renderBody: () => '<div></div>', renderPage: () => '<html></html>' },
    catalog,
    engine: { isOffered },
    runner: {
      makeConfirmation: (fixId, params, via) => ({ fixId, paramsKey: JSON.stringify(params), via, nonce: 'n' }),
      runFix: async (o) => { ran.push(o.fixId); return { ok: true, message: '됨' }; },
    },
  };
  const ui = new PcSecUi({ getWindow: () => null, isLocked: () => locked, electron: f.electron, lib, platform });
  const wc = {};
  ui.win = { isDestroyed: () => false, webContents: wc };
  return { ui, ev: { sender: wc }, other: { sender: {} }, ran, calls: f.calls, report };
}

function offeredFix(report) {
  for (const r of report.results) for (const fx of r.fixes) if (r.status !== 'pass') return { fixId: fx.fixId, params: JSON.stringify(fx.params || {}) };
  throw new Error('가상 위험 PC에 고치기가 없음');
}

test('다른 창에서 온 점검 요청은 받지 않는다', async () => {
  const { ui, other } = makeUi();
  assert.ok((await ui.scan(other)).error);
});

test('화면 잠금 중에는 점검·고치기를 받지 않는다', async () => {
  const { ui, ev } = makeUi({ locked: true });
  assert.match((await ui.scan(ev)).error, /잠겨/);
  assert.match((await ui.fix(ev, { fixId: 'ACC-04', params: '{}' })).error, /잠겨/);
});

test('Windows가 아니면 점검하지 않고 그렇게 알린다', async () => {
  const { ui, ev } = makeUi({ platform: 'linux' });
  assert.match((await ui.scan(ev)).error, /Windows에서만/);
});

test('지금 결과에 없는 고치기는 확인 창도 띄우지 않고 거절한다', async () => {
  const { ui, ev, ran, calls } = makeUi();
  await ui.scan(ev);
  const res = await ui.fix(ev, { fixId: 'SHR-01', params: JSON.stringify({ share: '없는공유' }) });
  assert.ok(res.error);
  assert.strictEqual(calls.dialog, 0);
  assert.deepStrictEqual(ran, []);
});

test('확인 창에서 취소하면 고치지 않는다', async () => {
  const { ui, ev, ran, report } = makeUi({ dialogResponse: 1 });
  await ui.scan(ev);
  const res = await ui.fix(ev, offeredFix(report));
  assert.deepStrictEqual(res, { cancelled: true });
  assert.deepStrictEqual(ran, []);
});

test('확인 창에서 고치기를 누르면 그 항목만 실행한다', async () => {
  const { ui, ev, ran, report } = makeUi({ dialogResponse: 0 });
  await ui.scan(ev);
  const req = offeredFix(report);
  const res = await ui.fix(ev, req);
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(ran, [req.fixId]);
});

test('고치기 요청 값은 문자열·길이를 확인한다', () => {
  assert.ok(parseFixRequest({ fixId: '', params: '{}' }).error);
  assert.ok(parseFixRequest({ fixId: 'X', params: '[1]' }).error);
  assert.ok(parseFixRequest({ fixId: 'X', params: 'x'.repeat(3000) }).error);
  assert.deepStrictEqual(parseFixRequest({ fixId: 'ACC-04', params: '{}' }), { fixId: 'ACC-04', params: {} });
});

test('설정 화면은 세 주소만 연다', () => {
  assert.deepStrictEqual([...ALLOWED_URIS].sort(), ['ms-settings:appsfeatures', 'ms-settings:windowsupdate', 'windowsdefender://threatsettings']);
});

test('설치본: PowerShell 파일을 asar 밖으로 풀고, 그 경로를 쓴다', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  assert.ok(pkg.build.asarUnpack.includes('src/main/pcsec/collector/**'));
  assert.ok(pkg.build.asarUnpack.includes('src/main/pcsec/fixes/**'));
  assert.ok(pkg.build.files.includes('src/**/*'));
  for (const f of ['lib/collect/windows.js', 'lib/fix/runner.js']) {
    assert.match(fs.readFileSync(path.join(repo, 'src', 'main', 'pcsec', f), 'utf8'), /app\.asar\.unpacked/);
  }
});

test('셸: [🔒 보호] 창에 PC 보안 점검 단추가 있고, 메인이 창을 연다', () => {
  const html = fs.readFileSync(path.join(repo, 'src', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /id="pcsec-open"/);
  const main = fs.readFileSync(path.join(repo, 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /on\('pcsec:open'/);
  assert.match(main, /pcsecUi\.setHidden\(mode !== 'none'\)/);
});
