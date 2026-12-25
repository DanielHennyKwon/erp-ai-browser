'use strict';
// 셸 통로: 로그인 상태 보호(guard:*)와 내 ChatGPT 구독(chatgpt:*). 채널 설명은 channels.js.
// c: main.js가 넘기는 지금 상태와 함수(늘 최신 값을 읽도록 c.이름으로 쓴다)
const { shell } = require('electron');

function setupGuardIpc({ handle, on }, c) {
  // 내 ChatGPT 구독(0.7.0)
  handle('chatgpt:state', () => ({ ...c.chatgpt.state(), erp: c.erpConfirmed(), allowed: c.chatGptAllowed() }));
  handle('chatgpt:connect', async () => {
    if (!c.chatGptAllowed()) return { ok: false, message: '이 브라우저의 AI는 Claude만 씁니다.' };
    if (!c.erpConfirmed()) return { ok: false, message: 'ERP에 로그인한 뒤 연결할 수 있어요.' };
    c.sendChatGpt();
    const p = c.chatgpt.connect();
    setTimeout(c.sendChatGpt, 300);
    const res = await p;
    if (res.ok) c.chatgpt.setUse(true);
    c.sendChatGpt();
    c.refreshQuota(true);
    return res;
  });
  handle('chatgpt:cancel', () => { c.chatgpt.cancel(); c.sendChatGpt(); return { ok: true }; });
  handle('chatgpt:disconnect', () => { const r = c.chatgpt.disconnect(); c.sendChatGpt(); c.refreshQuota(true); return r; });
  handle('chatgpt:models', () => c.chatgpt.models());
  handle('chatgpt:model', (m) => { c.chatgpt.setModel(String(m || '')); c.sendChatGpt(); return { ok: true }; });
  handle('chatgpt:use', (v) => { c.chatgpt.setUse(!!v); c.sendChatGpt(); c.refreshQuota(true); return { ok: true }; });
  handle('chatgpt:welcomed', () => { c.chatgpt.setWelcomed(); return { ok: true }; });
  on('chatgpt:usage', () => shell.openExternal('https://chatgpt.com/settings/usage'));

  // 로그인 상태 보호(자리 비움·다시 로그인)
  handle('guard:get', () => c.guard.view());
  handle('guard:save', (req) => c.guard.save(String(req?.role || ''), req?.policy || {}));
  handle('guard:reset', (role) => c.guard.reset(String(role || '')));
  handle('guard:start-fresh', (v) => c.guard.setStartFresh(!!v));
  handle('guard:shared', (v) => c.guard.setSharedPc(!!v));
  handle('guard:logout-all', () => c.guard.logoutEverything('자리를 뜬다고 해서'));
  handle('guard:lock', () => {
    c.guard.lock('직접 잠가서');
    return { ok: true };
  });
  handle('guard:unlock', (req) => c.guard.unlock(String(req?.method || 'hello'), String(req?.pin || '')));
  handle('guard:clear-web', async () => {
    await c.clearWebLogins();
    return { ok: true, message: '일반 탭을 닫고 일반 탭 로그인(구글 등)을 지웠어요.' };
  });
}

module.exports = { setupGuardIpc };
