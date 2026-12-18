'use strict';
// AI 문(2.0): 어느 모듈에서 부르든 AI로 보내기 전에 같은 확인을 거친다.
// 1) 모듈이 켜져 있는지(modules.js)
// 2) 내 AI가 있는지: 회사가 계약한 AI 회사와 API 키(ai-keys.js). 운영사 서버·운영사 키는 없다.
//    ERP·회계 모듈이 꺼져 있어도 회사 키가 있으면 쓴다(1.0에서는 보낼 곳이 운영사 서버뿐이라 막았음).
// 3) AI 기본법 제31조 제1항 사전 고지: 사람(프로필)마다, AI 회사마다 한 번. 고지 문구가 바뀌면 다시.
// 4) 회사 ERP 서버 함수를 쓰는 경우(옛 연결·확장 설치)만: 그 서버가 국외 처리 동의가 없다며 막으면(409 consent·kr_only)
//    이번 실행 동안 그 회사의 서버 AI 요청을 이 PC에서 먼저 멈춘다. 그 서버는 회사 것(옛 연결이면 운영사 것)이다.
// 결과 표시(제31조 제2항)는 화면 쪽에서 답마다 'AI 생성 (회사 이름) · 처리: …'을 붙인다.

const crypto = require('node:crypto');
const M = require('./modules');
const { PROVIDERS } = require('./ai-direct');

const NOTICE_VERSION = '2026-12-18';
const NOTICE_TITLE = '생성형 AI 사용 안내';

function noticeLines(provider) {
  const P = PROVIDERS[provider];
  const who = P ? P.name : '회사 ERP 서버에 연결된 AI';
  const where = P ? P.where : '회사 ERP 서버 설정에 따름';
  return [
    `이 기능은 생성형 인공지능(${who})으로 동작해요. 답과 요약은 참고 자료이며 사실과 다를 수 있어요.`,
    P
      ? `질문과 화면 글은 회사가 ${P.short}와 직접 계약한 API 키로 이 PC에서 ${where}로 바로 가요. 브라우저 운영사 서버는 거치지 않고, 운영사는 키·질문·답을 볼 수 없어요.`
      : '질문과 화면 글은 회사 ERP 서버를 거쳐 AI로 가요.',
    '보내기 전에 이 PC에서 주민·외국인등록번호와 카드번호는 지우고, 이메일·전화·사업자번호·계좌번호는 가명 코드로 바꿨다가 답에서 되돌려요. 사람 이름은 그대로 보내요.',
    P ? `${where}로 보내는 것은 회사의 개인정보 국외 이전이라, 회사 개인정보처리방침에 알려야 해요(회사 몫).` : '회사 ERP 서버가 AI를 국외(미국 등)에서 처리하면 회사의 개인정보 국외 이전이라, 회사 개인정보처리방침에 알려야 해요(회사 몫).',
    'AI가 만든 결과는 담당자가 확인한 뒤 쓰세요. 신고서 제출·납부·전자서명은 AI가 하지 않아요.',
  ];
}
// 기본(Claude) 문구
const NOTICE_LINES = noticeLines('anthropic');
const resultLabel = (provider) => `AI 생성 (${PROVIDERS[provider] ? PROVIDERS[provider].short : 'AI'}) · 검토 전 참고 자료`;
const RESULT_LABEL = resultLabel('anthropic');
const LOCAL_LABEL = '이 PC에서 처리 · AI 안 씀';

const BLOCK_CODES = new Set(['consent', 'kr_only']);

const hashId = (id, provider = '') => crypto.createHash('sha256').update(`ai-notice\u0000${String(id)}${provider ? `\u0000${provider}` : ''}`).digest('hex').slice(0, 32);

class AiGate {
  // load/save: 고지 확인 기록 파일(이 PC). profileId가 없으면(로그인·본인 확인 전) 이번 실행 동안만 기억한다.
  constructor({ load = () => null, save = () => {}, now = Date.now } = {}) {
    this.load = load;
    this.save = save;
    this.now = now;
    this.memAck = new Set(); // 프로필 없이 확인한 AI 회사
    this.blocked = new Map(); // companyKey -> { code, message, at }
    this.lastRoute = null;
    let d = null;
    try {
      d = load();
    } catch {
      d = null;
    }
    this.acks = d && typeof d === 'object' && d.acks && typeof d.acks === 'object' ? { ...d.acks } : {};
  }

  notice(provider = 'anthropic') {
    return { version: NOTICE_VERSION, title: NOTICE_TITLE, provider, lines: noticeLines(provider), resultLabel: resultLabel(provider), localLabel: LOCAL_LABEL };
  }

  noticeNeeded(profileId, provider = 'anthropic') {
    if (!profileId) return !this.memAck.has(provider);
    return this.acks[hashId(profileId, provider)] !== NOTICE_VERSION;
  }

  ack(profileId, provider = 'anthropic') {
    this.memAck.add(provider);
    if (!profileId) return { ok: true, saved: false };
    this.acks[hashId(profileId, provider)] = NOTICE_VERSION;
    try {
      this.save({ v: 2, acks: this.acks });
      return { ok: true, saved: true };
    } catch {
      return { ok: true, saved: false };
    }
  }

  _ckey(companyId) {
    return String(companyId || '-');
  }

  // AI로 보내기 전. ctx: { mods, request, profileId, companyId, ai: { ok, provider, code, message } }
  before(ctx) {
    const mods = ctx.mods || M.defaults();
    const allowed = M.requestAllowed(mods, ctx.request);
    if (!allowed.ok) return { ok: false, code: 'module_off', module: allowed.module, message: allowed.message };
    const ai = ctx.ai || { ok: false, code: 'no_ai', message: 'AI 연결이 없어요.' };
    if (!ai.ok) {
      return {
        ok: false,
        code: ai.code || 'no_ai',
        module: allowed.module,
        message: `${ai.message || 'AI 연결이 없어요.'} 문서 요약·표, 세무 도움말처럼 이 PC 안에서 하는 일은 그대로 돼요.`,
      };
    }
    const provider = ai.provider;
    if (this.noticeNeeded(ctx.profileId, provider)) {
      return { ok: false, code: 'ai_notice', module: allowed.module, notice: this.notice(provider), message: '생성형 AI 사용 안내를 확인한 뒤 보낼게요.' };
    }
    if (provider === 'erp_server') {
      const b = this.blocked.get(this._ckey(ctx.companyId));
      if (b) return { ok: false, code: b.code, module: allowed.module, message: b.message, gate: true };
    }
    return { ok: true, module: allowed.module, provider };
  }

  // 답을 받은 뒤. 회사 ERP 서버가 국외 처리 동의가 없어 막았으면 그 회사는 이번 실행 동안 이 PC에서 먼저 멈춘다.
  after(ctx, out) {
    if (!out) return out;
    const key = this._ckey(ctx.companyId);
    if (!out.ok && BLOCK_CODES.has(out.code)) {
      this.blocked.set(key, { code: out.code, message: String(out.message || '국외 처리 동의가 필요해요'), at: this.now() });
    } else if (out.ok) {
      this.blocked.delete(key);
      if (out.route) this.lastRoute = out.route;
    }
    return out;
  }

  recheck(companyId) {
    return { ok: true, cleared: this.blocked.delete(this._ckey(companyId)) };
  }

  state(ctx = {}) {
    const b = this.blocked.get(this._ckey(ctx.companyId));
    const provider = ctx.ai && ctx.ai.ok ? ctx.ai.provider : null;
    return {
      noticeNeeded: provider ? this.noticeNeeded(ctx.profileId, provider) : false,
      notice: this.notice(provider || 'anthropic'),
      ai: ctx.ai ? { ok: !!ctx.ai.ok, provider, message: ctx.ai.ok ? '' : ctx.ai.message || '' } : null,
      blocked: b ? { code: b.code, message: b.message } : null,
      route: this.lastRoute,
    };
  }
}

module.exports = { AiGate, NOTICE_VERSION, NOTICE_LINES, RESULT_LABEL, LOCAL_LABEL, BLOCK_CODES, hashId, noticeLines, resultLabel };
