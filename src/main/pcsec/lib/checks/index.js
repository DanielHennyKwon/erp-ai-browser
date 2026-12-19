'use strict';
// 점검 규칙. 수집한 사실(facts)만 보고 판정합니다. 여기서는 아무것도 바꾸지 않습니다.
const { compareVersions, parts } = require('../version');
const osSupport = require('../data/os-support.json');
const vulnData = require('../data/vulnerable-software.json');

const PASS = 'pass', WARN = 'warn', FAIL = 'fail', UNKNOWN = 'unknown', INFO = 'info';

function r(status, summary, extra = {}) { return { status, summary, details: [], fixes: [], ...extra }; }
function missing(ctx, section) {
  const e = ctx.win.errors && ctx.win.errors[section];
  if (e && e.kind === 'needsAdmin') return r(UNKNOWN, '관리자 권한으로 실행해야 읽을 수 있습니다.');
  return r(UNKNOWN, e ? `읽지 못했습니다: ${e.message}` : '이 PC에서 정보를 읽지 못했습니다.');
}
function daysBetween(a, b) { return Math.floor((b - a) / 86400000); }
const isWin10 = os => os && Number(os.build) < 22000;
const builtinSid = (sid, rid) => typeof sid === 'string' && sid.startsWith('S-1-5-21-') && sid.endsWith('-' + rid);

const CHECKS = [
  {
    id: 'SYS-01', area: '시스템', title: 'Windows 판과 지원 기간',
    evaluate(ctx) {
      const os = ctx.win.os; if (!os) return missing(ctx, 'os');
      const today = ctx.now.toISOString().slice(0, 10);
      if (/Server/i.test(os.editionId || '') || /Server/i.test(os.caption || '') || Number(os.productType) > 1) {
        return r(INFO, `Windows Server(${os.caption || os.editionId}, 빌드 ${os.build})입니다. 서버는 사무실 PC와 지원 기간이 달라 이 점검에서는 판정하지 않습니다.`);
      }
      if (isWin10(os)) {
        return r(FAIL, `Windows 10은 ${osSupport.windows10.end}에 지원이 끝났습니다. 확장 보안 업데이트(ESU)에 가입하지 않았다면 보안 업데이트를 받지 못합니다.`,
          { details: [`판: ${os.caption || 'Windows 10'} (빌드 ${os.build})`, `ESU 가입 시 개인 ${osSupport.windows10.esuConsumerEnd}, 기업 ${osSupport.windows10.esuCommercialEnd}까지`], guide: 'Windows 11로 올리거나 PC 교체를 계획하세요.' });
      }
      const row = osSupport.windows11[String(os.build)];
      if (!row) return r(INFO, `Windows 11 빌드 ${os.build}의 지원 종료일 자료가 없습니다. 판 자료를 새로 받아야 합니다.`);
      const enterprise = /Enterprise|Education/i.test(os.editionId || '');
      const end = enterprise ? row.enterpriseEdu : row.homePro;
      const label = `Windows 11 ${row.name} (${os.editionId || '판 모름'}), 지원 종료 ${end}`;
      if (end < today) return r(FAIL, `${label}: 지원이 끝나 보안 업데이트가 오지 않습니다.`, { guide: 'Windows 업데이트에서 기능 업데이트(새 판)를 설치하세요.', fixes: [{ fixId: 'OPEN-UPDATE' }] });
      const left = daysBetween(new Date(today), new Date(end));
      if (left < 60) return r(WARN, `${label}: ${left}일 뒤 지원이 끝납니다.`, { fixes: [{ fixId: 'OPEN-UPDATE' }] });
      return r(PASS, label);
    },
  },
  {
    id: 'SYS-02', area: '시스템', title: '최근 업데이트 설치',
    evaluate(ctx) {
      const hf = ctx.win.hotfixes; if (!hf) return missing(ctx, 'hotfixes');
      if (!hf.length) return r(WARN, '설치된 업데이트 기록을 찾지 못했습니다.', { fixes: [{ fixId: 'OPEN-UPDATE' }] });
      const last = hf.map(h => h.installedOn).sort().pop();
      const age = daysBetween(new Date(last), ctx.now);
      const s = `마지막 업데이트 설치일 ${last} (${age}일 전)`;
      if (age > 90) return r(FAIL, s, { fixes: [{ fixId: 'OPEN-UPDATE' }] });
      if (age > 45) return r(WARN, s, { fixes: [{ fixId: 'OPEN-UPDATE' }] });
      return r(PASS, s);
    },
  },
  {
    id: 'SYS-03', area: '시스템', title: '백신 실시간 보호',
    evaluate(ctx) {
      const d = ctx.win.defender, av = ctx.win.avProducts || [];
      const others = av.filter(p => !/Windows Defender|Microsoft Defender/i.test(p.name) && ((p.productState >> 12) & 0xF) === 1);
      if (d && d.realTimeProtectionEnabled) return r(PASS, 'Microsoft Defender 실시간 보호가 켜져 있습니다.');
      if (others.length) return r(PASS, `다른 백신이 켜져 있습니다: ${others.map(o => o.name).join(', ')}`);
      if (!d && !ctx.win.avProducts) return missing(ctx, 'defender');
      return r(FAIL, '실시간으로 지켜 주는 백신이 없습니다.', { fixes: d ? [{ fixId: 'SYS-03' }] : [] });
    },
  },
  {
    id: 'SYS-04', area: '시스템', title: '백신 서명 날짜',
    evaluate(ctx) {
      const d = ctx.win.defender; if (!d) return missing(ctx, 'defender');
      if (!d.realTimeProtectionEnabled && (ctx.win.avProducts || []).some(p => !/Defender/i.test(p.name))) return r(INFO, '다른 백신을 쓰고 있어 Defender 서명은 보지 않습니다.');
      const age = Number(d.signatureAgeDays);
      if (!Number.isFinite(age)) return r(UNKNOWN, '서명 날짜를 읽지 못했습니다.');
      if (age > 7) return r(FAIL, `백신 서명이 ${age}일 지났습니다.`, { fixes: [{ fixId: 'SYS-04' }] });
      if (age > 3) return r(WARN, `백신 서명이 ${age}일 지났습니다.`, { fixes: [{ fixId: 'SYS-04' }] });
      return r(PASS, `백신 서명이 최신입니다(${age}일 전).`);
    },
  },
  {
    id: 'SYS-05', area: '시스템', title: '백신 변조 방지',
    evaluate(ctx) {
      const d = ctx.win.defender; if (!d) return missing(ctx, 'defender');
      if (d.isTamperProtected) return r(PASS, '변조 방지가 켜져 있습니다.');
      return r(WARN, '변조 방지가 꺼져 있어 악성 프로그램이 백신을 끌 수 있습니다.', { guide: 'Windows 보안 → 바이러스 및 위협 방지 → 설정 관리 → 변조 보호를 켜세요. (이 설정은 Windows가 프로그램으로 바꾸는 것을 막아 두어 직접 켜야 합니다.)', fixes: [{ fixId: 'OPEN-DEFENDER' }] });
    },
  },
  {
    id: 'SYS-06', area: '시스템', title: '방화벽',
    evaluate(ctx) {
      const fw = ctx.win.firewall; if (!fw) return missing(ctx, 'firewall');
      const off = fw.filter(p => !p.enabled).map(p => p.name);
      if (!off.length) return r(PASS, '도메인·개인·공용 방화벽이 모두 켜져 있습니다.');
      return r(FAIL, `꺼진 방화벽: ${off.join(', ')}`, { fixes: [{ fixId: 'SYS-06' }] });
    },
  },
  {
    id: 'SYS-07', area: '시스템', title: '디스크 암호화(BitLocker)',
    evaluate(ctx) {
      const b = ctx.win.bitlocker; if (!b) return missing(ctx, 'bitlocker');
      if (/^On$/i.test(b.protectionStatus) || b.protectionStatus === '1') return r(PASS, `시스템 드라이브(${b.mountPoint})가 암호화되어 있습니다.`);
      return r(WARN, `시스템 드라이브(${b.mountPoint})가 암호화되어 있지 않습니다. PC나 디스크를 잃어버리면 고객 자료를 그대로 읽을 수 있습니다.`,
        { guide: '설정 → 개인 정보 및 보안 → 장치 암호화(또는 BitLocker 관리)에서 켜세요. 켜기 전에 복구 키를 Microsoft 계정이나 종이로 따로 보관해야 합니다. 복구 키를 잃으면 자료를 되살릴 수 없어 이 프로그램이 대신 켜지 않습니다.' });
    },
  },
  {
    id: 'SYS-08', area: '시스템', title: '사용자 계정 컨트롤(UAC)',
    evaluate(ctx) {
      const u = ctx.win.uac; if (!u) return missing(ctx, 'uac');
      if (Number(u.enableLUA) === 0) return r(FAIL, 'UAC가 꺼져 있어 프로그램이 묻지 않고 관리자 권한을 얻습니다.', { fixes: [{ fixId: 'SYS-08' }] });
      if (Number(u.consentPromptBehaviorAdmin) === 0) return r(FAIL, '관리자 권한을 묻지 않고 올리는 설정입니다.', { fixes: [{ fixId: 'SYS-08' }] });
      if (Number(u.promptOnSecureDesktop) === 0) return r(WARN, 'UAC 확인 창이 보안 데스크톱에 뜨지 않습니다.', { fixes: [{ fixId: 'SYS-08' }] });
      return r(PASS, 'UAC가 켜져 있습니다.');
    },
  },
  {
    id: 'SYS-09', area: '시스템', title: '원치 않는 프로그램 차단(PUA)',
    evaluate(ctx) {
      const p = ctx.win.defenderPrefs; if (!p) return missing(ctx, 'defenderPrefs');
      if (p.puaProtection === 1) return r(PASS, '원치 않는 프로그램 차단이 켜져 있습니다.');
      return r(WARN, p.puaProtection === 2 ? '감사 모드(기록만)입니다.' : '원치 않는 프로그램 차단이 꺼져 있습니다.', { fixes: [{ fixId: 'SYS-09' }] });
    },
  },
  {
    id: 'ACC-01', area: '계정', title: '매일 쓰는 계정의 관리자 여부',
    evaluate(ctx) {
      const a = ctx.win.admins, env = ctx.win.env || {}; if (!a) return missing(ctx, 'admins');
      const me = a.some(m => m.sid && m.sid === env.userSid);
      if (!me) return r(PASS, '지금 계정은 일반 사용자 계정입니다.');
      return r(WARN, '지금 계정이 관리자입니다. 악성 프로그램이 실행되면 PC 전체를 바꿀 수 있습니다.',
        { guide: '관리자 계정을 하나 따로 두고, 매일 쓰는 계정은 일반 사용자로 바꾸는 것이 좋습니다. 계정을 잘못 바꾸면 PC에 들어가지 못할 수 있어 자동으로 바꾸지 않습니다.' });
    },
  },
  {
    id: 'ACC-02', area: '계정', title: '기본 Administrator·Guest 계정',
    evaluate(ctx) {
      const u = ctx.win.localUsers; if (!u) return missing(ctx, 'localUsers');
      const admin = u.find(x => builtinSid(x.sid, 500)), guest = u.find(x => builtinSid(x.sid, 501));
      const fixes = [], details = [];
      if (guest && guest.enabled) { details.push(`Guest 계정 켜짐(${guest.name})`); fixes.push({ fixId: 'ACC-02', params: { account: 'guest' } }); }
      if (admin && admin.enabled) { details.push(`기본 Administrator 계정 켜짐(${admin.name})`); fixes.push({ fixId: 'ACC-02', params: { account: 'administrator' } }); }
      if (!details.length) return r(PASS, '기본 Administrator와 Guest 계정이 꺼져 있습니다.');
      return r(guest && guest.enabled ? FAIL : WARN, details.join(', '), { fixes });
    },
  },
  {
    id: 'ACC-03', area: '계정', title: '암호 없는 계정',
    evaluate(ctx) {
      const u = ctx.win.localUsers; if (!u) return missing(ctx, 'localUsers');
      const bad = u.filter(x => x.enabled && x.passwordRequired === false && !builtinSid(x.sid, 501));
      if (!bad.length) return r(PASS, '켜진 계정은 모두 암호가 필요합니다.');
      return r(FAIL, `암호 없이 들어갈 수 있는 계정: ${bad.map(b => b.name).join(', ')}`, { guide: '설정 → 계정 → 로그인 옵션에서 암호나 PIN을 정하세요.' });
    },
  },
  {
    id: 'ACC-04', area: '계정', title: '자동 로그인',
    evaluate(ctx) {
      const a = ctx.win.autologon; if (!a) return missing(ctx, 'autologon');
      if (a.autoAdminLogon === '1' && a.hasDefaultPassword) return r(FAIL, '자동 로그인이 켜져 있고 암호가 레지스트리에 그대로 저장되어 있습니다.', { fixes: [{ fixId: 'ACC-04' }] });
      if (a.autoAdminLogon === '1') return r(WARN, '자동 로그인이 켜져 있어 PC를 켜기만 하면 누구나 들어갑니다.', { fixes: [{ fixId: 'ACC-04' }] });
      if (a.hasDefaultPassword) return r(WARN, '쓰지 않는 자동 로그인 암호가 레지스트리에 남아 있습니다.', { fixes: [{ fixId: 'ACC-04' }] });
      return r(PASS, '자동 로그인이 꺼져 있습니다.');
    },
  },
  {
    id: 'ACC-05', area: '계정', title: '화면 자동 잠금',
    evaluate(ctx) {
      const u = ctx.win.uac || {}, s = ctx.win.screenLock || {};
      const policy = Number(u.inactivityTimeoutSecs);
      if (Number.isFinite(policy) && policy > 0) {
        return policy <= 900 ? r(PASS, `${Math.round(policy / 60)}분 동안 쓰지 않으면 잠깁니다.`) : r(WARN, `${Math.round(policy / 60)}분 뒤에야 잠깁니다.`, { fixes: [{ fixId: 'ACC-05' }] });
      }
      const t = Number(s.screenSaveTimeOut);
      if (s.screenSaveActive === '1' && s.screenSaverIsSecure === '1' && t > 0 && t <= 900) return r(PASS, `화면 보호기가 ${Math.round(t / 60)}분 뒤 잠급니다.`);
      return r(WARN, '자리를 비워도 화면이 자동으로 잠기지 않습니다(또는 15분 넘게 걸립니다).', { fixes: [{ fixId: 'ACC-05' }] });
    },
  },
  {
    id: 'NET-01', area: '원격·네트워크', title: '원격 데스크톱',
    evaluate(ctx) {
      const d = ctx.win.rdp; if (!d) return missing(ctx, 'rdp');
      if (Number(d.fDenyTSConnections) !== 0) return r(PASS, '원격 데스크톱이 꺼져 있습니다.');
      if (Number(d.userAuthentication) === 0) return r(FAIL, '원격 데스크톱이 켜져 있고 네트워크 수준 인증(NLA)이 꺼져 있습니다.', { fixes: [{ fixId: 'NET-01A' }, { fixId: 'NET-01B' }] });
      return r(WARN, '원격 데스크톱이 켜져 있습니다. 쓰지 않으면 끄는 것이 좋습니다.', { fixes: [{ fixId: 'NET-01B' }] });
    },
  },
  {
    id: 'NET-02', area: '원격·네트워크', title: '원격 제어 프로그램',
    evaluate(ctx) {
      const inst = ctx.win.installed; if (!inst) return missing(ctx, 'installed');
      const hits = inst.filter(p => vulnData.remoteTools.some(t => p.name.toLowerCase().includes(t.toLowerCase())));
      if (!hits.length) return r(PASS, '알려진 원격 제어 프로그램이 없습니다.');
      return r(WARN, `원격 제어 프로그램이 설치되어 있습니다: ${hits.map(h => h.name).join(', ')}`,
        { guide: '사칭 전화로 설치를 유도하는 일이 많습니다. 직접 설치했고 지금 쓰는 것인지 확인하고, 아니면 지우세요.', fixes: [{ fixId: 'OPEN-APPS' }] });
    },
  },
  {
    id: 'NET-03', area: '원격·네트워크', title: '옛 파일 공유(SMBv1)',
    evaluate(ctx) {
      const s = ctx.win.smb; if (!s) return missing(ctx, 'smb');
      if (s.enableSMB1Protocol) return r(FAIL, 'SMBv1이 켜져 있습니다. 랜섬웨어(워너크라이 등)가 퍼진 통로입니다.', { fixes: [{ fixId: 'NET-03' }] });
      return r(PASS, 'SMBv1이 꺼져 있습니다.');
    },
  },
  {
    id: 'SHR-01', area: '공유·인증서', title: '공유 폴더 권한',
    evaluate(ctx) {
      const sh = ctx.win.shares; if (!sh) return missing(ctx, 'shares');
      const user = sh.filter(s => !s.special && !/\$$/.test(s.name));
      if (!user.length) return r(PASS, '공유 중인 폴더가 없습니다.');
      const open = user.filter(s => (s.access || []).some(a => /^(Everyone|모든 사용자|Guest|게스트)$/i.test(a.account.split('\\').pop()) && /Allow|허용/i.test(a.type)));
      const unread = user.filter(s => s.access === null);
      if (open.length) return r(FAIL, `누구나 들어올 수 있는 공유: ${open.map(s => `${s.name}(${s.path})`).join(', ')}`, { fixes: open.map(s => ({ fixId: 'SHR-01', params: { share: s.name } })) });
      if (unread.length) return r(UNKNOWN, `공유 ${unread.length}개의 권한은 관리자 권한으로 실행해야 읽을 수 있습니다.`);
      return r(INFO, `공유 중인 폴더 ${user.length}개(Everyone 권한 없음): ${user.map(s => s.name).join(', ')}`);
    },
  },
  {
    id: 'SHR-02', area: '공유·인증서', title: '공동인증서(NPKI) 사본',
    evaluate(ctx) {
      const f = ctx.files; if (!f) return r(UNKNOWN, '파일 점검을 하지 않았습니다.');
      if (!f.npkiCopies.length) return r(PASS, '바탕화면·문서·클라우드·공유 폴더에서 인증서 사본을 찾지 못했습니다.');
      const viaShare = f.npkiCopies.some(c => c.viaShare);
      return r(viaShare ? FAIL : WARN, `인증서 사본이 ${f.npkiCopies.length}곳에 있습니다.`,
        { details: f.npkiCopies.map(c => c.path + (c.viaShare ? ' (공유 폴더)' : '')), guide: '인증서 파일(signCert.der, signPri.key)은 USB나 기본 위치(LocalLow\\NPKI)에만 두고, 바탕화면·클라우드·공유 폴더의 사본은 지우세요. 홈택스·은행 인증서가 새면 대리 신고·이체에 쓰입니다.' });
    },
  },
  {
    id: 'SEC-01', area: '비밀값·AI', title: '작업 폴더의 비밀값 파일',
    evaluate(ctx) {
      const f = ctx.files; if (!f) return r(UNKNOWN, '파일 점검을 하지 않았습니다.');
      const list = f.secretFiles;
      if (!list.length) return r(PASS, '작업 폴더에서 .env·개인키·인증서 묶음 파일을 찾지 못했습니다.');
      const exposed = list.filter(x => x.inRepo && x.ignored === false);
      const details = list.map(x => `${x.path} — ${x.kind}${x.inRepo ? (x.ignored ? ' (저장소 안, 무시 목록에 있음)' : ' (저장소 안, 무시 목록에 없음!)') : ''}`);
      return r(exposed.length ? FAIL : WARN, exposed.length ? `저장소에 올라갈 수 있는 비밀값 파일 ${exposed.length}개를 포함해 ${list.length}개를 찾았습니다.` : `비밀값 파일 ${list.length}개를 찾았습니다.`,
        { details, guide: '.gitignore에 .env를 넣고, 쓰지 않는 키는 지우세요. 이미 저장소에 올라간 키는 발급한 곳에서 폐기·재발급해야 합니다.' });
    },
  },
  {
    id: 'SEC-02', area: '비밀값·AI', title: '파일 안의 토큰',
    evaluate(ctx) {
      const f = ctx.files; if (!f) return r(UNKNOWN, '파일 점검을 하지 않았습니다.');
      if (!f.tokenHits.length) return r(PASS, '알려진 모양의 토큰을 찾지 못했습니다.', { details: f.stats && f.stats.truncated ? ['파일이 많아 일부만 훑었습니다.'] : [] });
      const severe = f.tokenHits.some(h => /service_role|AWS|GitHub|Anthropic|OpenAI|개인키/.test(h.kind));
      return r(severe ? FAIL : WARN, `토큰 모양 문자열 ${f.tokenHits.length}곳을 찾았습니다. (값은 보이지 않게 위치만 적습니다)`,
        { details: f.tokenHits.slice(0, 50).map(h => `${h.path}:${h.line} — ${h.kind}`), guide: '코드나 문서에 넣은 키는 환경변수나 비밀 저장소로 옮기고, 공유된 적이 있으면 폐기·재발급하세요.' });
    },
  },
  {
    id: 'SEC-03', area: '비밀값·AI', title: 'SSH 개인키 암호',
    evaluate(ctx) {
      const f = ctx.files; if (!f) return r(UNKNOWN, '파일 점검을 하지 않았습니다.');
      if (!f.sshKeys.length) return r(PASS, 'SSH 개인키가 없습니다.');
      const open = f.sshKeys.filter(k => k.encrypted === false);
      if (!open.length) return r(PASS, `SSH 개인키 ${f.sshKeys.length}개 모두 암호로 잠겨 있습니다.`);
      return r(WARN, `암호 없는 SSH 개인키 ${open.length}개`, { details: open.map(k => k.path), guide: 'ssh-keygen -p -f <키 파일> 로 암호를 걸 수 있습니다. 서버·GitHub 접속 키라 직접 하세요.' });
    },
  },
  {
    id: 'SEC-04', area: '비밀값·AI', title: '평문으로 저장된 자격 증명',
    evaluate(ctx) {
      const f = ctx.files; if (!f) return r(UNKNOWN, '파일 점검을 하지 않았습니다.');
      if (!f.plainCreds.length) return r(PASS, 'Git·npm·AWS·AI 도구 설정에서 평문 토큰을 찾지 못했습니다.');
      const fail = f.plainCreds.some(c => c.severity === 'fail');
      return r(fail ? FAIL : WARN, `평문 자격 증명 ${f.plainCreds.length}곳`,
        { details: f.plainCreds.map(c => `${c.path} — ${c.kind}${c.servers ? ` (${c.servers.join(', ')})` : ''}`), guide: 'Git은 자격 증명 관리자(manager)를 쓰고, AI 도구 연결 설정의 토큰은 꼭 필요한 권한만 가진 것으로 바꾸세요. 이 파일들은 악성 프로그램이 가장 먼저 노립니다.' });
    },
  },
  {
    id: 'SEC-05', area: '비밀값·AI', title: 'AI 코딩 도구 권한 설정',
    evaluate(ctx) {
      const f = ctx.files; if (!f) return r(UNKNOWN, '파일 점검을 하지 않았습니다.');
      if (!f.aiAgentSettings.length) return r(PASS, 'AI 코딩 도구가 확인 없이 명령을 실행하는 설정은 없습니다.');
      const fail = f.aiAgentSettings.some(s => s.severity === 'fail');
      return r(fail ? FAIL : WARN, 'AI 코딩 도구가 사람 확인 없이 명령을 실행할 수 있게 설정되어 있습니다.',
        { details: f.aiAgentSettings.map(s => `${s.path} — ${s.issue}`), guide: '웹 페이지나 문서에 숨긴 지시로 AI가 위험한 명령을 실행할 수 있습니다. 확인 모드로 되돌리세요.' });
    },
  },
  {
    id: 'BRW-01', area: '브라우저', title: '브라우저 확장 권한',
    evaluate(ctx) {
      const f = ctx.files; if (!f) return r(UNKNOWN, '파일 점검을 하지 않았습니다.');
      const risky = f.extensions.filter(e => e.risky.length);
      if (!f.extensions.length) return r(PASS, '설치된 확장이 없습니다.');
      if (!risky.length) return r(PASS, `확장 ${f.extensions.length}개, 넓은 권한을 가진 것은 없습니다.`);
      return r(WARN, `확장 ${f.extensions.length}개 중 ${risky.length}개가 넓은 권한을 가집니다.`,
        { details: risky.map(e => `${e.browser} ${e.profile}: ${e.name} ${e.version} — ${e.risky.join(', ')}`), guide: '모든 사이트를 읽는 확장은 홈택스·은행·메일 화면도 읽을 수 있습니다. 쓰지 않거나 모르는 확장은 브라우저의 확장 관리 화면에서 지우세요.' });
    },
  },
  {
    id: 'BAK-01', area: '백업', title: '백업',
    evaluate(ctx) {
      const b = ctx.win.backup; if (!b) return missing(ctx, 'backup');
      const ways = [];
      if (b.fileHistoryConfigured) ways.push('파일 히스토리');
      if (b.documentsInOneDrive || b.desktopInOneDrive) ways.push('OneDrive 폴더 백업');
      if (ways.length) return r(PASS, `백업 흔적: ${ways.join(', ')}`, { details: ['동기화는 랜섬웨어로 암호화된 파일도 함께 올립니다. 버전 기록이나 오프라인 백업이 따로 있는지 확인하세요.'] });
      return r(WARN, '이 PC에서 백업 흔적을 찾지 못했습니다.', { guide: '외장 디스크 백업이나 NAS·클라우드 백업을 쓰고 있다면 괜찮습니다. 없다면 파일 히스토리나 OneDrive 폴더 백업을 켜세요.' });
    },
  },
  {
    id: 'BAK-02', area: '백업', title: '랜섬웨어 보호 폴더',
    evaluate(ctx) {
      const p = ctx.win.defenderPrefs; if (!p) return missing(ctx, 'defenderPrefs');
      if (p.controlledFolderAccess === 1) return r(PASS, '제어된 폴더 액세스가 켜져 있습니다.');
      return r(INFO, '제어된 폴더 액세스(랜섬웨어 보호)가 꺼져 있습니다. 켜면 허용하지 않은 프로그램이 문서 폴더를 못 바꿉니다.', { fixes: [{ fixId: 'BAK-02' }] });
    },
  },
  {
    id: 'APP-01', area: '프로그램', title: '취약하거나 지원 끝난 프로그램',
    evaluate(ctx) { return vulnCheck(ctx, vulnData.general); },
  },
  {
    id: 'APP-02', area: '프로그램', title: '국내 보안 모듈 취약 판',
    evaluate(ctx) { return vulnCheck(ctx, vulnData.korean); },
  },
  {
    id: 'AI-01', area: '비밀값·AI', title: '설치된 AI 도구',
    evaluate(ctx) {
      const inst = ctx.win.installed || [];
      const apps = inst.filter(p => vulnData.aiTools.some(t => new RegExp(`\\b${t}\\b`, 'i').test(p.name))).map(p => p.name);
      const dirs = (ctx.files && ctx.files.aiConfigDirs) || [];
      if (!apps.length && !dirs.length) return r(INFO, '설치된 AI 도구를 찾지 못했습니다.');
      return r(INFO, `AI 도구 ${apps.length + dirs.length}개를 찾았습니다. 회사 계정으로 쓰는지, 고객 자료를 넣지 않는 규칙이 있는지 확인하세요(확인 ②).`,
        { details: [...apps, ...dirs.map(d => `설정 폴더 ~/${d}`)] });
    },
  },
];

function java8Old(item) {
  // "Java 8 Update 381" 처럼 이름에 업데이트 번호가 있습니다. 401 미만이면 오래된 판으로 봅니다.
  const m = /Update (\d+)/.exec(item.name);
  return !!m && Number(m[1]) < 401;
}

function vulnCheck(ctx, rules) {
  const inst = ctx.win.installed; if (!inst) return missing(ctx, 'installed');
  const hits = [];
  for (const rule of rules) {
    const re = new RegExp(rule.match, 'i');
    for (const p of inst) {
      if (!re.test(p.name)) continue;
      let bad = false;
      if (rule.versionRule === 'java8-update-lt-401') bad = java8Old(p);
      else if (rule.fixedIn === null) bad = true;
      else bad = parts(p.version).length > 0 && compareVersions(p.version, rule.fixedIn) < 0;
      if (bad) hits.push(`${p.name} ${p.version || ''} — ${rule.why}${rule.fixedIn ? ` (${rule.fixedIn} 이상으로)` : ''}${rule.unverified ? ' [기준 판 확인 필요]' : ''}`);
    }
  }
  if (!hits.length) return r(PASS, '알려진 취약 판이 설치되어 있지 않습니다.');
  return r(FAIL, `업데이트하거나 지워야 할 프로그램 ${hits.length}개`, { details: hits, fixes: [{ fixId: 'OPEN-APPS' }], guide: '제조사 사이트에서 최신 판을 받거나, 쓰지 않으면 지우세요.' });
}

const MANUAL = [
  { id: 'MAN-01', title: '송금·계좌 변경 메일은 전화로 다시 확인하나요?', why: 'AI로 만든 사칭 메일이 거래처 말투까지 흉내 냅니다.' },
  { id: 'MAN-02', title: '개인 AI 계정에 고객 자료를 넣지 않는 규칙이 있나요?', why: '무료·개인 계정은 입력 내용이 학습이나 외부 보관에 쓰일 수 있습니다.' },
  { id: 'MAN-03', title: '비밀번호를 메신저·메일로 주고받지 않나요?', why: '메신저 계정이 털리면 비밀번호도 함께 샙니다.' },
  { id: 'MAN-04', title: 'USB로 고객 자료를 들고 나가는 규칙이 있나요?', why: '분실이 가장 흔한 유출 경로입니다.' },
  { id: 'MAN-05', title: '퇴사자 계정·공유 폴더·클라우드 권한을 회수하나요?', why: '남은 권한이 가장 쉬운 침입 경로입니다.' },
  { id: 'MAN-06', title: '백업을 실제로 되살려 본 적이 있나요?', why: '되살릴 수 없는 백업은 백업이 아닙니다.' },
];

module.exports = { CHECKS, MANUAL, STATUS: { PASS, WARN, FAIL, UNKNOWN, INFO } };
