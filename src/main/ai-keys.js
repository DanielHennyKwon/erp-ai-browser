'use strict';
// 내 AI 키 보관(2.0): 회사가 AI 회사와 직접 계약한 API 키를 이 PC에 암호화(Windows DPAPI)해 사람(프로필)별로 둔다.
// 키는 화면(렌더러)으로 돌려주지 않고 끝 4자리만 보여 준다. 운영사 서버로는 어떤 경우에도 보내지 않는다.
// 저장 형식: { v:1, provider, keys:{anthropic:'…'}, models:{anthropic:'claude-opus-5-5'}, overseas:{anthropic:'2026-12-18'}, erpServer:false }

const { PROVIDERS, IDS, isProvider, checkKey } = require('./ai-direct');

const OVERSEAS_VERSION = '2026-12-18';

function normalize(d) {
  const src = d && typeof d === 'object' ? d : {};
  const out = { v: 1, provider: isProvider(src.provider) || src.provider === 'erp_server' ? src.provider : null, keys: {}, models: {}, overseas: {} };
  for (const id of IDS) {
    if (src.keys && typeof src.keys[id] === 'string' && checkKey(id, src.keys[id]).ok) out.keys[id] = src.keys[id].trim();
    if (src.models && typeof src.models[id] === 'string' && /^[A-Za-z0-9._:/-]{1,120}$/.test(src.models[id])) out.models[id] = src.models[id];
    if (src.overseas && typeof src.overseas[id] === 'string') out.overseas[id] = src.overseas[id];
  }
  return out;
}

class AiKeyBook {
  // load/save: 암호화 저장 파일(ProfileStore 'aikeys'). allowErpServer: 회사 ERP 서버 함수를 고를 수 있는지(옛 연결 또는 회사가 배포한 경우)
  constructor({ load = () => null, save = () => {} } = {}) {
    this.save = save;
    let d = null;
    try {
      d = load();
    } catch {
      d = null;
    }
    this.d = normalize(d);
  }

  _persist() {
    this.save(this.d);
  }

  // 지금 쓰는 AI. 돌려줌: { ok, provider, key, model, overseasOk } 또는 { ok:false, code, message }
  current({ allowErpServer = false } = {}) {
    const p = this.d.provider;
    if (p === 'erp_server') {
      if (!allowErpServer) return { ok: false, code: 'no_ai', message: '회사 ERP 서버 AI를 쓸 수 없는 연결이에요. ⚙ 설정 > 내 AI에서 AI 회사와 키를 넣어 주세요.' };
      return { ok: true, provider: 'erp_server' };
    }
    if (!p || !this.d.keys[p]) return { ok: false, code: 'no_ai', message: 'AI를 쓰려면 ⚙ 설정 > 내 AI에서 회사가 계약한 AI 회사(Claude·OpenAI·Gemini)와 API 키를 넣어 주세요. 운영사 서버는 거치지 않아요.' };
    const model = this.d.models[p] || PROVIDERS[p].defaultModel || '';
    if (!model) return { ok: false, code: 'no_model', message: `${PROVIDERS[p].name} 모델을 골라 주세요(⚙ 설정 > 내 AI > 키 시험).` };
    return { ok: true, provider: p, key: this.d.keys[p], model, overseasOk: this.d.overseas[p] === OVERSEAS_VERSION };
  }

  // 키 넣기. overseasAck: 회사가 이 AI 회사로 보내는 것(국외 이전)을 처리방침에 알렸거나 알릴 것을 확인했는지
  setKey(provider, key, { model, overseasAck } = {}) {
    const c = checkKey(provider, key);
    if (!c.ok) return c;
    if (overseasAck !== true) return { ok: false, message: `${PROVIDERS[provider].where}로 보내는 것은 회사의 개인정보 국외 이전이에요. 회사 처리방침에 알렸는지(또는 알릴 것인지) 확인하는 칸을 체크해 주세요.` };
    this.d.keys[provider] = c.key;
    this.d.overseas[provider] = OVERSEAS_VERSION;
    if (model && /^[A-Za-z0-9._:/-]{1,120}$/.test(model)) this.d.models[provider] = model;
    this.d.provider = provider;
    this._persist();
    return { ok: true };
  }

  setModel(provider, model) {
    if (!isProvider(provider) || !/^[A-Za-z0-9._:/-]{1,120}$/.test(String(model || ''))) return { ok: false, message: '모델 이름이 맞지 않아요.' };
    this.d.models[provider] = String(model);
    this._persist();
    return { ok: true };
  }

  use(provider) {
    if (provider !== 'erp_server' && !isProvider(provider)) return { ok: false, message: '모르는 AI 회사예요.' };
    if (isProvider(provider) && !this.d.keys[provider]) return { ok: false, message: '먼저 그 AI 회사의 키를 넣어 주세요.' };
    this.d.provider = provider;
    this._persist();
    return { ok: true };
  }

  clear(provider) {
    if (!isProvider(provider)) return { ok: false };
    delete this.d.keys[provider];
    delete this.d.overseas[provider];
    if (this.d.provider === provider) this.d.provider = IDS.find((id) => this.d.keys[id]) || null;
    this._persist();
    return { ok: true };
  }

  key(provider) {
    return this.d.keys[provider] || null;
  }

  // 화면에 보낼 상태: 키는 끝 4자리만
  publicState() {
    return {
      provider: this.d.provider,
      list: IDS.map((id) => ({ id, name: PROVIDERS[id].name, where: PROVIDERS[id].where, keyHint: PROVIDERS[id].keyHint, console: PROVIDERS[id].console, hasKey: !!this.d.keys[id], last4: this.d.keys[id] ? this.d.keys[id].slice(-4) : '', model: this.d.models[id] || PROVIDERS[id].defaultModel || '' })),
    };
  }
}

module.exports = { AiKeyBook, OVERSEAS_VERSION, normalize };
