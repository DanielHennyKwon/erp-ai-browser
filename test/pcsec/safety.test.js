'use strict';
// 읽기 전용·외부 전송 없음 약속을 코드로 지키는지 봅니다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { renderPage, renderBody } = require('../../src/main/pcsec/lib/report/html');
const { evaluate } = require('../../src/main/pcsec/lib/engine');
const risky = require('./fixtures/risky-pc.json');
const riskyFiles = require('./fixtures/risky-files.json');

// 브라우저 안 위치: src/main/pcsec(점검 코드), src/main/pcsec-ui.js·src/preload/pcsec-preload.js·src/renderer/pcsec.*(창)
const repo = path.join(__dirname, '..', '..');
const root = path.join(repo, 'src', 'main', 'pcsec');
const UI_FILES = ['src/main/pcsec-ui.js', 'src/preload/pcsec-preload.js', 'src/renderer/pcsec.html', 'src/renderer/pcsec.js'].map((f) => path.join(repo, f));
function walk(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.name === 'node_modules' || e.name === '.git' || e.name === 'out' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]); }

test('수집기(collect.ps1)는 바꾸는 명령을 쓰지 않는다', () => {
  const ps = fs.readFileSync(path.join(root, 'collector', 'collect.ps1'), 'utf8').replace(/<#[\s\S]*?#>/g, '').replace(/#.*$/gm, '');
  const verbs = ps.match(/\b(Set|New|Remove|Add|Enable|Disable|Clear|Start|Stop|Restart|Install|Uninstall|Grant|Revoke|Block|Unblock|Update|Invoke|Register|Write|Out-File|Export|Rename|Move|Copy)-[A-Z][A-Za-z]+/g) || [];
  const allowed = new Set(['New-Object']);
  assert.deepStrictEqual(verbs.filter(v => !allowed.has(v)), []);
  assert.ok(!/DefaultPassword'\)\.|\.DefaultPassword/.test(ps), '자동 로그인 암호 값을 읽으면 안 됨');
});

test('프로그램 코드는 바깥 인터넷으로 보내지 않는다', () => {
  const files = walk(path.join(root, 'lib')).concat(walk(path.join(root, 'collector')), walk(path.join(root, 'fixes')), UI_FILES);
  const net = /\b(fetch\(|https?\.request|require\(['"](https?|net|dgram|tls)['"]\)|XMLHttpRequest|WebSocket|Invoke-WebRequest|Invoke-RestMethod|Net\.WebClient)/;
  for (const f of files.filter(f => /\.(js|ps1|html)$/.test(f))) assert.ok(!net.test(fs.readFileSync(f, 'utf8')), path.relative(repo, f));
});

test('화면은 PC 안 값(공유 이름 등)을 escape 한다', () => {
  const rep = evaluate({ win: structuredClone(risky), files: riskyFiles, now: new Date('2026-12-19') });
  rep.results.find(r => r.id === 'SHR-01').details.push('<script>alert(1)</script>');
  const page = renderPage(rep), body = renderBody(rep, 'app');
  for (const h of [page, body]) {
    assert.ok(!h.includes('<script>alert'));
    assert.ok(!h.includes('<img src=x'));
  }
  assert.match(page, /Content-Security-Policy/);
  assert.match(body, /data-fix-id="SHR-01"/);
  assert.ok(!/data-fix-id/.test(page), '보고서 파일에는 실행 버튼이 없어야 함');
});

test('프로그램 창: Node 를 끄고 격리하며, 확인 창은 메인에서 띄운다', () => {
  const main = fs.readFileSync(path.join(repo, 'src', 'main', 'pcsec-ui.js'), 'utf8');
  assert.match(main, /contextIsolation: true/);
  assert.match(main, /nodeIntegration: false/);
  assert.match(main, /sandbox: true/);
  assert.match(main, /showMessageBox/);
  assert.match(main, /isOffered\(/);
  assert.match(main, /startsWith\('file:\/\/'\)/, 'file:// 말고는 불러오지 않아야 함');
  const html = fs.readFileSync(path.join(repo, 'src', 'renderer', 'pcsec.html'), 'utf8');
  assert.match(html, /script-src 'self'/);
  assert.ok(!/onclick=/.test(html));
});

test('PowerShell 파일은 UTF-8 BOM 으로 저장한다(Windows PowerShell 5.1 이 한글을 깨뜨리지 않게)', () => {
  const ps = walk(root).filter(f => f.endsWith('.ps1'));
  assert.ok(ps.length >= 2);
  for (const f of ps) assert.ok(fs.readFileSync(f).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), path.relative(root, f));
});
