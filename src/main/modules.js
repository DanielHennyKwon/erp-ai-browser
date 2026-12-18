'use strict';
// 코어와 모듈(1.0): 브라우저는 코어만으로 시작하고, 업무별 기능은 모듈로 켜고 끈다.
// - 코어(늘 켜짐): 탭·2분할, AI 옆 창, 북마크·비밀번호 보관함, 자리 비움·공유 PC 보호, 지시함·루틴, 문서 끌어다 넣기
// - erp(ERP·회계): ERP 고정 탭과 로그인, 보조 창 떼기, ERP 화면 설명·웹↔ERP 비교·연결 점검, AI 남은 사용량, 양도·상속·증여 통합 메뉴
// - docs(일반 업무): 끌어다 놓은 엑셀·워드·PDF·글 파일의 요약과 표
// - tax(세무 실무): 홈택스 세목별 신고 절차 도움말, 신고 안내
// 설정은 이 PC의 앱 데이터 폴더 modules.json에만 둔다. ERP를 켜고 끄면 다시 시작해야 한다.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CATALOG = [
  { id: 'core', name: '코어', always: true, restart: false, desc: '탭·2분할(ERP를 켰을 때), AI 옆 창, 북마크·비밀번호 보관함, 자리 비움·공유 PC 보호, 지시함·루틴, 문서 끌어다 넣기' },
  { id: 'erp', name: 'ERP·회계', always: false, restart: true, def: true, desc: 'ERP 고정 탭과 로그인, ERP 화면 설명·웹↔ERP 비교·연결 점검, 양도·상속·증여 통합 메뉴, 회사별 AI 사용량' },
  { id: 'docs', name: '일반 업무', always: false, restart: false, def: true, desc: '엑셀·워드·PDF·글 파일을 AI 옆 창에 끌어다 놓으면 요약과 표를 만들어요(이 PC 안에서)' },
  { id: 'tax', name: '세무 실무', always: false, restart: false, def: true, desc: '홈택스 세목별(양도·상속·증여·부가·종소·법인) 신고 절차 도움말. 로그인·제출·납부는 안내만' },
];
const IDS = CATALOG.map((m) => m.id);
// 업종 묶음 모듈(2026-12-18 초안): 회사 업종이 맞을 때만 목록에 나온다. 기본은 켬이고, 사용자가 바꿨을 때만 modules.json에 남는다
// (다른 업종 PC의 설정 파일에는 흔적을 남기지 않음). ERP·회계 모듈이 꺼져 있으면 함께 꺼진 것으로 본다.
const INDUSTRY = [
  { id: 'fund', name: '투자·운용', always: false, restart: false, needs: 'erp', desc: '회사 ERP의 7. 투자·운용(펀드·조합 대장, 출자자, 관리보수, 미수 보수, 투자자산)을 브라우저에서 바로 열고, 그 화면의 설명·연결 점검(F1~F5)을 AI에 물어요. 업종이 투자·자산운용인 회사에만 보여요' },
];
const IND_IDS = INDUSTRY.map((m) => m.id);
const FILE = 'modules.json';

function defaults() {
  const o = {};
  for (const m of CATALOG) o[m.id] = m.always ? true : !!m.def;
  return o;
}

// 저장된 값을 고른다. 모르는 키는 버리고, 코어는 늘 켠다.
function normalize(v) {
  const d = defaults();
  const src = v && typeof v === 'object' ? v : {};
  for (const m of CATALOG) {
    if (m.always) d[m.id] = true;
    else if (typeof src[m.id] === 'boolean') d[m.id] = src[m.id];
  }
  for (const id of IND_IDS) if (typeof src[id] === 'boolean') d[id] = src[id]; // 바꾼 적 있을 때만
  return d;
}

function load(dir, fsImpl = fs) {
  try {
    return normalize(JSON.parse(fsImpl.readFileSync(path.join(dir, FILE), 'utf8')));
  } catch {
    return defaults();
  }
}

function save(dir, mods, fsImpl = fs) {
  const v = normalize(mods);
  fsImpl.writeFileSync(path.join(dir, FILE), JSON.stringify(v));
  return v;
}

// 하나를 바꾼다. 돌려줌: { mods, changed, restart }
function toggle(mods, id, on) {
  const cur = normalize(mods);
  const m = CATALOG.find((x) => x.id === id) || INDUSTRY.find((x) => x.id === id);
  if (!m) throw new Error('모르는 모듈이에요');
  if (m.always) return { mods: cur, changed: false, restart: false };
  const next = { ...cur, [id]: !!on };
  const changed = (IND_IDS.includes(id) ? cur[id] !== false : cur[id]) !== next[id];
  return { mods: next, changed, restart: changed && m.restart };
}

function enabled(mods, id) {
  const v = normalize(mods);
  const ind = INDUSTRY.find((x) => x.id === id);
  if (ind) return v[id] !== false && (!ind.needs || v[ind.needs] === true);
  return v[id] === true;
}

// 셸 화면에 보낼 목록. industry: 업종 묶음 모듈 중 지금 회사에 맞는 id 목록(예: ['fund'])
function publicState(mods, industry = []) {
  const v = normalize(mods);
  const list = CATALOG.map((m) => ({ id: m.id, name: m.name, desc: m.desc, always: m.always, restart: m.restart, on: v[m.id] }));
  for (const m of INDUSTRY) {
    if (Array.isArray(industry) && industry.includes(m.id)) list.push({ id: m.id, name: m.name, desc: m.desc, always: false, restart: false, industry: true, on: v[m.id] !== false });
  }
  return list;
}

// AI 요청이 어느 모듈 것인지(사전 고지·동의 확인을 모듈별로 똑같이 걸 때 씀)
function moduleOfRequest(req) {
  const r = req || {};
  if (IDS.includes(r.module) || IND_IDS.includes(r.module)) return r.module;
  if (r.mode === 'explain_erp' || r.mode === 'compare' || r.mode === 'reconcile' || r.tabKind === 'erp' || r.erpPage) return 'erp';
  return 'core';
}

// 이 요청을 지금 켜진 모듈로 보낼 수 있는지
function requestAllowed(mods, req) {
  const m = moduleOfRequest(req);
  if (!enabled(mods, m)) return { ok: false, module: m, message: `${(CATALOG.find((x) => x.id === m) || INDUSTRY.find((x) => x.id === m) || {}).name || m} 모듈이 꺼져 있어요. 설정 > 모듈에서 켜 주세요.` };
  return { ok: true, module: m };
}

// ERP 없이 쓸 때의 '이 PC 사용자' 프로필 ID. Windows 사용자와 PC 이름에서 만들고, 원문은 남기지 않는다.
function localProfileId({ username = '', hostname = '' } = {}) {
  const h = crypto.createHash('sha256').update(`local\u0000${String(hostname).toLowerCase()}\u0000${String(username).toLowerCase()}`).digest('hex');
  return `local-${h.slice(0, 24)}`;
}

module.exports = { CATALOG, IDS, INDUSTRY, IND_IDS, FILE, defaults, normalize, load, save, toggle, enabled, publicState, moduleOfRequest, requestAllowed, localProfileId };
