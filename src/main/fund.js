'use strict';
// 투자·운용 업종 묶음(2026-12-18 초안): 회사 ERP에 '7. 투자·운용' 메뉴(smb-tax-erp 투자·운용 모듈)가 있고
// 그 회사의 업종 묶음이 '투자·자산운용'(fund)일 때만 브라우저에 메뉴·모듈·AI 도움말을 보인다.
// - 업종은 ERP가 정한다: 회사 정보 > 업종 묶음(co.indProf), 비우면 업종코드·업태·종목으로 추정(ERP indProf()).
//   브라우저는 같은 판단을 다시 하지 않고, ERP 탭에서 ERP가 낸 답과 실제 왼쪽 메뉴(data-view="fund")를 읽는다.
// - 이 모듈이 없는 ERP(옛 판), 다른 업종, 쉬운 화면, 권한이 꺼진 직원이면 메뉴가 없으므로 아무것도 보이지 않는다.
// - 숫자 계산(관리보수·연령분석·평가)은 ERP가 한다. AI는 화면에 보이는 숫자만 쓰고 세법·회계 판단은 "확인 필요".
// - 이 파일은 Electron 없이 시험한다(test/fund.test.js).

const IND = 'fund';

// ERP 화면 안 투자·운용 탭(ERP cFund의 UI.fdTab 값과 같음)
const TABS = [
  { id: 'funds', name: '펀드·조합 대장', help: '펀드·조합 이름·종류·결성일·만기·약정총액·출자잔액·운용사 지분·보수 조건' },
  { id: 'lps', name: '출자자', help: '펀드별 출자자 명부와 약정·납입·반환' },
  { id: 'fee', name: '관리보수', help: '기준액 × 보수율 × 일수 ÷ 그해 날수(윤년 366일). 해가 바뀌는 날·보수율이 바뀌는 날에서 나눠 셈. [보수 전표 만들기]는 같은 펀드·같은 기간을 다시 만들지 않음' },
  { id: 'ar', name: '미수 보수', help: '먼저 생긴 보수부터 받은 것으로 보고(선입선출) 나이를 셈. 줄어든 금액을 현금 회수·대손·그 밖으로 나눔' },
  { id: 'hold', name: '투자자산', help: '보유 주체·종목·종류·수량·취득가·기말 단가·평가액. 비상장 등은 평가액이 취득가의 절반 미만이면 손상 검토 표시' },
];
const TAB_IDS = TABS.map((t) => t.id);

// 투자·운용 화면 연결 점검 규칙. ERP 공통 규칙(R1~R20, erp-guide.js)과 겹치지 않게 F 번호를 쓴다(내부 설계서 투자·운용 장).
const RULES = {
  F1: ['관리보수 계산 = 보수 전표', '관리보수 탭 기간 계산 합계(공급가)', '관리보수수익 계정(같은 기간)'],
  F2: ['미수 보수 잔액 = 미수운용수익 계정', '미수 보수 탭 잔액 합계', '미수운용수익 계정 잔액'],
  F3: ['출자자 합계 = 펀드 출자잔액', '출자자 탭 펀드별 납입 − 반환 합계', '펀드·조합 대장 출자잔액'],
  F4: ['투자자산 대장 = 장부 투자 계정', '투자자산 탭 자사 보유분 취득가 합계', '단기매매증권·매도가능증권·조합출자금 계정'],
  F5: ['과세 보수 부가세 = 부가세예수금', '과세 펀드 보수 전표의 부가세', '부가세예수금 계정(보수 전표분)'],
};
const TAB_RULES = { funds: ['F3'], lps: ['F3'], fee: ['F1', 'F5'], ar: ['F2', 'F1'], hold: ['F4'] };

// ERP 탭 안에서 실행하는 읽기 조각(erp-session.js readScript 안에 들어감). 값만 돌려준다.
//  nav: 왼쪽 메뉴가 그려져 있으면 투자·운용 메뉴가 있는지(true/false), 메뉴가 없는 화면(로그인 등)이면 null
//  ind: ERP가 정한 지금 회사의 업종 묶음(ERP가 알려 주지 않으면 null)
const READ_PART = `(() => {
    let nav = null, ind = null, tab = null;
    try { if (document.querySelector('.nav')) nav = !!document.querySelector('.nav [data-view="fund"]'); } catch (e) {}
    try { const E = window.__erp; if (E && typeof E.indProf === 'function' && typeof E.myCo === 'function') { const co = E.myCo(); if (co) ind = String(E.indProf(co) || '') || null; } } catch (e) {}
    try { const on = document.querySelector('[data-fdtab].pri'); if (on) tab = String(on.getAttribute('data-fdtab') || '').slice(0, 10) || null; } catch (e) {}
    return { nav, ind, tab };
  })()`;

// 읽은 값 정리. 메뉴가 안 그려진 순간(nav null)은 지난 값을 그대로 둔다(같은 사람·같은 회사일 때만, 호출하는 쪽이 정함).
function normalizeRead(r) {
  const o = r && typeof r === 'object' ? r : {};
  return {
    nav: o.nav === true ? true : o.nav === false ? false : null,
    ind: typeof o.ind === 'string' && /^[a-z]{1,12}$/.test(o.ind) ? o.ind : null,
    tab: TAB_IDS.includes(o.tab) ? o.tab : null,
  };
}

// 보일지 정한다. 모를 때는 숨긴다.
//  erpOn: ERP·회계 모듈, moduleOn: 투자·운용 모듈(사용자가 끌 수 있음), confirmed: 서버가 확인한 로그인
function visible({ erpOn, moduleOn = true, confirmed, operator, nav, ind } = {}) {
  return !!(erpOn && moduleOn !== false && confirmed && !operator && nav === true && ind === IND);
}
// 모듈 목록에 넣을지(사용자가 껐어도 업종이 맞으면 목록에는 보여 다시 켤 수 있게)
function applicable(ctx = {}) {
  return visible({ ...ctx, moduleOn: true });
}

// ERP 탭에서 투자·운용 화면(과 그 안 탭)을 연다. ERP 왼쪽 메뉴의 단추를 누르는 것과 같다.
// 메뉴가 없으면(다른 업종·쉬운 화면·권한 꺼짐) 아무것도 하지 않고 false.
function openScript(tab) {
  const t = TAB_IDS.includes(tab) ? tab : '';
  return `(() => {
    const b = document.querySelector('.nav [data-view="fund"]');
    if (!b) return { ok: false };
    b.click();
    const t = ${JSON.stringify(t)};
    if (t) { const x = document.querySelector('[data-fdtab="' + t + '"]'); if (x) x.click(); }
    return { ok: !!document.querySelector('[data-fdtab]') };
  })()`;
}

// 화면이 투자·운용 화면인지(탭 단추 글자로). 업종이 맞을 때만 부른다.
function isFundScreen(text) {
  const s = String(text || '').slice(0, 12000);
  return /펀드\s*·?\s*조합\s*대장/.test(s) && /관리\s*보수/.test(s) && /투자\s*자산/.test(s);
}
function tabOf(text, tab) {
  if (TAB_IDS.includes(tab)) return tab;
  const s = String(text || '').slice(0, 30000);
  if (/보수\s*전표\s*만들기|기준액|보수율/.test(s)) return 'fee';
  if (/연령|선입선출|현금\s*회수|대손/.test(s)) return 'ar';
  if (/기말\s*단가|평가\s*손익|손상\s*검토/.test(s)) return 'hold';
  if (/출자자\s*명|납입|반환/.test(s) && !/약정\s*총액/.test(s)) return 'lps';
  return 'funds';
}

function rulesText(ids) {
  return ids.map((r) => `${r} ${RULES[r][0]} (왼쪽: ${RULES[r][1]} / 오른쪽: ${RULES[r][2]})`).join('\n');
}

// [ERP 화면 설명]에 덧붙이는 말(투자·운용 화면일 때만)
function explainHint(text, tab) {
  const t = TABS.find((x) => x.id === tabOf(text, tab));
  return ` 이 화면은 ERP '투자·운용'의 '${t.name}' 탭입니다(${t.help}). 숫자는 ERP가 계산한 값이니 다시 계산하지 말고, 화면 숫자로 설명하세요. 보수율·평가·손상 판단의 회계·세법상 옳고 그름은 "확인 필요"로 두세요.`;
}

// [연결 점검] 질문(투자·운용 화면일 때만). 질문 한도 4000자 안.
function reconcileQuestion(text, userQ, fy, tab) {
  const tb = tabOf(text, tab);
  const ids = TAB_RULES[tb];
  const name = TABS.find((x) => x.id === tb).name;
  const q = `이 ERP 화면(투자·운용 · ${name})에 걸린 자료 연결 규칙을 점검하세요.
<규칙>
${rulesText(ids)}
</규칙>
답 형식:
1. 표: F | 규칙 | 왼쪽 금액 | 오른쪽 금액 | 차이 | 판정(일치·차이·화면에 없음)
   - 금액은 화면에 보이는 숫자만 쓰세요. 한쪽만 보이면 다른 쪽은 "화면에 없음"으로 두고 어느 ERP 화면(투자·운용의 다른 탭, 장부·재무제표, 계정·거래처 명세서)을 열면 되는지 적으세요.
2. 차이가 있으면 원인 후보(보수 전표를 아직 안 만듦, 기간·보수율 바뀐 날, 반대분개, 자사 보유분과 펀드 보유분 섞임, 면세·과세 구분)와 먼저 볼 화면.
3. 회계·세법상 옳고 그름은 단정하지 말고 "확인 필요"로.` + (fy ? `\n회계연도: ${fy}` : '') + (userQ ? `\n사용자 질문: ${String(userQ).slice(0, 800)}` : '');
  return q.slice(0, 3900);
}

// 셸에 보낼 메뉴(이 PC 안 정리본, AI로 보내지 않음)
function menu() {
  return {
    title: '투자·운용',
    tabs: TABS.map((t) => ({ id: t.id, name: t.name, help: t.help })),
    rules: Object.entries(RULES).map(([id, r]) => ({ id, name: r[0] })),
    note: '계산은 ERP가 해요. 보수 전표 만들기·자료 고치기는 ERP 화면에서 직접 해 주세요.',
  };
}

module.exports = { IND, TABS, TAB_IDS, RULES, TAB_RULES, READ_PART, normalizeRead, visible, applicable, openScript, isFundScreen, tabOf, explainHint, reconcileQuestion, rulesText, menu };
