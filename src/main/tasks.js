'use strict';
// AI 도우미 작업(0.9.0, 사용자 요청: "Aside처럼"):
//  - 작업: 한 주제의 대화 묶음. 내 질문, AI 답, AI가 직접 한 일(맡기기) 결과, 만든 파일이 차례로 쌓인다.
//  - 프로젝트: 작업을 묶는 이름(선택).
// 저장: ERP 사용자별 보관 폴더(vault/store.js ProfileStore)의 tasks.enc, 이 PC에서만 풀리는 암호화. 서버로 보내지 않는다.
// 비밀번호·카드번호는 애초에 AI 옆 창에 들어오지 않는다(맡기기는 그런 칸에 입력하지 않음).

const crypto = require('node:crypto');

const MAX_TASKS = 300;
const MAX_MSGS = 300;
const MAX_TEXT = 20000;
const MAX_TITLE = 80;
const MAX_PROJECTS = 50;
const ROLES = ['user', 'ai', 'note', 'agent', 'file'];

const newId = () => crypto.randomBytes(6).toString('hex');
const str = (v, n) => String(v ?? '').slice(0, n);

function cleanMsg(m) {
  if (!m || typeof m !== 'object' || !ROLES.includes(m.role)) return null;
  const out = { role: m.role, at: Number(m.at) || 0, text: str(m.text, MAX_TEXT) };
  if (m.role === 'agent') {
    out.goal = str(m.goal, 2000);
    out.status = str(m.status, 20);
    out.steps = (Array.isArray(m.steps) ? m.steps : []).slice(0, 60).map((s) => str(s, 300));
  }
  if (m.role === 'file') {
    out.name = str(m.name, 260);
    out.path = str(m.path, 1000);
  }
  if (m.role !== 'agent' && m.role !== 'file' && !out.text) return null;
  return out;
}

function normalize(d) {
  const out = { v: 1, tasks: [], projects: [] };
  if (!d || typeof d !== 'object') return out;
  out.projects = (Array.isArray(d.projects) ? d.projects : [])
    .filter((p) => p && p.name)
    .slice(0, MAX_PROJECTS)
    .map((p) => ({ id: str(p.id, 20) || newId(), name: str(p.name, 40) }));
  const pids = new Set(out.projects.map((p) => p.id));
  out.tasks = (Array.isArray(d.tasks) ? d.tasks : [])
    .filter((t) => t && t.id)
    .slice(0, MAX_TASKS)
    .map((t) => ({
      id: str(t.id, 20),
      title: str(t.title, MAX_TITLE),
      project: pids.has(t.project) ? t.project : '',
      created: Number(t.created) || 0,
      updated: Number(t.updated) || 0,
      msgs: (Array.isArray(t.msgs) ? t.msgs : []).map(cleanMsg).filter(Boolean).slice(-MAX_MSGS),
    }));
  return out;
}

// 첫 질문으로 작업 이름을 짓는다
function titleFrom(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > 40 ? t.slice(0, 39) + '…' : t;
}

// 오늘·어제·지난 7일·지난 30일·이전으로 묶는 이름
function groupOf(ms, now) {
  const d0 = new Date(now);
  const start = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime();
  if (ms >= start) return '오늘';
  if (ms >= start - 86400000) return '어제';
  if (ms >= start - 7 * 86400000) return '지난 7일';
  if (ms >= start - 30 * 86400000) return '지난 30일';
  return '이전';
}

class TaskBook {
  constructor({ load, save, now = () => Date.now() }) {
    this._save = save;
    this.now = now;
    this.data = normalize(load ? load() : null);
  }

  _commit() {
    this.data = normalize(this.data);
    this._save(this.data);
  }

  _task(id) {
    const t = this.data.tasks.find((x) => x.id === String(id));
    if (!t) throw new Error('작업을 찾지 못했어요');
    return t;
  }

  // 목록(최근 것부터). 대화 내용은 빼고 머리만.
  list() {
    const now = this.now();
    const tasks = [...this.data.tasks]
      .sort((a, b) => b.updated - a.updated)
      .map((t) => ({ id: t.id, title: t.title || '새 작업', project: t.project, updated: t.updated, count: t.msgs.length, group: groupOf(t.updated, now) }));
    return { tasks, projects: this.data.projects.map((p) => ({ ...p, count: this.data.tasks.filter((t) => t.project === p.id).length })) };
  }

  get(id) {
    const t = this._task(id);
    return { id: t.id, title: t.title || '새 작업', project: t.project, created: t.created, updated: t.updated, msgs: t.msgs.map((m) => ({ ...m })) };
  }

  create({ project } = {}) {
    if (this.data.tasks.length >= MAX_TASKS) {
      // 가장 오래 손대지 않은 작업부터 비움
      this.data.tasks.sort((a, b) => b.updated - a.updated);
      this.data.tasks.length = MAX_TASKS - 1;
    }
    const t = { id: newId(), title: '', project: this.data.projects.some((p) => p.id === project) ? project : '', created: this.now(), updated: this.now(), msgs: [] };
    this.data.tasks.unshift(t);
    this._commit();
    return this.get(t.id);
  }

  append(id, msg) {
    const t = this._task(id);
    const m = cleanMsg({ ...msg, at: this.now() });
    if (!m) throw new Error('남길 내용이 없어요');
    t.msgs.push(m);
    if (t.msgs.length > MAX_MSGS) t.msgs = t.msgs.slice(-MAX_MSGS);
    if (!t.title && (m.role === 'user' || m.role === 'agent')) t.title = titleFrom(m.role === 'agent' ? m.goal : m.text);
    t.updated = this.now();
    this._commit();
    return { id: t.id, title: t.title, count: t.msgs.length };
  }

  rename(id, title) {
    const t = this._task(id);
    t.title = titleFrom(title) || t.title;
    this._commit();
  }

  remove(id) {
    this.data.tasks = this.data.tasks.filter((t) => t.id !== String(id));
    this._commit();
  }

  setProject(id, project) {
    const t = this._task(id);
    t.project = this.data.projects.some((p) => p.id === project) ? project : '';
    this._commit();
  }

  addProject(name) {
    const n = str(name, 40).trim();
    if (!n) throw new Error('프로젝트 이름을 적어 주세요');
    if (this.data.projects.length >= MAX_PROJECTS) throw new Error(`프로젝트는 ${MAX_PROJECTS}개까지 만들 수 있어요`);
    const p = { id: newId(), name: n };
    this.data.projects.push(p);
    this._commit();
    return p;
  }

  renameProject(id, name) {
    const p = this.data.projects.find((x) => x.id === String(id));
    if (!p) throw new Error('프로젝트를 찾지 못했어요');
    const n = str(name, 40).trim();
    if (n) p.name = n;
    this._commit();
  }

  // 프로젝트를 지워도 작업은 남는다(묶음만 풀림)
  removeProject(id) {
    this.data.projects = this.data.projects.filter((p) => p.id !== String(id));
    for (const t of this.data.tasks) if (t.project === String(id)) t.project = '';
    this._commit();
  }
}

module.exports = { TaskBook, normalize, titleFrom, groupOf };
