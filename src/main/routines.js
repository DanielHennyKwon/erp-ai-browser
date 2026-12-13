'use strict';
// 업무 지시함(0.8.0, 사용자 요청: "Aside처럼"):
//  - 지시 기록: 물어보기·맡기기로 보낸 지시를 ERP 사용자별로 남긴다(다시 보기·다시 실행·삭제).
//  - 마디: 다시 쓸 지시 한 개를 이름 붙여 저장한 것.
//  - 세트: 마디 여러 개를 차례로 묶은 명령 묶음. 세트에 조건(매일 몇 시, 몇 분마다, 어떤 사이트가 열리면)을 걸면 루틴.
// 저장: ERP 사용자별 보관 폴더(vault/store.js ProfileStore)의 routines.enc, 이 PC에서만 풀리는 암호화.
// 안전: 루틴도 맡기기와 같은 규칙으로 돈다. 되돌릴 수 있는 입력·고르기·이동만 스스로 하고,
//       저장·삭제·제출·결제·서명·발송·비밀번호 칸은 사람이 확인할 때까지 멈춘다(agent.js 규칙 그대로). 화면이 잠겨 있으면 돌지 않는다.

const crypto = require('node:crypto');

const MAX_HISTORY = 200;
const MAX_BLOCKS = 200;
const MAX_SETS = 50;
const MAX_TEXT = 1200;
const MAX_NAME = 60;
const MIN_EVERY = 10; // 분
const SITE_COOLDOWN = 30 * 60 * 1000;
const DAILY_WINDOW = 5 * 60 * 1000; // 정한 시각이 지나고 5분 안에 켜져 있으면 돈다

const newId = () => crypto.randomBytes(6).toString('hex');
const str = (v, n) => String(v ?? '').replace(/\s+$/g, '').slice(0, n);
const MODES = ['agent', 'ask'];

function normHost(h) {
  const s = String(h || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  return /^[a-z0-9.-]{3,253}$/.test(s) && s.includes('.') ? s : '';
}

function normUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  try {
    const x = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.toString().slice(0, 2000) : '';
  } catch {
    return '';
  }
}

function normTrigger(t) {
  if (!t || typeof t !== 'object') return { type: 'none' };
  if (t.type === 'daily') {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(t.at || ''));
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return { type: 'none' };
    const days = Array.isArray(t.days) ? [...new Set(t.days.map(Number).filter((d) => d >= 0 && d <= 6))].sort() : [];
    return { type: 'daily', at: `${m[1].padStart(2, '0')}:${m[2]}`, days };
  }
  if (t.type === 'every') {
    const n = Math.round(Number(t.minutes));
    // 너무 잦은 반복은 최소 간격(10분)으로 올린다
    return Number.isFinite(n) && n > 0 ? { type: 'every', minutes: Math.min(Math.max(n, MIN_EVERY), 7 * 24 * 60) } : { type: 'none' };
  }
  if (t.type === 'site') {
    const host = normHost(t.host);
    return host ? { type: 'site', host } : { type: 'none' };
  }
  return { type: 'none' };
}

function empty() {
  return { v: 1, history: [], blocks: [], sets: [] };
}

function normalize(d) {
  const out = empty();
  if (!d || typeof d !== 'object') return out;
  out.history = (Array.isArray(d.history) ? d.history : [])
    .filter((h) => h && h.text)
    .slice(0, MAX_HISTORY)
    .map((h) => ({ id: str(h.id, 20) || newId(), at: Number(h.at) || 0, mode: MODES.includes(h.mode) ? h.mode : 'ask', text: str(h.text, MAX_TEXT), host: normHost(h.host), count: Math.max(1, Math.min(9999, Number(h.count) || 1)) }));
  out.blocks = (Array.isArray(d.blocks) ? d.blocks : [])
    .filter((b) => b && b.text)
    .slice(0, MAX_BLOCKS)
    .map((b) => ({ id: str(b.id, 20) || newId(), name: str(b.name, MAX_NAME) || str(b.text, 30), text: str(b.text, MAX_TEXT), mode: MODES.includes(b.mode) ? b.mode : 'agent', at: Number(b.at) || 0 }));
  const ids = new Set(out.blocks.map((b) => b.id));
  out.sets = (Array.isArray(d.sets) ? d.sets : [])
    .filter((s) => s && s.name)
    .slice(0, MAX_SETS)
    .map((s) => ({
      id: str(s.id, 20) || newId(),
      name: str(s.name, MAX_NAME),
      blockIds: (Array.isArray(s.blockIds) ? s.blockIds : []).map(String).filter((x) => ids.has(x)).slice(0, 20),
      trigger: normTrigger(s.trigger),
      startUrl: normUrl(s.startUrl),
      enabled: !!s.enabled,
      enabledAt: Number(s.enabledAt) || 0,
      lastRun: Number(s.lastRun) || 0,
      lastResult: str(s.lastResult, 200),
    }));
  return out;
}

// 이 세트가 지금 돌 차례인지. now: Date, site: 지금 열린 일반 탭들의 호스트 목록
function isDue(set, now, hosts = []) {
  if (!set.enabled || !set.blockIds.length) return false;
  const t = set.trigger;
  const ms = now.getTime();
  if (t.type === 'daily') {
    if (t.days.length && !t.days.includes(now.getDay())) return false;
    const [h, m] = t.at.split(':').map(Number);
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0).getTime();
    return ms >= at && ms - at < DAILY_WINDOW && set.lastRun < at && (set.enabledAt || 0) < at + DAILY_WINDOW;
  }
  if (t.type === 'every') {
    const from = Math.max(set.lastRun || 0, set.enabledAt || 0);
    return ms - from >= t.minutes * 60000;
  }
  if (t.type === 'site') {
    const hit = hosts.some((h) => { const x = normHost(h); return x === t.host || x.endsWith(`.${t.host}`); });
    return hit && ms - (set.lastRun || 0) >= SITE_COOLDOWN;
  }
  return false;
}

function triggerText(t) {
  if (!t || t.type === 'none') return '직접 실행';
  if (t.type === 'daily') {
    const D = '일월화수목금토';
    const days = t.days.length && t.days.length < 7 ? t.days.map((d) => D[d]).join('·') + '요일' : '매일';
    return `${days} ${t.at}`;
  }
  if (t.type === 'every') return t.minutes % 60 === 0 ? `${t.minutes / 60}시간마다` : `${t.minutes}분마다`;
  if (t.type === 'site') return `${t.host}가 열리면`;
  return '직접 실행';
}

class RoutineBook {
  // load() → 저장된 자료(없으면 null), save(data)
  constructor({ load, save, now = () => Date.now() }) {
    this._save = save;
    this.now = now;
    this.data = normalize(load ? load() : null);
  }

  _commit() {
    this.data = normalize(this.data);
    this._save(this.data);
    return this.snapshot();
  }

  snapshot() {
    const blocks = new Map(this.data.blocks.map((b) => [b.id, b]));
    return {
      history: this.data.history.map((h) => ({ ...h })),
      blocks: this.data.blocks.map((b) => ({ ...b })),
      sets: this.data.sets.map((s) => ({ ...s, trigger: { ...s.trigger }, triggerText: triggerText(s.trigger), blocks: s.blockIds.map((id) => blocks.get(id)).filter(Boolean).map((b) => ({ id: b.id, name: b.name, mode: b.mode })) })),
    };
  }

  addHistory({ mode, text, host }) {
    const t = str(text, MAX_TEXT).trim();
    if (!t) return null;
    const m = MODES.includes(mode) ? mode : 'ask';
    // 같은 지시를 바로 다시 보내면 위로만 올린다
    const same = this.data.history.find((h) => h.text === t && h.mode === m);
    this.data.history = this.data.history.filter((h) => h !== same);
    this.data.history.unshift({ id: same ? same.id : newId(), at: this.now(), mode: m, text: t, host: normHost(host) || (same ? same.host : ''), count: same ? (same.count || 1) + 1 : 1 });
    this.data.history = this.data.history.slice(0, MAX_HISTORY);
    return this._commit();
  }

  removeHistory(id) {
    this.data.history = this.data.history.filter((h) => h.id !== String(id));
    return this._commit();
  }

  clearHistory() {
    this.data.history = [];
    return this._commit();
  }

  saveBlock({ id, name, text, mode }) {
    const t = str(text, MAX_TEXT).trim();
    if (!t) throw new Error('지시 내용이 비어 있어요');
    const cur = id && this.data.blocks.find((b) => b.id === String(id));
    if (cur) Object.assign(cur, { name: str(name, MAX_NAME).trim() || cur.name, text: t, mode: MODES.includes(mode) ? mode : cur.mode });
    else {
      if (this.data.blocks.length >= MAX_BLOCKS) throw new Error(`마디는 ${MAX_BLOCKS}개까지 저장할 수 있어요`);
      this.data.blocks.unshift({ id: newId(), name: str(name, MAX_NAME).trim() || t.slice(0, 30), text: t, mode: MODES.includes(mode) ? mode : 'agent', at: this.now() });
    }
    return this._commit();
  }

  removeBlock(id) {
    const k = String(id);
    this.data.blocks = this.data.blocks.filter((b) => b.id !== k);
    for (const s of this.data.sets) s.blockIds = s.blockIds.filter((x) => x !== k);
    return this._commit();
  }

  saveSet({ id, name, blockIds, trigger, startUrl, enabled }) {
    const nm = str(name, MAX_NAME).trim();
    if (!nm) throw new Error('세트 이름을 적어 주세요');
    const ids = new Set(this.data.blocks.map((b) => b.id));
    const list = (Array.isArray(blockIds) ? blockIds : []).map(String).filter((x) => ids.has(x));
    if (!list.length) throw new Error('세트에 넣을 마디를 한 개 이상 골라 주세요');
    const trig = normTrigger(trigger);
    const url = normUrl(startUrl);
    if (trig.type !== 'none' && enabled && !url && trig.type !== 'site') throw new Error('시간에 맞춰 도는 루틴은 시작 주소를 적어 주세요');
    let cur = id && this.data.sets.find((s) => s.id === String(id));
    if (!cur) {
      if (this.data.sets.length >= MAX_SETS) throw new Error(`세트는 ${MAX_SETS}개까지 만들 수 있어요`);
      cur = { id: newId(), lastRun: 0, lastResult: '', enabledAt: 0 };
      this.data.sets.unshift(cur);
    }
    const on = !!enabled && trig.type !== 'none';
    if (on && !cur.enabled) cur.enabledAt = this.now();
    Object.assign(cur, { name: nm, blockIds: list, trigger: trig, startUrl: url, enabled: on });
    return this._commit();
  }

  setEnabled(id, on) {
    const cur = this.data.sets.find((s) => s.id === String(id));
    if (!cur) throw new Error('세트를 찾지 못했어요');
    if (on && cur.trigger.type === 'none') throw new Error('조건(시간·사이트)을 정한 세트만 켤 수 있어요');
    if (on && cur.trigger.type !== 'site' && !cur.startUrl) throw new Error('시간에 맞춰 도는 루틴은 시작 주소를 적어 주세요');
    if (on && !cur.enabled) cur.enabledAt = this.now();
    cur.enabled = !!on;
    return this._commit();
  }

  removeSet(id) {
    this.data.sets = this.data.sets.filter((s) => s.id !== String(id));
    return this._commit();
  }

  markRun(id, result) {
    const cur = this.data.sets.find((s) => s.id === String(id));
    if (!cur) return null;
    cur.lastRun = this.now();
    cur.lastResult = str(result, 200);
    return this._commit();
  }

  // 지금 돌 차례인 세트(첫 번째 하나만 돌리므로 순서대로)
  due(now = new Date(this.now()), hosts = []) {
    return this.data.sets.filter((s) => isDue(s, now, hosts));
  }

  blocksOf(setId) {
    const s = this.data.sets.find((x) => x.id === String(setId));
    if (!s) return [];
    const m = new Map(this.data.blocks.map((b) => [b.id, b]));
    return s.blockIds.map((id) => m.get(id)).filter(Boolean);
  }

  set(id) {
    return this.data.sets.find((s) => s.id === String(id)) || null;
  }

  block(id) {
    return this.data.blocks.find((b) => b.id === String(id)) || null;
  }

  historyItem(id) {
    return this.data.history.find((h) => h.id === String(id)) || null;
  }
}

module.exports = { RoutineBook, normalize, normTrigger, normHost, normUrl, isDue, triggerText, MIN_EVERY, SITE_COOLDOWN };
