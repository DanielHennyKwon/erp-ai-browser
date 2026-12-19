'use strict';
// 2.0 솔루션형 구조: 데이터는 회사 DB, AI는 회사 키. 운영사 서버로는 아무것도 보내지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const CONN = require('../src/main/connection');
const AD = require('../src/main/ai-direct');
const { AiKeyBook } = require('../src/main/ai-keys');
const { Pseudo, pseudonymizeRequest } = require('../src/main/pseudo');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'erpai-'));
const jwt = (payload) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
const GOOD = { name: '우리회사 ERP', erpUrl: 'https://woori-erp.vercel.app', supabaseUrl: 'https://abcd1234efgh.supabase.co', publishableKey: 'sb_publishable_abcdefghijklmnop123' };

// ---------- 내 ERP 연결 ----------
test('연결: 공개 키만 받고 서비스(비밀) 키는 거절', () => {
  assert.equal(CONN.classifyKey('sb_publishable_abcdefghijklmnop'), 'publishable');
  assert.equal(CONN.classifyKey(jwt({ role: 'anon' })), 'anon');
  assert.equal(CONN.classifyKey('sb_secret_abcdefghijklmnop'), 'secret');
  assert.equal(CONN.classifyKey(jwt({ role: 'service_role' })), 'service');
  assert.equal(CONN.validate(GOOD).ok, true);
  for (const k of ['sb_secret_abcdefghijklmnop', jwt({ role: 'service_role' })]) {
    const r = CONN.validate({ ...GOOD, publishableKey: k });
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /서비스\(비밀\) 키/);
  }
  assert.equal(CONN.validate({ ...GOOD, erpUrl: 'http://woori-erp.vercel.app' }).ok, false, 'https만');
  assert.equal(CONN.validate({ ...GOOD, supabaseUrl: 'https://user:pw@abcd.supabase.co' }).ok, false, '주소에 아이디·비밀번호 안 됨');
  assert.equal(CONN.validate({ ...GOOD, publishableKey: 'hello' }).ok, false);
});

test('연결(2026-12-19): 처음 켠 PC는 원문당 ERP(erp.wonmundang.com)로 시작, 옛 주소로 저장된 PC도 새 주소로 이어짐', () => {
  assert.equal(CONN.NEW_PC_DEFAULT, true);
  const b0 = CONN.load(tmp());
  assert.equal(CONN.active(b0).id, 'legacy');
  assert.equal(CONN.active(b0).erpUrl, 'https://erp.wonmundang.com/');
  // 0.9.x·2.0 초기에 옛 주소로 저장된 연결 파일
  const saved = tmp();
  fs.writeFileSync(path.join(saved, CONN.FILE), JSON.stringify({ v: 1, active: 'legacy', list: [{ ...CONN.LEGACY, erpUrl: 'https://smb-tax-erp.vercel.app/', name: '옛 운영사 ERP (옮기기 전)' }] }));
  const sb = CONN.load(saved);
  assert.equal(CONN.active(sb).erpUrl, 'https://erp.wonmundang.com/', '옛 연결은 새 주소로');
  const cfg = CONN.applyToConfig({}, CONN.active(sb));
  assert.deepEqual(cfg.erpAltHosts, ['smb-tax-erp.vercel.app'], '옛 주소도 ERP 주소로 인정');
  assert.equal(cfg.erpSupabaseUrl, CONN.LEGACY.supabaseUrl, 'DB 주소는 그대로라 보관함·작업이 그대로');
  assert.deepEqual(cfg.erpSessionKeys, ['smb-tax-erp-auth'], '로그인 저장 이름도 그대로');
  // 사용자가 직접 옛 주소로 넣은 연결(내부 시범 안내 방식)은 그 주소 그대로, 새 주소를 함께 인정
  const manual = CONN.validate({ name: '운영 ERP', erpUrl: 'https://smb-tax-erp.vercel.app/', supabaseUrl: CONN.LEGACY.supabaseUrl, publishableKey: CONN.LEGACY.publishableKey });
  assert.equal(manual.ok, true);
  assert.deepEqual(CONN.applyToConfig({}, manual.value).erpAltHosts, ['erp.wonmundang.com']);
  assert.deepEqual(CONN.applyToConfig({}, { ...manual.value, erpUrl: 'https://woori-erp.vercel.app/' }).erpAltHosts, [], '다른 회사 ERP는 다른 주소 없음');
});

test('연결: NEW_PC_DEFAULT를 끄면 새로 설치한 PC는 빈 채로, 1.x를 쓰던 PC만 옛 연결로 이어 줌', () => {
  const fresh = tmp();
  const b1 = CONN.load(fresh, { newPcDefault: false });
  assert.equal(b1.list.length, 0);
  assert.equal(CONN.active(b1), null);
  const cfg = CONN.applyToConfig({ erpUrl: 'x', aiEndpoint: 'y', searchUrl: 's' }, null);
  assert.equal(cfg.erpUrl, '');
  assert.equal(cfg.aiEndpoint, undefined, '운영사 AI 서버 함수 없음');

  const old = tmp();
  fs.mkdirSync(path.join(old, 'Partitions', 'erp'), { recursive: true });
  const b2 = CONN.load(old, { newPcDefault: false });
  const a = CONN.active(b2);
  assert.equal(a.id, 'legacy');
  assert.equal(a.legacy, true);
  assert.ok(fs.existsSync(path.join(old, CONN.FILE)), '한 번 만들면 저장');
  const cfg2 = CONN.applyToConfig({}, a);
  assert.equal(cfg2.erpSupabaseUrl, CONN.LEGACY.supabaseUrl, '옛 연결은 같은 DB 주소라 보관함·작업이 그대로');
  assert.deepEqual(cfg2.erpSessionKeys, ['smb-tax-erp-auth']);
});

test('연결: 넣고·바꾸고·지우기, 바꾸면 그 연결로', () => {
  let b = CONN.load(tmp(), { newPcDefault: false });
  const r = CONN.upsert(b, GOOD);
  assert.equal(r.ok, true);
  b = CONN.activate(r.book, r.conn.id).book;
  assert.equal(CONN.active(b).erpUrl, 'https://woori-erp.vercel.app/');
  const r2 = CONN.upsert(b, { ...GOOD, name: '두 번째', erpUrl: 'https://second.pages.dev', supabaseUrl: 'https://db.second.co.kr' });
  assert.equal(r2.book.list.length, 2);
  const cfg = CONN.applyToConfig({ erpLoginHosts: ['nid.naver.com'] }, r2.conn);
  assert.ok(cfg.erpLoginHosts.includes('db.second.co.kr'), '회사 도메인 Supabase도 ERP 탭 안 주소');
  assert.equal(cfg.erpAiFunction, 'https://db.second.co.kr/functions/v1/ai-browser');
  const b3 = CONN.remove(r2.book, r.conn.id);
  assert.equal(b3.list.length, 1);
  assert.equal(b3.active, r2.conn.id);
  const pub = CONN.publicState(b3);
  assert.ok(!JSON.stringify(pub).includes(GOOD.publishableKey), '공개 키도 줄여서만 보임');
});

test('연결 시험: ERP 화면과 Supabase 공개 키만 확인(회사 자료는 읽지 않음)', async () => {
  const urls = [];
  const fake = async (url, opts) => {
    urls.push({ url, headers: (opts && opts.headers) || {} });
    if (url.endsWith('/auth/v1/settings')) return { ok: true, status: 200, headers: new Map() };
    return { ok: true, status: 200, headers: { get: () => 'text/html; charset=utf-8' } };
  };
  const r = await CONN.test(GOOD, fake);
  assert.equal(r.ok, true);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => !/\/rest\/v1\//.test(u.url)), 'DB 표는 읽지 않음');
  assert.equal(urls[1].headers.apikey, GOOD.publishableKey);
  const bad = await CONN.test({ ...GOOD, publishableKey: 'sb_secret_xxxxxxxxxxxxxxxx' }, fake);
  assert.equal(bad.ok, false);
  assert.equal(urls.length, 2, '비밀 키면 아무 데도 보내지 않음');
});

// ---------- 내 AI: 회사 키로 AI 회사에 바로 ----------
const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz';
function recorder(reply) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push({ url, opts, body: opts && opts.body ? JSON.parse(opts.body) : null });
    const r = typeof reply === 'function' ? reply(url) : reply;
    return { ok: r.status ? r.status < 400 : true, status: r.status || 200, json: async () => r.body };
  };
  f.calls = calls;
  return f;
}

test('내 AI(Claude): 고정 주소로만, 키는 헤더로, Opus 5.5는 effort·fallbacks', async () => {
  const f = recorder({ body: { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '안녕하세요' }] } });
  const r = await AD.ask({ provider: 'anthropic', key: KEY, model: 'claude-opus-5-5', instructions: 'sys', input: '질문' }, f);
  assert.equal(r.ok, true);
  assert.equal(r.answer, '안녕하세요');
  assert.equal(r.route.via, 'direct');
  const c = f.calls[0];
  assert.equal(c.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(c.opts.headers['x-api-key'], KEY);
  assert.equal(c.opts.headers['anthropic-version'], '2023-06-01');
  assert.equal(c.body.model, 'claude-opus-5-5');
  assert.equal(c.body.system, 'sys');
  assert.deepEqual(c.body.output_config, { effort: 'medium' });
  assert.equal(c.body.fallbacks, 'default');
  assert.equal(c.body.thinking, undefined, 'Opus 5.5는 생각을 끄지 않음(보내지 않으면 adaptive)');
  assert.ok(!JSON.stringify(c.body).includes(KEY), '키는 본문에 없음');
});

test('내 AI: 거절·키 오류·한도를 알기 쉬운 말로', async () => {
  const refuse = await AD.ask({ provider: 'anthropic', key: KEY, model: 'claude-opus-5-5', input: 'x' }, recorder({ body: { stop_reason: 'refusal', content: [] } }));
  assert.equal(refuse.code, 'refusal');
  const k = await AD.ask({ provider: 'anthropic', key: KEY, model: 'claude-opus-5-5', input: 'x' }, recorder({ status: 401, body: { error: { type: 'authentication_error', message: 'invalid x-api-key' } } }));
  assert.match(k.message, /키가 맞지 않거나/);
  const q = await AD.ask({ provider: 'openai', key: 'sk-proj-abcdefghijklmnopqrstuvwx', model: 'gpt-x', input: 'x' }, recorder({ status: 429, body: { error: { message: 'quota' } } }));
  assert.match(q.message, /한도/);
  const none = await AD.ask({ provider: 'anthropic', key: '', input: 'x' }, recorder({ body: {} }));
  assert.equal(none.code, 'no_ai');
});

test('내 AI(OpenAI·Gemini): 각 회사 고정 주소, 답 읽기', async () => {
  const o = recorder({ body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '오픈' }] }] } });
  const r1 = await AD.ask({ provider: 'openai', key: 'sk-proj-abcdefghijklmnopqrstuvwx', model: 'gpt-x', instructions: 's', input: 'i' }, o);
  assert.equal(r1.answer, '오픈');
  assert.equal(o.calls[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(o.calls[0].opts.headers.Authorization, 'Bearer sk-proj-abcdefghijklmnopqrstuvwx');
  const g = recorder({ body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '제미' }, { text: '니' }] } }] } });
  const r2 = await AD.ask({ provider: 'gemini', key: 'AIzaSyabcdefghijklmnopqrstuvwxyz', model: 'gemini-x-pro', instructions: 's', input: 'i' }, g);
  assert.equal(r2.answer, '제미니');
  assert.equal(g.calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-x-pro:generateContent');
  assert.equal(g.calls[0].opts.headers['x-goog-api-key'], 'AIzaSyabcdefghijklmnopqrstuvwxyz');
  assert.ok(!g.calls[0].url.includes('AIza'), '키는 주소에 넣지 않음');
});

test('키 시험: 모델 목록만 받고 추천 모델을 고름', async () => {
  const f = recorder({ body: { data: [{ id: 'claude-haiku-5-5' }, { id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }] } });
  const r = await AD.listModels('anthropic', KEY, f);
  assert.equal(r.ok, true);
  assert.equal(r.suggested, 'claude-opus-5-5');
  assert.equal(f.calls[0].url, 'https://api.anthropic.com/v1/models?limit=100');
  assert.equal(f.calls[0].opts.method, undefined, 'GET만(질문을 보내지 않음)');
});

test('보내는 주소는 세 AI 회사 고정 주소뿐', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ai-direct.js'), 'utf8');
  const hosts = new Set((src.match(/https:\/\/[a-z0-9.-]+/g) || []).map((u) => new URL(u).host));
  for (const h of hosts) assert.ok(['api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com', 'console.anthropic.com', 'platform.openai.com', 'aistudio.google.com'].includes(h), h);
});

test('키 보관: 화면에는 끝 4자리만, 국외 이전 확인 없이는 저장하지 않음', () => {
  let saved = null;
  const b = new AiKeyBook({ save: (d) => { saved = JSON.parse(JSON.stringify(d)); } });
  assert.equal(b.current().code, 'no_ai');
  const no = b.setKey('anthropic', KEY, {});
  assert.equal(no.ok, false);
  assert.match(no.message, /국외 이전/);
  assert.equal(saved, null);
  assert.equal(b.setKey('anthropic', KEY, { overseasAck: true }).ok, true);
  const cur = b.current();
  assert.equal(cur.ok, true);
  assert.equal(cur.model, 'claude-opus-5-5');
  assert.equal(cur.key, KEY);
  const pub = JSON.stringify(b.publicState());
  assert.ok(!pub.includes(KEY), '화면으로 키를 보내지 않음');
  assert.ok(pub.includes(KEY.slice(-4)));
  assert.equal(saved.keys.anthropic, KEY, '저장은 암호화 파일(ProfileStore)로');
  assert.equal(b.current({ allowErpServer: false }).ok, true);
  b.use('erp_server');
  assert.equal(b.current({ allowErpServer: false }).ok, false, '연결이 없으면 ERP 서버 AI 못 씀');
  assert.equal(b.current({ allowErpServer: true }).provider, 'erp_server');
  assert.equal(b.setKey('openai', 'sk-ant-admin01-abcdefghijklmnopqrstuvwxyz', { overseasAck: true }).ok, true);
  assert.equal(b.setKey('anthropic', 'sk-ant-admin01-abcdefghijklmnopqrstuvwxyz', { overseasAck: true }).ok, false, '관리자 키는 거절');
  b.clear('openai');
  assert.equal(b.publicState().list.find((x) => x.id === 'openai').hasKey, false);
});

// ---------- 이 PC 가명 처리 ----------
test('가명 처리: 연락처·번호는 코드로 바꿨다가 답에서 되돌리고, 주민·카드는 지움', () => {
  const p = new Pseudo();
  const src = '담당 kim@woori.co.kr, 010-1234-5678, 사업자 123-45-67890, 계좌 1002-345-678901, 주민 900101-1234567, 카드 1234-5678-9012-3456, 날짜 2026-12-18, 금액 1,234,000원';
  const out = p.apply(src);
  for (const v of ['kim@woori.co.kr', '010-1234-5678', '123-45-67890', '1002-345-678901', '1234567', '5678-9012']) assert.ok(!out.includes(v), v);
  assert.ok(out.includes('[E001]') && out.includes('[T001]') && out.includes('[B001]') && out.includes('[A001]'));
  assert.ok(out.includes('900101-*******'));
  assert.ok(out.includes('2026-12-18') && out.includes('1,234,000원'), '날짜·금액은 그대로');
  const back = p.restore('[T001]로 전화하고 [B001] 확인, [A001]로 이체 안내');
  assert.equal(back, '010-1234-5678로 전화하고 123-45-67890 확인, 1002-345-678901로 이체 안내');
  assert.equal(p.restore('[T009] 모르는 코드'), '[T009] 모르는 코드');
  assert.equal(p.summary().total, 4);
});

test('가명 처리: 같은 값은 같은 코드, 질문·화면·ERP 화면을 한 복원표로', () => {
  const { request, pseudo } = pseudonymizeRequest({ mode: 'compare', question: '010-1111-2222 거래처', page: { title: 'a', text: '전화 010-1111-2222' }, erpPage: { title: 'b', text: '02-333-4444' } });
  assert.equal(request.question, '[T001] 거래처');
  assert.equal(request.page.text, '전화 [T001]');
  assert.equal(request.erpPage.text, '[T002]');
  assert.equal(pseudo.restore('[T002]'), '02-333-4444');
});

// ---------- 운영사로 아무것도 보내지 않음 ----------
test('앱 코드의 보내는 곳에 운영사 ERP·DB 주소가 없음(옛 연결 상수만 예외)', () => {
  const dir = path.join(__dirname, '..', 'src');
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.(js|html|json)$/.test(f.name)) files.push(p); } };
  walk(dir);
  const hits = [];
  for (const f of files) {
    if (f.endsWith(`${path.sep}connection.js`)) continue;
    const s = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    if (/lfbctqzntqhmpsxlxjxo|smb-tax-erp\.vercel\.app|sb_publishable_WKaDw/.test(s)) hits.push(path.relative(dir, f));
  }
  assert.deepEqual(hits, []);
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  assert.equal(cfg.erpUrl, undefined);
  assert.equal(cfg.aiEndpoint, undefined);
  assert.equal(cfg.erpPublishableKey, undefined);
});

test('ERP 없이도 회사 키로 AI(2026-12-18 사용자 결정 "회사 키로 열기"): 문서·세무 모듈이 같은 문을 지나고, 위쪽 표시는 지금 쓰는 AI', () => {
  const { AiGate } = require('../src/main/ai-gate');
  const M = require('../src/main/modules');
  let d = null;
  const g = new AiGate({ load: () => d, save: (v) => { d = JSON.parse(JSON.stringify(v)); } });
  const mods = M.normalize({ erp: false });
  const ai = { ok: true, provider: 'anthropic' };
  assert.equal(g.before({ mods, request: { module: 'docs' }, profileId: 'local-1', ai }).code, 'ai_notice', '처음엔 사전 고지(AI 회사마다 한 번)');
  g.ack('local-1', 'anthropic');
  for (const module of ['docs', 'tax']) assert.equal(g.before({ mods, request: { module }, profileId: 'local-1', ai }).ok, true, `${module}: ERP 없이 회사 키로 보냄`);
  const none = g.before({ mods, request: { module: 'docs' }, profileId: 'local-1', ai: { ok: false, code: 'no_ai', message: '키가 없어요.' } });
  assert.equal(none.ok, false, '키가 없으면 보내지 않음');
  const shell = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'renderer', 'shell.js'), 'utf8');
  assert.doesNotMatch(shell, /ERP 서버 경유/, '옛 표시 문구 없음');
  assert.match(shell, /AI_NAMES = \{ anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini'/);
  const main = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /aiConnected: aiNow\(\)\.ok, ai: aiKeysState\(\)\.current/);
});
