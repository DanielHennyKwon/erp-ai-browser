'use strict';
// 한 번에 점검: Windows 정보 + 파일 점검 → 판정
const { collectWindows } = require('./collect/windows');
const { collectFiles } = require('./collect/files');
const { evaluate } = require('./engine');

async function scan(opts = {}) {
  const win = opts.win || await collectWindows(opts);
  const env = win.env || {};
  const sharePaths = (win.shares || []).filter(s => !s.special && !/\$$/.test(s.name)).map(s => s.path);
  const files = opts.files !== undefined ? opts.files : (env.userProfile ? collectFiles(env, { sharePaths, limits: opts.limits }) : null);
  return { win, files, report: evaluate({ win, files, now: opts.now }) };
}

module.exports = { scan };
