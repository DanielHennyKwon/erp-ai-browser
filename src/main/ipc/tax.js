'use strict';
// 셸 통로: 신고 안내(guide:*)·양도상속증여(asset:*)·투자운용(fund:*)·홈택스 도움말(help:*). 채널 설명은 channels.js.
// 모두 이 PC 안의 정리본이라 AI로 보내지 않는다. c: main.js가 넘기는 지금 상태와 함수
const M = require('../modules');
const TG = require('../tax-guide');
const AT = require('../asset-tax');
const FUND = require('../fund');
const HELP = require('../hometax-help');

function setupTaxIpc({ handle, on }, c) {
  // 신고 안내(홈택스·위택스): 세목 목록, 지금 탭이 홈택스·위택스인지, 목표 글에 맞는 세목
  const taxOff = () => (M.enabled(c.mods, 'tax') ? null : { ok: false, message: '세무 실무 모듈이 꺼져 있어요. ⚙ 모듈에서 켜 주세요.' });
  handle('guide:list', () => {
    if (taxOff()) return { ...taxOff(), taxes: [] };
    const t = c.tabs.active();
    const url = t ? t.view.webContents.getURL() : '';
    const hit = TG.match(t ? t.view.webContents.getTitle() : '');
    const inErp = c.erpConfirmed(); // 양도·상속·증여는 ERP 로그인 뒤에만(0.6.4)
    const taxes = TG.list().filter((x) => inErp || x.id !== 'asset');
    const suggest = hit ? (hit.group === 'asset' ? (inErp ? 'asset' : null) : hit.id) : inErp ? 'asset' : null;
    return { taxes, site: TG.taxSiteOf(url), suggest: suggest || (taxes[0] && taxes[0].id) };
  });
  handle('guide:get', (id) => {
    if (taxOff()) return taxOff();
    const t = TG.get(String(id || ''));
    if (t && t.group === 'asset' && !c.erpConfirmed()) return { ok: false, message: 'ERP에 로그인하면 양도·상속·증여 안내를 볼 수 있어요.' };
    return t ? { ok: true, id: t.id, name: t.name, site: t.site, markdown: TG.toMarkdown(t) } : { ok: false, message: '그 세목 안내가 없어요.' };
  });
  // 양도·상속·증여 통합 메뉴: 세목 → 신고 유형 → 경로·기한·단계·첨부·확인할 것 (이 PC 안 정리본, AI로 보내지 않음)
  // 양도·상속·증여 메뉴는 ERP 로그인이 확인된 뒤에만(0.6.4)
  const assetLocked = () => taxOff() || (c.erpConfirmed() ? null : { ok: false, locked: true, message: 'ERP에 로그인하면 양도·상속·증여 메뉴를 쓸 수 있어요.' });
  handle('asset:menu', () => assetLocked() || AT.menu());
  handle('asset:view', (req) => assetLocked() || AT.view(String(req?.tax || ''), String(req?.type || '')) || null);
  handle('asset:due', (req) => {
    if (assetLocked()) return assetLocked();
    const r = AT.dueDate(String(req?.tax || ''), String(req?.type || ''), String(req?.date || ''));
    if (!r.ok) return r;
    return { ...r, daysLeft: AT.daysLeft(r.date, c.localToday()) };
  });
  handle('asset:goal', (req) => (c.erpConfirmed() ? AT.agentGoal(String(req?.tax || ''), String(req?.type || '')) : ''));

  // 투자·운용(2026-12-18 초안): 업종이 투자·자산운용이고 회사 ERP에 그 메뉴가 있을 때만. 계산·전표는 ERP 화면에서.
  const fundLocked = () => (c.fundOn() ? null : { ok: false, locked: true, message: '이 회사 ERP에는 투자·운용 메뉴가 없어요.' });
  handle('fund:menu', () => fundLocked() || { ok: true, ...FUND.menu(), tab: c.fundCtx().tab });
  handle('fund:open', async (req) => {
    if (fundLocked()) return fundLocked();
    const erp = c.tabs.erp();
    if (!erp) return { ok: false, message: 'ERP 탭이 열려 있지 않아요.' };
    c.tabs.activate(erp.id);
    let r = null;
    try { r = await erp.view.webContents.executeJavaScript(FUND.openScript(String(req?.tab || '')), true); } catch { r = null; }
    setTimeout(() => c.erpWatcher && c.erpWatcher.check(), 500);
    return r && r.ok ? { ok: true } : { ok: false, message: 'ERP에서 투자·운용 화면을 열지 못했어요. 쉬운 화면이거나 이 메뉴 권한이 꺼져 있는지 ERP에서 확인해 주세요.' };
  });

  // 홈택스·위택스 첫 화면만 새 탭으로 연다(다른 주소는 받지 않음).
  on('guide:open', (site) => {
    const url = site === 'wetax' ? TG.WETAX_HOME : TG.HOMETAX_HOME;
    c.tabs.createWebTab(url);
  });

  // 세무 실무 모듈(1.0): 홈택스 세목별 신고 절차 도움말(이 PC 안의 정리본, AI로 보내지 않음)
  handle('help:list', () => (M.enabled(c.mods, 'tax') ? { ok: true, items: HELP.list(), source: HELP.SOURCE } : { ok: false, message: '세무 실무 모듈이 꺼져 있어요. 설정 > 모듈에서 켜 주세요.' }));
  handle('help:get', (id) => {
    if (!M.enabled(c.mods, 'tax')) return { ok: false, message: '세무 실무 모듈이 꺼져 있어요.' };
    const h = HELP.get(String(id || ''));
    return h ? { ok: true, ...h } : { ok: false, message: '그 세목 도움말이 없어요.' };
  });
}

module.exports = { setupTaxIpc };
