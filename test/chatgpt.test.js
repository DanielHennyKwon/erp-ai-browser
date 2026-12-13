'use strict';
// 내 ChatGPT 구독 연결(0.7.0)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChatGptLink, buildAuthorizeUrl, pkcePair, verifyIdToken, parseSseChunk, errorText } = require('../src/main/chatgpt');
const { buildPrompt } = require('../src/main/ai-prompt');

const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const cipher = { available: () => true, encrypt: (t) => Buffer.from('X' + t), decrypt: (b) => b.toString().slice(1) };

test('로그인 주소: 처음엔 dynamic_agent_client + 앱 이름, 다음엔 받은 client id', () => {
  const { verifier, challenge } = pkcePair();
  assert.strictEqual(challenge, b64url(crypto.createHash('sha256').update(verifier).digest()));
  const u1 = new URL(buildAuthorizeUrl({ redirectUri: 'http://127.0.0.1:1455/auth/callback', state: 's', nonce: 'n', challenge, hostId: 'urn:uuid:1' }));
  assert.strictEqual(u1.origin + u1.pathname, 'https://auth.openai.com/api/accounts/authorize');
  assert.strictEqual(u1.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.strictEqual(u1.searchParams.get('agent_name_hint'), 'ERP AI Browser');
  assert.strictEqual(u1.searchParams.get('ext_agent_host_id'), 'urn:uuid:1');
  assert.strictEqual(u1.searchParams.get('scope'), 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct');
  assert.strictEqual(u1.searchParams.get('resource'), 'https://api.openai.com/v1');
  assert.strictEqual(u1.searchParams.get('code_challenge_method'), 'S256');
  const u2 = new URL(buildAuthorizeUrl({ clientId: 'oaiapp_x', redirectUri: 'http://127.0.0.1:1456/auth/callback', state: 's', nonce: 'n', challenge, hostId: 'urn:uuid:1' }));
  assert.strictEqual(u2.searchParams.get('client_id'), 'oaiapp_x');
  assert.strictEqual(u2.searchParams.get('agent_name_hint'), null);
});

test('ID 토큰 확인: 서명·발급자·받는 쪽·nonce', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
  const sign = (payload) => {
    const h = b64url(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
    const p = b64url(JSON.stringify(payload));
    return `${h}.${p}.${b64url(crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey))}`;
  };
  const fetchJson = async (u) => (u.endsWith('openid-configuration') ? { jwks_uri: 'https://auth.openai.com/jwks' } : { keys: [jwk] });
  const good = { iss: 'https://auth.openai.com', aud: 'oaiapp_x', exp: Math.floor(Date.now() / 1000) + 600, nonce: 'n1', sub: 'u1', email: 'a@b.c' };
  const c = await verifyIdToken(sign(good), { clientId: 'oaiapp_x', nonce: 'n1', fetchJson });
  assert.strictEqual(c.sub, 'u1');
  await assert.rejects(verifyIdToken(sign({ ...good, nonce: 'zz' }), { clientId: 'oaiapp_x', nonce: 'n1', fetchJson }));
  await assert.rejects(verifyIdToken(sign({ ...good, aud: 'other' }), { clientId: 'oaiapp_x', nonce: 'n1', fetchJson }));
  await assert.rejects(verifyIdToken(sign({ ...good, iss: 'https://evil.example' }), { clientId: 'oaiapp_x', nonce: 'n1', fetchJson }));
  const bad = sign(good).split('.');
  bad[2] = b64url(Buffer.alloc(256, 1));
  await assert.rejects(verifyIdToken(bad.join('.'), { clientId: 'oaiapp_x', nonce: 'n1', fetchJson }));
});

test('스트림 읽기', () => {
  const evs = [];
  const rest = parseSseChunk('event: x\ndata: {"type":"response.output_text.delta","delta":"안"}\n\ndata: {"type":"response.output_text.delta","delta":"녕"}\n\ndata: {"type":"resp', (e) => evs.push(e));
  assert.strictEqual(evs.map((e) => e.delta).join(''), '안녕');
  assert.ok(rest.startsWith('data: {"type":"resp'));
});

test('오류 안내 문구', () => {
  assert.match(errorText('subscription_sharing_user_not_eligible'), /Plus·Pro/);
  assert.match(errorText('subscription_sharing_usage_limit_exceeded'), /chatgpt\.com\/settings\/usage/);
  assert.match(errorText('', 401), /다시 연결/);
});

function sseBody(lines) {
  const enc = new TextEncoder();
  return (async function* () {
    for (const l of lines) yield enc.encode(l);
  })();
}

test('묻기: ERP 사용자별 저장, 만료 전 새 토큰, 스트림 답 모으기', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-'));
  const calls = [];
  const fetchImpl = async (url, opt = {}) => {
    calls.push({ url, opt });
    if (url.includes('/oauth/token')) {
      const f = new URLSearchParams(opt.body);
      assert.strictEqual(f.get('grant_type'), 'refresh_token');
      assert.strictEqual(f.get('client_id'), 'oaiapp_x');
      return { ok: true, status: 200, json: async () => ({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 }) };
    }
    if (url.endsWith('/v1/responses')) {
      const body = JSON.parse(opt.body);
      assert.strictEqual(opt.headers.Authorization, 'Bearer new');
      assert.strictEqual(body.store, false);
      assert.strictEqual(body.stream, true);
      assert.strictEqual(body.model, 'gpt-x');
      assert.ok(!body.input.some((m) => m.role === 'system'));
      assert.ok(body.instructions.includes('AI 도우미'));
      return { ok: true, status: 200, body: sseBody(['data: {"type":"response.output_text.delta","delta":"요약"}\n\n', 'data: {"type":"response.output_text.delta","delta":"입니다"}\n\ndata: {"type":"response.completed"}\n\n']) };
    }
    throw new Error('unexpected ' + url);
  };
  const link = new ChatGptLink({ dir, cipher, openWindow: () => null, fetchImpl });
  link.setUser('user-a');
  assert.strictEqual(link.state().connected, false);
  link.rec = { client_id: 'oaiapp_x', access_token: 'old', refresh_token: 'r1', expires_at: Date.now() + 10000, model: 'gpt-x', email: 'a@b.c' };
  link._save();
  link.setUser('user-b');
  assert.strictEqual(link.state().connected, false);
  link.setUser('user-a');
  assert.strictEqual(link.state().connected, true);
  const pr = buildPrompt({ mode: 'summarize', page: { title: 'T', url: 'https://x', text: '본문' }, tabKind: 'web' });
  const out = await link.ask(pr);
  assert.deepStrictEqual(out, { ok: true, answer: '요약입니다', model: 'gpt-x' });
  assert.strictEqual(link.rec.refresh_token, 'r2');
  // 저장 파일은 암호화 함수를 거친다
  const files = fs.readdirSync(path.join(dir, 'chatgpt')).filter((f) => f.endsWith('.enc'));
  assert.strictEqual(files.length, 1);
  assert.ok(fs.readFileSync(path.join(dir, 'chatgpt', files[0]), 'utf8').startsWith('X'));
  // 연결 끊으면 토큰은 지우고 앱 등록만 남김
  link.disconnect();
  assert.strictEqual(link.state().connected, false);
  assert.strictEqual(link.rec.client_id, 'oaiapp_x');
  assert.strictEqual(link.rec.access_token, undefined);
});

test('묻기: 사용량 한도 오류는 사용량 관리 주소를 함께', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-'));
  const fetchImpl = async () => ({ ok: true, status: 200, body: sseBody(['data: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}\n\n']) });
  const link = new ChatGptLink({ dir, cipher, openWindow: () => null, fetchImpl });
  link.setUser('u');
  link.rec = { client_id: 'c', access_token: 'a', refresh_token: 'r', expires_at: Date.now() + 3600000, model: 'm' };
  const out = await link.ask({ instructions: 'i', input: 'q' });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.code, 'subscription_sharing_usage_limit_exceeded');
  assert.strictEqual(out.usageUrl, 'https://chatgpt.com/settings/usage');
});

test('이 PC에서 만드는 글은 ERP 서버와 같은 틀', () => {
  const p = buildPrompt({ mode: 'compare', question: '잔액', page: { title: 'A"B', url: 'https://x/"y', text: 'a' }, erpPage: { title: 'E', text: 'b' }, tabKind: 'web' });
  assert.ok(p.ok);
  assert.ok(p.input.startsWith('할 일: <자료 A>'));
  assert.ok(p.input.includes('질문(비교 기준): 잔액'));
  assert.ok(p.input.includes(`제목="A'B" 주소="https://x/%22y"`));
  assert.ok(p.input.includes('<자료 B 종류="ERP 화면" 제목="E">\nb\n</자료 B>'));
  assert.strictEqual(buildPrompt({ mode: 'chat', question: ' ' }).ok, false);
  const c = buildPrompt({ mode: 'chat', question: '안녕', page: { text: '' } });
  assert.strictEqual(c.input, '할 일: 아래 질문에 답하세요. 페이지 자료가 함께 오면 그 자료를 근거로 답하세요.\n\n질문: 안녕');
});
