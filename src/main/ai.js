'use strict';
// AI 연결부: 사이드패널 요청을 받아 ERP 서버 함수(ai-browser)로 보낸다.
// 서버 함수가 ERP 로그인 토큰으로 사용자를 확인하고, 그 회사가 ERP에 연결해 둔 AI 계정으로 답한다.
// AI 키는 이 PC에 두지 않는다. config.aiEndpoint가 비어 있으면 "연결 전" 상태로 답한다.

const { readErpSession } = require('./erp-session');

// 탭의 글을 읽는다. 사용자가 사이드패널에서 버튼을 누를 때만 불린다.
async function readPageText(webContents, maxChars) {
  const script = `(() => {
    const body = document.body;
    const text = body ? body.innerText : '';
    return { title: document.title, url: location.href, text: text.slice(0, ${Number(maxChars) || 20000}), total: text.length };
  })()`;
  try {
    return await webContents.executeJavaScript(script, true);
  } catch (err) {
    return { title: webContents.getTitle(), url: webContents.getURL(), text: '', total: 0, error: String(err && err.message || err) };
  }
}

// request: { mode: 'chat'|'summarize'|'explain_erp', question, page: {url,title,text}, tabKind }
async function askAI(config, request, erpWebContents, companyId) {
  const page = request.page || {};
  const sent = { chars: (page.text || '').length, url: page.url || '', title: page.title || '' };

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
        page: { url: page.url || '', title: page.title || '', text: page.text || '' },
        company_id: companyId || session.company || null,
        client: 'erp-ai-browser/0.2',
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, message: errorMessage(res.status, data), code: data.code || null, sent };
    }
    return { ok: true, answer: String(data.answer || ''), sent };
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return { ok: false, message: aborted ? 'AI 서버가 60초 안에 답하지 않았습니다.' : `연결 실패: ${err.message || err}`, sent };
  } finally {
    clearTimeout(timer);
  }
}

// 서버 응답 오류를 사용자에게 보일 문장으로 바꾼다.
function errorMessage(status, data) {
  if (data && typeof data.error === 'string' && data.error) return data.error;
  if (status === 404) return 'ERP 쪽 AI 서버 함수(ai-browser)가 아직 배포되지 않았습니다.';
  if (status === 401) return 'ERP 로그인이 끝났습니다. ERP 탭을 새로고침하거나 다시 로그인해 주세요.';
  return `서버 오류 (${status})`;
}

module.exports = { readPageText, askAI, errorMessage };
