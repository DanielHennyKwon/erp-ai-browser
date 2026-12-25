'use strict';
// 회사 ERP 서버 함수(ai-browser)로 묻기. 2.0에서는 기본 길이 아니다(기본은 ai-direct.js: 회사 키로 이 PC에서 바로).
// 옛 운영사 연결(옮기는 동안)이나, 회사가 자기 Supabase에 ai-browser 함수를 배포한 확장 설치에서 사용자가 고를 때만 쓴다.
// config.aiEndpoint는 그 회사 연결의 함수 주소(connection.applyToConfig의 erpAiFunction)이고, 비어 있으면 "연결 전"으로 답한다.

const { readErpSession } = require('./erp-session');
const { GRID_READ } = require('./agent');
const { maskRrn } = require('./erp-guide');
const { fence } = require('./ai-prompt');

const CLIENT = 'erp-ai-browser/2.0.1';

// 탭의 글을 읽는다. 사용자가 사이드패널에서 버튼을 누를 때만 불린다.
// rootSelector가 있으면 그 부분만 읽는다(ERP는 메뉴를 빼고 본문 '#root .main'만).
// 캔버스로 그린 표(세무 프로그램)는 읽을 수 있으면 줄을 붙이고, 못 읽으면 "표 글 없음"이라고 적는다.
// 주민·외국인등록번호 뒤 7자리와 카드번호 가운데를 가린 뒤 돌려준다(AI로 보내는 글).
async function readPageText(webContents, maxChars, rootSelector) {
  const max = Number(maxChars) || 20000;
  const script = `(() => {
    const body = (${JSON.stringify(rootSelector || '')} && document.querySelector(${JSON.stringify(rootSelector || '')})) || document.body;
    const text = body ? body.innerText.replace(/\\n{3,}/g, '\\n\\n').trim() : '';
    let canvases = 0;
    for (const c of document.querySelectorAll('canvas')) { const r = c.getBoundingClientRect(); if (r.width > 300 && r.height > 120) canvases++; }
    const grid = ${GRID_READ};
    return { title: document.title, url: location.href, text, total: text.length, canvases, grid };
  })()`;
  try {
    const r = await webContents.executeJavaScript(script, true);
    let extra = '';
    if (r.grid) extra = `\n\n[캔버스 표에서 읽은 줄(탭으로 구분)]\n${String(r.grid).slice(0, 8000)}`;
    else if (r.canvases) extra = `\n\n[표 글 없음: 캔버스 표 ${r.canvases}개는 화면 글로 읽을 수 없어요. 그 숫자는 추측하지 마세요]`;
    const text = maskRrn(String(r.text || '').slice(0, Math.max(0, max - extra.length)) + extra);
    return { title: r.title, url: r.url, text, total: r.total, canvases: r.canvases || 0 };
  } catch (err) {
    return { title: webContents.getTitle(), url: webContents.getURL(), text: '', total: 0, error: String(err && err.message || err) };
  }
}

// request: { mode: 'chat'|'summarize'|'explain_erp'|'compare', question, page: {url,title,text}, erpPage?, tabKind }
// compare: page = 일반 탭(비교 대상), erpPage = ERP 탭 화면
async function askAI(config, request, erpWebContents, companyId) {
  const page = request.page || {};
  const erpPage = request.erpPage || null;
  const sent = { chars: (page.text || '').length + (erpPage ? (erpPage.text || '').length : 0), url: page.url || '', title: page.title || '' };

  if (!config.aiEndpoint) {
    return {
      ok: false,
      notConnected: true,
      message: 'AI 서버 함수가 아직 연결되지 않았습니다. config.json의 aiEndpoint를 채우면 동작합니다.',
      sent,
    };
  }

  // ERP 로그인 토큰은 요청할 때마다 ERP 탭에서 새로 읽는다 (ERP가 자동으로 갱신해 둔 최신 토큰).
  const session = await readErpSession(erpWebContents);
  const token = session && session.loggedIn ? session.accessToken : null;
  if (!token) {
    return { ok: false, message: 'ERP 탭에서 로그인한 뒤 다시 눌러 주세요.', sent };
  }

  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const apikey = config.erpPublishableKey || config.aiApiKeyHeader;
  if (apikey) headers.apikey = apikey;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(config.aiEndpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: request.mode,
        question: request.question || '',
        tabKind: request.tabKind,
        page: { url: page.url || '', title: page.title || '', text: fence(page.text) },
        ...(erpPage ? { erp_page: { url: erpPage.url || '', title: erpPage.title || '', text: fence(erpPage.text) } } : {}),
        company_id: companyId || session.company || null,
        module: request.module || null, // 1.0: 어느 모듈의 요청인지(서버가 모르면 무시)
        client: CLIENT,
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, message: errorMessage(res.status, data), code: data.code || null, quota: normQuota(data.quota), sent };
    }
    // route: 이 답을 처리한 곳(국내 Bedrock 서울 / 국외 Anthropic 미국), 서버가 알려 줌
    return { ok: true, answer: String(data.answer || ''), quota: normQuota(data.quota), route: normRoute(data.route), sent };
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return { ok: false, message: aborted ? 'AI 서버가 60초 안에 답하지 않았습니다.' : `연결 실패: ${err.message || err}`, sent };
  } finally {
    clearTimeout(timer);
  }
}

// 회사별 ERP AI 한도(0.6.6): 서버가 알려 준 이번 달 사용량. show가 false면(내 AI 계정·운영자) 화면에 안 보인다.
function normQuota(q) {
  if (!q || typeof q !== 'object') return null;
  const n = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
  return { show: !!q.show, limit: n(q.limit), used: n(q.used), remaining: n(q.remaining), month: String(q.month || '').slice(0, 7), over: !!q.over };
}

function normRoute(r) {
  if (!r || typeof r !== 'object') return null;
  return { overseas: !!r.overseas, where: String(r.where || '').slice(0, 80) };
}

// 남은 사용량만 묻는다(AI를 부르지 않음, 기록도 남지 않음)
async function askQuota(config, erpWebContents, companyId) {
  if (!config.aiEndpoint) return null;
  const session = await readErpSession(erpWebContents);
  const token = session && session.loggedIn ? session.accessToken : null;
  if (!token) return null;
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const apikey = config.erpPublishableKey || config.aiApiKeyHeader;
  if (apikey) headers.apikey = apikey;
  try {
    const res = await fetch(config.aiEndpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'quota', company_id: companyId || session.company || null, client: CLIENT }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok ? normQuota(data.quota) : null;
  } catch {
    return null;
  }
}

// 서버 응답 오류를 사용자에게 보일 문장으로 바꾼다.
function errorMessage(status, data) {
  if (data && typeof data.error === 'string' && data.error) return data.error;
  if (status === 404) return 'ERP 쪽 AI 서버 함수(ai-browser)가 아직 배포되지 않았습니다.';
  if (status === 401) return 'ERP 로그인이 끝났습니다. ERP 탭을 새로고침하거나 다시 로그인해 주세요.';
  return `서버 오류 (${status})`;
}

module.exports = { readPageText, askAI, askQuota, normQuota, errorMessage, CLIENT };
