'use strict';
// 양도소득세·상속세·증여세 통합 신고 도우미: 한 메뉴에서 세목 → 신고 유형을 고르면
// 홈택스 메뉴 경로, 신고 기한 계산, 화면 단계(체크), 첨부서류, 확인할 것을 보여 준다.
// - 근거: 「홈택스 세목별 신고 루틴·메뉴 정리 및 구현 설계서」 02~04장, 11장(마법사형 흐름·검증 규칙·기한 계산).
//   국세청 공개 안내문·동영상 대본·법령(2026-12-13 기준) 정리이며, 2024년 새 홈택스 개편 뒤 바뀐 곳은 '확인 필요'.
// - 세액 계산·세법 판단은 하지 않는다. 신고서 제출·납부·전자서명·인증서 로그인은 사용자가 홈택스에서 직접 한다.
// - 이 파일은 순수 데이터와 함수만 있어 Electron 없이 시험한다(test/asset-tax.test.js).

const RT = require('./tax-rates');
const USER_ONLY = '사용자가 직접';

// 기한 규칙: kind
//  'month+N'   : 사건일이 속한 달의 말일부터 N개월 → 그 달 말일
//  'half+N'    : 사건일이 속한 반기 말일부터 N개월 → 그 달 말일
//  'may31'     : 다음 해 5월 31일
const TAXES = [
  {
    id: 'yangdo',
    name: '양도소득세',
    summary: '부동산·주식 등을 팔았을 때. 물건마다 예정신고, 다음 해 5월 확정신고',
    eventLabel: '양도일(잔금일 등)',
    types: [
      {
        id: 'pre-re',
        name: '예정신고 · 토지·건물·부동산 권리',
        path: '세금신고 → 양도소득세 신고 → 예정신고 (메뉴 이름 확인 필요)',
        due: { kind: 'month+N', months: 2, text: '양도일이 속하는 달의 말일부터 2개월' },
      },
      {
        id: 'pre-stock',
        name: '예정신고 · 주식',
        path: '세금신고 → 양도소득세 신고 → 예정신고 (메뉴 이름 확인 필요)',
        due: { kind: 'half+N', months: 2, text: '양도일이 속하는 반기의 말일부터 2개월' },
      },
      {
        id: 'pre-debt',
        name: '예정신고 · 부담부증여 채무인수분',
        path: '세금신고 → 양도소득세 신고 → 예정신고 (메뉴 이름 확인 필요)',
        due: { kind: 'month+N', months: 3, text: '양도일(증여일)이 속하는 달의 말일부터 3개월' },
        pair: { tax: 'jeungyeo', type: 'house', why: '부담부증여는 증여세 신고와 짝을 이룹니다(채무분은 양도, 나머지는 증여).' },
      },
      {
        id: 'final',
        name: '확정신고',
        path: '세금신고 → 양도소득세 신고 → 정기신고',
        due: { kind: 'may31', text: '다음 해 5월 1일~5월 31일' },
      },
    ],
    steps: [
      { t: '로그인 (간편인증·공동/금융인증서여야 예정신고 불러오기·미리채움이 됨)', user: true },
      { t: '기본정보(양도인): 거주자 여부, 신고구분(예정/확정/수정/기한후), 귀속연도' },
      { t: '예정신고 내역 불러오기 (확정신고일 때): 물건별 자료 채움', only: ['final'] },
      { t: '양도자산 및 거래일: 자산 종류, 소재지, 면적·지분, 양도일·취득일, 양도·취득 원인' },
      { t: '세율 구분: 보유기간·주택 수·조정대상지역 등 → 세율 (모르면 대화형 질문으로 판정)' },
      { t: '양도소득금액 계산: 양도가액, 취득가액(실지/환산 등), 필요경비, 장기보유특별공제' },
      { t: '감면: 조특법 감면, 농어촌특별세' },
      { t: '과세표준·세액계산: 기본공제 250만원(그룹별), 산출세액, 예정신고 납부세액 차감, 가산세' },
      { t: '신고서 확인·저장' },
      { t: '납부할 세액·주의사항 확인 → 신고서 제출 → 접수증', user: true },
      { t: '증빙서류 제출: 세금신고 → 신고서 조회/삭제/부속서류 → 신고부속서류 제출 (FAX는 가상팩스번호 발급)' },
      { t: '납부 / 분할납부(1천만원 초과): 납부·고지·환급 → 세금납부', user: true },
      { t: '지방소득세(양도소득분): 위택스에서 신고 (연계 화면, 확인 필요)', user: true },
    ],
    attachments: [
      '매도·매입 계약서 사본',
      '자본적 지출액·양도비 증빙(중개수수료, 신고서 작성비용, 법무사 수수료 등)',
      '감가상각비 명세 (해당 시)',
      '감면신청서·감면 요건 증빙, 환산취득가액·감정평가서 (해당 시)',
      '주식: 증권사 거래내역·취득가액 자료',
    ],
    checks: [
      { level: '오류', t: '양도일이 취득일보다 빠르면 안 됨' },
      { level: '오류', t: '분할납부액이 법정 한도를 넘으면 안 됨(1천만~2천만원: 1천만원 초과분, 2천만원 초과: 50% 이하)' },
      { level: '경고', t: '양도차익이 없거나 차손이어도 예정신고 의무가 있음' },
      { level: '경고', t: '누진세율 자산을 2회 이상 예정신고하고 합산하지 않았으면 확정신고가 필요함' },
      { level: '경고', t: '1세대1주택 비과세라면 판정 근거(보유·거주 기간, 주택 수)를 남겨 두세요' },
      { level: '정보', t: '지방소득세(양도소득분)는 별도 신고' },
    ],
    help: [
      ['전자신고 가이드', '세금신고 → 양도소득세 신고 → 신고도움 자료 조회 → 양도소득세 확정신고 도움자료 모음 → 전자신고 가이드'],
      ['영상자료', '세무 업무 가이드맵(메인 오른쪽 아래) → 양도소득세 → 영상자료'],
    ],
    basis: '메뉴는 국세청 2026.5.4. 보도자료, 세부 단계는 실무 기준(실제 화면과 대조 필요). 소득세법 §105·§110·§112',
  },
  {
    id: 'sangsok',
    name: '상속세',
    summary: '돌아가신 분의 재산을 물려받았을 때. 상속인 전원이 한 건으로 신고',
    eventLabel: '상속개시일(사망일)',
    types: [
      {
        id: 'general',
        name: '일반신고',
        path: '세금신고 → 상속세 신고 → 일반신고',
        due: { kind: 'month+N', months: 6, text: '상속개시일이 속하는 달의 말일부터 6개월' },
      },
      {
        id: 'abroad',
        name: '일반신고 · 피상속인이나 상속인이 외국에 주소',
        path: '세금신고 → 상속세 신고 → 일반신고',
        due: { kind: 'month+N', months: 9, text: '상속개시일이 속하는 달의 말일부터 9개월' },
      },
    ],
    steps: [
      { t: '로그인 (간편인증·공동/금융인증서여야 맞춤신고·자동채움이 됨)', user: true },
      { t: '상속재산 및 사전증여재산 확인 신청 (자료 불러오기용 사전 신청)' },
      { t: '맞춤신고 찾기: 사망일, 비거주자 여부 → 「상속세 정기 신고하기」' },
      { t: '기본정보: 피상속인·신고인 정보 → 저장' },
      { t: '상속인 목록: 상속인별 관계·주소·상속지분' },
      { t: '재산명세·재산분할: 재산 종류별 명세와 평가가액, 상속인별 분할' },
      { t: '세액공제·가산세: 증여세액공제, 외국납부세액공제, 단기재상속공제, 신고세액공제' },
      { t: '납부할 세액: 분납·연부연납·물납 선택' },
      { t: '기타 제출서식 (부속 명세서)' },
      { t: '신고내용 확인 → 신고서 저장' },
      { t: '납부할 세액과 주의사항 확인 → 신고서 제출', user: true },
      { t: '증빙서류 제출: 신고부속서류 제출' },
      { t: '납부 / 연부연납 신청', user: true },
    ],
    attachments: [
      '가족관계증명서·제적등본, 피상속인 기본증명서(사망 기재)',
      '상속재산분할협의서',
      '평가 근거(감정평가서, 매매계약서 등)',
      '채무·장례비용 증빙, 금융재산 잔액증명',
      '가업상속 등 공제 요건 서류 (해당 시)',
    ],
    checks: [
      { level: '오류', t: '상속인 지분 합계가 100%가 아니면 안 됨' },
      { level: '오류', t: '연부연납은 납부세액 2천만원 초과·각 회분 1천만원 초과일 때만, 담보 제공 필요' },
      { level: '경고', t: '사전증여재산 가산(상속인 10년, 그 외 5년) 조회를 했는지' },
      { level: '경고', t: '시가 대신 기준시가를 썼다면 평가 근거 확인' },
      { level: '정보', t: '세율·공제는 아래 표(2026-12-13 현행 법령 대조)를 쓰세요. 기초공제는 다시 확인 필요' },
      { level: '정보', t: '신고세액공제 3%' },
    ],
    help: [['안내 영상', '국세청 동영상 「홈택스 상속세 전자신고 방법」(2025.11.7.)']],
    basis: '국세청 동영상 대본(2025.11.7.) 기준. 상속세 및 증여세법 §67·§71',
  },
  {
    id: 'jeungyeo',
    name: '증여세',
    summary: '재산을 받았을 때(받은 사람이 신고). 10년 내 같은 사람에게 받은 것은 합산',
    eventLabel: '증여일(받은 날)',
    types: [
      {
        id: 'cash',
        name: '현금 증여 (간편)',
        path: '세금신고 → 증여세 신고 → 맞춤신고 찾기',
        due: { kind: 'month+N', months: 3, text: '증여받은 날이 속하는 달의 말일부터 3개월' },
      },
      {
        id: 'house',
        name: '주택 증여',
        path: '세금신고 → 증여세 신고 → 정기신고',
        due: { kind: 'month+N', months: 3, text: '증여받은 날이 속하는 달의 말일부터 3개월' },
        pair: { tax: 'yangdo', type: 'pre-debt', why: '담보 채무(전세보증금·대출)를 함께 넘기면 부담부증여라 채무분은 양도소득세 신고가 따로 필요합니다.' },
      },
      {
        id: 'stock',
        name: '주식 증여',
        path: '세금신고 → 증여세 신고 → 정기신고',
        due: { kind: 'month+N', months: 3, text: '증여받은 날이 속하는 달의 말일부터 3개월' },
      },
      {
        id: 'startup',
        name: '창업자금 과세특례',
        path: '세금신고 → 증여세 신고 → 창업자금 과세특례 신고',
        due: { kind: 'month+N', months: 3, text: '증여받은 날이 속하는 달의 말일부터 3개월' },
      },
    ],
    // 유형마다 화면 단계가 달라 따로 둔다(국세청 동영상 대본 3-1~3-4)
    stepsByType: {
      cash: [
        { t: '로그인 (간편인증·공동/금융인증서)', user: true },
        { t: '맞춤신고 찾기: 증여받은 날짜, 증여자 주민번호 입력 → 조회' },
        { t: '증여자와의 관계 선택 (손자녀 등이면 세대생략 여부 → 30% 가산 자동)' },
        { t: '연락처, 거주자 여부 (비거주자는 증여재산공제 불가)' },
        { t: '현금만 받았는지 선택, 증여금액 입력' },
        { t: '증여자가 증여세를 대신 냈으면 대납 여부 → 「증여세 포함 계산하기」 → 반영하기 → 「증여세 정기 신고하기」' },
        { t: '10년 이내 합산 대상: 증여재산가산액 「입력/수정」 → 합산 대상 불러오기' },
        { t: '증여재산공제 자동 설정 확인 (10년 내 같은 그룹 공제액 차감)' },
        { t: '가산한 증여재산이 있으면 기납부세액 입력' },
        { t: '신고세액공제 3% 확인 → 「이대로 신고하기」 → 저장' },
        { t: '납부할 세액·주의사항 확인 → 「신고서 제출하기」', user: true },
        { t: '납부', user: true },
      ],
      house: [
        { t: '로그인 (간편인증·공동/금융인증서)', user: true },
        { t: '증여일자, 증여자 납세자 구분·주민번호 입력' },
        { t: '수증자 주민번호 확인, 관계 선택(부모·배우자는 자동), 연락처 (세대생략 30% 가산 자동)' },
        { t: '저장하기 → 신고내용 작성 화면' },
        { t: '증여재산명세 「입력/수정」 → 증여재산-일반, 공동주택 → 「등기자료 불러오기」 → 선택완료' },
        { t: '평가: 시가 → 없으면 유사매매사례가액 (「기준시가 및 유사매매사례가액 조회」)' },
        { t: '담보 채무가 있으면 채무액 입력(채무인수계약서) → 부담부증여면 양도소득세 별도 신고' },
        { t: '10년 내 동일인 증여 1천만원 이상: 증여재산가산액·기납부세액 입력' },
        { t: '증여재산공제 자동 설정(관계별) 확인' },
        { t: '신고세액공제 3% → 「이대로 신고하기」 → 저장' },
        { t: '납부할 세액·주의사항 확인 → 「신고서 제출하기」', user: true },
        { t: '납부', user: true },
      ],
      stock: [
        { t: '로그인 (간편인증·공동/금융인증서)', user: true },
        { t: '증여일자, 증여자 정보, 수증자 주민번호 → 관계 선택' },
        { t: '연락처, 수증자 구분 → 저장' },
        { t: '증여재산가액: 「유가증권(상장)」 등 재산 종류·평가방법, 종목·수량 (상장주식은 전후 2개월 종가 평균, 실무)' },
        { t: '10년 합산 대상 있으면 증여재산가산액·기납부세액' },
        { t: '증여재산공제 관계별 한도 확인' },
        { t: '확인 → 저장' },
        { t: '납부할 세액·주의사항 확인 → 제출', user: true },
        { t: '납부', user: true },
      ],
      startup: [
        { t: '로그인 (간편인증·공동/금융인증서)', user: true },
        { t: '세금신고 → 증여세 신고 → 창업자금 과세특례 신고' },
        { t: '증여일자, 증여자 납세자 구분·주민번호' },
        { t: '수증자 주민번호, 관계(부모→자녀 자동), 연락처 → 저장' },
        { t: '증여재산명세: 「증여재산-창업자금」, 재산 종류, 평가방법, 국외재산 여부, 평가가액 → 입력완료' },
        { t: '과세가액에서 5억원 공제, 10% 세율 자동계산 확인' },
        { t: '「이대로 신고하기」' },
        { t: '납부세액·주의사항 확인, 동의 체크 → 제출', user: true },
        { t: '증빙서류 제출: 「창업자금 특례 신청 및 사용내역서」 첨부' },
      ],
    },
    attachments: [
      '증여계약서(부동산은 검인 계약서), 가족관계증명서',
      '평가 근거(감정평가서·매매사례)',
      '채무인수 증빙 (부담부증여)',
      '특례 신청서·사용내역서 (창업자금 등)',
    ],
    checks: [
      { level: '경고', t: '10년 내 같은 사람(직계존속은 그 배우자 포함)에게 받은 증여를 조회했는지' },
      { level: '경고', t: '비거주자인데 증여재산공제를 넣지 않았는지' },
      { level: '경고', t: '매매사례가액은 증여일 전 6개월~후 3개월 안의 것인지' },
      { level: '경고', t: '시가 대신 기준시가를 썼다면 평가 근거 확인' },
      { level: '정보', t: '신고세액공제 3% 자동, 세대생략가산(30%, 미성년 20억 초과 40%) 자동' },
      { level: '정보', t: '연부연납: 2천만원 초과, 5년 (가업승계·창업자금 특례 기간은 확인 필요)' },
    ],
    help: [['안내 영상', '국세청 동영상 「현금·주택·주식·창업자금 증여 간편신고」(2025.11.7.)']],
    basis: '국세청 동영상 대본(2025.11.7.) 기준. 상속세 및 증여세법 §68·§71',
  },
];

function getTax(id) {
  return TAXES.find((t) => t.id === id) || null;
}

function getType(tax, typeId) {
  if (!tax) return null;
  return tax.types.find((x) => x.id === typeId) || tax.types[0];
}

// 통합 메뉴: 세목과 그 아래 신고 유형
function menu() {
  return TAXES.map((t) => ({ id: t.id, name: t.name, summary: t.summary, types: t.types.map((x) => ({ id: x.id, name: x.name })) }));
}

function stepsOf(tax, type) {
  if (tax.stepsByType) return tax.stepsByType[type.id] || [];
  return tax.steps.filter((s) => !s.only || s.only.includes(type.id));
}

// 화면에 그릴 한 세목·유형의 내용
function view(taxId, typeId) {
  const tax = getTax(taxId);
  if (!tax) return null;
  const type = getType(tax, typeId);
  const pair = type.pair ? { ...type.pair, taxName: getTax(type.pair.tax).name, typeName: getType(getTax(type.pair.tax), type.pair.type).name } : null;
  return {
    tax: tax.id,
    taxName: tax.name,
    type: type.id,
    typeName: type.name,
    summary: tax.summary,
    eventLabel: tax.eventLabel,
    path: type.path,
    dueText: type.due.text,
    steps: stepsOf(tax, type).map((s) => ({ text: s.t, user: !!s.user })),
    attachments: tax.attachments.slice(),
    checks: tax.checks.map((c) => ({ level: c.level, text: c.t })),
    help: tax.help.map(([k, v]) => ({ name: k, path: v })),
    rates: RT.table(tax.id),
    pair,
    basis: tax.basis,
    userOnly: USER_ONLY,
  };
}

// ---------- 기한 계산 ----------
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
// y년 m월(1~12)의 말일
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0));

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 ? d : null;
}

// 날짜가 고정된 공휴일(양력). 설·추석(음력)과 대체공휴일·임시공휴일은 따지지 않는다.
const FIXED_HOLIDAYS = new Set(['01-01', '03-01', '05-05', '06-06', '08-15', '10-03', '10-09', '12-25']);
const isOff = (d) => d.getUTCDay() === 0 || d.getUTCDay() === 6 || FIXED_HOLIDAYS.has(ymd(d).slice(5));

// 사건일(YYYY-MM-DD)로 신고 기한을 계산한다. 토·일·양력 고정 공휴일이면 다음 영업일로(국세기본법 §5).
// 설·추석과 대체공휴일은 따지지 않으므로 '확인 필요'.
function dueDate(taxId, typeId, eventDate) {
  const tax = getTax(taxId);
  const type = getType(tax, typeId);
  const ev = parseDate(eventDate);
  if (!tax || !type || !ev) return { ok: false, message: '날짜를 YYYY-MM-DD로 넣어 주세요.' };
  const y = ev.getUTCFullYear();
  const m = ev.getUTCMonth() + 1;
  let base;
  const r = type.due;
  if (r.kind === 'month+N') {
    base = lastDay(y, m + r.months);
  } else if (r.kind === 'half+N') {
    const halfEnd = m <= 6 ? 6 : 12;
    base = lastDay(y, halfEnd + r.months);
  } else if (r.kind === 'may31') {
    base = new Date(Date.UTC(y + 1, 4, 31));
  } else {
    return { ok: false, message: '기한 규칙이 없어요.' };
  }
  const due = new Date(base.getTime());
  for (let i = 0; i < 10 && isOff(due); i++) due.setUTCDate(due.getUTCDate() + 1);
  return {
    ok: true,
    base: ymd(base),
    date: ymd(due),
    shifted: ymd(base) !== ymd(due),
    rule: r.text,
    note: '토·일과 날짜가 정해진 공휴일은 반영했어요. 설·추석 연휴와 대체공휴일은 확인이 필요합니다.',
  };
}

// 오늘부터 기한까지 남은 날(음수면 지남)
function daysLeft(dueYmd, todayYmd) {
  const a = parseDate(dueYmd);
  const b = parseDate(todayYmd);
  if (!a || !b) return null;
  return Math.round((a - b) / 86400000);
}

// 홈택스 맡기기 목표(메뉴까지 찾아가기만, 제출·납부는 하지 않음)
function agentGoal(taxId, typeId) {
  const v = view(taxId, typeId);
  if (!v) return '';
  return `홈택스에서 ${v.taxName} ${v.typeName} 신고 화면까지 찾아가 줘. 경로: ${v.path}. 로그인·제출·납부·전자서명은 하지 말고 그 단계가 나오면 멈추고 알려 줘.`;
}

module.exports = { TAXES, USER_ONLY, menu, view, dueDate, daysLeft, parseDate, agentGoal };
