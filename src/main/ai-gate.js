'use strict';
// AI 문(1.0): 어느 모듈에서 부르든 AI로 보내기 전에 같은 확인을 거친다.
// 1) 모듈이 켜져 있는지(modules.js)
// 2) AI 기본법 제31조 제1항 사전 고지: 사람(프로필)마다 한 번, 고지 문구가 바뀌면 다시
// 3) 국외 처리 동의: ERP 서버(_shared/ai-guard.ts)가 회사의 companies.data.ai.overseas를 보고 막으면(409 consent·kr_only)
//    이번 실행 동안 그 회사의 AI 요청을 이 PC에서 먼저 멈춘다. 동의 여부의 기준은 늘 서버다(AI_CONSENT_GATE=off면 서버가 통과시킴).
// 4) AI 계정: AI는 ERP 서버를 거쳐서만 쓴다(본사 방침: Claude API만). ERP 모듈을 끈 채로는 보낼 곳이 없으니 보내지 않는다.
// 결과 표시(제31조 제2항)는 화면 쪽에서 답마다 'AI 생성 (Claude)'을 붙인다.

const crypto = require('node:crypto');
const M = require('./modules');

const NOTICE_VERSION = '2026-12-17';
const NOTICE_TITLE = '생성형 AI 사용 안내';
const NOTICE_LINES = [
  '이 기능은 생성형 인공지능(Anthropic Claude)으로 동작해요. 답과 요약은 참고 자료이며 사실과 다를 수 있어요.',
  '보내기 전에 주민·외국인등록번호와 카드번호는 이 PC에서 가리고, 이름·전화·이메일·계좌·사업자번호는 ERP 서버(서울)가 가명 코드로 바꿔 보내요.',
  'AI 처리는 국내(Amazon Bedrock 서울)가 준비되면 국내에서 하고, 국외(미국 Anthropic)로 처리하려면 회사 대표·관리자가 ERP의 AI 설정에서 국외 처리에 동의해야 해요.',
  'AI가 만든 결과는 담당자가 확인한 뒤 쓰세요. 신고서 제출·납부·전자서명은 AI가 하지 않아요.',
];
const RESULT_LABEL = 'AI 생성 (Claude) · 검토 전 참고 자료';
const LOCAL_LABEL = '이 PC에서 처리 · AI 안 씀';

const BLOCK_CODES = new Set(['consent', 'kr_only']);

const hashId = (id) => crypto.createHash('sha256').update(`ai-notice\u0000${String(id)}`).digest('hex').slice(0, 32);

class AiGate {
  // load/save: 고지 확인 기록 파일(이 PC). profileId가 없으면(로그인·본인 확인 전) 이번 실행 동안만 기억한다.
  constructor({ load = () => null, save = () => {}, now = Date.now } = {}) {
    this.load = load;
    this.save = save;
    this.now = now;
    this.memAck = false;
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

  notice() {
    return { version: NOTICE_VERSION, title: NOTICE_TITLE, lines: NOTICE_LINES.slice(), resultLabel: RESULT_LABEL, localLabel: LOCAL_LABEL };
  }

  noticeNeeded(profileId) {
    if (!profileId) return !this.memAck;
    return this.acks[hashId(profileId)] !== NOTICE_VERSION;
  }

  ack(profileId) {
    this.memAck = true;
    if (!profileId) return { ok: true, saved: false };
    this.acks[hashId(profileId)] = NOTICE_VERSION;
    try {
      this.save({ v: 1, acks: this.acks });
      return { ok: true, saved: true };
    } catch {
      return { ok: true, saved: false };
    }
  }

  _ckey(companyId) {
    return String(companyId || '-');
  }

  // AI로 보내기 전. ctx: { mods, request, profileId, companyId, erpOn }
  before(ctx) {
    const mods = ctx.mods || M.defaults();
    const allowed = M.requestAllowed(mods, ctx.request);
    if (!allowed.ok) return { ok: false, code: 'module_off', module: allowed.module, message: allowed.message };
    if (!M.enabled(mods, 'erp') || ctx.erpOn === false) {
      return {
        ok: false,
        code: 'no_account',
        module: allowed.module,
        message: 'AI는 ERP 계정(서버의 Claude)으로만 써요. ERP·회계 모듈을 켜고 로그인하면 AI를 쓸 수 있어요. 문서 요약·표, 세무 도움말처럼 이 PC 안에서 하는 일은 그대로 돼요.',
      };
    }
    if (this.noticeNeeded(ctx.profileId)) {
      return { ok: false, code: 'ai_notice', module: allowed.module, notice: this.notice(), message: '생성형 AI 사용 안내를 확인한 뒤 보낼게요.' };
    }
    const b = this.blocked.get(this._ckey(ctx.companyId));
    if (b) return { ok: false, code: b.code, module: allowed.module, message: b.message, gate: true };
    return { ok: true, module: allowed.module };
  }

  // 서버 답을 받은 뒤. 국외 처리 동의가 없어 막혔으면 그 회사는 이번 실행 동안 이 PC에서 먼저 멈춘다.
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

  // 대표·관리자가 ERP에서 동의한 뒤 [다시 확인]
  recheck(companyId) {
    return { ok: true, cleared: this.blocked.delete(this._ckey(companyId)) };
  }

  state(ctx = {}) {
    const b = this.blocked.get(this._ckey(ctx.companyId));
    return {
      noticeNeeded: this.noticeNeeded(ctx.profileId),
      notice: this.notice(),
      blocked: b ? { code: b.code, message: b.message } : null,
      route: this.lastRoute,
    };
  }
}

module.exports = { AiGate, NOTICE_VERSION, NOTICE_LINES, RESULT_LABEL, LOCAL_LABEL, BLOCK_CODES, hashId };
