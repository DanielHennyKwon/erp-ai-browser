'use strict';
// collector/collect.ps1 을 실행해 Windows 정보를 받습니다(읽기 전용).
const path = require('path');
const { execFile } = require('child_process');

// 브라우저 설치본에서는 app.asar 안이 아니라 풀어 둔 app.asar.unpacked 의 파일을 PowerShell 에 넘긴다(브라우저에 붙이며 바꾼 곳).
const COLLECTOR = path.join(__dirname, '..', '..', 'collector', 'collect.ps1').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

function collectWindows({ shell = 'powershell.exe', timeoutMs = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', COLLECTOR],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`정보 수집 실패: ${err.message}\n${stderr || ''}`));
        const text = stdout.replace(/^\uFEFF/, '').trim();
        const start = text.indexOf('{');
        try { resolve(JSON.parse(text.slice(start))); }
        catch (e) { reject(new Error(`수집 결과를 읽지 못했습니다: ${e.message}`)); }
      });
  });
}

module.exports = { collectWindows, COLLECTOR };
