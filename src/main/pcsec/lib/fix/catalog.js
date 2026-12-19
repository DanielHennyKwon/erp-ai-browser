'use strict';
// 고치기 목록. 무엇을 바꾸는지, 되돌리는 법, 관리자 권한이 필요한지를 사용자에게 그대로 보여 줍니다.
// 실제 명령은 fixes/fix.ps1 에 고정되어 있고, 여기서 받은 값은 검사한 뒤에만 넘깁니다.

// 공유 이름: 금지 문자 없음, 1~80자, $ 로 끝나는 시스템 공유(ADMIN$, C$ 등)는 다루지 않음
const SHARE_NAME_RE = /^(?!.*\$$)[^"\\/\[\]:|<>+=;,?*\x00-\x1f]{1,80}$/;

const FIXES = {
  'SYS-03': { title: '백신 실시간 보호 켜기', kind: 'change', needsAdmin: true,
    what: 'Microsoft Defender 실시간 보호를 켭니다(Set-MpPreference -DisableRealtimeMonitoring $false).',
    risk: '낮음. 다른 백신을 쓰고 있다면 그 백신이 Defender를 다시 끌 수 있습니다.', undo: 'Windows 보안 → 바이러스 및 위협 방지 설정에서 끌 수 있습니다.' },
  'SYS-04': { title: '백신 서명 업데이트', kind: 'change', needsAdmin: true,
    what: 'Defender 서명을 지금 내려받습니다(Update-MpSignature). 인터넷 연결이 필요합니다.', risk: '낮음.', undo: '되돌릴 필요가 없습니다.' },
  'SYS-06': { title: '방화벽 켜기', kind: 'change', needsAdmin: true,
    what: '도메인·개인·공용 세 방화벽을 모두 켭니다(Set-NetFirewallProfile -Enabled True). 기존 허용 규칙은 그대로 둡니다.',
    risk: '보통. 방화벽을 일부러 꺼 둔 업무 프로그램(예: 사내 서버 프로그램)이 있으면 연결이 막힐 수 있습니다.', undo: '고치기 기록의 "이전 상태"대로 Windows 보안 → 방화벽에서 다시 끌 수 있습니다.' },
  'SYS-08': { title: '사용자 계정 컨트롤(UAC) 켜기', kind: 'change', needsAdmin: true, reboot: true,
    what: 'EnableLUA=1, ConsentPromptBehaviorAdmin=5(기본값), PromptOnSecureDesktop=1 로 바꿉니다. 다시 시작해야 적용됩니다.',
    risk: '낮음. 관리자 권한이 필요할 때마다 확인 창이 뜹니다.', undo: '고치기 기록에 이전 값이 남습니다. 같은 값으로 되돌리면 됩니다.' },
  'SYS-09': { title: '원치 않는 프로그램 차단 켜기', kind: 'change', needsAdmin: true,
    what: 'Defender PUA 차단을 켭니다(Set-MpPreference -PUAProtection Enabled).', risk: '낮음. 광고 끼운 무료 프로그램 설치가 막힐 수 있습니다.', undo: 'Set-MpPreference -PUAProtection Disabled' },
  'ACC-02': { title: '기본 계정 끄기', kind: 'change', needsAdmin: true,
    what: '기본 Guest 또는 Administrator 계정을 끕니다(Disable-LocalUser). 계정과 파일은 지우지 않습니다.',
    risk: 'Administrator를 끄는 경우: 다른 관리자 계정이 켜져 있어야만 실행합니다. 그 계정으로 지금 로그인해 있으면 실행하지 않습니다.', undo: 'Enable-LocalUser 로 다시 켤 수 있습니다.',
    validate(params) {
      if (!params || !['guest', 'administrator'].includes(params.account)) throw new Error('account 는 guest 또는 administrator 만 됩니다.');
      return { account: params.account };
    } },
  'ACC-04': { title: '자동 로그인 끄기', kind: 'change', needsAdmin: true,
    what: 'AutoAdminLogon 을 0 으로 바꾸고, 레지스트리에 평문으로 남은 DefaultPassword 값을 지웁니다.',
    risk: '다음 부팅부터 암호를 입력해야 합니다. 그 계정 암호를 아는지 먼저 확인하세요.', undo: '지운 암호 값은 되살리지 않습니다(보안상 기록하지 않음). 필요하면 netplwiz 로 다시 설정합니다.' },
  'ACC-05': { title: '화면 자동 잠금 10분', kind: 'change', needsAdmin: true,
    what: '10분 동안 쓰지 않으면 잠기도록 정책 값 InactivityTimeoutSecs=600 을 넣습니다. 다시 로그인하거나 다시 시작하면 적용됩니다.',
    risk: '낮음.', undo: '고치기 기록의 이전 값으로 되돌리거나 값을 지우면 됩니다.' },
  'NET-01A': { title: '원격 데스크톱에 네트워크 수준 인증(NLA) 켜기', kind: 'change', needsAdmin: true,
    what: 'RDP-Tcp 의 UserAuthentication=1 로 바꿉니다. 원격 데스크톱은 계속 켜져 있습니다.', risk: '아주 오래된 원격 접속 프로그램은 연결이 안 될 수 있습니다.', undo: 'UserAuthentication=0' },
  'NET-01B': { title: '원격 데스크톱 끄기', kind: 'change', needsAdmin: true,
    what: 'fDenyTSConnections=1 로 바꿔 이 PC로 들어오는 원격 데스크톱 접속을 막습니다.',
    risk: '집이나 다른 곳에서 이 PC에 원격으로 접속해 왔다면 더는 안 됩니다. 지금 원격으로 접속 중이면 실행하지 않습니다.', undo: '설정 → 시스템 → 원격 데스크톱에서 다시 켤 수 있습니다.' },
  'NET-03': { title: 'SMBv1 끄기', kind: 'change', needsAdmin: true,
    what: '파일 공유 서버의 SMBv1 을 끕니다(Set-SmbServerConfiguration -EnableSMB1Protocol $false).',
    risk: '2007년 이전 복합기·NAS 가 이 PC 공유 폴더에 못 들어올 수 있습니다.', undo: 'Set-SmbServerConfiguration -EnableSMB1Protocol $true' },
  'SHR-01': { title: '공유 폴더에서 Everyone 권한 빼기', kind: 'change', needsAdmin: true,
    what: '지정한 공유에서 Everyone 접근 권한을 뺍니다(Revoke-SmbShareAccess). 폴더 안 파일은 그대로입니다.',
    risk: '보통. Everyone 권한으로 이 공유를 쓰던 다른 PC·복합기는 접근이 막힙니다. 필요한 사람만 다시 추가하세요.', undo: '고치기 기록에 이전 권한 목록이 남습니다. Grant-SmbShareAccess 로 다시 줄 수 있습니다.',
    validate(params) {
      if (!params || typeof params.share !== 'string' || !SHARE_NAME_RE.test(params.share)) throw new Error('공유 이름이 올바르지 않습니다.');
      return { share: params.share };
    } },
  'BAK-02': { title: '랜섬웨어 보호 폴더 켜기', kind: 'change', needsAdmin: true,
    what: '제어된 폴더 액세스를 켭니다(Set-MpPreference -EnableControlledFolderAccess Enabled). 허용하지 않은 프로그램은 문서·바탕화면 폴더를 바꾸지 못합니다.',
    risk: '높음. 세무·회계 프로그램이 파일 저장을 못 할 수 있습니다. 먼저 한 PC에서 일주일 써 보고 넓히세요.', undo: 'Set-MpPreference -EnableControlledFolderAccess Disabled' },
  'OPEN-UPDATE': { title: 'Windows 업데이트 화면 열기', kind: 'open', needsAdmin: false, uri: 'ms-settings:windowsupdate', what: '설정의 Windows 업데이트 화면을 엽니다. 아무것도 바꾸지 않습니다.', risk: '없음.', undo: '-' },
  'OPEN-APPS': { title: '설치된 앱 화면 열기', kind: 'open', needsAdmin: false, uri: 'ms-settings:appsfeatures', what: '설정의 설치된 앱 화면을 엽니다. 아무것도 바꾸지 않습니다.', risk: '없음.', undo: '-' },
  'OPEN-DEFENDER': { title: 'Windows 보안 설정 열기', kind: 'open', needsAdmin: false, uri: 'windowsdefender://threatsettings', what: 'Windows 보안의 바이러스 및 위협 방지 설정을 엽니다. 아무것도 바꾸지 않습니다.', risk: '없음.', undo: '-' },
};

const FIX_ID_RE = /^[A-Z]{3,4}-[0-9A-Z]{2,6}$/;

function getFix(id) {
  if (typeof id !== 'string' || !FIX_ID_RE.test(id) || !Object.prototype.hasOwnProperty.call(FIXES, id)) throw new Error(`알 수 없는 고치기: ${id}`);
  return FIXES[id];
}

/** 넘어온 값을 검사해 허용된 것만 돌려줍니다. */
function validateParams(id, params) {
  const fix = getFix(id);
  if (fix.validate) return fix.validate(params);
  return {};
}

module.exports = { FIXES, getFix, validateParams, SHARE_NAME_RE };
