'use strict';
// PC 보안 점검 창에 열어 주는 기능은 이 세 가지뿐이다(점검, 고치기, 보고서 저장).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pcsc', {
  scan: () => ipcRenderer.invoke('pcsec:scan'),
  fix: (fixId, params) => ipcRenderer.invoke('pcsec:fix', { fixId: String(fixId), params: String(params || '{}') }),
  saveReport: () => ipcRenderer.invoke('pcsec:save-report'),
});
