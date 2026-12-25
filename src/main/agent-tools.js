'use strict';
// 맡기기(에이전트)에서 AI가 쓸 수 있는 동작의 목록. 동작 이름·넣을 값·오류는 여기 한 곳에서만 정한다.
// - AI에게 보내는 설명(promptSpec), AI 답 검사(validate), 문서(docs/agent-tools.md)가 모두 이 목록에서 나온다.
// - 실행 전에 사람에게 물을지는 여기서 정하지 않는다. agent.js의 assess·needsApproval이 화면의 단추 글자까지 보고 정한다.
// 동작을 더하거나 바꾸는 순서는 AGENTS.md의 「맡기기 동작 더하기」.

// 값의 종류: ref(화면 목록의 번호) | text | flag(true일 때만 참) | choice | url
// int는 1 이상의 정수다. read: true인 동작은 화면을 바꾸지 않고 읽기만 해서 사람에게 묻지 않는다(하는 일은 agent-read-tools.js).
// 값 이름으로 type은 쓰지 않는다(동작 이름과 겹침).
// required: 없으면 실행하지 않고 AI에게 다시 묻는다. text는 빈 글('')을 허용하고, nonEmpty면 빈 글도 거절한다.
const REF = Object.freeze({ kind: 'ref', required: true, desc: '<페이지> 목록의 번호' });

const TOOLS = Object.freeze([
  { name: 'click', summary: '번호의 단추·링크를 누른다', params: { id: REF } },
  {
    name: 'type',
    summary: '번호의 칸에 글을 넣는다(있던 글은 바뀐다)',
    params: { id: REF, text: { kind: 'text', required: true, max: 2000, desc: '넣을 글' }, enter: { kind: 'flag', desc: 'true면 넣은 뒤 Enter' } },
  },
  { name: 'select', summary: '번호의 고르기 칸에서 하나를 고른다', params: { id: REF, option: { kind: 'text', required: true, nonEmpty: true, max: 200, desc: '보기=[…]에 있는 글 그대로' } } },
  { name: 'enter', summary: '번호의 칸에서 Enter를 누른다', params: { id: REF } },
  { name: 'scroll', summary: '화면을 한 번 넘긴다', params: { direction: { kind: 'choice', values: ['down', 'up'], desc: '방향' } } },
  { name: 'navigate', summary: '주소를 연다', params: { url: { kind: 'url', required: true, desc: 'https:// 주소' } } },
  { name: 'back', summary: '앞 화면으로 돌아간다', params: {} },
  { name: 'wait', summary: '화면이 뜨기를 잠깐 기다린다', params: {} },
  { name: 'read_tables', read: true, summary: '지금 화면의 표를 줄·칸 그대로 읽는다. 숫자를 맞춰 볼 때 쓴다', params: { index: { kind: 'int', desc: '표 번호, 비우면 표 목록' } } },
  { name: 'tax_guide', read: true, summary: '세목별 신고 메뉴 경로·단계·기한 안내를 본다', params: { tax: { kind: 'text', required: true, nonEmpty: true, max: 40, desc: 'vat·jongso·corp·wonchun 등, 모르면 ?' } } },
  {
    name: 'tax_due',
    read: true,
    summary: '양도·상속·증여 신고 기한을 날짜로 계산한다',
    params: { tax: { kind: 'text', required: true, nonEmpty: true, max: 40, desc: 'yangdo·sangsok·jeungyeo' }, filing: { kind: 'text', required: true, nonEmpty: true, max: 40, desc: '신고 유형, 모르면 ?를 넣어 목록 받기' }, date: { kind: 'text', required: true, nonEmpty: true, max: 40, desc: '사건일 YYYY-MM-DD' } },
  },
  { name: 'done', summary: '일을 끝낸다', params: { answer: { kind: 'text', max: 6000, desc: '찾은 내용이나 결과' } } },
  { name: 'ask', summary: '사람에게 묻고 답을 기다린다', params: { question: { kind: 'text', max: 1000, fallback: '어떻게 할까요?', desc: '물을 것' } } },
].map((t) => Object.freeze(t)));

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
const isRead = (name) => !!(BY_NAME.get(name) || {}).read;
const ACTIONS = Object.freeze(TOOLS.map((t) => t.name));

// 오류: message는 사람과 AI가 함께 보고, fix는 AI가 다음에 할 일이다.
// retry: 'fixed' 고쳐서 다시 해도 됨 | 'no' 다시 하지 말고 다른 길이나 사람에게
const ERRORS = Object.freeze({
  // AI 답의 형식
  no_json: { retry: 'fixed', message: 'AI 답에서 다음 단계를 찾지 못했어요', fix: '설명 글 없이 ```json 블록 하나로만 답하세요.' },
  bad_json: { retry: 'fixed', message: 'AI 답 형식이 올바르지 않아요', fix: '따옴표·쉼표·괄호를 확인해 JSON 하나로 다시 답하세요. 글 안의 큰따옴표는 \\"로 쓰세요.' },
  unknown_action: { retry: 'fixed', message: 'AI가 모르는 동작을 골랐어요', fix: `type은 ${ACTIONS.join('·')} 중 하나만 쓰세요.` },
  no_ref: { retry: 'fixed', message: '누를 곳 번호가 없어요', fix: 'id에 <페이지> 목록의 [번호]를 숫자로 넣으세요. 맞는 번호가 없으면 scroll이나 ask를 쓰세요.' },
  missing_param: { retry: 'fixed', message: '동작에 필요한 값이 빠졌어요', fix: '빠진 값을 넣어 같은 동작을 다시 고르세요.' },
  bad_url: { retry: 'fixed', message: '이동할 주소가 올바르지 않아요', fix: 'https://로 시작하는 전체 주소를 쓰세요.' },
  not_web_url: { retry: 'no', message: '웹 주소만 열 수 있어요', fix: 'https:// 주소만 쓰세요. 파일이나 스크립트 주소는 열지 않아요.' },
  // 화면에서 실행한 결과
  element_gone: { retry: 'fixed', message: '그 번호의 요소가 화면에서 사라졌어요', fix: '번호는 단계마다 새로 매겨져요. 새 목록에서 같은 이름의 번호를 다시 찾으세요.' },
  element_disabled: { retry: 'fixed', message: '누를 수 없는 상태예요', fix: '먼저 채워야 할 칸이나 골라야 할 것이 있는지 화면에서 확인하세요.' },
  secret_field: { retry: 'no', message: '비밀 칸에는 입력하지 않아요', fix: '입력하지 말고 ask로 사용자에게 넘기세요.' },
  not_select: { retry: 'no', message: '고르기 칸이 아니에요', fix: '눌러서 여는 목록이면 click으로 열고, 다음 단계에서 보기를 누르세요.' },
  option_not_found: { retry: 'fixed', message: '그 보기를 찾지 못했어요', fix: '화면에 있는 보기의 글을 그대로 쓰세요.' },
  option_ambiguous: { retry: 'fixed', message: '비슷한 보기가 여러 개예요', fix: '적힌 보기 가운데 하나의 글을 전부 그대로 쓰세요.' },
  no_history: { retry: 'no', message: '뒤로 갈 페이지가 없어요', fix: 'navigate로 주소를 열거나 화면의 메뉴를 누르세요.' },
  no_erp_tab: { retry: 'no', message: 'ERP 탭이 없어요', fix: 'ERP에서 할 일이면 ask로 사용자에게 ERP를 열어 달라고 하세요.' },
  // 읽기 도구
  tool_off: { retry: 'no', message: '이 도구는 지금 쓸 수 없어요', fix: '화면에서 직접 찾거나 ask로 사용자에게 알리세요.' },
  login_needed: { retry: 'no', message: 'ERP에 로그인해야 쓸 수 있어요', fix: 'ask로 사용자에게 ERP 로그인을 부탁하세요. 대신 로그인하지 마세요.' },
  no_tables: { retry: 'no', message: '이 화면에서 표를 찾지 못했어요', fix: '화면 글을 보고 일하세요. 화면 글에 없는 숫자는 지어내지 말고 ask로 물으세요.' },
  bad_choice: { retry: 'fixed', message: '쓸 수 없는 값이에요', fix: '적힌 값 가운데 하나를 그대로 쓰세요.' },
  bad_date: { retry: 'fixed', message: '날짜가 올바르지 않아요', fix: 'YYYY-MM-DD로 쓰세요. 날짜를 모르면 짐작하지 말고 ask로 물으세요.' },
  failed: { retry: 'no', message: '실행하지 못했어요', fix: '화면을 다시 보고 다른 방법을 고르세요. 같은 동작을 되풀이하지 마세요.' },
});
const DOCS = 'docs/agent-tools.md';

const oneLine = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// 오류 하나를 만든다: { ok:false, code, message, fix, retry, docs }. detail은 어느 값이 틀렸는지 같은 덧붙일 말(짧게).
function fail(code, detail = '') {
  const known = Object.hasOwn(ERRORS, code) ? code : 'failed';
  const e = ERRORS[known];
  const d = oneLine(detail, 300);
  return { ok: false, code: known, message: d ? `${e.message}: ${d}` : e.message, fix: e.fix, retry: e.retry, docs: `${DOCS}#${known}` };
}

// AI에게 보낼 한 줄: [코드] 무엇이 · 고치는 법
function toAiLine(f) {
  return `[${f.code}] ${f.message}. 고치는 법: ${f.fix}`;
}

// AI가 고른 동작 하나를 검사한다. { action } 또는 fail(...)
function validate(raw) {
  const tool = raw && typeof raw === 'object' ? BY_NAME.get(raw.type) : null;
  if (!tool) return fail('unknown_action', raw && raw.type ? oneLine(raw.type, 40) : '');
  const action = { type: tool.name };
  for (const [key, p] of Object.entries(tool.params)) {
    const v = raw[key];
    const missing = v === undefined || v === null;
    if (p.kind === 'ref') {
      const id = Number(v);
      if (missing || !Number.isInteger(id) || id < 1) return fail('no_ref', missing ? '' : `받은 값 ${oneLine(JSON.stringify(v), 40)}`);
      action[key] = id;
    } else if (p.kind === 'int') {
      if (missing) continue;
      if (!Number.isInteger(Number(v)) || Number(v) < 1) return fail('bad_choice', `${key} ${oneLine(JSON.stringify(v), 40)}, 1 이상의 정수`);
      action[key] = Number(v);
    } else if (p.kind === 'flag') {
      action[key] = v === true;
    } else if (p.kind === 'choice') {
      action[key] = p.values.includes(v) ? v : p.values[0];
    } else if (p.kind === 'url') {
      if (missing || v === '') return fail('missing_param', key);
      let u;
      try {
        u = new URL(String(v));
      } catch {
        return fail('bad_url', oneLine(v, 80));
      }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return fail('not_web_url', u.protocol);
      action[key] = u.href;
    } else {
      if (p.required && (missing || (p.nonEmpty && !String(v).trim()))) return fail('missing_param', key);
      action[key] = String(v ?? '').slice(0, p.max) || p.fallback || '';
    }
  }
  return { action };
}

// AI에게 보내는 동작 설명(짧게). ?가 붙은 값은 없어도 된다.
function promptSpec() {
  return TOOLS.map((t) => {
    const ps = Object.entries(t.params).map(([k, p]) => `${k}${p.required ? '' : '?'}(${p.kind === 'choice' ? p.values.join('|') : p.desc})`);
    return `- ${t.name}: ${t.summary}${ps.length ? ` / ${ps.join(', ')}` : ''}`;
  }).join('\n');
}

module.exports = { TOOLS, ACTIONS, isRead, ERRORS, fail, toAiLine, validate, promptSpec };
