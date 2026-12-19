'use strict';
// 파일을 읽어서 하는 점검들(비밀값, SSH 키, 평문 자격 증명, AI 도구 설정, 공동인증서 사본, 브라우저 확장).
// 읽기만 합니다. 찾은 비밀값은 결과에 담지 않고 파일 위치·종류·줄 번호만 담습니다.
const fs = require('fs');
const path = require('path');
const { findSecrets, looksSecret } = require('../secrets');

const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'AppData', '$Recycle.Bin', '.cache', '.npm', '.gradle',
  '.m2', '.nuget', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', '.nuxt', 'target', 'bin', 'obj', '.vs', '.idea']);
const TEXT_EXT = new Set(['.env', '.txt', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.ps1', '.psm1', '.sh', '.bat', '.cmd',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.config', '.properties', '.xml', '.md', '.sql', '.cs', '.java', '.go', '.rb', '.php', '.tf', '.tfvars']);
const SECRET_FILE_RULES = [
  { kind: '.env 파일', test: n => /^\.env(\..+)?$/i.test(n) && !/\.(example|sample|template|dist)$/i.test(n) },
  { kind: '개인키 파일', test: n => /^id_(rsa|ed25519|ecdsa|dsa)$/i.test(n) || /\.(pem|key|ppk)$/i.test(n) },
  { kind: '인증서 묶음(.pfx/.p12)', test: n => /\.(pfx|p12)$/i.test(n) },
  { kind: '서비스 계정 키', test: n => /^(credentials|service[-_]?account.*|.*-sa-key)\.json$/i.test(n) },
];

const DEFAULT_LIMITS = { maxFiles: 30000, maxDepth: 8, maxBytes: 1024 * 1024, timeBudgetMs: 60000 };

function safeReadDir(dir) { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } }
function safeRead(file, max) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}
function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }

function makeDisplay(env) {
  const home = env.userProfile ? path.resolve(env.userProfile) : null;
  return p => {
    const r = path.resolve(p);
    if (home && r.toLowerCase().startsWith(home.toLowerCase())) return '~' + r.slice(home.length);
    return r;
  };
}

// 아주 작은 .gitignore 해석: 한 줄씩 * 만 지원. .env 가 무시되는지 보는 데 충분합니다.
function gitignoreMatches(lines, name) {
  let ignored = false;
  for (let raw of lines) {
    let l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    let neg = false;
    if (l.startsWith('!')) { neg = true; l = l.slice(1); }
    l = l.replace(/^\/+/, '').replace(/^\*\*\//, '');
    if (l.includes('/')) continue;
    const re = new RegExp('^' + l.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
    if (re.test(name)) ignored = !neg;
  }
  return ignored;
}

function findRepoRoot(dir, stopAt) {
  let d = dir;
  for (let i = 0; i < 12; i++) {
    if (exists(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d || (stopAt && path.resolve(d) === path.resolve(stopAt))) return null;
    d = up;
  }
  return null;
}

function isIgnoredInRepo(file, repoRoot) {
  // 파일이 있는 폴더부터 저장소 맨 위까지 .gitignore 를 봅니다.
  let d = path.dirname(file);
  const name = path.basename(file);
  while (true) {
    const gi = safeRead(path.join(d, '.gitignore'), 256 * 1024);
    if (gi && gitignoreMatches(gi.split(/\r?\n/), name)) return true;
    if (path.resolve(d) === path.resolve(repoRoot)) return false;
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

function scanRoots(env) {
  const home = env.userProfile;
  const names = ['Desktop', 'Documents', 'Downloads', 'source', 'repos', 'dev', 'projects', 'code', 'workspace', 'git', 'src'];
  const roots = new Set();
  for (const n of names) { const p = path.join(home, n); if (exists(p)) roots.add(path.resolve(p)); }
  for (const e of safeReadDir(home)) if (e.isDirectory() && /^OneDrive/i.test(e.name)) roots.add(path.resolve(path.join(home, e.name)));
  for (const p of [env.documents, env.desktop]) if (p && exists(p)) roots.add(path.resolve(p));
  // 다른 폴더 안에 든 폴더는 한 번만 훑습니다.
  const list = [...roots].sort((a, b) => a.length - b.length);
  return list.filter((r, i) => !list.slice(0, i).some(o => r.toLowerCase().startsWith(o.toLowerCase() + path.sep)));
}

function walk(roots, limits, onFile, onDir, stats) {
  const started = Date.now();
  const stack = roots.map(r => ({ dir: r, depth: 0 }));
  while (stack.length) {
    if (stats.files >= limits.maxFiles || Date.now() - started > limits.timeBudgetMs) { stats.truncated = true; return; }
    const { dir, depth } = stack.pop();
    onDir && onDir(dir);
    for (const e of safeReadDir(dir)) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && depth < limits.maxDepth) stack.push({ dir: full, depth: depth + 1 });
      } else if (e.isFile()) {
        if (stats.files >= limits.maxFiles) { stats.truncated = true; return; }
        stats.files++;
        onFile(full, e.name);
      }
    }
  }
}

function scanWorkFolders(env, limits, display) {
  const roots = scanRoots(env);
  const stats = { files: 0, truncated: false, roots: roots.map(display) };
  const secretFiles = [], tokenHits = [], npkiCopies = [];
  const repoCache = new Map();
  const repoOf = dir => { if (!repoCache.has(dir)) repoCache.set(dir, findRepoRoot(dir, env.userProfile)); return repoCache.get(dir); };

  walk(roots, limits, (file, name) => {
    const rule = SECRET_FILE_RULES.find(r => r.test(name));
    if (rule) {
      const repo = repoOf(path.dirname(file));
      secretFiles.push({ path: display(file), kind: rule.kind, inRepo: !!repo, ignored: repo ? isIgnoredInRepo(file, repo) : null });
    }
    if (/^(signCert\.der|signPri\.key)$/i.test(name)) npkiCopies.push({ path: display(path.dirname(file)) });
    const ext = path.extname(name).toLowerCase();
    if (TEXT_EXT.has(ext) || /^\.env/i.test(name)) {
      const text = safeRead(file, limits.maxBytes);
      if (text) for (const h of findSecrets(text)) tokenHits.push({ path: display(file), kind: h.kind, line: h.line });
    }
  }, null, stats);

  const uniq = (arr, key) => { const s = new Set(); return arr.filter(x => { const k = key(x); if (s.has(k)) return false; s.add(k); return true; }); };
  return { secretFiles, tokenHits, npkiCopies: uniq(npkiCopies, x => x.path), stats };
}

function scanSharePathsForNpki(sharePaths, display) {
  const out = [];
  for (const sp of sharePaths || []) {
    if (!sp || !exists(sp)) continue;
    const stats = { files: 0, truncated: false };
    walk([sp], { maxFiles: 20000, maxDepth: 6, timeBudgetMs: 15000 }, (file, name) => {
      if (/^(signCert\.der|signPri\.key)$/i.test(name)) out.push({ path: display(path.dirname(file)), viaShare: true });
    }, null, stats);
  }
  return out;
}

// OpenSSH 개인키가 암호로 잠겨 있는지
function sshKeyEncrypted(text) {
  if (/Proc-Type:\s*4,ENCRYPTED/.test(text) || /BEGIN ENCRYPTED PRIVATE KEY/.test(text)) return true;
  const m = text.match(/-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/);
  if (m) {
    try {
      const buf = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
      const magic = 'openssh-key-v1\0';
      if (buf.slice(0, magic.length).toString('latin1') !== magic) return null;
      const len = buf.readUInt32BE(magic.length);
      const cipher = buf.slice(magic.length + 4, magic.length + 4 + len).toString('latin1');
      return cipher !== 'none';
    } catch { return null; }
  }
  if (/BEGIN (RSA |EC |DSA )?PRIVATE KEY/.test(text)) return false;
  return null;
}

function scanSsh(env, display) {
  const dir = path.join(env.userProfile, '.ssh');
  const keys = [];
  for (const e of safeReadDir(dir)) {
    if (!e.isFile() || /\.pub$/i.test(e.name) || /^(known_hosts|config|authorized_keys)/i.test(e.name)) continue;
    const text = safeRead(path.join(dir, e.name), 64 * 1024);
    if (!text || !/PRIVATE KEY-----/.test(text)) continue;
    keys.push({ path: display(path.join(dir, e.name)), encrypted: sshKeyEncrypted(text) });
  }
  return keys;
}

function readJson(p) { const t = safeRead(p, 2 * 1024 * 1024); if (!t) return null; try { return JSON.parse(t); } catch { return null; } }

function mcpServerSecrets(json) {
  // { mcpServers: { name: { env: {KEY: value}, headers: {...}, args: [...] } } }
  const found = [];
  const servers = json && (json.mcpServers || json.servers || (json.mcp && json.mcp.servers));
  if (!servers || typeof servers !== 'object') return found;
  for (const [name, s] of Object.entries(servers)) {
    if (!s || typeof s !== 'object') continue;
    for (const bag of [s.env, s.headers]) {
      if (!bag || typeof bag !== 'object') continue;
      for (const [k, v] of Object.entries(bag)) {
        if (/(token|key|secret|password|authorization|pat)/i.test(k) && looksSecret(String(v).replace(/^Bearer\s+/i, ''))) found.push({ server: name, field: k });
      }
    }
    if (Array.isArray(s.args)) s.args.forEach((a, i) => { if (typeof a === 'string' && findSecrets(a).length) found.push({ server: name, field: `args[${i}]` }); });
  }
  return found;
}

function scanCredentialsAndAi(env, display) {
  const home = env.userProfile, appData = env.appData || path.join(home, 'AppData', 'Roaming');
  const plainCreds = [];
  const gc = safeRead(path.join(home, '.git-credentials'), 256 * 1024);
  if (gc && /:\/\/[^\s:]+:[^\s@]+@/.test(gc)) plainCreds.push({ path: display(path.join(home, '.git-credentials')), kind: 'Git 비밀번호·토큰 평문 저장', severity: 'fail' });
  const npmrc = safeRead(path.join(home, '.npmrc'), 64 * 1024);
  if (npmrc && /_authToken\s*=\s*(?!\$\{)\S+/.test(npmrc)) plainCreds.push({ path: display(path.join(home, '.npmrc')), kind: 'npm 배포 토큰', severity: 'warn' });
  const aws = safeRead(path.join(home, '.aws', 'credentials'), 64 * 1024);
  if (aws && /aws_secret_access_key\s*=\s*\S+/i.test(aws)) plainCreds.push({ path: display(path.join(home, '.aws', 'credentials')), kind: 'AWS 비밀 키', severity: 'warn' });
  const docker = readJson(path.join(home, '.docker', 'config.json'));
  if (docker && docker.auths && Object.values(docker.auths).some(a => a && a.auth)) plainCreds.push({ path: display(path.join(home, '.docker', 'config.json')), kind: 'Docker 로그인 평문 저장', severity: 'warn' });

  const mcpFiles = [
    path.join(appData, 'Claude', 'claude_desktop_config.json'),
    path.join(home, '.claude.json'),
    path.join(home, '.cursor', 'mcp.json'),
    path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
    path.join(appData, 'Code', 'User', 'mcp.json'),
    path.join(appData, 'Code', 'User', 'settings.json'),
  ];
  for (const f of mcpFiles) {
    const j = readJson(f);
    const hits = mcpServerSecrets(j);
    if (hits.length) plainCreds.push({ path: display(f), kind: `AI 도구 연결(MCP) 설정 속 토큰 ${hits.length}개`, severity: 'warn', servers: [...new Set(hits.map(h => h.server))] });
  }

  const aiAgentSettings = [];
  for (const f of [path.join(home, '.claude', 'settings.json'), path.join(home, '.claude', 'settings.local.json')]) {
    const j = readJson(f);
    if (!j) continue;
    const mode = j.permissions && j.permissions.defaultMode;
    if (mode === 'bypassPermissions') aiAgentSettings.push({ path: display(f), issue: '확인 없이 모든 명령 실행(bypassPermissions)', severity: 'fail' });
    if (j.skipDangerousModePermissionPrompt === true) aiAgentSettings.push({ path: display(f), issue: '위험 모드 경고 끄기', severity: 'warn' });
    const allow = (j.permissions && Array.isArray(j.permissions.allow)) ? j.permissions.allow : [];
    if (allow.some(a => a === 'Bash' || a === 'Bash(*)' || a === 'Bash(*:*)')) aiAgentSettings.push({ path: display(f), issue: '모든 명령 줄 실행 허용', severity: 'warn' });
  }
  const codex = safeRead(path.join(home, '.codex', 'config.toml'), 64 * 1024);
  if (codex && /(approval_policy\s*=\s*"never"|sandbox_mode\s*=\s*"danger-full-access")/.test(codex)) aiAgentSettings.push({ path: display(path.join(home, '.codex', 'config.toml')), issue: '확인 없이 실행 또는 샌드박스 끔', severity: 'warn' });

  const aiConfigDirs = ['.claude', '.codex', '.cursor', '.ollama', '.lmstudio'].filter(d => exists(path.join(home, d)));
  return { plainCreds, aiAgentSettings, aiConfigDirs };
}

const BROAD_HOSTS = ['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*'];
const RISKY_PERMS = ['debugger', 'nativeMessaging', 'proxy', 'webRequestBlocking', 'clipboardRead', 'management', 'privacy', 'desktopCapture'];

function extName(dir, manifest) {
  let n = manifest.name || '';
  const m = /^__MSG_(.+)__$/.exec(n);
  if (m) {
    for (const loc of ['ko', 'en', 'en_US', manifest.default_locale].filter(Boolean)) {
      const msgs = readJson(path.join(dir, '_locales', loc, 'messages.json'));
      if (msgs) { const key = Object.keys(msgs).find(k => k.toLowerCase() === m[1].toLowerCase()); if (key && msgs[key].message) return msgs[key].message; }
    }
  }
  return n || '(이름 없음)';
}

function scanBrowserExtensions(env) {
  const la = env.localAppData || path.join(env.userProfile, 'AppData', 'Local');
  const browsers = [
    ['Chrome', path.join(la, 'Google', 'Chrome', 'User Data')],
    ['Edge', path.join(la, 'Microsoft', 'Edge', 'User Data')],
    ['웨일', path.join(la, 'Naver', 'Naver Whale', 'User Data')],
    ['Brave', path.join(la, 'BraveSoftware', 'Brave-Browser', 'User Data')],
  ];
  const out = [];
  for (const [browser, base] of browsers) {
    for (const prof of safeReadDir(base)) {
      if (!prof.isDirectory() || !(prof.name === 'Default' || /^Profile \d+$/.test(prof.name))) continue;
      const extRoot = path.join(base, prof.name, 'Extensions');
      for (const ext of safeReadDir(extRoot)) {
        if (!ext.isDirectory()) continue;
        const versions = safeReadDir(path.join(extRoot, ext.name)).filter(v => v.isDirectory()).map(v => v.name).sort();
        const ver = versions[versions.length - 1];
        if (!ver) continue;
        const dir = path.join(extRoot, ext.name, ver);
        const mf = readJson(path.join(dir, 'manifest.json'));
        if (!mf) continue;
        const perms = [...(mf.permissions || []), ...(mf.host_permissions || []), ...(mf.optional_host_permissions || [])].filter(p => typeof p === 'string');
        const csMatches = (mf.content_scripts || []).flatMap(c => c.matches || []);
        const risky = [];
        if ([...perms, ...csMatches].some(p => BROAD_HOSTS.includes(p))) risky.push('모든 사이트 읽기·바꾸기');
        for (const p of RISKY_PERMS) if (perms.includes(p)) risky.push(p);
        if (perms.includes('cookies') && risky.includes('모든 사이트 읽기·바꾸기')) risky.push('cookies');
        out.push({ browser, profile: prof.name, id: ext.name, name: extName(dir, mf), version: mf.version || ver, risky });
      }
    }
  }
  return out;
}

function collectFiles(env, opts = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(opts.limits || {}) };
  const display = makeDisplay(env);
  const work = scanWorkFolders(env, limits, display);
  const sharePaths = (opts.sharePaths || []).filter(Boolean);
  const npki = [...work.npkiCopies, ...scanSharePathsForNpki(sharePaths, display)];
  return {
    secretFiles: work.secretFiles,
    tokenHits: work.tokenHits,
    npkiCopies: npki,
    sshKeys: scanSsh(env, display),
    ...scanCredentialsAndAi(env, display),
    extensions: scanBrowserExtensions(env),
    stats: work.stats,
  };
}

module.exports = { collectFiles, gitignoreMatches, sshKeyEncrypted, mcpServerSecrets, scanRoots };
