'use strict';
// 고치기 실행. 사용자 확인(confirmation)이 없으면 절대 실행하지 않습니다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { getFix, validateParams } = require('./catalog');

// 브라우저 설치본에서는 풀어 둔 app.asar.unpacked 의 fix.ps1 을 쓴다(브라우저에 붙이며 바꾼 곳).
const FIX_SCRIPT = path.join(__dirname, '..', '..', 'fixes', 'fix.ps1').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

function paramsKey(params) { return JSON.stringify(params || {}); }

/**
 * 사용자가 확인 창에서 "고치기"를 눌렀을 때만 만드는 확인 표.
 * 화면(Electron 메인)이나 명령 줄 질문에서만 부릅니다.
 */
function makeConfirmation(fixId, params, via) {
  if (!['dialog', 'cli'].includes(via)) throw new Error('확인은 화면 확인 창이나 명령 줄 질문으로만 받습니다.');
  const clean = validateParams(fixId, params);
  return Object.freeze({ fixId, paramsKey: paramsKey(clean), via, nonce: crypto.randomUUID(), at: new Date().toISOString() });
}

function psQuote(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }

/** 관리자 권한으로 fix.ps1 을 실행하는 명령을 만듭니다. 값은 모두 검사된 것만 들어갑니다. */
function buildInvocation(fixId, params, resultPath, scriptPath = FIX_SCRIPT) {
  getFix(fixId);
  const clean = validateParams(fixId, params);
  const b64 = Buffer.from(JSON.stringify(clean), 'utf8').toString('base64');
  const inner = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${scriptPath}"`, '-Id', fixId, '-ParamsB64', b64, '-ResultPath', `"${resultPath}"`];
  const outer = `Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @(${inner.map(psQuote).join(',')})`;
  const encoded = Buffer.from(outer, 'utf16le').toString('base64');
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], outer };
}

function logDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'PcSecurityCheck');
}

function appendLog(entry, dir = logDir()) {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'fix-log.jsonl'), JSON.stringify(entry) + '\n', 'utf8');
}

/**
 * @param {object} o
 * @param {string} o.fixId
 * @param {object} [o.params]
 * @param {object} o.confirmation makeConfirmation() 결과
 * @param {boolean} [o.dryRun] 실행하지 않고 명령만 돌려줌
 * @param {Function} [o.openExternal] 'open' 종류 고치기에 쓰는 함수(Electron shell.openExternal)
 */
async function runFix({ fixId, params, confirmation, dryRun = false, openExternal, spawnImpl = spawn, logTo }) {
  const fix = getFix(fixId);
  const clean = validateParams(fixId, params);
  if (!confirmation || confirmation.fixId !== fixId || confirmation.paramsKey !== paramsKey(clean) || !confirmation.nonce) {
    throw new Error('사용자 확인 없이 고치기를 실행할 수 없습니다.');
  }
  if (fix.kind === 'open') {
    if (dryRun) return { ok: true, dryRun: true, uri: fix.uri };
    if (!openExternal) throw new Error('화면 열기 함수가 없습니다.');
    await openExternal(fix.uri);
    return { ok: true, opened: fix.uri };
  }
  if (process.platform !== 'win32' && !dryRun) throw new Error('고치기는 Windows 에서만 실행합니다.');
  const resultPath = path.join(os.tmpdir(), `pcsc-fix-${crypto.randomUUID()}.json`);
  const inv = buildInvocation(fixId, clean, resultPath);
  if (dryRun) return { ok: true, dryRun: true, invocation: inv };

  await new Promise((resolve, reject) => {
    const child = spawnImpl(inv.file, inv.args, { windowsHide: true });
    child.on('error', reject);
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`관리자 확인이 취소되었거나 실행에 실패했습니다(코드 ${code}).`))));
  });
  let res;
  try { res = JSON.parse(fs.readFileSync(resultPath, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('관리자 확인 창에서 취소했거나 결과를 받지 못했습니다.'); }
  finally { try { fs.unlinkSync(resultPath); } catch { /* 없음 */ } }
  appendLog({ at: new Date().toISOString(), fixId, params: clean, confirmedVia: confirmation.via, ok: res.ok, before: res.before, after: res.after, message: res.message }, logTo);
  return res;
}

module.exports = { runFix, makeConfirmation, buildInvocation, appendLog, logDir, FIX_SCRIPT };
