'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { isErpUrl, isErpAppUrl, isWebUrl, normalizeInput, uniqueName } = require('../src/main/policy');

const config = { erpUrl: 'https://smb-tax-erp.vercel.app/', erpExtraHostSuffixes: ['.supabase.co'], erpLoginHosts: ['kauth.kakao.com', 'nid.naver.com', 'accounts.google.com'] };

test('ERP 주소 판별', () => {
  assert.equal(isErpUrl('https://smb-tax-erp.vercel.app/dashboard', config), true);
  assert.equal(isErpUrl('https://abc.supabase.co/auth/v1/token', config), true);
  assert.equal(isErpUrl('https://supabase.co/', config), false);
  assert.equal(isErpUrl('https://evil-supabase.co/', config), false);
  assert.equal(isErpUrl('http://smb-tax-erp.vercel.app/', config), false);
  assert.equal(isErpUrl('https://smb-tax-erp.vercel.app.evil.com/', config), false);
  assert.equal(isErpUrl('https://www.naver.com/', config), false);
  // 간편 로그인 화면(정확히 같은 호스트만)
  assert.equal(isErpUrl('https://kauth.kakao.com/oauth/authorize?x=1', config), true);
  assert.equal(isErpUrl('https://nid.naver.com/oauth2.0/authorize', config), true);
  assert.equal(isErpUrl('https://accounts.google.com/o/oauth2/v2/auth', config), true);
  assert.equal(isErpUrl('https://mail.google.com/', config), false);
  assert.equal(isErpUrl('https://kauth.kakao.com.evil.com/', config), false);
  assert.equal(isErpUrl('http://accounts.google.com/', config), false);
});

test('ERP 본 화면 주소', () => {
  assert.equal(isErpAppUrl('https://smb-tax-erp.vercel.app/x', config), true);
  assert.equal(isErpAppUrl('https://abc.supabase.co/', config), false);
});

test('웹 주소', () => {
  assert.equal(isWebUrl('https://a.com'), true);
  assert.equal(isWebUrl('file:///C:/x'), false);
  assert.equal(isWebUrl('javascript:alert(1)'), false);
});

test('주소창 입력 처리', () => {
  const s = 'https://www.google.com/search?q=';
  assert.equal(normalizeInput('naver.com', s), 'https://naver.com');
  assert.equal(normalizeInput('https://hometax.go.kr', s), 'https://hometax.go.kr');
  assert.equal(normalizeInput('부가세 신고 기한', s), s + encodeURIComponent('부가세 신고 기한'));
  assert.equal(normalizeInput('file:///etc/passwd', s), s + encodeURIComponent('file:///etc/passwd'));
  assert.equal(normalizeInput('  ', s), null);
});

test('다운로드 이름 겹침', () => {
  const have = new Set(['a.xlsx', 'a (1).xlsx']);
  assert.equal(uniqueName('a.xlsx', (n) => have.has(n)), 'a (2).xlsx');
  assert.equal(uniqueName('b.pdf', (n) => have.has(n)), 'b.pdf');
});

test('같은 ERP의 두 주소(2026-12-19): erp.wonmundang.com과 옛 smb-tax-erp.vercel.app 둘 다 ERP, ERP 탭은 지금 주소로', () => {
  const { toErpHost } = require('../src/main/policy');
  const c = { erpUrl: 'https://erp.wonmundang.com/', erpAltHosts: ['smb-tax-erp.vercel.app'], erpExtraHostSuffixes: ['.supabase.co'] };
  assert.equal(isErpUrl('https://erp.wonmundang.com/?view=ledger', c), true);
  assert.equal(isErpUrl('https://smb-tax-erp.vercel.app/?view=ledger', c), true, '옛 주소 링크도 ERP');
  assert.equal(isErpAppUrl('https://smb-tax-erp.vercel.app/x', c), true);
  assert.equal(isErpAppUrl('http://smb-tax-erp.vercel.app/x', c), false, 'https만');
  assert.equal(isErpAppUrl('https://gojeon.wonmundang.com/', c), false, '고전은 일반 탭');
  assert.equal(isErpAppUrl('https://security.wonmundang.com/', c), false, '보안은 일반 탭');
  assert.equal(isErpUrl('https://smb-tax-erp.vercel.app.evil.com/', c), false);
  assert.equal(toErpHost('https://smb-tax-erp.vercel.app/?view=ledger#a', c), 'https://erp.wonmundang.com/?view=ledger#a', '옛 주소는 지금 주소로(로그인이 주소마다 따로라)');
  assert.equal(toErpHost('https://erp.wonmundang.com/x', c), 'https://erp.wonmundang.com/x');
  assert.equal(toErpHost('https://www.google.com/', c), 'https://www.google.com/');
  assert.equal(toErpHost('https://smb-tax-erp.vercel.app/', { erpUrl: 'https://erp.wonmundang.com/' }), 'https://smb-tax-erp.vercel.app/', '다른 주소 목록이 없으면 그대로');
  // 0.9.x처럼 다른 주소 목록이 없는 설정은 예전과 같다
  assert.equal(isErpUrl('https://erp.wonmundang.com/', config), false);
});

