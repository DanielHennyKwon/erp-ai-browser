'use strict';
// 비밀번호 보관함 잠금 규칙. 시간을 바꿔 시험할 수 있게 now를 받는다.
//
// 0.6.3부터: 보관함은 ERP 로그인으로 사용자가 확인되면 열린다(VaultService.lockMode() === 'login').
// 사용자가 보관함 비밀번호를 정해 두면('pin') 이 규칙을 쓴다.
//  - 보기·고치기·지우기·가져오기·내보내기: 보관함 비밀번호를 넣은 뒤 5분(무언가 할 때마다 연장, 최대 1시간).
//  - 자동 채우기: 앱을 켠 뒤 한 번 넣으면 앱을 끄거나 ERP에서 로그아웃할 때까지.
//  - 5번 틀리면 1분, 그 뒤 틀릴 때마다 두 배로 기다린다.
// (phone·requirements는 0.5.0 휴대폰 인증 때 것으로, 지금 화면에서는 쓰지 않는다.)

const VIEW_TTL_MS = 5 * 60 * 1000;
const PIN_MAX_TRIES = 5;

class VaultLock {
  constructor({ now = Date.now, viewTtlMs = VIEW_TTL_MS } = {}) {
    this.now = now;
    this.viewTtlMs = viewTtlMs;
    this.reset();
  }

  reset() {
    this.phoneAt = 0;
    this.pcAt = 0;
    this.lastActivity = 0;
    this.fillGranted = false;
    this.pinFails = 0;
    this.pinLockedUntil = 0;
  }

  // 무엇이 필요한가. phoneProvider: 'test' | 'portone' | null(모름), hasPhone: ERP 계정에 휴대폰번호가 있는지
  requirements({ phoneProvider, hasPhone }) {
    const phone = !!hasPhone;
    const pc = !phone || phoneProvider !== 'portone';
    return { phone, pc, phoneIsTest: phone && phoneProvider !== 'portone' };
  }

  _fresh(at) {
    return at > 0 && this.now() - Math.max(at, this.lastActivity) < this.viewTtlMs && this.now() - at < 60 * 60 * 1000;
  }

  canView(cfg) {
    const need = this.requirements(cfg);
    return (!need.phone || this._fresh(this.phoneAt)) && (!need.pc || this._fresh(this.pcAt));
  }

  missing(cfg) {
    const need = this.requirements(cfg);
    return { phone: need.phone && !this._fresh(this.phoneAt), pc: need.pc && !this._fresh(this.pcAt), phoneIsTest: need.phoneIsTest };
  }

  touch() {
    this.lastActivity = this.now();
  }

  markPhone() {
    this.phoneAt = this.now();
    this.lastActivity = this.now();
    this.fillGranted = true;
  }

  markPc() {
    this.pcAt = this.now();
    this.lastActivity = this.now();
    this.fillGranted = true;
    this.pinFails = 0;
  }

  lockNow() {
    this.phoneAt = 0;
    this.pcAt = 0;
  }

  canFill() {
    return this.fillGranted;
  }

  // 보관함 비밀번호를 틀렸을 때: 5번 틀리면 1분, 그 뒤 틀릴 때마다 두 배로 기다리게 한다.
  pinFailed() {
    this.pinFails++;
    if (this.pinFails >= PIN_MAX_TRIES) {
      const waitMs = 60 * 1000 * 2 ** Math.min(6, this.pinFails - PIN_MAX_TRIES);
      this.pinLockedUntil = this.now() + waitMs;
    }
  }

  pinWaitSeconds() {
    return Math.max(0, Math.ceil((this.pinLockedUntil - this.now()) / 1000));
  }
}

module.exports = { VaultLock, VIEW_TTL_MS };
