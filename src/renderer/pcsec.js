'use strict';
// PC 보안 점검 창 화면. 결과 HTML 은 메인 프로세스가 escape 해서 만들어 준다.
const $ = (id) => document.getElementById(id);
const state = $('state'), out = $('out'), scanBtn = $('scan'), saveBtn = $('save');
const onWindows = new URLSearchParams(location.search).get('win') === '1';

async function doScan() {
  scanBtn.disabled = true;
  state.textContent = '점검 중입니다. 1~2분 걸릴 수 있습니다…';
  const res = await window.pcsc.scan();
  scanBtn.disabled = false;
  if (res.error) { state.textContent = '점검하지 못했습니다: ' + res.error; return; }
  out.innerHTML = res.html;
  const c = res.counts;
  state.textContent = `위험 ${c.fail} · 주의 ${c.warn} · 확인 불가 ${c.unknown} · 참고 ${c.info} · 통과 ${c.pass}`;
  saveBtn.disabled = false;
}

out.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-fix-id]');
  if (!btn) return;
  btn.disabled = true;
  const res = await window.pcsc.fix(btn.dataset.fixId, btn.dataset.params);
  btn.disabled = false;
  if (res.cancelled) return;
  if (res.error) { state.textContent = '실행하지 못했습니다: ' + res.error; return; }
  state.textContent = res.ok ? `완료했습니다. ${res.message} 다시 점검합니다…` : `실패: ${res.message}`;
  if (res.ok) doScan();
});

if (!onWindows) {
  scanBtn.disabled = true;
  state.textContent = 'PC 보안 점검은 Windows에서만 돌아가요.';
}
scanBtn.addEventListener('click', doScan);
saveBtn.addEventListener('click', () => window.pcsc.saveReport());
