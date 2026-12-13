'use strict';
// 탭 화면의 표(<table>)를 읽어 2차원 배열로 돌려준다. 사용자가 "표 → 엑셀"을 누를 때만 그 탭에서 실행된다.
// 읽은 표는 이 PC에 엑셀 파일로만 저장하고 어디로도 보내지 않는다.

// 페이지 안에서 실행할 함수. 문자열로 바꿔 executeJavaScript로 보낸다(바깥 변수를 쓰면 안 됨).
function pageTablesScript(rootSelector) {
  const MAX_TABLES = 40;
  const MAX_ROWS = 10000;
  const MAX_COLS = 100;
  const root = (rootSelector && document.querySelector(rootSelector)) || document.body;
  if (!root) return { tables: [] };
  const visible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const clean = (s) => String(s || '').replace(/ /g, ' ').replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim();
  const cellText = (cell) => {
    let t = clean(cell.innerText);
    if (!t) {
      const f = cell.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=password]), select, textarea');
      if (f) t = clean(f.tagName === 'SELECT' ? (f.selectedOptions[0] ? f.selectedOptions[0].text : '') : f.value);
    }
    return t.slice(0, 2000);
  };
  const headings = [...document.querySelectorAll('h1,h2,h3,h4,caption,legend')];
  const nameOf = (table, i) => {
    if (table.caption && clean(table.caption.innerText)) return clean(table.caption.innerText);
    let best = '';
    for (const h of headings) {
      if (h.tagName === 'CAPTION') continue;
      if (h.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING) best = clean(h.innerText);
      else break;
    }
    return (best || `표 ${i + 1}`).slice(0, 60);
  };
  // 다른 표를 품은 바깥(배치용) 표는 건너뛰고 안쪽 표만 읽는다.
  const all = [...root.querySelectorAll('table')].filter((t) => !t.querySelector('table') && visible(t));
  const tables = [];
  let skipped = 0;
  for (const table of all) {
    if (tables.length >= MAX_TABLES) { skipped++; continue; }
    const grid = [];
    const rows = [...table.rows].filter((r) => visible(r)).slice(0, MAX_ROWS);
    rows.forEach((tr, ri) => {
      grid[ri] = grid[ri] || [];
      let ci = 0;
      for (const cell of tr.cells) {
        while (grid[ri][ci] !== undefined) ci++;
        const span = Math.max(1, Math.min(MAX_COLS, cell.colSpan || 1));
        const down = Math.max(1, Math.min(rows.length - ri, cell.rowSpan || 1));
        const text = cellText(cell);
        for (let dr = 0; dr < down; dr++) {
          grid[ri + dr] = grid[ri + dr] || [];
          for (let dc = 0; dc < span; dc++) {
            if (ci + dc < MAX_COLS) grid[ri + dr][ci + dc] = dr === 0 && dc === 0 ? text : '';
          }
        }
        ci += span;
      }
    });
    const out = grid.map((r) => Array.from({ length: r.length }, (_, k) => (r[k] === undefined ? '' : r[k])));
    const filled = out.reduce((n, r) => n + r.filter((c) => c !== '').length, 0);
    if (filled < 2) continue; // 빈 표나 칸 하나짜리 표는 뺀다
    tables.push({ name: nameOf(table, tables.length), rows: out });
  }
  return { tables, skipped, title: document.title, url: location.href };
}

async function readTables(webContents, rootSelector) {
  const script = `(${pageTablesScript.toString()})(${JSON.stringify(rootSelector || '')})`;
  try {
    const res = await webContents.executeJavaScript(script, true);
    const tables = Array.isArray(res && res.tables) ? res.tables : [];
    return {
      tables: tables
        .filter((t) => t && Array.isArray(t.rows))
        .map((t) => ({ name: String(t.name || ''), rows: t.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c == null ? '' : c)) : [])) })),
      skipped: Number(res && res.skipped) || 0,
      title: String((res && res.title) || webContents.getTitle() || ''),
    };
  } catch (err) {
    return { tables: [], skipped: 0, title: webContents.getTitle(), error: String((err && err.message) || err) };
  }
}

// 파일 이름: "화면제목_표_20261212.xlsx"
function defaultFileName(title, now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 3600e3);
  const ymd = kst.toISOString().slice(0, 10).replace(/-/g, '');
  const base = String(title || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || '표';
  return `${base}_표_${ymd}.xlsx`;
}

module.exports = { pageTablesScript, readTables, defaultFileName };
