'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { collectFiles, gitignoreMatches, sshKeyEncrypted, mcpServerSecrets } = require('../../src/main/pcsec/lib/collect/files');
const { findSecrets, looksSecret } = require('../../src/main/pcsec/lib/secrets');
const { fake } = require('./virtual-company');

test('토큰 모양을 찾되 값은 돌려주지 않는다', () => {
  const text = `a=1\nGH=${fake.github()}\nAWS=${fake.aws()}\nK=${fake.anthropic()}\n`;
  const hits = findSecrets(text);
  assert.deepStrictEqual(hits.map(h => h.kind).sort(), ['AWS 접근 키', 'Anthropic API 키', 'GitHub 토큰']);
  assert.ok(hits.every(h => Object.keys(h).sort().join() === 'kind,line'));
});

test('긴 한 줄(압축 번들)은 건너뛴다', () => {
  assert.deepStrictEqual(findSecrets('x'.repeat(5000) + fake.github()), []);
});

test('설정 값이 비밀값처럼 보이는지', () => {
  assert.ok(looksSecret(fake.github()));
  assert.ok(!looksSecret('${GITHUB_TOKEN}'));
  assert.ok(!looksSecret('your-token-here'));
  assert.ok(!looksSecret('https://example.com/a/b/c/d/e/f'));
});

test('.gitignore 해석', () => {
  assert.ok(gitignoreMatches(['.env'], '.env'));
  assert.ok(gitignoreMatches(['.env*'], '.env.local'));
  assert.ok(gitignoreMatches(['*.env'], 'prod.env'));
  assert.ok(!gitignoreMatches(['node_modules/'], '.env'));
  assert.ok(!gitignoreMatches(['.env*', '!.env.example'], '.env.example'));
});

test('MCP 설정에서 토큰이 든 서버 이름만 찾는다', () => {
  const hits = mcpServerSecrets({ mcpServers: { gh: { env: { GITHUB_TOKEN: fake.github() } }, fs: { env: { ROOT: 'C:\\work' } }, ok: { env: { API_KEY: '${API_KEY}' } } } });
  assert.deepStrictEqual(hits, [{ server: 'gh', field: 'GITHUB_TOKEN' }]);
});

test('SSH 키 암호 여부', () => {
  assert.strictEqual(sshKeyEncrypted('-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n'), true);
  assert.strictEqual(sshKeyEncrypted('-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----'), false);
});

test('저장소 밖·node_modules 는 훑지 않고, 표시 경로는 ~ 로 줄인다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  fs.mkdirSync(path.join(home, 'source', 'app', 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(home, 'source', 'app', 'node_modules', 'x', 'a.js'), `t="${fake.github()}"`);
  fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Documents', 'memo.txt'), `키 ${fake.aws()}`);
  const env = { userProfile: home, localAppData: path.join(home, 'AppData', 'Local'), appData: path.join(home, 'AppData', 'Roaming') };
  const f = collectFiles(env);
  assert.strictEqual(f.tokenHits.length, 1);
  assert.ok(f.tokenHits[0].path.startsWith('~'));
  assert.ok(!f.tokenHits[0].path.includes(home));
});

test('파일 수 한도를 넘으면 멈추고 표시한다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  fs.mkdirSync(path.join(home, 'Documents'));
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(home, 'Documents', `f${i}.txt`), 'x');
  const f = collectFiles({ userProfile: home }, { limits: { maxFiles: 10 } });
  assert.ok(f.stats.truncated);
});
