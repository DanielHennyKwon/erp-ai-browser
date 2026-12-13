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
  guideList: () => ipcRenderer.invoke('guide:list'),
  guideGet: (id) => ipcRenderer.invoke('guide:get', String(id || '')),
  assetMenu: () => ipcRenderer.invoke('asset:menu'),
  assetView: (tax, type) => ipcRenderer.invoke('asset:view', { tax: String(tax || ''), type: String(type || '') }),
  assetDue: (tax, type, date) => ipcRenderer.invoke('asset:due', { tax: String(tax || ''), type: String(type || ''), date: String(date || '') }),
  assetGoal: (tax, type) => ipcRenderer.invoke('asset:goal', { tax: String(tax || ''), type: String(type || '') }),
  guideOpen: (site) => ipcRenderer.send('guide:open', site === 'wetax' ? 'wetax' : 'hometax'),
  answerToExcel: (markdown) => ipcRenderer.invoke('answer:excel', String(markdown || '')),
  copy: (text) => ipcRenderer.invoke('clip:copy', String(text || '')),
  showFile: (p) => ipcRenderer.invoke('file:show', String(p || '')),
  agentStart: (req) => ipcRenderer.invoke('agent:start', { goal: String(req?.goal || ''), autoSafe: !!req?.autoSafe }),
  agentDecide: (decision, text) => ipcRenderer.invoke('agent:decide', { decision: String(decision), text: String(text || '') }),
  agentStop: () => ipcRenderer.invoke('agent:stop'),
  agentAuto: (v) => ipcRenderer.invoke('agent:auto', !!v),
  agentShowTab: () => ipcRenderer.send('agent:show-tab'),
  bookmarkToggle: () => ipcRenderer.invoke('bm:toggle'),
  bookmarkMenu: (x, y) => ipcRenderer.invoke('bm:menu', { x: Number(x) || 0, y: Number(y) || 0 }),
  openVault: (section) => ipcRenderer.invoke('vault:open', String(section || 'bookmarks')),
  barAction: (action, id) => ipcRenderer.invoke('bar:action', { action: String(action), id: String(id || '') }),
  portalToggle: () => ipcRenderer.send('portal:toggle'),
  portalAction: (pane, action) => ipcRenderer.send('portal:action', { pane: Number(pane) || 0, action: String(action || '') }),
  guardGet: () => ipcRenderer.invoke('guard:get'),
  guardSave: (role, policy) => ipcRenderer.invoke('guard:save', { role: String(role || ''), policy: policy && typeof policy === 'object' ? { ...policy } : {} }),
  guardReset: (role) => ipcRenderer.invoke('guard:reset', String(role || '')),
  guardLock: () => ipcRenderer.invoke('guard:lock'),
  guardUnlock: (method, pin) => ipcRenderer.invoke('guard:unlock', { method: String(method || 'hello'), pin: String(pin || '') }),
  guardClearWeb: () => ipcRenderer.invoke('guard:clear-web'),
  onPortal: listen('portal'),
  onPortalWidth: listen('portal-width'),
  onGuard: listen('guard'),
  onBookmarkState: listen('bm-state'),
  onInfobar: listen('infobar'),
  onAgent: listen('agent'),
  onInit: listen('init'),
  onTabs: listen('tabs'),
  onSidebar: listen('sidebar'),
  onToast: listen('toast'),
  onFocusAddress: listen('focus-address'),
  onErpSession: listen('erp-session'),
});
