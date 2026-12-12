'use strict';
// 셸 화면(탭 줄·주소창·AI 옆 창)에만 붙는 통로. 웹 탭에는 붙지 않는다.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (fn) => {
  const handler = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('browserApi', {
  newTab: () => ipcRenderer.send('tab:new'),
  activateTab: (id) => ipcRenderer.send('tab:activate', id),
  closeTab: (id) => ipcRenderer.send('tab:close', id),
  go: (input) => ipcRenderer.send('nav:go', String(input)),
  back: () => ipcRenderer.send('nav:back'),
  forward: () => ipcRenderer.send('nav:forward'),
  reload: () => ipcRenderer.send('nav:reload'),
  stop: () => ipcRenderer.send('nav:stop'),
  openInChrome: () => ipcRenderer.send('nav:chrome'),
  toggleSidebar: () => ipcRenderer.send('sidebar:toggle'),
  erpLogout: () => ipcRenderer.send('erp:logout'),
  ask: (req) => ipcRenderer.invoke('ai:ask', req),
  tablesToExcel: () => ipcRenderer.invoke('tables:excel'),
  answerToExcel: (markdown) => ipcRenderer.invoke('answer:excel', String(markdown || '')),
  copy: (text) => ipcRenderer.invoke('clip:copy', String(text || '')),
  showFile: (p) => ipcRenderer.invoke('file:show', String(p || '')),
  agentStart: (req) => ipcRenderer.invoke('agent:start', { goal: String(req?.goal || ''), autoSafe: !!req?.autoSafe }),
  agentDecide: (decision, text) => ipcRenderer.invoke('agent:decide', { decision: String(decision), text: String(text || '') }),
  agentStop: () => ipcRenderer.invoke('agent:stop'),
  agentAuto: (v) => ipcRenderer.invoke('agent:auto', !!v),
  agentShowTab: () => ipcRenderer.send('agent:show-tab'),
  onAgent: listen('agent'),
  onInit: listen('init'),
  onTabs: listen('tabs'),
  onSidebar: listen('sidebar'),
  onToast: listen('toast'),
  onFocusAddress: listen('focus-address'),
  onErpSession: listen('erp-session'),
});
