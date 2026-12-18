'use strict';
// ERP 로그인 상태 읽기: ERP 탭의 저장소에서 로그인 토큰과 고른 회사를 읽고,
// 그 토큰으로 ERP 데이터베이스(Supabase)에 "내 이름·내 회사"만 물어 상단에 띄운다.
//
// ERP(smb-tax-erp) 확인 결과 (index.html, 2026-12-12 main 기준):
//  - 로그인: 아이디+비밀번호. 내부적으로 "아이디@id.smb-tax-erp.vercel.app" 이메일로 Supabase signInWithPassword.
//  - 세션: localStorage 'smb-tax-erp-auth' (Supabase 기본 이름 sb-*-auth-token이 아님).
//  - 고른 회사: localStorage 'smbtax-curbiz' (회사 id). 없으면 대표 회사(is_primary), 그다음 첫 회사.
//  - 운영자: profiles.is_operator = true. 회사 하나에 묶이지 않음.
// 토큰은 메모리에서만 쓰고 파일에 남기지 않는다. 비밀번호는 다루지 않는다.

// 2.0: 연결마다 로그인 저장 이름을 바꿀 수 있다(기본값은 smb-tax-erp와 같은 이름). configure()로 정한다.
const DEFAULT_SESSION_KEYS = ['smb-tax-erp-auth'];
let SESSION_KEYS = DEFAULT_SESSION_KEYS.slice();
function configure({ sessionKeys } = {}) {
  const keys = Array.isArray(sessionKeys) ? sessionKeys.filter((k) => /^[A-Za-z0-9_.-]{1,80}$/.test(String(k))) : [];
  SESSION_KEYS = keys.length ? keys : DEFAULT_SESSION_KEYS.slice();
  return SESSION_KEYS.slice();
}
const COMPANY_KEY = 'smbtax-curbiz';
const FUND = require('./fund'); // 투자·운용 업종 묶음(2026-12-18 초안): ERP 메뉴에 있는지와 ERP가 정한 업종만 읽는다
const FY_SELECT_ID = 'fySel'; // ERP 화면의 회계연도 고르기
const ACTIVE = '이용중';

// ERP 탭 안에서 실행할 읽기 스크립트. 세션 JSON에서 필요한 값만 꺼낸다.
function readScript() {
  return `(() => {
    const keys = ${JSON.stringify(SESSION_KEYS)};
    let raw = null;
    for (const k of keys) { raw = localStorage.getItem(k); if (raw) break; }
    if (!raw) {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (/^sb-.+-auth-token$/.test(k)) { raw = localStorage.getItem(k); break; }
      }
    }
    let company = null;
    try { company = localStorage.getItem(${JSON.stringify(COMPANY_KEY)}); } catch (e) {}
    // 화면에 회계연도 고르기(fySel)가 있으면 고른 연도·기수를 읽는다(예: "2026년 · 제28기").
    let fy = null;
    try { const f = document.getElementById(${JSON.stringify(FY_SELECT_ID)}); if (f && f.selectedOptions && f.selectedOptions[0]) fy = String(f.selectedOptions[0].text || '').replace(/\s+/g, ' ').trim().slice(0, 40) || null; } catch (e) {}
    if (!raw) return { loggedIn: false, company, fy };
    let fund = null;
    try { fund = ${FUND.READ_PART}; } catch (e) {}
    try {
      const v = JSON.parse(raw);
      const s = v && (v.access_token ? v : v.currentSession);
      if (!s || !s.access_token) return { loggedIn: false, company };
      return { loggedIn: true, accessToken: s.access_token, expiresAt: s.expires_at || null, userId: s.user && s.user.id || null, company, fy, fund };
    } catch (e) { return { loggedIn: false, company, fy }; }
  })()`;
}

async function readErpSession(erpWebContents) {
  if (!erpWebContents || erpWebContents.isDestroyed()) return null;
  try {
    return await erpWebContents.executeJavaScript(readScript(), true);
  } catch {
    return null; // 페이지가 아직 안 떴거나 ERP 주소가 아님
  }
}

// 토큰의 사용자 id(sub). 세션 JSON에 user가 없을 때만 쓴다. 서명 확인은 서버가 한다.
function jwtSub(token) {
  try {
    const part = String(token).split('.')[1];
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return JSON.parse(json).sub || null;
  } catch {
    return null;
  }
}

// ERP와 같은 규칙으로 지금 회사를 고른다.
function pickCompany(companies, savedId) {
  const active = companies.filter((c) => c.status === ACTIVE);
  return (
    active.find((c) => c.id === savedId) ||
    active.find((c) => c.is_primary !== false) ||
    active[0] ||
    companies.find((c) => c.is_primary !== false) ||
    companies[0] ||
    null
  );
}

// 사용자 토큰으로 ERP 데이터베이스에 내 이름과 회사 목록을 묻는다(행 단위 보안이 걸려 있어 내 것만 보인다).
async function fetchIdentity(config, session, fetchImpl = fetch) {
  const base = String(config.erpSupabaseUrl || '').replace(/\/+$/, '');
  const key = config.erpPublishableKey || config.aiApiKeyHeader || '';
  if (!base || !key) return { ok: false, reason: 'not_configured' };
  const uid = session.userId || jwtSub(session.accessToken);
  const headers = { apikey: key, Authorization: `Bearer ${session.accessToken}`, Accept: 'application/json' };
  const get = async (path) => {
    const res = await fetchImpl(`${base}/rest/v1/${path}`, { headers });
    if (res.status === 401) throw Object.assign(new Error('expired'), { code: 401 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  try {
    const [profiles, companies] = await Promise.all([
      uid ? get(`profiles?select=name,is_operator&id=eq.${encodeURIComponent(uid)}`) : Promise.resolve([]),
      get('companies?select=id,name,is_primary,status&order=created_at.asc'),
    ]);
    const prof = profiles[0] || {};
    if (prof.is_operator) {
      return { ok: true, userName: prof.name || '운영자', operator: true, role: 'operator', company: null };
    }
    const co = pickCompany(companies || [], session.company);
    // 고른 회사에서의 역할(owner 대표 · manager 관리자 · staff 직원). 못 읽으면 null(보호 설정은 직원 기준으로).
    let role = null;
    if (co && uid) {
      try {
        const mem = await get(`memberships?select=role,company_id&user_id=eq.${encodeURIComponent(uid)}`);
        const m = (mem || []).find((x) => x.company_id === co.id);
        role = m && ['owner', 'manager', 'staff'].includes(m.role) ? m.role : null;
      } catch {
        role = null;
      }
    }
    return {
      ok: true,
      userName: prof.name || '',
      operator: false,
      role,
      company: co ? { id: co.id, name: co.name, active: co.status === ACTIVE } : null,
      companyCount: (companies || []).length,
    };
  } catch (err) {
    return { ok: false, reason: err.code === 401 ? 'expired' : 'network', message: String(err.message || err) };
  }
}

// 상단 표시용 문구. 셸에는 이 문구와 상태만 보낸다(토큰은 보내지 않는다).
function describe(session, identity) {
  if (!session) return { state: 'unknown', label: '' };
  if (!session.loggedIn) return { state: 'out', label: 'ERP 로그인 전' };
  if (!identity) return { state: 'checking', label: '확인 중…' };
  if (!identity.ok) {
    if (identity.reason === 'expired') return { state: 'expired', label: 'ERP 다시 로그인 필요' };
    if (identity.reason === 'not_configured') return { state: 'in', label: 'ERP 로그인됨' };
    return { state: 'in', label: 'ERP 로그인됨 (회사 확인 실패)' };
  }
  if (identity.operator) return { state: 'in', label: `운영자 · ${identity.userName}` };
  if (!identity.company) return { state: 'in', label: '연결된 회사 없음' };
  const name = identity.company.name + (identity.company.active ? '' : ' (승인 대기)') + (session.fy ? ` · ${session.fy}` : '');
  return { state: 'in', label: identity.userName ? `${name} · ${identity.userName}` : name };
}

// ERP 탭을 지켜보다가 로그인·로그아웃·회사 바꾸기가 일어나면 알려 준다.
class ErpWatcher {
  constructor({ config, getErpWebContents, onChange, intervalMs = 15000, fetchImpl }) {
    this.config = config;
    this.getErpWebContents = getErpWebContents;
    this.onChange = onChange;
    this.intervalMs = intervalMs;
    this.fetchImpl = fetchImpl || fetch;
    this.session = null;
    this.identity = null;
    this.sig = null;
    this.timer = null;
    this.running = false;
  }

  start() {
    this.timer = setInterval(() => this.check(), this.intervalMs);
    this.check();
  }

  stop() {
    clearInterval(this.timer);
  }

  // 서버가 확인해 준 로그인일 때만 사용자 id (보관함을 고를 때 씀)
  confirmedUserId() {
    if (!this.session || !this.session.loggedIn || !this.identity || !this.identity.ok) return null;
    return this.session.userId || jwtSub(this.session.accessToken);
  }

  // 지금 고른 회계연도 글(예: "2026년 · 제28기"). 모르면 null
  fiscalYear() {
    return this.session && this.session.loggedIn ? this.session.fy || null : null;
  }

  // 투자·운용(2026-12-18 초안): ERP 탭에서 읽은 { nav, ind, tab }. 로그인 전·모르면 null
  fund() {
    return this.session && this.session.loggedIn && this.session.fund ? { ...this.session.fund } : null;
  }

  // 지금 회사 id (AI 요청에 실어 보냄)
  companyId() {
    return this.identity && this.identity.ok && this.identity.company ? this.identity.company.id : this.session?.company || null;
  }

  async check() {
    if (this.running) return;
    this.running = true;
    try {
      const s = await readErpSession(this.getErpWebContents());
      if (!s) return; // 읽을 수 없는 순간(로딩 중)은 넘어간다
      const sig = s.loggedIn ? `in:${s.userId || jwtSub(s.accessToken)}:${s.company || ''}` : 'out';
      const wasIn = this.session && this.session.loggedIn;
      // 회계연도는 화면에 고르기가 있을 때만 읽히므로, 안 보이면 마지막으로 본 값을 쓴다.
      if (!s.fy && this.session && this.session.fy && s.loggedIn) s.fy = this.session.fy;
      const fyChanged = !!(this.session && this.session.fy !== s.fy);
      // 투자·운용(2026-12-18 초안): 같은 사람·같은 회사인데 메뉴가 안 그려진 순간이면 지난 값을 쓴다. 사람·회사가 바뀌면 처음부터.
      s.fund = s.loggedIn ? FUND.normalizeRead(s.fund) : null;
      const prevFund = sig === this.sig && this.session && this.session.fund;
      if (s.fund && prevFund) {
        if (s.fund.nav === null) s.fund.nav = prevFund.nav;
        if (s.fund.ind === null) s.fund.ind = prevFund.ind;
      }
      const fundKey = (f) => (f ? `${f.nav}:${f.ind}:${f.tab}` : '');
      const fundChanged = !!(this.session && fundKey(this.session.fund) !== fundKey(s.fund));
      this.session = s;
      const tokenChanged = s.loggedIn && this.identity && !this.identity.ok && this.identity.reason === 'expired';
      if (sig === this.sig && !tokenChanged) {
        if ((fyChanged || fundChanged) && this.identity) this._emit(null);
        return;
      }
      this.sig = sig;
      this.identity = null;
      if (s.loggedIn) {
        this._emit(null);
        this.identity = await fetchIdentity(this.config, s, this.fetchImpl);
        this._emit(null);
      } else {
        this._emit(wasIn ? 'ERP에서 로그아웃했습니다.' : null);
      }
    } finally {
      this.running = false;
    }
  }

  // 로그인 정보를 지운 뒤처럼 바로 다시 읽어야 할 때
  reset() {
    this.sig = null;
    this.session = null;
    this.identity = null;
    this._emit(null);
  }

  _emit(note) {
    if (this.onChange) this.onChange({ ...describe(this.session, this.identity), note });
  }
}

module.exports = { configure, ErpWatcher, readErpSession, fetchIdentity, pickCompany, describe, jwtSub, SESSION_KEYS, COMPANY_KEY };
