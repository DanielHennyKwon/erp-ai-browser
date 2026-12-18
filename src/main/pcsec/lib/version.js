'use strict';
// "1.0.0.26", "7.13", "24.09" 같은 판 번호 비교. 숫자가 아닌 부분은 무시합니다.
function parts(v) { return String(v || '').split(/[^0-9]+/).filter(Boolean).map(Number); }
function compareVersions(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}
module.exports = { compareVersions, parts };
