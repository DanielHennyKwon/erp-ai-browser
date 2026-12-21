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
  pcPin: (pin) => ipcRenderer.invoke('v:pc:pin', String(pin || '')),
  setLockMode: (mode, pin, current) => ipcRenderer.invoke('v:lock:mode', { mode: String(mode || ''), pin: String(pin || ''), current: String(current || '') }),
  currentSite: call('v:current-site'),
  lockNow: call('v:lock:now'),
  prefsGet: call('v:prefs:get'),
  prefsSet: (p) => ipcRenderer.invoke('v:prefs:set', { ...(p && 'autoFill' in p ? { autoFill: !!p.autoFill } : {}), ...(p && 'logoutMin' in p ? { logoutMin: Number(p.logoutMin) } : {}) }),
  logoutNow: (host) => ipcRenderer.invoke('v:logout-now', String(host || '')),
  pwLogin: (id) => ipcRenderer.invoke('v:pw:login', String(id || '')),
  pwList: call('v:pw:list'),
  usageList: call('v:usage:list'),
  usageClear: call('v:usage:clear'),
  pwReveal: (id) => ipcRenderer.invoke('v:pw:reveal', String(id)),
  pwCopy: (id) => ipcRenderer.invoke('v:pw:copy', String(id)),
  pwOp: (op, args) => ipcRenderer.invoke('v:pw:op', String(op), args || {}),
  pwImport: call('v:pw:import'),
  pwExport: call('v:pw:export'),
  onChanged: (fn) => ipcRenderer.on('v:changed', (_e, what) => fn(what)),
  onSection: (fn) => ipcRenderer.on('v:section', (_e, s) => fn(s)),
});
