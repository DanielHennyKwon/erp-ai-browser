'use strict';
// 시작 탭(0.6.3 구글 탭, 2026-12-19부터 고전·보안·구글): 오른쪽 창 대신 보통 일반 탭으로 연다.
// - 켜면 ERP 탭(맨 왼쪽) 옆에 이 순서로 새 탭이 열리고(ERP 화면은 그대로), [시작 탭] 단추로 다시 열거나 그 탭으로 갈 수 있다.
// - 일반 탭이라 닫거나 다른 사이트로 옮길 수 있고, 로그인은 일반 탭 저장소(persist:web)를 같이 쓴다. ERP 저장소는 보이지 않는다.
// - 보안(security.wonmundang.com)은 Vercel 배포 보호가 걸려 있어 처음엔 vercel.com 로그인 화면이 같은 탭에 뜬다(일반 탭이라 막지 않음).

// loginCookie: 그 앱의 로그인이 이 브라우저(일반 탭 저장소)에 남아 있는지 볼 쿠키 이름. 있는지만 보고 값은 읽지 않는다.
//  - 고전: 서버가 두는 로그인 유지 쿠키 gj_rt(HttpOnly, /api/session, 400일) — gojeon-web api/session.js
//  - 보안: Vercel 배포 보호를 지나면 Vercel이 그 주소에 두는 쿠키 _vercel_jwt(Vercel 문서 기준, 실제 PC에서 확인 필요)
const DEFAULT_START_TABS = [
  { name: '고전', url: 'https://gojeon.wonmundang.com/', loginCookie: { url: 'https://gojeon.wonmundang.com/api/session', name: 'gj_rt' } },
  { name: '보안', url: 'https://security.wonmundang.com/', loginCookie: { url: 'https://security.wonmundang.com/', name: '_vercel_jwt' } },
  { name: '구글', url: 'https://www.google.com/' },
];

// 설정의 startTabs(또는 0.6.2의 portalPanes)가 있으면 https 주소 네 개까지 쓴다.
function startTabsFrom(config) {
  const raw = config && Array.isArray(config.startTabs) ? config.startTabs : config && Array.isArray(config.portalPanes) ? config.portalPanes : [];
  const ok = raw
    .filter((p) => p && typeof p.url === 'string' && /^https:\/\/[^/\s]+/i.test(p.url))
    .slice(0, 4)
    .map((p) => ({ name: String(p.name || '').slice(0, 20) || hostOf(p.url), url: p.url }));
  return ok.length ? ok : DEFAULT_START_TABS;
}

// 시작 탭마다 로그인이 남아 있는지(쿠키가 있는지만). getCookies(url, name) → Promise<쿠키 배열>.
// 돌려줌: { [url]: true | false | null }  (null = 볼 쿠키가 없거나 읽지 못함)
async function loginStates(list, getCookies) {
  const out = {};
  for (const p of list) {
    if (!p.loginCookie) { out[p.url] = null; continue; }
    try {
      const got = await getCookies(p.loginCookie.url, p.loginCookie.name);
      out[p.url] = Array.isArray(got) && got.length > 0;
    } catch {
      out[p.url] = null;
    }
  }
  return out;
}

const loginLabel = (v) => (v === true ? ' · 로그인됨' : v === false ? ' · 로그인 필요' : '');

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// 이미 열린 일반 탭 가운데 그 사이트의 탭(같은 이름이거나 그 아래 주소).
// 시작 탭으로 연 탭은 로그인 화면(예: 보안 탭의 vercel.com 로그인)으로 잠시 옮겨 가 있어도 같은 탭으로 본다(startTab 표시).
function findTabFor(list, url) {
  const want = hostOf(url);
  if (!want) return null;
  return list.find((t) => t.kind === 'web' && t.startTab === url) || list.find((t) => t.kind === 'web' && (hostOf(t.url) === want || hostOf(t.url).endsWith('.' + want))) || null;
}

module.exports = { DEFAULT_START_TABS, startTabsFrom, hostOf, findTabFor, loginStates, loginLabel };
