'use strict';
// AI 연결부: 사이드패널 요청을 받아 ERP 서버 함수로 보낸다.
// AI 키는 이 PC에 두지 않는다. config.aiEndpoint가 비어 있으면 "연결 전" 상태로 답한다.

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

// ERP 로그인 토큰을 ERP 탭에서 읽는다 (Supabase가 localStorage에 두는 sb-*-auth-token).
// 서버 함수가 "누가 물었는지" 알 수 있게 하려는 것이며, 토큰은 메모리에서만 쓰고 저장하지 않는다.
// TODO(3번 로그인 점검): ERP 소스에서 저장 방식이 맞는지 확인할 것.
async function readErpAccessToken(erpWebContents) {
  if (!erpWebContents) return null;
  const script = `(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (/^sb-.+-auth-token$/.test(k)) {
        try { const v = JSON.parse(localStorage.getItem(k)); return v && (v.access_token || (v.currentSession && v.currentSession.access_token)) || null; } catch (e) { return null; }
      }
    }
    return null;
  })()`;
  try {
    return await erpWebContents.executeJavaScript(script, true);
  } catch {
    return null;
  }
}

// request: { mode: 'chat'|'summarize'|'explain_erp', question, page: {url,title,text}, tabKind }
async function askAI(config, request, erpWebContents) {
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

  const token = await readErpAccessToken(erpWebContents);
  if (!token) {
    return { ok: false, message: 'ERP에 로그인한 뒤 다시 눌러 주세요.', sent };
  }

  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  if (config.aiApiKeyHeader) headers.apikey = config.aiApiKeyHeader;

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
        client: 'erp-ai-browser/0.1',
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, message: data.error || `서버 오류 (${res.status})`, sent };
    }
    return { ok: true, answer: String(data.answer || ''), sent };
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return { ok: false, message: aborted ? 'AI 서버가 60초 안에 답하지 않았습니다.' : `연결 실패: ${err.message || err}`, sent };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { readPageText, askAI };
