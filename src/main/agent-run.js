'use strict';
// 맡기기 한 건을 처음부터 끝까지 돌린다. 탭 읽기 → AI에게 다음 단계 묻기 → (필요하면) 사용자 허락 → 실행 → 반복.
// Electron 객체는 deps로 받아서, 시험에서는 가짜 탭으로 돌릴 수 있다.

const A = require('./agent');
const T = require('./agent-tools');
const TG = require('./tax-guide');
const { maskRrn } = require('./erp-guide');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const urlOf = (tab) => {
  try {
    return tab && tab.wc && typeof tab.wc.getURL === 'function' ? tab.wc.getURL() : '';
  } catch {
    return '';
  }
};

class AgentRun {
  // deps: {
  //   getTab(id) → {id, kind, wc} | null      // wc: executeJavaScript, getURL, isLoading, once/removeListener, loadURL, navigationHistory
  //   openWebTab(url) → {id, kind, wc}         // 새 일반 탭(에이전트가 ERP 탭에서 바깥 주소로 갈 때)
  //   erpTab() → {id, kind, wc} | null
  //   isErpAppUrl(url), isErpUrl(url)
  //   ask({question, page, tabKind}) → {ok, answer, message}
  //   emit(state)                              // 셸로 진행 상황
  //   textRoot(kind)                           // 화면 글을 읽을 영역
  //   maxTabId() → 지금까지 만든 탭 번호 중 가장 큰 것(선택)
  //   readTool(action, tab) → {ok, text} | agent-tools의 fail 결과   // 읽기만 하는 브라우저 도구(선택)
  //   openedBy(tabId, sinceId) → 그 탭이 새 창으로 연 탭 {id, kind, wc} | null (선택)
  // }
  constructor(deps, { goal, tabId, autoSafe }) {
    this.d = deps;
    this.goal = String(goal || '').trim().slice(0, 1200);
    this.tabId = tabId;
    this.autoSafe = !!autoSafe;
    this.steps = [];
    this.history = [];
    this.status = 'running'; // running | waiting | asking | done | stopped | failed
    this.result = '';
    this.pending = null; // {resolve, kind:'approve'|'answer'}
    this.note = '';
    this.stopped = false;
    this.toolResults = []; // 읽기 도구 결과(최근 2개). 다음 질문의 <페이지> 끝에 자료로 붙인다
    this.lastRisky = ''; // 마지막으로 실행한 되돌리기 어려운 동작(같은 것을 또 고르면 알려 줌)
    this.prevRisky = false; // 바로 앞 단계가 되돌리기 어려운 동작이었는지(확인 창 '확인' 단추가 이어받음)
    this.runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6); // 작업 화면에서 같은 실행을 한 번만 기록하려고(0.9.0)
    this.taxGuide = TG.match(this.goal); // 목표에서 찾은 세목(홈택스·위택스 안내용)
    this.undos = []; // 되돌리기 기록(최근 A.UNDO_MAX개). 되돌리기 어려운 단계는 넣지 않는다
    this.undoQueue = 0; // 실행 중에 누른 되돌리기(지금 단계가 끝나면 처리)
  }

  state() {
    return {
      runId: this.runId,
      goal: this.goal,
      tabId: this.tabId,
      status: this.status,
      result: this.result,
      autoSafe: this.autoSafe,
      undo: this.undos.map((u) => ({ no: u.no, label: u.label })),
      undoMax: A.UNDO_MAX,
      steps: this.steps.map((s) => ({ ...s })),
    };
  }

  _emit() {
    this.d.emit(this.state());
  }

  _step(fields) {
    const s = { no: this.steps.length + 1, status: 'thinking', label: '', thought: '', risk: 'safe', error: '', ...fields };
    this.steps.push(s);
    this._emit();
    return s;
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      p.resolve({ decision: 'stop' });
    }
  }

  // 사용자 결정: 'run' | 'skip' | 'stop', 또는 질문에 대한 답 글
  decide(decision, text) {
    if (!this.pending) return false;
    const p = this.pending;
    this.pending = null;
    p.resolve({ decision, text: String(text || '').slice(0, 1000) });
    return true;
  }

  setAutoSafe(v) {
    this.autoSafe = !!v;
    this._emit();
  }

  // ---------- 되돌리기 ----------
  // 사용자가 [되돌리기]를 누름. 진행 중이면 지금 단계가 끝난 뒤 처리한다.
  async undo() {
    if (!this.undos.length) return { ok: false, message: '되돌릴 단계가 없어요' };
    if (this.status === 'running' && !this.stopped) {
      this.undoQueue = Math.min(this.undos.length, this.undoQueue + 1);
      return { ok: true, queued: true, message: '지금 단계가 끝나면 되돌릴게요' };
    }
    return this._undoOne();
  }

  async _undoOne() {
    const u = this.undos.pop();
    if (!u) return { ok: false, message: '되돌릴 단계가 없어요' };
    const tab = this.d.getTab(u.tabId);
    const step = this.steps[u.no - 1];
    let res = { ok: false, error: '작업하던 탭이 닫혀서 되돌리지 못했어요' };
    try {
      if (tab && (u.kind === 'value' || u.kind === 'check')) {
        const main = tab.wc.mainFrame;
        const frame = u.frameUrl && main && main.framesInSubtree ? main.framesInSubtree.find((f) => f.url === u.frameUrl && !f.detached) : null;
        const code = A.restoreScript({ ...u.info, kind: u.kind });
        res = (await (frame ? frame.executeJavaScript(code, true) : this._js(tab, code))) || { ok: false, error: '되돌리지 못했어요' };
      } else if (tab && u.kind === 'nav') {
        if (urlOf(tab) !== u.url) {
          const h = tab.wc.navigationHistory;
          if (h && h.canGoBack && h.canGoBack() && typeof h.getEntryAtIndex === 'function' && h.getActiveIndex() > 0 && (h.getEntryAtIndex(h.getActiveIndex() - 1) || {}).url === u.url) h.goBack();
          else tab.wc.loadURL(u.url).catch(() => {});
          await this._settle(tab);
        }
        res = { ok: true };
      }
    } catch (err) {
      res = { ok: false, error: String(err.message || err) };
    }
    if (step) {
      step.undone = !!res.ok;
      if (!res.ok) step.error = `되돌리기 실패: ${res.error}`;
    }
    if (res.ok) {
      this.history.push(`사용자가 되돌림: ${u.label} (이 단계는 다시 하지 마세요)`);
      this.note = `사용자가 "${u.label}" 단계를 되돌렸어요. 같은 단계를 다시 하지 말고 다른 방법을 찾거나 사용자에게 물어보세요.`;
      if (tab) this.tabId = u.tabId;
    }
    this._emit();
    return res.ok ? { ok: true, message: `되돌렸어요: ${u.label}` } : { ok: false, message: res.error };
  }

  // 실행 전에 되돌릴 정보를 적어 둔다.
  async _undoBefore(tab, action, el) {
    const kind = A.undoKind(action, el);
    if (!kind) return null;
    const rec = { kind, tabId: tab.id, url: urlOf(tab) };
    if (kind === 'nav' && !rec.url) return null;
    if (kind === 'value' || kind === 'check') {
      try {
        rec.info = await this._jsAt(tab, action.id, A.undoInfoScript(action.id));
      } catch {
        rec.info = null;
      }
      if (!rec.info || rec.info.secret) return null;
      const hit = (this.frames || []).find((r) => action.id >= r.from && action.id <= r.to);
      rec.frameUrl = hit && hit.frame && hit.frame !== tab.wc.mainFrame ? hit.frame.url : '';
    }
    return rec;
  }

  // 실행이 끝난 뒤 되돌리기 기록에 넣는다. 주소가 그대로인 화면 안 누르기는 되돌릴 것이 없어 넣지 않는다.
  _undoAfter(rec, step, tabAfter) {
    if (!rec) return;
    if (rec.kind === 'nav') {
      const now = urlOf(tabAfter && tabAfter.id === rec.tabId ? tabAfter : this.d.getTab(rec.tabId));
      if (!now || now === rec.url) return;
    }
    this.undos.push({ ...rec, no: step.no, label: step.action || step.label });
    while (this.undos.length > A.UNDO_MAX) this.undos.shift();
    step.undoable = true;
  }

  _wait(kind) {
    return new Promise((resolve) => {
      this.pending = { resolve, kind };
    });
  }

  async _js(tab, code) {
    return tab.wc.executeJavaScript(code, true);
  }

  // 탭과 그 안의 프레임(iframe)을 모두 읽는다. 번호는 프레임을 이어서 매기고, 어느 번호가 어느 프레임인지 기억한다.
  async _snapshot(tab) {
    const main = tab.wc.mainFrame;
    this.frames = [];
    if (!main || !main.framesInSubtree) {
      const one = await this._js(tab, A.snapshotScript(this.d.textRoot(tab.kind)));
      return one;
    }
    const list = [main, ...main.framesInSubtree.filter((f) => f !== main)].slice(0, 12);
    const parts = [];
    let next = 0;
    for (const f of list) {
      const room = A.MAX_ELEMENTS_TOTAL - next;
      if (room <= 0) break;
      try {
        if (f !== main && (!f.url || f.url === 'about:blank')) continue;
        const part = await f.executeJavaScript(A.snapshotScript(f === main ? this.d.textRoot(tab.kind) : '', next, Math.min(room, A.MAX_ELEMENTS), f === main ? '' : 'frame'), true);
        if (!part) continue;
        this.frames.push({ frame: f, from: next + 1, to: part.last });
        next = part.last;
        parts.push(part);
      } catch {
        /* 읽을 수 없는 프레임은 건너뛴다 */
      }
    }
    if (!parts.length) throw new Error('읽을 수 있는 화면이 없어요');
    return A.mergeSnapshots(parts);
  }

  // 번호가 속한 프레임에서 스크립트를 돌린다.
  async _jsAt(tab, id, code) {
    const hit = (this.frames || []).find((r) => id >= r.from && id <= r.to);
    if (hit && hit.frame && !hit.frame.detached) return hit.frame.executeJavaScript(code, true);
    return this._js(tab, code);
  }

  async _settle(tab) {
    // 클릭 뒤 페이지가 바뀌면 다 뜰 때까지(최대 10초), 아니면 잠깐 쉰다.
    await sleep(500);
    const until = Date.now() + 10000;
    while (tab.wc.isLoading && tab.wc.isLoading() && Date.now() < until) {
      if (this.stopped) return;
      await sleep(250);
    }
    await sleep(400);
  }

  async _overlay(on) {
    const tab = this.d.getTab(this.tabId);
    if (!tab) return;
    try {
      await this._js(tab, A.overlayScript(on));
    } catch {
      /* 페이지가 막 바뀌는 중이면 무시 */
    }
  }

  async run() {
    this._emit();
    try {
      for (let n = 1; n <= A.MAX_STEPS; n++) {
        if (this.stopped) break;
        while (this.undoQueue > 0 && this.undos.length) {
          this.undoQueue--;
          await this._undoOne();
        }
        this.undoQueue = 0;
        const tab = this.d.getTab(this.tabId);
        if (!tab) throw new Error('작업하던 탭이 닫혔어요');
        await this._overlay(true);

        const step = this._step({ status: 'thinking', label: '화면 읽는 중' });
        let snap;
        try {
          snap = await this._snapshot(tab);
        } catch (err) {
          throw new Error(`탭을 읽지 못했어요: ${err.message || err}`);
        }
        const page = { url: snap.url, title: snap.title, text: maskRrn(A.snapshotToText(snap, this.toolResults.length ? 20000 : undefined) + this.toolResults.map((r) => `\n\n[브라우저 도구 결과: ${r.name}]\n${r.text}`).join('')) };
        const site = TG.taxSiteOf(snap.url);
        const closed = A.isClosedScreen(snap.text);
        const guide = site ? TG.compact(this.taxGuide || TG.match(snap.title), 900) : '';
        step.label = 'AI가 다음 단계를 고르는 중';
        this._emit();

        let parsed = null;
        let retry = null; // 지난 답을 실행하지 않은 까닭(무엇이 틀렸고 어떻게 고치는지 AI에게 알려 한 번 다시 묻는다)
        for (let tries = 0; tries < 2 && !parsed; tries++) {
          const question = A.buildQuestion({ goal: this.goal, history: this.history, tabKind: tab.kind, stepNo: n, note: this.note, retry, site, guide, closed });
          const res = await this.d.ask({ question, page, tabKind: tab.kind });
          if (this.stopped) break;
          if (!res || !res.ok) throw new Error((res && res.message) || 'AI가 답하지 못했어요');
          const p = A.parseReply(res.answer);
          if (p.action) parsed = p;
          else if (tries === 1) throw new Error(p.message);
          else retry = p;
        }
        if (this.stopped || !parsed) break;
        this.note = '';

        const { action } = parsed;
        let el = null;
        if (action.id) {
          try {
            el = await this._jsAt(tab, action.id, A.inspectScript(action.id));
          } catch {
            el = null;
          }
        }
        // ERP 탭에서 바깥 주소로 이동하려면 새 일반 탭에서 한다.
        const judged = A.assess(action, el, tab.kind, { site, closed, prevRisky: this.prevRisky });
        let risk = judged.risk;
        if (action.type === 'navigate' && tab.kind === 'erp' && !this.d.isErpUrl(action.url)) risk = 'safe';
        const riskKey = risk === 'risky' ? JSON.stringify([snap.url, A.describe(action, el)]) : '';
        step.note = riskKey && riskKey === this.lastRisky ? 'repeat' : judged.note;
        step.warn = A.NOTE_TEXT[step.note] || '';
        step.thought = parsed.thought;
        step.label = parsed.label || A.describe(action, el);
        step.action = A.describe(action, el);
        step.type = action.type;
        step.risk = risk;

        if (action.type === 'done') {
          step.status = 'done';
          this.result = action.answer || '끝냈어요.';
          this.status = 'done';
          this._emit();
          break;
        }

        if (action.type === 'ask') {
          step.status = 'asking';
          step.question = action.question;
          this.status = 'asking';
          this._emit();
          const r = await this._wait('answer');
          if (r.decision === 'stop' || this.stopped) break;
          step.status = 'ok';
          step.reply = r.text;
          this.status = 'running';
          this.history.push(`사용자에게 물음: ${action.question} → 답: ${r.text}`);
          this.note = r.text;
          this._emit();
          continue;
        }

        if (risk === 'blocked') {
          const tax = judged.note === 'tax';
          step.status = 'blocked';
          step.error = A.NOTE_TEXT[judged.note] || A.NOTE_TEXT.secret;
          this.prevRisky = false;
          this.history.push(tax ? `${step.action} → 막힘(제출·납부·서명·로그인은 사용자 몫). 사용자가 직접 해야 함` : `${step.action} → 막힘(비밀 칸). 사용자가 직접 입력해야 함`);
          this.status = 'asking';
          step.question = tax ? '이 단계(제출·납부·전자서명·인증서 로그인·동의)는 화면에서 직접 해 주세요. 하셨거나 건너뛰려면 메모를 적고 [계속]을 누르세요.' : '이 칸은 직접 입력하신 뒤 [계속]을 눌러 주세요.';
          this._emit();
          const r = await this._wait('answer');
          if (r.decision === 'stop' || this.stopped) break;
          this.status = 'running';
          this.history.push(`사용자가 직접 입력함${r.text ? `: ${r.text}` : ''}`);
          this._emit();
          continue;
        }

        const ask = A.needsApproval(risk, action, this.autoSafe, el);
        if (!ask && this.autoSafe && !['scroll', 'wait'].includes(action.type)) step.auto = true;
        if (ask) {
          if (action.id) {
            try {
              await this._jsAt(tab, action.id, A.highlightScript(action.id, risk === 'risky' ? '확인 필요: 되돌리기 어려울 수 있어요' : 'AI가 누르려는 곳', risk === 'risky'));
            } catch {
              /* 표시 실패는 무시 */
            }
          }
          step.status = 'waiting';
          this.status = 'waiting';
          this._emit();
          const r = await this._wait('approve');
          try {
            await this._jsAt(tab, action.id, A.CLEAR_HIGHLIGHT);
          } catch {
            /* 무시 */
          }
          if (r.decision === 'stop' || this.stopped) {
            step.status = 'skipped';
            break;
          }
          this.status = 'running';
          if (r.decision === 'skip') {
            step.status = 'skipped';
            this.prevRisky = false;
            this.history.push(`${step.action} → 사용자가 건너뜀` + (r.text ? ` (메모: ${r.text})` : ''));
            if (r.text) this.note = r.text;
            this._emit();
            continue;
          }
        }

        step.status = 'running';
        this._emit();
        const since = this.d.maxTabId ? this.d.maxTabId() : 0;
        const undoRec = risk === 'risky' ? null : await this._undoBefore(tab, action, el);
        const out = await this._execute(tab, action);
        if (this.stopped) break;
        // 화면 넘기기·기다리기는 확인 창을 닫지 않으므로 앞 단계의 위험을 그대로 이어 간다.
        if (!['scroll', 'wait'].includes(action.type) && !T.isRead(action.type)) this.prevRisky = out.ok && risk === 'risky';
        if (out.ok && riskKey) this.lastRisky = riskKey;
        if (out.ok) {
          step.status = 'ok';
          this.history.push(`${step.action} → 됨${T.isRead(action.type) ? "(결과는 <페이지> 끝의 '브라우저 도구 결과')" : ''}`);
          this._undoAfter(undoRec, step, this.d.getTab(this.tabId));
          // 누른 뒤 새 창(새 탭)이 열렸으면 그 탭으로 따라간다(세무 프로그램의 '새창으로 열기' 메뉴 등).
          const opened = this.d.openedBy && ['click', 'enter', 'type'].includes(action.type) ? this.d.openedBy(tab.id, since) : null;
          if (opened && opened.id !== this.tabId) {
            await this._overlay(false);
            this.tabId = opened.id;
            await this._settle(opened);
            this.history.push('새 탭이 열려 그 탭에서 이어서 함');
            step.label += ' → 새 탭으로 따라감';
          }
        } else {
          step.status = 'failed';
          step.error = out.message;
          step.code = out.code;
          this.history.push(`${step.action} → 실패 ${maskRrn(T.toAiLine(out))}`);
        }
        this._emit();
        if (n === A.MAX_STEPS) {
          this.status = 'done';
          this.result = `${A.MAX_STEPS}단계까지 했어요. 더 하려면 남은 일을 적어 다시 맡겨 주세요.`;
        }
      }
      if (this.stopped && this.status !== 'done') {
        this.status = 'stopped';
        this.result = this.result || '멈췄어요.';
      }
    } catch (err) {
      this.status = 'failed';
      this.result = err.message || String(err);
    } finally {
      this.pending = null;
      await this._overlay(false);
      this._emit();
    }
    return this.state();
  }

  async _execute(tab, action) {
    try {
      if (action.type === 'wait') {
        await sleep(1500);
        return { ok: true };
      }
      if (T.isRead(action.type)) {
        const r = this.d.readTool ? await this.d.readTool(action, tab) : T.fail('tool_off');
        if (!r.ok) return r;
        this.toolResults = [...this.toolResults, { name: A.describe(action), text: r.text }].slice(-2);
        return { ok: true };
      }
      if (action.type === 'back') {
        if (!tab.wc.navigationHistory.canGoBack()) return T.fail('no_history');
        tab.wc.navigationHistory.goBack();
        await this._settle(tab);
        return { ok: true };
      }
      if (action.type === 'navigate') {
        const url = action.url;
        if (tab.kind === 'erp' && !this.d.isErpUrl(url)) {
          const t = this.d.openWebTab(url);
          this.tabId = t.id;
          await this._settle(t);
          return { ok: true };
        }
        if (tab.kind === 'web' && this.d.isErpAppUrl(url)) {
          const erp = this.d.erpTab();
          if (!erp) return T.fail('no_erp_tab');
          await this._overlay(false);
          this.tabId = erp.id;
          erp.wc.loadURL(url).catch(() => {});
          await this._settle(erp);
          return { ok: true };
        }
        tab.wc.loadURL(url).catch(() => {});
        await this._settle(tab);
        return { ok: true };
      }
      const res = await this._jsAt(tab, action.id, A.actScript(action));
      if (!res || !res.ok) return T.fail(res && res.code, res && res.detail);
      await this._settle(tab);
      return { ok: true };
    } catch (err) {
      return T.fail('failed', err.message || err);
    }
  }
}

module.exports = { AgentRun };
