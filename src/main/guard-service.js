'use strict';
// 로그인 상태 보호 실행부: 자리 비움 감지 → 화면 잠금·로그아웃, 잠금 풀기, 다시 로그인할 때 앞 사람 로그인 지우기.
// 정책 판단은 guard.js(순수 함수). 여기서는 Electron 쪽 일(탭 숨기기, 저장소 지우기, Windows Hello)을 deps로 받아 한다.

const fs = require('node:fs');
const path = require('node:path');
const G = require('./guard');

class GuardService {
  // deps: {
  //   file: guard.json 경로
  //   idleSeconds() → 키보드·마우스를 안 쓴 초
  //   currentRole() → 'owner'|'manager'|'staff'|'operator'|null (ERP 로그인 확인된 역할)
  //   currentUserId() → ERP 사용자 id | null (서버가 확인한 로그인)
  //   setLockMode(mode)  'none' | 'all'(모든 화면 숨김) | 'erp'(ERP 탭만 보임)
  //   clearErp() → Promise   ERP 로그인 지우기
  //   clearWeb() → Promise   일반 탭 닫고 일반 탭 로그인 지우기
  //   stopAgent()            맡기기 멈추기
  //   hello({mode,message}) → {status}   Windows Hello
  //   pinCheck(pin) → {ok, message}       보관함 비밀번호 확인(없으면 {ok:false, none:true})
  //   hasPin() → boolean
  //   emit(state)  셸로 상태
  //   toast(text)
  // }
  constructor(deps) {
    this.d = deps;
    this.settings = G.normalizeSettings(this._read());
    this.lockMode = 'none';
    this.reason = '';
    this.awayDone = false; // 이번 자리 비움에 이미 처리했는지(다시 입력이 있으면 풀림)
    this.lockedUser = null; // 잠글 때 로그인해 있던 사람(해시)
    this.helloAvail = null;
    this.timer = null;
  }

  _read() {
    try {
      return JSON.parse(fs.readFileSync(this.d.file, 'utf8'));
    } catch {
      return {};
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.d.file), { recursive: true });
      fs.writeFileSync(this.d.file, JSON.stringify(this.settings, null, 2));
    } catch {
      /* 저장 실패는 다음 실행 때 기본값 */
    }
  }

  get locked() {
    return this.lockMode !== 'none';
  }

  role() {
    return this.d.currentRole() || 'staff';
  }

  policy() {
    return G.policyFor(this.settings, this.role());
  }

  start(intervalMs = 15000) {
    this.timer = setInterval(() => this.tick(), intervalMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  state() {
    const role = this.d.currentRole();
    return {
      locked: this.locked,
      mode: this.lockMode,
      reason: this.reason,
      role,
      roleName: role ? G.ROLE_NAME[role] : '로그인 전(직원 기준)',
      canEdit: G.canEdit(role),
      summary: G.summary(this.policy()),
      unlock: this.policy().unlock,
      hasPin: !!this.d.hasPin(),
      helloAvail: this.helloAvail,
      startFresh: this.settings.startFresh,
    };
  }

  _emit() {
    this.d.emit(this.state());
  }

  // 설정 화면용
  view() {
    return { ...this.state(), options: G.describeOptions(), roles: this.settings.roles };
  }

  save(role, policy) {
    if (!G.canEdit(this.d.currentRole())) return { ok: false, message: '보호 설정은 대표·관리자·운영자로 ERP에 로그인했을 때만 바꿀 수 있어요.' };
    if (!G.ROLES.includes(role)) return { ok: false, message: '역할이 올바르지 않아요.' };
    this.settings.roles[role] = G.normalizePolicy(policy, role);
    this._save();
    this._emit();
    return { ok: true, message: `${G.ROLE_NAME[role]} 보호 설정을 저장했어요.`, policy: this.settings.roles[role] };
  }

  // 브라우저를 켤 때 앞 사람 ERP 로그인 지우기(0.6.4)
  setStartFresh(v) {
    if (!G.canEdit(this.d.currentRole())) return { ok: false, message: '이 설정은 대표·관리자·운영자로 ERP에 로그인했을 때만 바꿀 수 있어요.' };
    this.settings.startFresh = !!v;
    this._save();
    this._emit();
    return { ok: true, message: v ? '브라우저를 켤 때마다 ERP 로그인을 지워요. 켠 사람이 새로 로그인해요.' : '브라우저를 꺼도 ERP 로그인을 남겨 둬요.' };
  }

  reset(role) {
    return this.save(role, G.DEFAULTS[role]);
  }

  // 15초마다: 자리 비움 확인
  async tick() {
    const idle = Number(this.d.idleSeconds()) || 0;
    if (idle < 30) this.awayDone = false;
    if (this.awayDone) return;
    const act = G.decideAway(this.policy(), { trigger: 'idle', idleSec: idle, alreadyLocked: this.locked });
    if (act) {
      this.awayDone = true;
      await this.apply(act, `${this.policy().idleMinutes}분 동안 쓰지 않아서`);
    }
  }

  // Windows 잠금·절전
  async onSystemLock() {
    const act = G.decideAway(this.policy(), { trigger: 'system', alreadyLocked: this.locked });
    if (act) {
      this.awayDone = true;
      await this.apply(act, 'Windows가 잠기거나 절전에 들어가서');
    }
  }

  async apply(action, why) {
    if (action === 'lock') return this.lock(why);
    if (action === 'logout_erp') {
      this.d.stopAgent();
      await this.d.clearErp();
      this.d.toast(`${why} ERP 로그아웃했어요.`);
      return;
    }
    if (action === 'logout_all') {
      this.d.stopAgent();
      await this.d.clearErp();
      await this.d.clearWeb();
      this.d.toast(`${why} ERP와 일반 탭 로그인을 모두 지웠어요.`);
    }
  }

  lock(why = '직접 잠가서') {
    this.d.stopAgent();
    this.lockedUser = G.userKey(this.d.currentUserId());
    this.lockMode = 'all';
    this.reason = why;
    this.d.setLockMode('all');
    this._emit();
  }

  _unlock(note) {
    this.lockMode = 'none';
    this.reason = '';
    this.awayDone = false;
    this.d.setLockMode('none');
    this._emit();
    if (note) this.d.toast(note);
  }

  // 잠금 풀기. method: 'hello' | 'pin' | 'erp'
  async unlock(method, pin) {
    if (!this.locked) return { ok: true };
    if (this.lockMode === 'erp') return { ok: false, message: 'ERP에 다시 로그인하면 잠금이 풀려요.' };
    const pol = this.policy();
    if (method === 'erp' || pol.unlock === 'erp_relogin') return this.toErpRelogin();
    if (method === 'pin') {
      const r = this.d.pinCheck(String(pin || ''));
      if (r && r.ok) {
        this._unlock();
        return { ok: true };
      }
      return { ok: false, message: (r && r.message) || '보관함 비밀번호가 맞지 않아요.' };
    }
    // Windows Hello
    const r = await this.d.hello({ mode: 'verify', message: 'ERP AI Browser 잠금을 풀려면 본인 확인이 필요해요' });
    if (r.status === 'verified') {
      this.helloAvail = true;
      this._unlock();
      return { ok: true };
    }
    if (r.status === 'unavailable') {
      this.helloAvail = false;
      this._emit();
      return { ok: false, fallback: this.d.hasPin() ? 'pin' : 'erp', message: this.d.hasPin() ? 'Windows Hello를 쓸 수 없어요. 보관함 비밀번호로 열어 주세요.' : 'Windows Hello를 쓸 수 없어요. ERP에 다시 로그인해서 열어 주세요.' };
    }
    return { ok: false, message: r.status === 'canceled' ? '확인을 취소했어요.' : 'Windows 확인을 마치지 못했어요.' };
  }

  // ERP 로그인을 지우고 ERP 탭만 보이게 한다. 다시 로그인이 확인되면 onLogin에서 잠금을 푼다.
  async toErpRelogin() {
    this.lockMode = 'erp';
    this.reason = 'ERP에 다시 로그인하면 잠금이 풀려요';
    this.d.setLockMode('erp');
    await this.d.clearErp();
    this._emit();
    return { ok: true, mode: 'erp' };
  }

  // ERP 로그인이 서버에서 확인될 때마다(main의 ErpWatcher onChange)
  async onLogin(userId) {
    const key = G.userKey(userId);
    if (!key) return;
    const before = this.lockMode === 'erp' ? this.lockedUser || this.settings.lastUser : this.settings.lastUser;
    const decision = G.decideRelogin(this.policy(), before, key);
    if (decision === 'clear') {
      await this.d.clearWeb();
      this.d.toast('다른 사람이 ERP에 로그인해서 앞 사람의 일반 탭 로그인을 지우고 일반 탭을 닫았어요.');
    }
    if (this.settings.lastUser !== key) {
      this.settings.lastUser = key;
      this._save();
    }
    if (this.lockMode === 'erp') this._unlock('ERP에 다시 로그인해서 잠금을 풀었어요.');
    else this._emit();
  }
}

module.exports = { GuardService };
