'use strict';
// 구글·네이버 탭(0.6.3): 오른쪽 창 대신 보통 일반 탭으로 연다.
// - 켜면 ERP 탭 옆에 새 탭으로 열리고(ERP 화면은 그대로), [구글·네이버] 단추로 다시 열거나 그 탭으로 갈 수 있다.
// - 일반 탭이라 로그인은 일반 탭 저장소(persist:web)를 같이 쓴다. ERP 저장소는 보이지 않는다.

const DEFAULT_START_TABS = [
  { name: '구글', url: 'https://www.google.com/' },
  { name: '네이버', url: 'https://www.naver.com/' },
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

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// 이미 열린 일반 탭 가운데 그 사이트의 탭(같은 이름이거나 그 아래 주소)
function findTabFor(list, url) {
  const want = hostOf(url);
  if (!want) return null;
  return list.find((t) => t.kind === 'web' && (hostOf(t.url) === want || hostOf(t.url).endsWith('.' + want))) || null;
}

module.exports = { DEFAULT_START_TABS, startTabsFrom, hostOf, findTabFor };
