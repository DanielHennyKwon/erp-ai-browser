'use strict';
// 내 AI(2.0): 회사가 AI 회사와 직접 계약한 API 키로, 이 PC에서 AI 회사로 바로 묻는다.
// 운영사 서버를 거치지 않고, 운영사는 키·질문·답을 보지 않는다.
// 세 회사를 같은 모양으로 다루려고 SDK 대신 fetch로 부른다(새 의존성 없음). 보내는 주소는 아래 BASE로 고정한다.

const PROVIDERS = Object.freeze({
  anthropic: Object.freeze({
    id: 'anthropic',
    name: 'Claude (Anthropic)',
    short: 'Claude',
    where: 'Anthropic (미국)',
    country: '미국',
    base: 'https://api.anthropic.com',
    defaultModel: 'claude-opus-5-5',
    keyHint: 'sk-ant-…',
    console: 'https://console.anthropic.com/settings/keys',
  }),
  openai: Object.freeze({
    id: 'openai',
    name: 'OpenAI',
    short: 'OpenAI',
    where: 'OpenAI (미국)',
    country: '미국',
    base: 'https://api.openai.com',
    defaultModel: '',
    keyHint: 'sk-…',
    console: 'https://platform.openai.com/api-keys',
  }),
  gemini: Object.freeze({
    id: 'gemini',
    name: 'Google Gemini',
    short: 'Gemini',
    where: 'Google (미국 등)',
    country: '미국 등',
    base: 'https://generativelanguage.googleapis.com',
    defaultModel: '',
    keyHint: 'AIza…',
    console: 'https://aistudio.google.com/apikey',
  }),
});
const IDS = Object.keys(PROVIDERS);
const MAX_TOKENS = 16000;
const TIMEOUT_MS = 120000;

const isProvider = (id) => IDS.includes(id);

// 키 모양: 공백·줄바꿈이 없고 길이가 적당한지만 본다(회사마다 형식이 바뀔 수 있음).
function checkKey(provider, key) {
  const k = String(key || '').trim();
  if (!isProvider(provider)) return { ok: false, message: 'AI 회사를 골라 주세요.' };
  if (k.length < 20 || k.length > 400 || /\s/.test(k)) return { ok: false, message: 'API 키 모양이 아니에요. AI 회사 콘솔에서 복사한 키 전체를 붙여 넣어 주세요.' };
  if (provider === 'anthropic' && /^sk-ant-admin/.test(k)) return { ok: false, message: '관리자(Admin) 키예요. 일반 API 키를 넣어 주세요.' };
  return { ok: true, key: k };
}

// Claude 새 모델은 effort와 거절 시 다른 모델로 넘기기(fallbacks)를 쓴다.
const CLAUDE_NEW = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/;
const CLAUDE_EFFORT = /^claude-(fable-5(-[12])?|opus-5(-5)?|opus-4-[5-8]|sonnet-5(-5)?|haiku-5-5)$/;

function httpMessage(status, body, providerName) {
  const raw = body && (body.error && (body.error.message || body.error.type)) ? String(body.error.message || body.error.type) : '';
  const tail = raw ? ` (${raw.slice(0, 200)})` : '';
  if (status === 401 || status === 403) return `${providerName} 키가 맞지 않거나 권한이 없어요. 키를 다시 넣어 주세요.${tail}`;
  if (status === 404) return `${providerName}에서 이 모델을 찾지 못했어요. 내 AI에서 [키 시험]으로 모델을 다시 골라 주세요.${tail}`;
  if (status === 429) return `${providerName} 사용 한도나 결제 잔액에 걸렸어요. ${providerName} 콘솔에서 한도·결제를 확인해 주세요.${tail}`;
  if (status === 529 || status === 503) return `${providerName} 서버가 바빠요. 잠시 뒤 다시 해 주세요.`;
  if (status >= 500) return `${providerName} 서버 오류(${status})예요. 잠시 뒤 다시 해 주세요.`;
  return `${providerName} 요청 오류(${status})${tail}`;
}

async function jsonOf(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

// ---------- 모델 목록(키 시험) ----------
async function listModels(provider, key, fetchImpl = fetch) {
  const c = checkKey(provider, key);
  if (!c.ok) return c;
  const P = PROVIDERS[provider];
  try {
    let res;
    let ids = [];
    if (provider === 'anthropic') {
      res = await fetchImpl(`${P.base}/v1/models?limit=100`, { headers: { 'x-api-key': c.key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15000) });
      const d = await jsonOf(res);
      if (!res.ok) return { ok: false, message: httpMessage(res.status, d, P.name) };
      ids = (d.data || []).map((m) => String(m.id || '')).filter((id) => /^claude-/.test(id));
    } else if (provider === 'openai') {
      res = await fetchImpl(`${P.base}/v1/models`, { headers: { Authorization: `Bearer ${c.key}` }, signal: AbortSignal.timeout(15000) });
      const d = await jsonOf(res);
      if (!res.ok) return { ok: false, message: httpMessage(res.status, d, P.name) };
      ids = (d.data || []).map((m) => String(m.id || '')).filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id) && !/(audio|realtime|tts|transcribe|image|search|embedding|moderation|instruct)/.test(id));
    } else {
      res = await fetchImpl(`${P.base}/v1beta/models?pageSize=200`, { headers: { 'x-goog-api-key': c.key }, signal: AbortSignal.timeout(15000) });
      const d = await jsonOf(res);
      if (!res.ok) return { ok: false, message: httpMessage(res.status, d, P.name) };
      ids = (d.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name || '').replace(/^models\//, '')).filter((id) => /^gemini-/.test(id) && !/(embedding|image|tts|audio|live)/.test(id));
    }
    ids = Array.from(new Set(ids)).sort().reverse();
    return { ok: true, models: ids.slice(0, 80), suggested: suggestModel(provider, ids) };
  } catch (err) {
    return { ok: false, message: `${P.name}에 연결하지 못했어요: ${(err && err.message) || err}` };
  }
}

function suggestModel(provider, ids) {
  const list = Array.isArray(ids) ? ids : [];
  const P = PROVIDERS[provider];
  if (P && P.defaultModel && list.includes(P.defaultModel)) return P.defaultModel;
  const prefer = provider === 'anthropic' ? [/^claude-opus-/, /^claude-sonnet-/] : provider === 'openai' ? [/^gpt-\d/] : [/^gemini-[\d.]+-pro/, /^gemini-/];
  for (const re of prefer) {
    const hit = list.filter((id) => re.test(id) && !/(preview|exp|mini|nano|lite|-\d{8}$)/.test(id)).sort().reverse()[0];
    if (hit) return hit;
  }
  return list[0] || (P ? P.defaultModel : '');
}

// ---------- 묻기 ----------
// req: { provider, key, model, instructions, input }
// 돌려줌: { ok, answer, route:{ overseas, where, provider, model } } 또는 { ok:false, message, code? }
async function ask(req, fetchImpl = fetch) {
  const provider = req && req.provider;
  const c = checkKey(provider, req && req.key);
  if (!c.ok) return { ok: false, code: 'no_ai', message: c.message };
  const P = PROVIDERS[provider];
  const model = String((req && req.model) || P.defaultModel || '').trim();
  if (!model) return { ok: false, code: 'no_model', message: `${P.name} 모델을 골라 주세요(⚙ 설정 > 내 AI > 키 시험).` };
  const instructions = String((req && req.instructions) || '');
  const input = String((req && req.input) || '');
  const route = { overseas: true, where: P.where, provider, model, via: 'direct' };
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    if (provider === 'anthropic') {
      const headers = { 'content-type': 'application/json', 'x-api-key': c.key, 'anthropic-version': '2023-06-01' };
      const body = { model, max_tokens: MAX_TOKENS, system: instructions, messages: [{ role: 'user', content: input }] };
      if (CLAUDE_EFFORT.test(model)) body.output_config = { effort: 'medium' };
      if (CLAUDE_NEW.test(model)) {
        headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
        body.fallbacks = 'default';
      }
      const res = await fetchImpl(`${P.base}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body), signal });
      const d = await jsonOf(res);
      if (!res.ok) return { ok: false, message: httpMessage(res.status, d, P.name), route };
      if (d.stop_reason === 'refusal') return { ok: false, code: 'refusal', message: 'AI가 이 요청을 거절했어요. 질문을 바꾸거나 화면 내용을 줄여 다시 해 주세요.', route };
      const text = (d.content || []).filter((b) => b && b.type === 'text').map((b) => b.text || '').join('');
      const cut = d.stop_reason === 'max_tokens' ? '\n\n(답이 길어 중간에 끊겼어요)' : '';
      return { ok: true, answer: text + cut, route: { ...route, model: String(d.model || model) } };
    }
    if (provider === 'openai') {
      const body = { model, instructions, input, max_output_tokens: MAX_TOKENS };
      const res = await fetchImpl(`${P.base}/v1/responses`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${c.key}` }, body: JSON.stringify(body), signal });
      const d = await jsonOf(res);
      if (!res.ok) return { ok: false, message: httpMessage(res.status, d, P.name), route };
      let text = typeof d.output_text === 'string' ? d.output_text : '';
      if (!text) {
        for (const item of d.output || []) {
          for (const part of (item && item.content) || []) {
            if (part && part.type === 'output_text' && typeof part.text === 'string') text += part.text;
            if (part && part.type === 'refusal') return { ok: false, code: 'refusal', message: 'AI가 이 요청을 거절했어요.', route };
          }
        }
      }
      const cut = d.status === 'incomplete' ? '\n\n(답이 길어 중간에 끊겼어요)' : '';
      return { ok: true, answer: text + cut, route };
    }
    // gemini
    const body = {
      systemInstruction: { parts: [{ text: instructions }] },
      contents: [{ role: 'user', parts: [{ text: input }] }],
      generationConfig: { maxOutputTokens: MAX_TOKENS },
    };
    const res = await fetchImpl(`${P.base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': c.key }, body: JSON.stringify(body), signal });
    const d = await jsonOf(res);
    if (!res.ok) return { ok: false, message: httpMessage(res.status, d, P.name), route };
    if (d.promptFeedback && d.promptFeedback.blockReason) return { ok: false, code: 'refusal', message: 'AI가 이 요청을 거절했어요.', route };
    const cand = (d.candidates || [])[0] || {};
    const text = (((cand.content || {}).parts) || []).map((p) => p.text || '').join('');
    if (!text && cand.finishReason === 'SAFETY') return { ok: false, code: 'refusal', message: 'AI가 이 요청을 거절했어요.', route };
    const cut = cand.finishReason === 'MAX_TOKENS' ? '\n\n(답이 길어 중간에 끊겼어요)' : '';
    return { ok: true, answer: text + cut, route };
  } catch (err) {
    const aborted = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return { ok: false, message: aborted ? `${P.name}가 ${TIMEOUT_MS / 1000}초 안에 답하지 않았어요.` : `${P.name}에 연결하지 못했어요: ${(err && err.message) || err}`, route };
  }
}

function publicProviders() {
  return IDS.map((id) => ({ id, name: PROVIDERS[id].name, where: PROVIDERS[id].where, keyHint: PROVIDERS[id].keyHint, console: PROVIDERS[id].console, defaultModel: PROVIDERS[id].defaultModel }));
}

module.exports = { PROVIDERS, IDS, isProvider, checkKey, listModels, suggestModel, ask, publicProviders, MAX_TOKENS };
