'use strict';
const { CHECKS, MANUAL } = require('./checks');
const { FIXES } = require('./fix/catalog');

const ORDER = { fail: 0, warn: 1, unknown: 2, info: 3, pass: 4 };

/**
 * 수집한 사실로 판정합니다.
 * @param {{win:object, files:object|null, now?:Date}} input
 */
function evaluate({ win, files, now = new Date() }) {
  const ctx = { win: win || { errors: {} }, files, now };
  ctx.win.errors = ctx.win.errors || {};
  const results = CHECKS.map(c => {
    let res;
    try { res = c.evaluate(ctx); }
    catch (e) { res = { status: 'unknown', summary: `판정 중 오류: ${e.message}`, details: [], fixes: [] }; }
    const fixes = (res.fixes || []).map(f => ({ ...f, title: FIXES[f.fixId] ? FIXES[f.fixId].title : f.fixId, kind: FIXES[f.fixId] && FIXES[f.fixId].kind }));
    return { id: c.id, area: c.area, title: c.title, ...res, fixes };
  });
  const counts = { fail: 0, warn: 0, unknown: 0, info: 0, pass: 0 };
  for (const r of results) counts[r.status]++;
  return {
    generatedAt: now.toISOString(),
    isElevated: !!(ctx.win.env && ctx.win.env.isElevated),
    os: ctx.win.os ? `${ctx.win.os.caption || 'Windows'} ${ctx.win.os.displayVersion || ''} (빌드 ${ctx.win.os.build}${ctx.win.os.ubr ? '.' + ctx.win.os.ubr : ''})`.replace(/\s+/g, ' ') : '알 수 없음',
    counts,
    results: results.slice().sort((a, b) => ORDER[a.status] - ORDER[b.status]),
    manual: MANUAL,
    filesScanned: files && files.stats ? files.stats : null,
  };
}

/** 이 결과에서 이 고치기를 지금 제안하고 있는지 (화면에서 없는 고치기를 부르지 못하게) */
function isOffered(report, fixId, params) {
  const key = JSON.stringify(params || {});
  return report.results.some(r => r.status !== 'pass' && r.fixes.some(f => f.fixId === fixId && JSON.stringify(f.params || {}) === key));
}

module.exports = { evaluate, isOffered };
