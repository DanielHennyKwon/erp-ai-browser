'use strict';
// 포트원 본인인증 창에만 붙는 통로: 끝났는지만 메인에 알린다.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('idvApi', {
  done: (ok, message) => ipcRenderer.send('idv:done', { ok: !!ok, message: String(message || '').slice(0, 200) }),
});
