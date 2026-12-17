'use strict';
// ERP 탭에만 붙는 아주 작은 통로(2.0, 끊겨도 PC에서 쓰기).
// ERP 화면이 '이 PC 사본'을 잠가 두고 꺼내고 지우는 일, 그리고 대표가 만든 장부 금고에서 장부를 다시 여는 일만 한다.
// 페이지 스크립트와 떨어진 공간에서 돌고, 메인이 이 탭·회사 ERP 주소에서 온 요청인지 다시 확인한다.
const { contextBridge, ipcRenderer } = require('electron');

const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);
contextBridge.exposeInMainWorld('erpaiOffline', {
  save: (key, text) => {
    const k = str(key, 300);
    if (!k || typeof text !== 'string') return Promise.resolve(false);
    return ipcRenderer.invoke('erpoff:save', k, text).then((r) => !!(r && r.ok));
  },
  load: (key) => {
    const k = str(key, 300);
    return k ? ipcRenderer.invoke('erpoff:load', k) : Promise.resolve(null);
  },
  clear: (key) => {
    const k = str(key, 300);
    return k ? ipcRenderer.invoke('erpoff:clear', k).then(() => true) : Promise.resolve(false);
  },
  restoreRows: () => ipcRenderer.invoke('erpoff:restore'),
});
