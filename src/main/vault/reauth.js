'use strict';
// 본인 확인 수단
//  1) 휴대폰 본인인증: ERP의 identity 서버 함수(가입 때 쓰는 것과 같음)를 그대로 부른다. ERP 서버는 바꾸지 않는다.
//     - ERP 계정에 저장된 휴대폰번호(내 로그인 토큰으로 profiles에서 읽음)로 시작하고,
//       인증 결과 번호가 그 번호와 같을 때만 통과로 본다.
//     - 지금 ERP는 시험용 방식이라 문자를 보내지 않고 화면에 번호를 보여 준다 → 이것만으로는 아무나 통과할 수 있다.
//       그래서 시험용인 동안에는 lock.js가 PC 확인을 함께 요구한다.
//  2) PC 확인: Windows Hello(PIN·지문·얼굴). 못 쓰는 PC는 보관함 비밀번호(store.js).

const { execFile } = require('node:child_process');
const path = require('node:path');
const { jwtSub } = require('../erp-session');

const PHONE_RE = /^01[016789]\d{7,8}$/;
const digits = (v) => String(v || '').replace(/\D/g, '');

function base(config) {
  return String(config.erpSupabaseUrl || '').replace(/\/+$/, '');
}

// 내 이름·휴대폰번호·본인인증 여부 (행 단위 보안 때문에 내 줄만 보인다)
async function fetchMyContact(config, session, fetchImpl = fetch) {
  const b = base(config);
  const key = config.erpPublishableKey || '';
  const uid = session && (session.userId || jwtSub(session.accessToken));
  if (!b || !key || !uid) return { ok: false, message: 'ERP 연결 설정이 없어요' };
  const res = await fetchImpl(`${b}/rest/v1/profiles?select=name,phone,identity_verified_at&id=eq.${encodeURIComponent(uid)}`, {
    headers: { apikey: key, Authorization: `Bearer ${session.accessToken}`, Accept: 'application/json' },
  });
  if (res.status === 401) return { ok: false, message: 'ERP에 다시 로그인해 주세요' };
  if (!res.ok) return { ok: false, message: `ERP에서 내 정보를 읽지 못했어요 (${res.status})` };
  const rows = await res.json();
  const p = (rows && rows[0]) || {};
  const phone = digits(p.phone);
  return { ok: true, name: String(p.name || ''), phone: PHONE_RE.test(phone) ? phone : '', verified: !!p.identity_verified_at };
}

function maskPhone(p) {
  const d = digits(p);
  if (d.length < 10) return '';
  return `${d.slice(0, 3)}-${'*'.repeat(d.length - 7)}-${d.slice(-4)}`;
}

async function callIdentity(config, body, fetchImpl = fetch) {
  const b = base(config);
  const key = config.erpPublishableKey || '';
  if (!b || !key) throw new Error('ERP 연결 설정이 없어요');
  const res = await fetchImpl(`${b}/functions/v1/identity`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  let j = {};
  try {
    j = await res.json();
  } catch {
    /* 빈 답 */
  }
  if (!res.ok || j.error) throw new Error(j.error || (res.status === 404 ? 'ERP에 본인인증 기능이 아직 없어요' : `본인인증 요청 실패 (${res.status})`));
  return j;
}

// 휴대폰 인증 진행 한 건. 번호는 ERP 계정 번호로 고정한다(다른 번호로 바꿔 통과하지 못하게).
class PhoneCheck {
  constructor({ config, contact, fetchImpl = fetch }) {
    this.config = config;
    this.contact = contact; // { name, phone }
    this.fetchImpl = fetchImpl;
    this.checkId = null;
    this.provider = null;
  }

  async start() {
    if (!this.contact || !this.contact.phone) throw new Error('ERP 계정에 휴대폰번호가 없어요. ERP에서 본인인증을 먼저 해 주세요');
    const j = await callIdentity(this.config, { action: 'start', purpose: 'verify_me', name: this.contact.name || '사용자', phone: this.contact.phone }, this.fetchImpl);
    this.checkId = j.check_id;
    this.provider = j.provider;
    if (j.provider === 'test') return { provider: 'test', testCode: j.test_code, expiresIn: j.expires_in };
    return { provider: 'portone', storeId: j.store_id, channelKey: j.channel_key, identityVerificationId: j.identity_verification_id };
  }

  async confirm(code) {
    if (!this.checkId) throw new Error('인증을 먼저 시작해 주세요');
    const body = { action: 'confirm', check_id: this.checkId };
    if (this.provider === 'test') body.code = digits(code);
    const j = await callIdentity(this.config, body, this.fetchImpl);
    if (!j.ok) throw new Error('본인인증을 마치지 못했어요');
    if (digits(j.phone) !== this.contact.phone) throw new Error('ERP 계정의 휴대폰번호와 인증한 번호가 달라요');
    return { ok: true, provider: j.provider };
  }
}

async function identityProvider(config, fetchImpl = fetch) {
  try {
    const j = await callIdentity(config, { action: 'config' }, fetchImpl);
    return j.provider === 'portone' ? 'portone' : 'test';
  } catch {
    return null;
  }
}

// ---------- Windows Hello ----------
// PowerShell로 WinRT UserConsentVerifier를 부른다(Windows 10 이상 기본 포함). 결과 글자만 받는다.
function helloScript(mode, message) {
  const msg = String(message || '').replace(/'/g, "''");
  return `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }
  $V = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  $avail = Await ($V::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
  if ('${mode}' -eq 'check' -or "$avail" -ne 'Available') { Write-Output "AVAIL:$avail"; exit 0 }
  $r = Await ($V::RequestVerificationAsync('${msg}')) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
  Write-Output "RESULT:$r"
} catch { Write-Output "ERROR:$($_.Exception.Message)" }
`;
}

function runPowerShell(script, { timeoutMs, execFileImpl = execFile } = {}) {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFileImpl(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, timeout: timeoutMs }, (err, stdout) => {
      resolve({ err, out: String(stdout || '').trim() });
    });
  });
}

function parseHello(out) {
  const line = String(out || '').split(/\r?\n/).reverse().find((l) => /^(AVAIL|RESULT|ERROR):/.test(l)) || '';
  const [kind, ...rest] = line.split(':');
  const value = rest.join(':').trim();
  if (kind === 'RESULT') return { status: value === 'Verified' ? 'verified' : value === 'Canceled' ? 'canceled' : 'failed', detail: value };
  if (kind === 'AVAIL') return { status: value === 'Available' ? 'available' : 'unavailable', detail: value };
  return { status: 'error', detail: value || 'no output' };
}

async function windowsHello({ mode = 'verify', message = 'ERP AI Browser 비밀번호 보관함을 열려면 본인 확인이 필요해요', platform = process.platform, execFileImpl } = {}) {
  if (platform !== 'win32') return { status: 'unavailable', detail: 'not windows' };
  const { out } = await runPowerShell(helloScript(mode === 'check' ? 'check' : 'verify', message), { timeoutMs: mode === 'check' ? 15000 : 120000, execFileImpl });
  return parseHello(out);
}

module.exports = { fetchMyContact, maskPhone, callIdentity, PhoneCheck, identityProvider, windowsHello, parseHello, helloScript };
