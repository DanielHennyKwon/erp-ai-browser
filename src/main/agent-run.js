'use strict';
// 맡기기 한 건을 처음부터 끝까지 돌린다. 탭 읽기 → AI에게 다음 단계 묻기 → (필요하면) 사용자 허락 → 실행 → 반복.
// Electron 객체는 deps로 받아서, 시험에서는 가짜 탭으로 돌릴 수 있다.

const A = require('./agent');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class AgentRun {
  // deps: {
  //   getTab(id) → {id, kind, wc} | null      // wc: executeJavaScript, getURL, isLoading, once/removeListener, loadURL, navigationHistory
  //   openWebTab(url) → {id, kind, wc}         // 새 일반 탭(에이전트가 ERP 탭에서 바깥 주소로 갈 때)
  //   erpTab() → {id, kind, wc} | null
  //   isErpAppUrl(url), isErpUrl(url)
  //   ask({question, page, tabKind}) → {ok, answer, message}
  //   emit(state)                              // 셸로 진행 상황
  //   textRoot(kind)                           // 화면 글을 읽을 영역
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
  }

  state() {
    return {
      goal: this.goal,
      tabId: this.tabId,
      status: this.status,
      result: this.result,
      autoSafe: this.autoSafe,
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

  _wait(kind) {
    return new Promise((resolve) => {
      this.pending = { resolve, kind };
    });
  }

  async _js(tab, code) {
    return tab.wc.executeJavaScript(code, true);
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
        const tab = this.d.getTab(this.tabId);
        if (!tab) throw new Error('작업하던 탭이 닫혔어요');
        await this._overlay(true);

        const step = this._step({ status: 'thinking', label: '화면 읽는 중' });
        let snap;
        try {
          snap = await this._js(tab, A.snapshotScript(this.d.textRoot(tab.kind)));
        } catch (err) {
          throw new Error(`탭을 읽지 못했어요: ${err.message || err}`);
        }
        const page = { url: snap.url, title: snap.title, text: A.snapshotToText(snap) };
        step.label = 'AI가 다음 단계를 고르는 중';
        this._emit();

        let parsed = null;
        for (let tries = 0; tries < 2 && !parsed; tries++) {
          const question = A.buildQuestion({ goal: this.goal, history: this.history, tabKind: tab.kind, stepNo: n, note: tries ? '지난 답의 형식이 틀렸어요. JSON 블록 하나만 답하세요.' : this.note });
          const res = await this.d.ask({ question, page, tabKind: tab.kind });
          if (this.stopped) break;
          if (!res || !res.ok) throw new Error((res && res.message) || 'AI가 답하지 못했어요');
          const p = A.parseReply(res.answer);
          if (!p.error) parsed = p;
          else if (tries === 1) throw new Error(p.error);
        }
        if (this.stopped || !parsed) break;
        this.note = '';

        const { action } = parsed;
        let el = null;
        if (action.id) {
          try {
            el = await this._js(tab, A.inspectScript(action.id));
          } catch {
            el = null;
          }
        }
        // ERP 탭에서 바깥 주소로 이동하려면 새 일반 탭에서 한다.
        let risk = A.classify(action, el, tab.kind);
        if (action.type === 'navigate' && tab.kind === 'erp' && !this.d.isErpUrl(action.url)) risk = 'safe';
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
          step.status = 'blocked';
          step.error = '비밀번호·카드번호 같은 칸은 AI가 입력하지 않아요. 직접 입력해 주세요.';
          this.history.push(`${step.action} → 막힘(비밀 칸). 사용자가 직접 입력해야 함`);
          this.status = 'asking';
          step.question = '이 칸은 직접 입력하신 뒤 [계속]을 눌러 주세요.';
          this._emit();
          const r = await this._wait('answer');
          if (r.decision === 'stop' || this.stopped) break;
          this.status = 'running';
          this.history.push(`사용자가 직접 입력함${r.text ? `: ${r.text}` : ''}`);
          this._emit();
          continue;
        }

        if (A.needsApproval(risk, action, this.autoSafe)) {
          if (action.id) {
            try {
              await this._js(tab, A.highlightScript(action.id, risk === 'risky' ? '확인 필요: 되돌리기 어려울 수 있어요' : 'AI가 누르려는 곳', risk === 'risky'));
            } catch {
              /* 표시 실패는 무시 */
            }
          }
          step.status = 'waiting';
          this.status = 'waiting';
          this._emit();
          const r = await this._wait('approve');
          try {
            await this._js(tab, A.CLEAR_HIGHLIGHT);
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
            this.history.push(`${step.action} → 사용자가 건너뜀` + (r.text ? ` (메모: ${r.text})` : ''));
            if (r.text) this.note = r.text;
            this._emit();
            continue;
          }
        }

        step.status = 'running';
        this._emit();
        const out = await this._execute(tab, action);
        if (this.stopped) break;
        if (out.ok) {
          step.status = 'ok';
          this.history.push(`${step.action} → 됨`);
        } else {
          step.status = 'failed';
          step.error = out.error;
          this.history.push(`${step.action} → 실패: ${out.error}`);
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
      if (action.type === 'back') {
        if (!tab.wc.navigationHistory.canGoBack()) return { ok: false, error: '뒤로 갈 페이지가 없어요' };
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
          if (!erp) return { ok: false, error: 'ERP 탭이 없어요' };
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
      const res = await this._js(tab, A.actScript(action));
      if (!res || !res.ok) return { ok: false, error: (res && res.error) || '실행하지 못했어요' };
      await this._settle(tab);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  }
}

module.exports = { AgentRun };
