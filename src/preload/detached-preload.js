'use strict';
// 떼어 낸 탭 창의 위쪽 줄에만 붙는 통로(0.7.0). 웹 탭에는 붙지 않는다.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dwApi', {
  action: (name, arg) => ipcRenderer.send('dw:action', String(name || ''), arg == null ? '' : String(arg)),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
});
