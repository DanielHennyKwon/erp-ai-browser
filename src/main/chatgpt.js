'use strict';
// 내 ChatGPT 구독으로 AI 쓰기(0.7.0) — OpenAI 공식 "Sign in with ChatGPT"(오픈 소스·이 PC에서 도는 앱용 구독 사용).
// 문서: developers.openai.com/siwc/token-sharing-open-source
//  - 로그인은 OpenAI 로그인 창에서 사용자가 직접 한다. 이 앱은 비밀번호를 보지 않는다.
//  - 받은 토큰은 이 PC에만, Windows 계정 암호화(DPAPI)로 ERP 사용자별로 저장한다. ERP 서버로 보내지 않는다.
//  - AI 요청은 이 PC에서 api.openai.com/v1/responses로 바로 보낸다(store:false, stream:true). 사용량은 사용자의 ChatGPT 구독에서 나간다.
//  - ChatGPT Plus·Pro만 된다(Business·Enterprise는 OpenAI가 막음). 앱별 주간 사용량은 ChatGPT 설정에서 정한다.

const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ISSUER = 'https://auth.openai.com';
const AUTHORIZE = 'https://auth.openai.com/api/accounts/authorize';
const TOKEN = 'https://auth.openai.com/api/accounts/oauth/token';
const RESOURCE = 'https://api.openai.com/v1';
const RESPONSES = 'https://api.openai.com/v1/responses';
const MODELS = 'https://api.openai.com/v1/models';
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const USE_SCOPE = 'chatgpt.tokens.use.direct';
const USAGE_URL = 'https://chatgpt.com/settings/usage';
const APP_NAME = 'ERP AI Browser';
const CALLBACK_PATH = '/auth/callback';
const PORTS = [1455, 1456, 1457, 0];

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// PKCE: verifier → challenge(S256)
function pkcePair() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function buildAuthorizeUrl({ clientId, redirectUri, state, nonce, challenge, hostId, loginHint }) {
  const p = new URLSearchParams();
  p.set('client_id', clientId || 'dynamic_agent_client');
  if (!clientId) {
    p.set('agent_name_hint', APP_NAME);
    p.set('ext_agent_host_id', hostId);
  }
  p.set('response_type', 'code');
  p.set('redirect_uri', redirectUri);
  p.set('scope', SCOPE);
  p.set('resource', RESOURCE);
  p.set('state', state);
  p.set('nonce', nonce);
  p.set('code_challenge_method', 'S256');
  p.set('code_challenge', challenge);
  if (loginHint) p.set('login_hint', loginHint);
  return `${AUTHORIZE}?${p.toString()}`;
}

function decodeJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('토큰 형식이 달라요');
  return { header: JSON.parse(fromB64url(parts[0]).toString('utf8')), payload: JSON.parse(fromB64url(parts[1]).toString('utf8')), signed: `${parts[0]}.${parts[1]}`, sig: fromB64url(parts[2]) };
}

// ID 토큰 확인: 서명(OpenAI 공개 키), 발급자, 받는 쪽(client id), 만료, nonce
async function verifyIdToken(idToken, { clientId, nonce, fetchJson, now = Date.now() }) {
  const t = decodeJwt(idToken);
  const iss = String(t.payload.iss || '').replace(/\/$/, '');
  if (iss !== ISSUER) throw new Error('발급자가 OpenAI가 아니에요');
  const aud = Array.isArray(t.payload.aud) ? t.payload.aud : [t.payload.aud];
  if (!aud.includes(clientId)) throw new Error('받는 쪽이 맞지 않아요');
  if (!t.payload.exp || t.payload.exp * 1000 < now - 60000) throw new Error('토큰이 만료됐어요');
  if (nonce && t.payload.nonce !== nonce) throw new Error('nonce가 맞지 않아요');
  if (!/^RS256$|^ES256$/.test(t.header.alg || '')) throw new Error('서명 방식이 달라요');
  const conf = await fetchJson(`${ISSUER}/.well-known/openid-configuration`);
  const jwks = await fetchJson(conf.jwks_uri);
  const jwk = (jwks.keys || []).find((k) => k.kid === t.header.kid) || (jwks.keys || [])[0];
  if (!jwk) throw new Error('공개 키가 없어요');
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = t.header.alg === 'ES256'
    ? crypto.verify('sha256', Buffer.from(t.signed), { key, dsaEncoding: 'ieee-p1363' }, t.sig)
    : crypto.verify('RSA-SHA256', Buffer.from(t.signed), key, t.sig);
  if (!ok) throw new Error('서명이 맞지 않아요');
  return t.payload;
}

// Responses 스트림(SSE)을 읽어 글을 모은다. response.completed가 와야 성공.
function parseSseChunk(buf, onEvent) {
  let rest = buf;
  let k;
  while ((k = rest.indexOf('\n\n')) >= 0) {
    const block = rest.slice(0, k);
    rest = rest.slice(k + 2);
    const data = block
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .join('\n');
    if (!data || data === '[DONE]') continue;
    try {
      onEvent(JSON.parse(data));
    } catch {
      /* 무시 */
    }
  }
  return rest;
}

// 오류 코드 → 사용자에게 보일 말
function errorText(code, status) {
  switch (code) {
    case 'subscription_sharing_user_not_eligible':
      return 'ChatGPT 구독으로 쓸 수 없는 계정이에요. ChatGPT Plus·Pro 구독만 돼요(Business·Enterprise는 OpenAI가 다른 앱에서 쓰는 것을 막아요).';
    case 'subscription_sharing_usage_limit_exceeded':
      return `이 앱에 정한 ChatGPT 사용량을 다 썼어요. ChatGPT 설정 > 사용량(${USAGE_URL})에서 늘리거나, 잠시 뒤 다시 해 주세요.`;
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return 'ChatGPT 구독 사용이 잠시 안 돼요. 조금 뒤 다시 해 주세요.';
    case 'subscription_sharing_unsupported_capability':
      return 'ChatGPT 구독으로는 이 요청을 쓸 수 없어요. 다른 모델을 고르거나 ERP 연결 AI로 바꿔 주세요.';
    case 'subscription_sharing_invalid_user':
      return 'ChatGPT 연결이 끝났어요. AI 옆 창에서 다시 연결해 주세요.';
    default:
      if (status === 401) return 'ChatGPT 연결이 끝났어요. AI 옆 창에서 다시 연결해 주세요.';
      if (status === 429) return 'ChatGPT 사용량 한도에 걸렸어요. 잠시 뒤 다시 해 주세요.';
      return `ChatGPT가 답하지 못했어요${status ? ` (${status})` : ''}. 잠시 뒤 다시 해 주세요.`;
  }
}

class ChatGptLink {
  // dir: 저장 폴더(userData), cipher: makeSafeStorageCipher 결과, openWindow(url) → { close(), onClosed(fn) }
  constructor({ dir, cipher, openWindow, fetchImpl = fetch }) {
    this.dir = dir;
    this.cipher = cipher;
    this.openWindow = openWindow;
    this.fetch = fetchImpl;
    this.uid = null;
    this.rec = null;
    this.pending = null;
    this.modelCache = null;
  }

  // ERP 사용자별 파일. 다른 사람이 ERP에 로그인하면 그 사람의 연결만 보인다.
  _file(uid) {
    const k = crypto.createHash('sha256').update(String(uid)).digest('hex').slice(0, 20);
    return path.join(this.dir, 'chatgpt', `${k}.enc`);
  }
  _hostFile() {
    return path.join(this.dir, 'chatgpt', 'host.json');
  }
  _hostId() {
    try {
      const h = JSON.parse(fs.readFileSync(this._hostFile(), 'utf8'));
      if (h && /^urn:uuid:/.test(h.id)) return h.id;
    } catch {
      /* 새로 */
    }
    const id = `urn:uuid:${crypto.randomUUID()}`;
    fs.mkdirSync(path.dirname(this._hostFile()), { recursive: true });
    fs.writeFileSync(this._hostFile(), JSON.stringify({ id }));
    return id;
  }

  setUser(uid) {
    if (uid === this.uid) return;
    this.uid = uid || null;
    this.rec = null;
    this.modelCache = null;
    if (this.pending) this.cancel();
    if (!this.uid) return;
    try {
      const buf = fs.readFileSync(this._file(this.uid));
      this.rec = JSON.parse(this.cipher.decrypt(buf));
    } catch {
      this.rec = null;
    }
  }

  _save() {
    if (!this.uid) return;
    const f = this._file(this.uid);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, this.cipher.encrypt(JSON.stringify(this.rec)), { mode: 0o600 });
    fs.renameSync(tmp, f);
  }

  state() {
    const r = this.rec;
    return {
      available: !!(this.cipher && this.cipher.available()),
      user: !!this.uid,
      connected: !!(r && r.access_token && r.refresh_token && !r.needsLogin),
      needsLogin: !!(r && r.needsLogin),
      email: r ? r.email || '' : '',
      model: r ? r.model || '' : '',
      welcomed: !!(r && r.welcomed),
      use: !!(r && r.use !== false),
      connecting: !!this.pending,
      usageUrl: USAGE_URL,
    };
  }

  // ---------- 연결(로그인) ----------
  async connect() {
    if (!this.uid) return { ok: false, message: 'ERP에 로그인한 뒤 연결할 수 있어요.' };
    if (!this.cipher || !this.cipher.available()) return { ok: false, message: '이 PC에서 안전하게 저장할 수 없어 연결하지 않았어요.' };
    if (this.pending) return { ok: false, message: '이미 연결 창이 열려 있어요.' };
    const uid = this.uid;
    const { verifier, challenge } = pkcePair();
    const state = b64url(crypto.randomBytes(24));
    const nonce = b64url(crypto.randomBytes(24));
    const savedClient = this.rec && this.rec.client_id;
    const hostId = (this.rec && this.rec.ext_agent_host_id) || this._hostId();

    let server;
    let port = 0;
    for (const p of PORTS) {
      try {
        server = await new Promise((resolve, reject) => {
          const s = http.createServer();
          s.once('error', reject);
          s.listen(p, '127.0.0.1', () => resolve(s));
        });
        port = server.address().port;
        break;
      } catch {
        server = null;
      }
    }
    if (!server) return { ok: false, message: '이 PC에서 연결을 받을 준비를 하지 못했어요.' };
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    const url = buildAuthorizeUrl({ clientId: savedClient, redirectUri, state, nonce, challenge, hostId, loginHint: this.rec && this.rec.email });

    return new Promise((resolve) => {
      let win = null;
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { server.close(); } catch { /* 무시 */ }
        this.pending = null;
        setTimeout(() => { try { win && win.close(); } catch { /* 무시 */ } }, res.ok ? 900 : 0);
        resolve(res);
      };
      const timer = setTimeout(() => finish({ ok: false, message: '5분 안에 로그인이 끝나지 않아 연결을 멈췄어요.' }), 5 * 60 * 1000);
      this.pending = { cancel: () => finish({ ok: false, canceled: true, message: '연결을 취소했어요.' }) };

      server.on('request', async (req, res) => {
        const u = new URL(req.url, `http://127.0.0.1:${port}`);
        if (u.pathname !== CALLBACK_PATH) { res.writeHead(404); res.end(); return; }
        const page = (msg) => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(`<!doctype html><meta charset="utf-8"><title>${APP_NAME}</title><body style="font-family:sans-serif;padding:40px;text-align:center"><h2>${msg}</h2><p>이 창은 곧 닫혀요.</p></body>`);
        };
        if (u.searchParams.get('state') !== state) { page('연결 확인값이 맞지 않아요'); return; }
        if (u.searchParams.get('error')) { page('연결하지 않았어요'); finish({ ok: false, message: 'ChatGPT 연결을 마치지 않았어요.' }); return; }
        const code = u.searchParams.get('code');
        const issued = u.searchParams.get('client_id') || savedClient;
        if (!code || !issued || issued === 'dynamic_agent_client') { page('연결 정보를 받지 못했어요'); finish({ ok: false, message: '연결 정보를 받지 못했어요. 다시 해 주세요.' }); return; }
        try {
          const tok = await this._token({ grant_type: 'authorization_code', client_id: issued, code, code_verifier: verifier, redirect_uri: redirectUri, resource: RESOURCE });
          const claims = await verifyIdToken(tok.id_token, { clientId: issued, nonce, fetchJson: (x) => this._json(x) });
          const scopes = String(tok.scope || u.searchParams.get('scope') || '').split(/[\s+]+/).filter(Boolean);
          if (!scopes.includes(USE_SCOPE)) throw new Error('구독 사용 권한을 받지 못했어요');
          if (this.uid !== uid) throw new Error('그 사이 ERP 사용자가 바뀌었어요');
          const prev = this.rec || {};
          this.rec = {
            issuer: ISSUER,
            subject: claims.sub,
            email: claims.email || '',
            client_id: issued,
            ext_agent_host_id: hostId,
            id_token: tok.id_token,
            access_token: tok.access_token,
            refresh_token: tok.refresh_token,
            token_type: tok.token_type || 'Bearer',
            expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
            scopes,
            saved_at: new Date().toISOString(),
            model: prev.subject === claims.sub ? prev.model || '' : '',
            welcomed: prev.subject === claims.sub ? !!prev.welcomed : false,
            use: true,
          };
          this.modelCache = null;
          this._save();
          page('ChatGPT 연결이 끝났어요');
          finish({ ok: true, email: this.rec.email });
        } catch (e) {
          page('연결하지 못했어요');
          finish({ ok: false, message: `ChatGPT 연결을 마치지 못했어요: ${e.message || e}` });
        }
      });

      try {
        win = this.openWindow(url);
        if (win && win.onClosed) win.onClosed(() => setTimeout(() => finish({ ok: false, canceled: true, message: '연결 창을 닫아 연결하지 않았어요.' }), 1500));
      } catch (e) {
        finish({ ok: false, message: `연결 창을 열지 못했어요: ${e.message || e}` });
      }
    });
  }

  cancel() {
    if (this.pending) this.pending.cancel();
  }

  disconnect() {
    if (!this.uid) return { ok: true };
    const keep = this.rec ? { client_id: this.rec.client_id, ext_agent_host_id: this.rec.ext_agent_host_id, email: this.rec.email, subject: this.rec.subject } : null;
    this.rec = null;
    this.modelCache = null;
    try {
      fs.unlinkSync(this._file(this.uid));
    } catch {
      /* 없음 */
    }
    // 다음 연결 때 같은 앱 등록(client id)을 다시 쓰도록 토큰 없이 남긴다
    if (keep && keep.client_id) {
      this.rec = { ...keep, needsLogin: true };
      this._save();
    }
    return { ok: true };
  }

  setModel(model) {
    if (!this.rec) return;
    this.rec.model = String(model || '').slice(0, 80);
    this._save();
  }

  // 연결해 두고 ERP 연결 AI로 바꿔 쓸 수 있게
  setUse(v) {
    if (!this.rec) return;
    this.rec.use = !!v;
    this._save();
  }

  setWelcomed() {
    if (!this.rec) return;
    this.rec.welcomed = true;
    this._save();
  }

  async _json(url) {
    const r = await this.fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`공개 키를 받지 못했어요 (${r.status})`);
    return r.json();
  }

  async _token(form) {
    const r = await this.fetch(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(20000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(j.error_description || j.error || `토큰 오류 ${r.status}`);
      e.code = j.error || '';
      throw e;
    }
    return j;
  }

  // 만료 1분 전이면 새로 받는다. 못 받으면 다시 연결하도록 표시
  async accessToken() {
    const r = this.rec;
    if (!r || !r.access_token || r.needsLogin) return null;
    if (r.expires_at - Date.now() > 60000) return r.access_token;
    try {
      const tok = await this._token({ grant_type: 'refresh_token', client_id: r.client_id, refresh_token: r.refresh_token });
      r.access_token = tok.access_token;
      if (tok.refresh_token) r.refresh_token = tok.refresh_token;
      if (tok.id_token) r.id_token = tok.id_token;
      if (tok.scope) r.scopes = String(tok.scope).split(/\s+/).filter(Boolean);
      r.expires_at = Date.now() + (Number(tok.expires_in) || 3600) * 1000;
      this._save();
      return r.access_token;
    } catch (e) {
      if (/invalid_grant|invalid_refresh_token|token_expired|refresh_token_expired|refresh_token_invalidated|refresh_token_reused/.test(e.code || e.message)) {
        r.needsLogin = true;
        delete r.access_token;
        delete r.refresh_token;
        this._save();
      }
      return null;
    }
  }

  // 이 계정이 쓸 수 있는 모델(목록에 보이는 것만). 10분 기억
  async models() {
    if (this.modelCache && Date.now() - this.modelCache.at < 600000) return this.modelCache.list;
    const token = await this.accessToken();
    if (!token) return [];
    try {
      const r = await this.fetch(MODELS, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
      const j = await r.json().catch(() => ({}));
      const raw = Array.isArray(j.models) ? j.models : Array.isArray(j.data) ? j.data : [];
      const list = raw
        .filter((m) => !m.visibility || m.visibility === 'list')
        .map((m) => ({ slug: String(m.slug || m.id || ''), name: String(m.display_name || m.title || m.slug || m.id || '') }))
        .filter((m) => m.slug);
      this.modelCache = { at: Date.now(), list };
      return list;
    } catch {
      return [];
    }
  }

  // { instructions, input } → { ok, answer } | { ok:false, message, code }
  async ask({ instructions, input }) {
    const token = await this.accessToken();
    if (!token) return { ok: false, message: 'ChatGPT 연결이 끝났어요. AI 옆 창에서 다시 연결해 주세요.', code: 'chatgpt_login' };
    let model = this.rec.model;
    if (!model) {
      const list = await this.models();
      model = list[0] ? list[0].slug : '';
      if (!model) return { ok: false, message: '이 ChatGPT 계정으로 쓸 수 있는 모델을 찾지 못했어요.' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const res = await this.fetch(RESPONSES, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ model, instructions, input: [{ role: 'user', content: input }], store: false, stream: true }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        const code = (j.error && j.error.code) || '';
        if (code === 'subscription_sharing_invalid_user' || res.status === 401) await this.accessToken();
        return { ok: false, message: errorText(code, res.status), code, usageUrl: code === 'subscription_sharing_usage_limit_exceeded' ? USAGE_URL : undefined };
      }
      let text = '';
      let completed = false;
      let failCode = '';
      let incomplete = false;
      let buf = '';
      const dec = new TextDecoder();
      const onEvent = (ev) => {
        if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') text += ev.delta;
        else if (ev.type === 'response.completed') completed = true;
        else if (ev.type === 'response.incomplete') incomplete = true;
        else if (ev.type === 'response.failed') failCode = (ev.response && ev.response.error && ev.response.error.code) || 'failed';
        else if (ev.type === 'error') failCode = ev.code || (ev.error && ev.error.code) || 'error';
      };
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
        buf = parseSseChunk(buf, onEvent);
      }
      parseSseChunk(`${buf}\n\n`, onEvent);
      if (failCode) return { ok: false, message: errorText(failCode, 0), code: failCode, usageUrl: failCode === 'subscription_sharing_usage_limit_exceeded' ? USAGE_URL : undefined };
      if (incomplete && text) return { ok: true, answer: `${text.trim()}\n\n(분량 한도에 닿아 여기서 끊겼어요.)`, model };
      if (!completed || !text.trim()) return { ok: false, message: 'ChatGPT가 답을 끝내지 못했어요. 다시 해 주세요.' };
      return { ok: true, answer: text.trim(), model };
    } catch (e) {
      return { ok: false, message: e && e.name === 'AbortError' ? 'ChatGPT가 2분 안에 답하지 않았어요.' : `ChatGPT에 연결하지 못했어요: ${e.message || e}` };
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = { ChatGptLink, buildAuthorizeUrl, pkcePair, verifyIdToken, parseSseChunk, errorText, decodeJwt, USAGE_URL, SCOPE };
