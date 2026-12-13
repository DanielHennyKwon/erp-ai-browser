'use strict';
// 떼어 낸 탭 창의 위쪽 줄(0.7.0)
const api = window.dwApi;
const $ = (id) => document.getElementById(id);
let editing = false;

api.onState((s) => {
  $('back').disabled = !s.canGoBack;
  $('forward').disabled = !s.canGoForward;
  $('reload').textContent = s.loading ? '✕' : '⟳';
  if (!editing) $('address').value = s.url === 'about:blank' ? '' : s.url || '';
  document.title = s.title || 'ERP AI Browser';
});
$('back').addEventListener('click', () => api.action('back'));
$('forward').addEventListener('click', () => api.action('forward'));
$('reload').addEventListener('click', () => api.action('reload'));
$('return').addEventListener('click', () => api.action('return'));
$('address').addEventListener('focus', () => { editing = true; $('address').select(); });
$('address').addEventListener('blur', () => { editing = false; });
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('address').value.trim();
  if (v) api.action('go', v);
  $('address').blur();
});
