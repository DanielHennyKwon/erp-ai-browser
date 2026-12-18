'use strict';
// 이 PC에서 하는 가명 처리(2.0): AI로 보내기 전에 바꾸고, 답을 받은 뒤 이 PC에서만 되돌린다.
// 1.x에서는 운영사 ERP 서버(서울)가 했다. 2.0은 AI를 회사 키로 이 PC에서 바로 부르므로 여기서 한다.
// - 지우기(되돌리지 않음): 주민·외국인등록번호 뒤 7자리, 카드번호 가운데 8자리 (erp-guide.maskRrn)
// - 가명 코드(답에서 되돌림): 이메일 [E001], 전화 [T001], 사업자등록번호 [B001], 계좌번호 [A001]
// - 사람 이름은 이 PC에서 확실히 찾을 수 없어 바꾸지 않는다(고지 문구에 적음).
// 복원표는 이 요청의 메모리에만 있고 어디에도 저장하지 않는다.

const { maskRrn } = require('./erp-guide');

// 순서가 중요하다: 이메일 → 사업자번호(3-2-5) → 전화 → 계좌.
const RULES = [
  { tag: 'E', re: /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}/g },
  { tag: 'B', re: /(?<![\d-])\d{3}-\d{2}-\d{5}(?![\d-])/g },
  // 휴대폰·지역번호·대표번호(1588 등)
  { tag: 'T', re: /(?<![\d-])(?:01[016789]|02|0[3-6][1-5]|070|050\d)[- .]?\d{3,4}[- .]?\d{4}(?![\d-])|(?<![\d-])1[5-9]\d{2}-\d{4}(?![\d-])/g },
  // 계좌: 숫자 묶음 3~4개를 '-'로 이은 10~16자리(날짜·금액·주민번호·카드번호 모양은 앞에서 빠지거나 아래에서 거름)
  { tag: 'A', re: /(?<![\d-])\d{2,6}-\d{2,6}-\d{2,8}(?:-\d{1,6})?(?![\d-])/g },
];

const digits = (s) => s.replace(/\D/g, '').length;
const looksDate = (s) => /^(19|20)\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s);

class Pseudo {
  constructor() {
    this.map = new Map(); // 원래 값 → 코드
    this.back = new Map(); // 코드 → 원래 값
    this.counts = { E: 0, T: 0, B: 0, A: 0 };
  }

  _code(tag, value) {
    if (this.map.has(value)) return this.map.get(value);
    this.counts[tag] += 1;
    const code = `[${tag}${String(this.counts[tag]).padStart(3, '0')}]`;
    this.map.set(value, code);
    this.back.set(code, value);
    return code;
  }

  // 보낼 글을 바꾼다.
  apply(text) {
    let s = maskRrn(String(text || ''));
    for (const r of RULES) {
      s = s.replace(r.re, (m) => {
        if (r.tag === 'A') {
          const n = digits(m);
          if (n < 10 || n > 16 || looksDate(m) || m.includes('*')) return m;
        }
        return this._code(r.tag, m);
      });
    }
    return s;
  }

  // 받은 답을 되돌린다(이 PC에서만).
  restore(text) {
    if (!this.back.size) return String(text || '');
    return String(text || '').replace(/\[([ETBA])(\d{3})\]/g, (m) => (this.back.has(m) ? this.back.get(m) : m));
  }

  summary() {
    return { ...this.counts, total: this.counts.E + this.counts.T + this.counts.B + this.counts.A };
  }
}

// 요청 하나(질문·페이지·ERP 페이지)를 한 복원표로 바꾼다.
function pseudonymizeRequest(request) {
  const p = new Pseudo();
  const r = { ...(request || {}) };
  if (r.question) r.question = p.apply(r.question);
  if (r.page) r.page = { ...r.page, text: p.apply(r.page.text || ''), title: p.apply(r.page.title || '') };
  if (r.erpPage) r.erpPage = { ...r.erpPage, text: p.apply(r.erpPage.text || ''), title: p.apply(r.erpPage.title || '') };
  return { request: r, pseudo: p };
}

module.exports = { Pseudo, pseudonymizeRequest, RULES };
