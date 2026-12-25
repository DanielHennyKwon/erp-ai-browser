'use strict';
// 맡기기에서 AI가 부르는 '읽기만 하는' 브라우저 도구. 화면을 누르거나 값을 바꾸지 않고, 결과는 다음 질문의 자료로만 간다.
// 동작 이름과 값은 agent-tools.js에 있고, 여기에는 하는 일만 둔다. Electron 객체는 ctx로 받는다.
// 문서 읽기는 넣지 않았다: 끌어다 놓은 문서는 이 PC에서만 읽는다고 안내하고 있어, AI로 보내려면 사람이 [AI로 더 자세히]를 눌러야 한다.

const T = require('./agent-tools');
const TG = require('./tax-guide');
const AT = require('./asset-tax');

const MAX_RESULT = 4000;

function clip(lines, total) {
  const out = [];
  let left = MAX_RESULT - 60;
  for (const l of lines) {
    if (l.length + 1 > left) return `${out.join('\n')}\n…(${total}줄 중 ${out.length}줄)`;
    out.push(l);
    left -= l.length + 1;
  }
  return out.join('\n');
}

async function readTables({ index }, ctx) {
  const got = await ctx.tables();
  if (got.error) return T.fail('failed', got.error);
  const list = got.tables;
  if (!list.length) return T.fail('no_tables');
  if (!index && list.length > 1) {
    const rows = list.map((t, i) => `${i + 1}. ${t.name || '이름 없음'} (${t.rows.length}줄): ${(t.rows[0] || []).slice(0, 8).join(' | ').slice(0, 120)}`);
    return { ok: true, text: `표가 ${list.length}개예요. index에 번호를 넣으면 그 표를 읽어요.\n${clip(rows, rows.length)}` };
  }
  const t = list[(index || 1) - 1];
  if (!t) return T.fail('bad_choice', `index ${index}, 표는 1~${list.length}`);
  const rows = t.rows.map((r) => r.map((c) => c.replace(/\s+/g, ' ')).join('\t').slice(0, 1500));
  return { ok: true, text: `표 「${t.name}」 (칸은 탭으로 구분, 값은 화면에 보이는 그대로)\n${clip(rows, rows.length)}` };
}

function taxGuide({ tax }, ctx) {
  if (!ctx.taxOn) return T.fail('tool_off', '세무 실무 모듈');
  const t = TG.get(tax);
  if (!t) return T.fail('bad_choice', `tax ${tax}, 쓸 수 있는 값: ${TG.TAXES.map((x) => `${x.id}(${x.name})`).join(', ')}`);
  if (t.group === 'asset' && !ctx.erpReady) return T.fail('login_needed');
  return { ok: true, text: `${TG.toMarkdown(t)}\n안내일 뿐이며 개별 사정과 세법 판단은 '확인 필요'예요.`.slice(0, MAX_RESULT) };
}

function taxDue({ tax, filing, date }, ctx) {
  if (!ctx.taxOn) return T.fail('tool_off', '세무 실무 모듈');
  if (!ctx.erpReady) return T.fail('login_needed');
  const t = AT.menu().find((x) => x.id === tax);
  if (!t) return T.fail('bad_choice', `tax ${tax}, 쓸 수 있는 값: ${AT.menu().map((x) => `${x.id}(${x.name})`).join(', ')}`);
  // 유형이 틀리면 첫 유형으로 계산하지 않는다(유형마다 기한이 다름).
  const kind = t.types.find((x) => x.id === filing);
  if (!kind) return T.fail('bad_choice', `filing ${filing}, 쓸 수 있는 값: ${t.types.map((x) => `${x.id}(${x.name})`).join(', ')}`);
  if (!AT.parseDate(date)) return T.fail('bad_date', date);
  const r = AT.dueDate(tax, filing, date);
  if (!r.ok) return T.fail('failed', r.message);
  const v = AT.view(tax, filing);
  return {
    ok: true,
    text: JSON.stringify({
      tax: v.taxName, filing: v.typeName, event: v.eventLabel, event_date: date, due_date: r.date, before_holiday_shift: r.base, days_left: AT.daysLeft(r.date, ctx.today), rule: r.rule, basis: v.basis, note: r.note,
    }),
  };
}

const RUN = { read_tables: readTables, tax_guide: taxGuide, tax_due: taxDue };

// ctx: { tables() → tables.js의 readTables 결과, taxOn, erpReady, today:'YYYY-MM-DD' }
// 돌려줌: { ok:true, text } 또는 agent-tools의 fail 결과
async function runReadTool(action, ctx) {
  const fn = Object.hasOwn(RUN, action.type) ? RUN[action.type] : null;
  return fn ? fn(action, ctx) : T.fail('unknown_action', action.type);
}

module.exports = { runReadTool, MAX_RESULT, NAMES: Object.keys(RUN) };
