'use strict';
// 크롬과 같은 사용자 에이전트(0.9.1).
// Electron 기본 값에는 "Electron/…"과 앱 이름("ERP AI Browser/…")이 붙어, 구글 로그인 화면이
// "이 브라우저 또는 앱은 안전하지 않을 수 있습니다"로 막을 수 있다. 같은 크롬 버전의 크롬 값으로 바꾼다.

function chromeLikeUA(ua) {
  const s = String(ua || '');
  const plat = (s.match(/\(([^)]+)\)/) || [])[1] || 'Windows NT 10.0; Win64; x64';
  const major = (s.match(/Chrome\/(\d+)/) || [])[1] || '120';
  return `Mozilla/5.0 (${plat}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

module.exports = { chromeLikeUA };
