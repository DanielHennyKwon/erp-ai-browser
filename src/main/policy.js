'use strict';
// 어떤 주소를 ERP 탭에서 열고, 어떤 주소를 일반 탭으로 넘길지 정하는 규칙.
// Electron 없이도 시험할 수 있도록 순수 함수로만 둔다.

function parseUrl(raw) {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

// config: { erpUrl, erpExtraHostSuffixes }
function isErpUrl(raw, config) {
  const u = parseUrl(raw);
  if (!u || u.protocol !== 'https:') return false;
  const erp = parseUrl(config.erpUrl);
  if (!erp) return false;
  if (u.host === erp.host) return true;
  // ERP의 간편 로그인(카카오·네이버·구글) 화면은 ERP 탭 안에서 열고 돌아온다(0.7.1). 정확히 같은 호스트만
  if ((config.erpLoginHosts || []).includes(u.host)) return true;
  const suffixes = config.erpExtraHostSuffixes || [];
  return suffixes.some((s) => s.startsWith('.') && u.hostname.endsWith(s) && u.hostname.length > s.length);
}

// ERP의 "본 화면" 주소인지 (Supabase 같은 보조 주소는 제외). 일반 탭에서 이 주소로 가면 ERP 탭으로 넘긴다.
function isErpAppUrl(raw, config) {
  const u = parseUrl(raw);
  const erp = parseUrl(config.erpUrl);
  return !!(u && erp && u.protocol === 'https:' && u.host === erp.host);
}

function isWebUrl(raw) {
  const u = parseUrl(raw);
  return !!u && (u.protocol === 'http:' || u.protocol === 'https:');
}

// 주소창 입력을 열 수 있는 주소로 바꾼다. 주소가 아니면 검색어로 본다.
function normalizeInput(input, searchUrl) {
  const text = String(input || '').trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return isWebUrl(text) ? text : null;
  if (text === 'about:blank') return text;
  const looksLikeHost = !/\s/.test(text) && (/^[^/]+\.[a-z]{2,}(?::\d+)?(\/.*)?$/i.test(text) || /^localhost(:\d+)?(\/.*)?$/i.test(text));
  if (looksLikeHost) {
    const candidate = 'https://' + text;
    return isWebUrl(candidate) ? candidate : null;
  }
  return searchUrl + encodeURIComponent(text);
}

// 다운로드 파일 이름이 겹치면 " (1)", " (2)"를 붙인다.
function uniqueName(name, exists) {
  if (!exists(name)) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i < 1000; i++) {
    const n = `${base} (${i})${ext}`;
    if (!exists(n)) return n;
  }
  return `${base} (${Date.now()})${ext}`;
}

module.exports = { isErpUrl, isErpAppUrl, isWebUrl, normalizeInput, uniqueName };
