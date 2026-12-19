'use strict';
// 가상회사: 실제 사무소·고객 PC 대신 쓰는 시험·시연용 회사.
// 가상의 직원 PC 다섯 대를 만들고, PC마다 일부러 흔한 보안 문제를 심어 둡니다.
// - Windows 정보(facts)는 각 PC 설정을 글로 적은 것이고,
// - 파일 쪽(작업 폴더, .env, 인증서 사본, 브라우저 확장, AI 도구 설정)은 임시 폴더에 진짜 파일로 만듭니다.
// 토큰은 모두 가짜이며, 저장소에 토큰 모양 글자가 남지 않도록 실행할 때 조립합니다.
const fs = require('fs');
const path = require('path');

const COMPANY = { name: '가상회사 한빛세무회계', note: '모든 이름·자료·토큰은 지어낸 것입니다.' };

// 가짜 토큰(실행할 때 조립). 값은 의미 없는 반복 글자입니다.
const fake = {
  github: () => ['gh', 'p_'].join('') + 'FAKE'.repeat(9),
  anthropic: () => ['sk', '-ant-'].join('') + 'api03-' + 'fakefakefake'.repeat(3),
  aws: () => ['AK', 'IA'].join('') + 'FAKEFAKEFAKEFAKE',
  serviceRoleJwt: () => {
    const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ iss: 'supabase', role: 'service_role', ref: 'fakeproject' })}.${'f'.repeat(43)}`;
  },
  anonJwt: () => {
    const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ iss: 'supabase', role: 'anon', ref: 'fakeproject' })}.${'a'.repeat(43)}`;
  },
};

function w(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8'); }
function opensshKey(cipher) {
  const s = str => { const b = Buffer.from(str, 'latin1'); const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
  const body = Buffer.concat([Buffer.from('openssh-key-v1\0', 'latin1'), s(cipher), s(cipher === 'none' ? 'none' : 'bcrypt'), s(''), Buffer.alloc(16)]);
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${body.toString('base64')}\n-----END OPENSSH PRIVATE KEY-----\n`;
}
function extension(home, browserPath, id, manifest) {
  w(path.join(home, 'AppData', 'Local', ...browserPath, 'User Data', 'Default', 'Extensions', id, '1.0.0_0', 'manifest.json'), JSON.stringify(manifest));
}

// 기본(안전한) Windows 설정. PC마다 일부를 바꿔 문제를 심습니다.
function baseFacts(pcName, user, home, i) {
  const sid = `S-1-5-21-1000-2000-3000`;
  return {
    schema: 1, collectedAt: '2026-12-19T00:00:00.000Z', errors: {}, virtual: { company: COMPANY.name, pc: pcName },
    env: { isElevated: true, userName: user, userSid: `${sid}-${1001 + i}`, userProfile: home, localAppData: path.join(home, 'AppData', 'Local'), appData: path.join(home, 'AppData', 'Roaming'), documents: path.join(home, 'Documents'), desktop: path.join(home, 'Desktop'), sessionName: 'Console', psVersion: '5.1' },
    os: { caption: 'Microsoft Windows 11 Pro', version: '10.0.26200', build: '26200', ubr: 7462, editionId: 'Professional', displayVersion: '25H2', productType: 1 },
    hotfixes: [{ id: 'KB5070001', installedOn: '2026-12-10' }],
    defender: { amServiceEnabled: true, antivirusEnabled: true, realTimeProtectionEnabled: true, isTamperProtected: true, signatureAgeDays: 0 },
    defenderPrefs: { puaProtection: 1, controlledFolderAccess: 0 },
    avProducts: [{ name: 'Windows Defender', productState: 397568 }],
    firewall: [{ name: 'Domain', enabled: true }, { name: 'Private', enabled: true }, { name: 'Public', enabled: true }],
    bitlocker: { mountPoint: 'C:', protectionStatus: 'On', volumeStatus: 'FullyEncrypted', encryptionPercentage: 100 },
    uac: { enableLUA: 1, consentPromptBehaviorAdmin: 5, promptOnSecureDesktop: 1, inactivityTimeoutSecs: 600 },
    localUsers: [
      { name: 'Administrator', sid: `${sid}-500`, enabled: false, passwordRequired: true },
      { name: 'Guest', sid: `${sid}-501`, enabled: false, passwordRequired: false },
      { name: user, sid: `${sid}-${1001 + i}`, enabled: true, passwordRequired: true },
      { name: 'itadmin', sid: `${sid}-1100`, enabled: true, passwordRequired: true },
    ],
    admins: [{ name: `${pcName}\\itadmin`, sid: `${sid}-1100`, source: 'Local', objectClass: 'User' }],
    autologon: { autoAdminLogon: '0', hasDefaultPassword: false },
    screenLock: { screenSaveActive: '1', screenSaverIsSecure: '1', screenSaveTimeOut: '600' },
    rdp: { fDenyTSConnections: 1, userAuthentication: 1 },
    smb: { enableSMB1Protocol: false },
    shares: [{ name: 'ADMIN$', path: 'C:\\Windows', special: true, access: null }],
    installed: [{ name: '한컴오피스 2024', version: '13.0.0.1', publisher: 'Hancom' }, { name: 'WinRAR 7.13 (64-bit)', version: '7.13.0', publisher: 'win.rar GmbH' }],
    backup: { fileHistoryConfigured: false, documentsInOneDrive: true, desktopInOneDrive: true },
  };
}

/** 각 PC: 누가 쓰는지, 심은 문제, 점검이 꼭 찾아야 하는 항목(expect) */
const PCS = [
  {
    pc: 'HB-CEO', user: 'daepyo', role: '대표',
    plant(f, home) {
      f.os = { ...f.os, caption: 'Microsoft Windows 10 Pro', version: '10.0.19045', build: '19045', displayVersion: '22H2' };
      f.admins.push({ name: 'HB-CEO\\daepyo', sid: f.env.userSid, source: 'Local', objectClass: 'User' });
      f.autologon = { autoAdminLogon: '1', hasDefaultPassword: true };
      f.installed.push({ name: 'AnyDesk', version: '9.0.4', publisher: 'AnyDesk Software GmbH' });
      // 바탕화면에 공동인증서 사본
      w(path.join(home, 'Desktop', '인증서백업', 'NPKI', 'yessign', 'USER', 'cn=가상대표', 'signCert.der'), 'FAKE');
      w(path.join(home, 'Desktop', '인증서백업', 'NPKI', 'yessign', 'USER', 'cn=가상대표', 'signPri.key'), 'FAKE');
      extension(home, ['Google', 'Chrome'], 'fakeextcoupon000000000000000000', { name: '쇼핑 쿠폰 자동 적용', version: '2.4.1', manifest_version: 3, permissions: ['cookies', 'storage'], host_permissions: ['<all_urls>'] });
    },
    expect: { 'SYS-01': 'fail', 'ACC-01': 'warn', 'ACC-04': 'fail', 'NET-02': 'warn', 'SHR-02': 'warn', 'BRW-01': 'warn' },
  },
  {
    pc: 'HB-ACCT', user: 'gyeongri', role: '경리',
    plant(f, home) {
      f.shares.push({ name: '급여자료', path: 'D:\\급여자료', special: false, access: [{ account: 'Everyone', right: 'Full', type: 'Allow' }] });
      f.smb = { enableSMB1Protocol: true };
      f.firewall[2].enabled = false;
      f.installed.push({ name: 'MagicLine4NX', version: '1.0.0.26', publisher: 'DreamSecurity' }, { name: 'VestCert', version: '2.5.10', publisher: 'Yettiesoft' });
      f.screenLock = { screenSaveActive: '0', screenSaverIsSecure: '0', screenSaveTimeOut: '0' };
      f.uac.inactivityTimeoutSecs = null;
    },
    expect: { 'SHR-01': 'fail', 'NET-03': 'fail', 'SYS-06': 'fail', 'APP-02': 'fail', 'ACC-05': 'warn' },
  },
  {
    pc: 'HB-TAX1', user: 'semu1', role: '세무 담당',
    plant(f, home) {
      f.defender = { ...f.defender, realTimeProtectionEnabled: false, signatureAgeDays: 15, isTamperProtected: false };
      f.hotfixes = [{ id: 'KB5050000', installedOn: '2026-08-01' }];
      f.backup = { fileHistoryConfigured: false, documentsInOneDrive: false, desktopInOneDrive: false };
      f.installed.push({ name: '7-Zip 23.01 (x64)', version: '23.01', publisher: 'Igor Pavlov' }, { name: 'ChatGPT', version: '1.2025.300', publisher: 'OpenAI' });
      w(path.join(home, 'Documents', '고객자료', '2026_부가세', '매출장_가상.xlsx.txt'), '가상 매출 자료(내용 없음)');
    },
    expect: { 'SYS-02': 'fail', 'SYS-03': 'fail', 'SYS-04': 'fail', 'SYS-05': 'warn', 'APP-01': 'fail', 'BAK-01': 'warn', 'AI-01': 'info' },
  },
  {
    pc: 'HB-DEV', user: 'oeju', role: '외주 개발자(ERP 유지보수)',
    plant(f, home) {
      f.rdp = { fDenyTSConnections: 0, userAuthentication: 0 };
      const repo = path.join(home, 'source', 'virtual-erp');
      w(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      w(path.join(repo, '.gitignore'), 'node_modules/\n');
      w(path.join(repo, '.env'), `SUPABASE_URL=https://fakeproject.supabase.co\nSUPABASE_SERVICE_ROLE_KEY=${fake.serviceRoleJwt()}\nSUPABASE_ANON_KEY=${fake.anonJwt()}\n`);
      w(path.join(repo, 'scripts', 'deploy.ps1'), `$token = "${fake.github()}"\n`);
      w(path.join(repo, '.env.example'), 'SUPABASE_SERVICE_ROLE_KEY=\n');
      w(path.join(home, '.ssh', 'id_ed25519'), opensshKey('none'));
      w(path.join(home, '.ssh', 'id_ed25519.pub'), 'ssh-ed25519 AAAA fake');
      w(path.join(home, '.git-credentials'), `https://oeju:${fake.github()}@github.com\n`);
      w(path.join(home, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'github-mcp'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: fake.github() } } } }));
      w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }));
    },
    expect: { 'NET-01': 'fail', 'SEC-01': 'fail', 'SEC-02': 'fail', 'SEC-03': 'warn', 'SEC-04': 'fail', 'SEC-05': 'fail' },
  },
  {
    pc: 'HB-NEW', user: 'sinip', role: '신입(모범 PC)',
    plant(f, home) {
      const repo = path.join(home, 'source', 'study');
      w(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      w(path.join(repo, '.gitignore'), '.env\nnode_modules/\n');
      w(path.join(repo, '.env'), 'APP_MODE=dev\n');
      w(path.join(home, '.ssh', 'id_ed25519'), opensshKey('aes256-ctr'));
      extension(home, ['Naver', 'Naver Whale'], 'fakeextpdf00000000000000000000', { name: 'PDF 뷰어', version: '1.0', manifest_version: 3, permissions: ['storage'] });
    },
    expect: { 'SYS-01': 'pass', 'SEC-01': 'warn', 'SEC-02': 'pass', 'SEC-03': 'pass', 'BRW-01': 'pass', 'SHR-01': 'pass', 'NET-01': 'pass' },
  },
];

/** rootDir 아래에 가상회사 PC 다섯 대의 사용자 폴더를 만들고 각 PC의 Windows 정보를 돌려줍니다. */
function buildCompany(rootDir) {
  fs.mkdirSync(rootDir, { recursive: true });
  return PCS.map((p, i) => {
    const home = path.join(rootDir, p.pc, 'Users', p.user);
    for (const d of ['Desktop', 'Documents', 'Downloads']) fs.mkdirSync(path.join(home, d), { recursive: true });
    const facts = baseFacts(p.pc, p.user, home, i);
    p.plant(facts, home);
    return { pc: p.pc, role: p.role, user: p.user, home, facts, expect: p.expect };
  });
}

module.exports = { COMPANY, PCS, buildCompany, fake };
