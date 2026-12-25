'use strict';
// docs/agent-tools.md와 docs/channels.md를 코드에서 만든다. 손으로 고치지 않는다.
// 사용: node scripts/build-agent-tools-doc.js          → 파일을 새로 씀
// 시험(test/agent-tools.test.js, test/channels.test.js)이 문서가 코드와 같은지 본다.
const fs = require('node:fs');
const path = require('node:path');
const T = require('../src/main/agent-tools');
const A = require('../src/main/agent');
const CH = require('../src/main/channels');

const OUT = path.join(__dirname, '..', 'docs', 'agent-tools.md');

const button = (label, extra = {}) => ({ tag: 'button', type: '', autocomplete: '', name: '', label, href: '', inForm: false, formSubmit: '', ...extra });
const field = (extra = {}) => ({ tag: 'input', type: 'text', autocomplete: '', name: '', label: '거래처', href: '', inForm: false, formSubmit: '', ...extra });

// 확인 절차 보기: [설명, 동작, 요소, 탭, 상황]. 판정은 실제 함수(assess·needsApproval)가 한다.
const CASES = [
  ['화면 넘기기', { type: 'scroll' }, null, 'web', {}],
  ['읽기 도구(표·신고 안내·기한)', { type: 'read_tables' }, null, 'erp', {}],
  ['일반 웹에서 메뉴 단추 누르기', { type: 'click', id: 1 }, button('조회'), 'web', {}],
  ['일반 웹의 칸에 입력', { type: 'type', id: 1, text: 'x' }, field(), 'web', {}],
  ['ERP의 칸에 입력(저장 전)', { type: 'type', id: 1, text: 'x' }, field(), 'erp', {}],
  ['ERP의 단추 누르기', { type: 'click', id: 1 }, button('행 추가'), 'erp', {}],
  ['저장·삭제·이체·승인 단추', { type: 'click', id: 1 }, button('저장'), 'erp', {}],
  ['공유·초대·권한 변경·내보내기 단추', { type: 'click', id: 1 }, button('권한 변경'), 'web', {}],
  ['이미 넣은 값을 덮어쓰는 단추', { type: 'click', id: 1 }, button('새로불러오기'), 'web', {}],
  ['마감된 화면에 입력', { type: 'type', id: 1, text: 'x' }, field(), 'erp', { closed: true }],
  ['홈택스·위택스 신고서 제출·납부·서명', { type: 'click', id: 1 }, button('신고서 제출하기'), 'web', { site: 'hometax' }],
  ['비밀번호·카드번호·주민번호 칸에 입력', { type: 'type', id: 1, text: 'x' }, field({ type: 'password' }), 'web', {}],
];

function verdict(action, el, tabKind, ctx, auto) {
  const { risk } = A.assess(action, el, tabKind, ctx);
  if (risk === 'blocked') return 'AI가 하지 않음(사람이 직접)';
  return A.needsApproval(risk, action, auto, el) ? '사람이 확인한 뒤' : '바로 함';
}

const cell = (v) => String(v).replace(/\|/g, '\\|').replace(/</g, '&lt;');

function render() {
  const out = [
    '# 맡기기 동작과 오류',
    '',
    '<!-- scripts/build-agent-tools-doc.js가 만든 파일입니다. 손으로 고치지 말고 코드를 고친 뒤 스크립트를 다시 돌리세요. -->',
    '',
    'AI는 한 번에 동작 하나를 JSON으로 고릅니다: `{"thought":"…","action":{"type":"click","id":3},"label":"…"}`',
    '',
    '## 동작',
    '',
    '| type | 하는 일 | 값(?는 없어도 됨) | 읽기만 |',
    '| --- | --- | --- | --- |',
  ];
  for (const t of T.TOOLS) {
    const ps = Object.entries(t.params).map(([k, p]) => `\`${k}${p.required ? '' : '?'}\` ${p.kind === 'choice' ? p.values.join(' 또는 ') : p.desc}`);
    out.push(`| \`${t.name}\` | ${cell(t.summary)} | ${cell(ps.join(', ') || '없음')} | ${t.read ? '예' : ''} |`);
  }
  out.push('', '## 확인 절차', '', '아래 표는 `agent.js`의 `assess`·`needsApproval`을 실제로 불러 만든 것입니다.', '', '| 상황 | 기본(단계마다 확인) | 묻지 않고 판단해서 실행 |', '| --- | --- | --- |');
  for (const [name, action, el, tab, ctx] of CASES) out.push(`| ${name} | ${verdict(action, el, tab, ctx, false)} | ${verdict(action, el, tab, ctx, true)} |`);
  out.push('', '## 오류', '', '오류의 꼴: `{ ok: false, code, message, fix, retry, docs }`. AI는 `[코드] 무엇이. 고치는 법: …` 한 줄을 받고, 사람 화면에는 고치는 법을 뺀 문장만 보입니다.', '', '| 코드 | 무엇이 | 고치는 법 | 다시 해도 되나 |', '| --- | --- | --- | --- |');
  for (const [code, e] of Object.entries(T.ERRORS)) out.push(`| <a id="${code}"></a>\`${code}\` | ${cell(e.message)} | ${cell(e.fix)} | ${e.retry === 'no' ? '아니요' : '고쳐서'} |`);
  return `${out.join('\n')}\n`;
}

if (require.main === module) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, render());
  fs.writeFileSync(path.join(path.dirname(OUT), 'channels.md'), CH.toMarkdown());
  console.log('docs/agent-tools.md, docs/channels.md 새로 씀');
}

module.exports = { render, CASES, verdict, OUT };
