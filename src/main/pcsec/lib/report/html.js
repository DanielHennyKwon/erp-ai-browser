'use strict';
// 결과 화면. 프로그램 창(app)과 HTML 보고서(static)가 같은 그림을 씁니다.
// 모든 글자는 escape 합니다(공유 이름·확장 이름 같은 PC 안 값이 화면에 그대로 들어가기 때문).

const LABEL = { fail: '위험', warn: '주의', unknown: '확인 불가', info: '참고', pass: '통과' };

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#1d2129;--quiet:#5b6472;--line:#e3e6eb;--fail:#c62828;--warn:#b26a00;--unknown:#6b6f76;--info:#1f5fae;--pass:#2e7d32}
@media (prefers-color-scheme:dark){:root{--bg:#15171a;--card:#1e2125;--ink:#e8eaed;--quiet:#a3a9b3;--line:#30353b;--fail:#ef6b6b;--warn:#f0b45a;--unknown:#a0a4aa;--info:#79a9ea;--pass:#6cc070}}
*{box-sizing:border-box}body{margin:0;font:15px/1.6 "Malgun Gothic","Apple SD Gothic Neo",system-ui,sans-serif;background:var(--bg);color:var(--ink)}
main{max-width:920px;margin:0 auto;padding:24px 16px 64px}h1{font-size:22px;margin:0 0 4px}.sub{color:var(--quiet);margin:0 0 20px}
.tiles{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-bottom:20px}.tile{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
.tile b{display:block;font-size:24px}.tile.fail b{color:var(--fail)}.tile.warn b{color:var(--warn)}.tile.pass b{color:var(--pass)}.tile.unknown b{color:var(--unknown)}.tile.info b{color:var(--info)}
.note{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--info);border-radius:8px;padding:10px 14px;margin-bottom:16px}
.item{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:10px}
.item header{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}.badge{font-size:12px;font-weight:700;padding:2px 8px;border-radius:999px;border:1px solid currentColor}
.badge.fail{color:var(--fail)}.badge.warn{color:var(--warn)}.badge.unknown{color:var(--unknown)}.badge.info{color:var(--info)}.badge.pass{color:var(--pass)}
.id{color:var(--quiet);font-size:12px}.title{font-weight:700}.summary{margin:6px 0 0}.guide{color:var(--quiet);margin:6px 0 0}
ul.details{margin:6px 0 0;padding-left:18px;color:var(--quiet);font-size:13px;word-break:break-all}
.fixes{margin-top:10px;display:flex;gap:8px;flex-wrap:wrap}button{font:inherit;padding:6px 12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink);cursor:pointer}
button.primary{border-color:var(--info);color:var(--info);font-weight:700}button:disabled{opacity:.6;cursor:default}
details.passed summary{cursor:pointer;color:var(--quiet);margin:16px 0 8px}h2{font-size:17px;margin:28px 0 10px}
.manual li{margin-bottom:6px}.manual small{color:var(--quiet)}footer{color:var(--quiet);font-size:12px;margin-top:28px}
`;

function renderItem(r, mode) {
  const fixes = (r.fixes || []).map(f => {
    if (mode === 'app') {
      return `<button class="${f.kind === 'change' ? 'primary' : ''}" data-fix-id="${esc(f.fixId)}" data-params="${esc(JSON.stringify(f.params || {}))}">${esc(f.title)}${f.params && f.params.share ? ` (${esc(f.params.share)})` : ''}${f.params && f.params.account ? ` (${esc(f.params.account === 'guest' ? 'Guest' : 'Administrator')})` : ''}</button>`;
    }
    return `<button disabled title="프로그램 창에서 실행할 수 있습니다">${esc(f.title)}${f.params && f.params.share ? ` (${esc(f.params.share)})` : ''}</button>`;
  }).join('');
  return `<article class="item" id="${esc(r.id)}"><header><span class="badge ${esc(r.status)}">${esc(LABEL[r.status] || r.status)}</span><span class="title">${esc(r.title)}</span><span class="id">${esc(r.id)} · ${esc(r.area)}</span></header>
<p class="summary">${esc(r.summary)}</p>${r.details && r.details.length ? `<ul class="details">${r.details.map(d => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}${r.guide ? `<p class="guide">${esc(r.guide)}</p>` : ''}${fixes ? `<div class="fixes">${fixes}</div>` : ''}</article>`;
}

/** 화면 본문(프로그램 창에도 그대로 들어감) */
function renderBody(report, mode = 'static') {
  const c = report.counts;
  const open = report.results.filter(r => r.status !== 'pass');
  const passed = report.results.filter(r => r.status === 'pass');
  const tiles = ['fail', 'warn', 'unknown', 'info', 'pass'].map(k => `<div class="tile ${k}"><span>${LABEL[k]}</span><b>${c[k]}</b></div>`).join('');
  const adminNote = report.isElevated ? '' : '<div class="note">관리자 권한 없이 점검했습니다. BitLocker·공유 권한 등 일부 항목은 「확인 불가」로 나옵니다. 고치기를 누르면 그 항목만 Windows 관리자 확인 창을 거쳐 실행됩니다.</div>';
  const scanned = report.filesScanned ? `파일 ${report.filesScanned.files}개를 훑었습니다${report.filesScanned.truncated ? '(많아서 일부만)' : ''}.` : '';
  return `<main><h1>PC 보안 점검 결과</h1><p class="sub">${esc(report.os)} · ${esc(new Date(report.generatedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }))} · ${esc(scanned)}</p>
<div class="tiles">${tiles}</div>${adminNote}
<div class="note">점검은 읽기만 했고 아무것도 바꾸지 않았습니다. 결과는 이 PC 밖으로 보내지 않습니다.</div>
${open.map(r => renderItem(r, mode)).join('\n')}
<details class="passed"><summary>통과한 항목 ${passed.length}개 보기</summary>${passed.map(r => renderItem(r, mode)).join('\n')}</details>
<h2>사람이 직접 답해야 하는 확인 ${report.manual.length}개</h2><ol class="manual">${report.manual.map(m => `<li>${esc(m.title)}<br><small>${esc(m.why)}</small></li>`).join('')}</ol>
<footer>PC 보안 점검 0.1(초안). 판정 기준표는 src/data 의 자료 파일에 있으며 새 보안 공지에 맞춰 바뀝니다.</footer></main>`;
}

function renderPage(report) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>PC 보안 점검 결과</title><style>${CSS}</style></head><body>${renderBody(report, 'static')}</body></html>`;
}

module.exports = { renderBody, renderPage, esc, CSS, LABEL };
