'use strict';
// 북마크·비밀번호 관리 창에만 붙는 통로. 웹 탭과 AI 옆 창에는 붙지 않는다.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('vaultApi', {
  status: call('v:status'),
  bmList: call('v:bm:list'),
  bmOp: (op, args) => ipcRenderer.invoke('v:bm:op', String(op), args || {}),
  bmOpen: (url) => ipcRenderer.invoke('v:bm:open', String(url)),
  bmBrowsers: call('v:bm:browsers'),
  bmImportBrowser: (id) => ipcRenderer.invoke('v:bm:import-browser', String(id)),
  bmImportHtml: call('v:bm:import-html'),
  bmExport: call('v:bm:export'),
  lockState: call('v:lock:state'),
  phoneStart: call('v:phone:start'),
  phoneConfirm: (code) => ipcRenderer.invoke('v:phone:confirm', String(code || '')),
  pcHello: call('v:pc:hello'),
  pcPin: (pin) => ipcRenderer.invoke('v:pc:pin', String(pin || '')),
  setPin: (pin, current) => ipcRenderer.invoke('v:pin:set', { pin: String(pin || ''), current: String(current || '') }),
  lockNow: call('v:lock:now'),
  pwList: call('v:pw:list'),
  pwReveal: (id) => ipcRenderer.invoke('v:pw:reveal', String(id)),
  pwCopy: (id) => ipcRenderer.invoke('v:pw:copy', String(id)),
  pwOp: (op, args) => ipcRenderer.invoke('v:pw:op', String(op), args || {}),
  pwImport: call('v:pw:import'),
  pwExport: call('v:pw:export'),
  onChanged: (fn) => ipcRenderer.on('v:changed', (_e, what) => fn(what)),
  onSection: (fn) => ipcRenderer.on('v:section', (_e, s) => fn(s)),
});
