'use strict';
// 일반 업무 모듈(1.0): 끌어다 놓은 엑셀·워드·PDF·글 파일을 이 PC 안에서 읽어 요약과 표를 만든다.
// - AI로 보내지 않는다. 요약은 글에서 뽑은 것(제목·핵심 문장·날짜·금액·할 일·표 합계)이다.
// - [AI로 더 자세히]는 내 AI(회사 API 키)가 있을 때만, AI 문(ai-gate.js)을 지나 이 PC에서 가명 처리한 뒤 회사가 고른 AI 회사로 보낸다.
// - 파일은 메모리에서만 읽고 어디에도 저장하지 않는다(표 → 엑셀은 사용자가 고른 곳에만).

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { openZip } = require('./zip-read');

const MAX_TEXT = 400000; // 읽은 글 최대(글자)
const MAX_ROWS = 5000; // 표 하나 최대 줄
const MAX_COLS = 60;
const MAX_PDF_PAGES = 60;

const KIND_NAME = { xlsx: '엑셀', docx: '워드', pdf: 'PDF', txt: '글', csv: 'CSV' };

function kindOf(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  if (ext === '.xlsx' || ext === '.xlsm') return 'xlsx';
  if (ext === '.docx') return 'docx';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.csv' || ext === '.tsv') return 'csv';
  if (ext === '.txt' || ext === '.md') return 'txt';
  return null;
}

// 파일 첫머리로 형식을 한 번 더 본다(확장자만 바꾼 파일을 엉뚱하게 읽지 않게)
function sniff(buf) {
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) return 'zip';
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return 'text';
}

// ---------- XML 조금 ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unxml(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENT[e.toLowerCase()] || m;
  });
}
const attr = (tag, name) => {
  const m = new RegExp(`\\s${name.replace(':', '\\:')}="([^"]*)"`).exec(tag);
  return m ? unxml(m[1]) : null;
};

// ---------- 엑셀 ----------
function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
function serialToDate(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1 || n > 2958465) return null;
  const d = new Date(Math.round((n - 25569) * 86400000));
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

function readXlsx(buf) {
  const z = openZip(buf);
  const wbXml = z.text('xl/workbook.xml');
  if (!wbXml) throw new Error('엑셀 통합 문서가 아니에요');
  const rels = {};
  for (const m of (z.text('xl/_rels/workbook.xml.rels') || '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    let t = attr(m[0], 'Target') || '';
    t = t.startsWith('/') ? t.slice(1) : `xl/${t}`;
    if (id) rels[id] = t;
  }
  const shared = [];
  for (const m of (z.text('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    shared.push(unxml(Array.from(m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((x) => x[1]).join('')));
  }
  // 날짜 서식
  const styles = z.text('xl/styles.xml') || '';
  const custom = {};
  for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) custom[attr(m[0], 'numFmtId')] = attr(m[0], 'formatCode') || '';
  const xfs = [];
  const cx = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles);
  if (cx) for (const m of cx[1].matchAll(/<xf\b[^>]*>/g)) xfs.push(Number(attr(m[0], 'numFmtId') || 0));
  const isDateStyle = (s) => {
    const id = xfs[Number(s)];
    if (id === undefined) return false;
    if (DATE_IDS.has(id)) return true;
    const f = custom[String(id)];
    return !!f && /[yd]/i.test(f.replace(/"[^"]*"|\[[^\]]*\]/g, ''));
  };

  const sheets = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name') || `시트${sheets.length + 1}`;
    const file = rels[attr(m[0], 'r:id')];
    if (!file || !z.has(file)) continue;
    const xml = z.text(file) || '';
    const rows = [];
    for (const r of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const rn = Number(attr(`<row${r[1]}>`, 'r')) || rows.length + 1;
      if (rn > MAX_ROWS) break;
      const row = [];
      for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = `<c${c[1]}>`;
        const ci = colIndex(attr(tag, 'r'));
        const idx = ci >= 0 ? ci : row.length;
        if (idx >= MAX_COLS) continue;
        const t = attr(tag, 't');
        const inner = c[2] || '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        let val = '';
        if (t === 's') val = v ? shared[Number(v[1])] || '' : '';
        else if (t === 'inlineStr') val = unxml(Array.from(inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((x) => x[1]).join(''));
        else if (t === 'b') val = v ? (v[1] === '1' ? 'TRUE' : 'FALSE') : '';
        else if (t === 'str' || t === 'e') val = v ? unxml(v[1]) : '';
        else if (v) {
          const s = attr(tag, 's');
          val = s !== null && isDateStyle(s) ? serialToDate(v[1]) || v[1] : v[1];
          if (/^-?\d+\.\d{9,}$/.test(val)) val = String(Number(Number(val).toPrecision(12))); // 부동소수 끝자리 정리
        }
        row[idx] = val;
      }
      rows[rn - 1] = Array.from(row, (x) => (x === undefined ? '' : x));
    }
    sheets.push({ name, rows: trimRows(Array.from(rows, (x) => x || [])) });
  }
  if (!sheets.length) throw new Error('시트를 찾지 못했어요');
  const tables = [];
  for (const s of sheets) {
    const t = shapeTable(s.rows);
    if (t) tables.push({ name: s.name, ...t });
  }
  const text = sheets.map((s) => `[${s.name}]\n` + s.rows.map((r) => r.join('\t')).join('\n')).join('\n\n');
  return { text, tables, headings: [], meta: { sheets: sheets.length, sheetNames: sheets.map((s) => s.name) } };
}

// 빈 줄·빈 칸 끝 정리
function trimRows(rows) {
  const out = rows.map((r) => {
    const a = Array.from(r || [], (x) => String(x == null ? '' : x).trim());
    while (a.length && a[a.length - 1] === '') a.pop();
    return a;
  });
  while (out.length && !out[out.length - 1].length) out.pop();
  while (out.length && !out[0].length) out.shift();
  return out.slice(0, MAX_ROWS);
}

// 표 모양으로: 맨 위의 제목 줄(칸 하나만 찬 줄)·빈 줄은 건너뛰고, 칸이 둘 이상인 줄부터 머리글로 본다.
function shapeTable(rows) {
  const r = trimRows(rows).filter((x) => x.some((c) => c !== ''));
  if (!r.length) return null;
  const filled = (row) => row.filter((c) => c !== '').length;
  const maxW = Math.max(...r.map(filled));
  if (maxW < 2) return null;
  let start = 0;
  let caption = '';
  while (start < r.length - 1 && filled(r[start]) <= 1) {
    caption = caption || r[start].find((c) => c) || '';
    start++;
  }
  const body = r.slice(start);
  const width = Math.min(MAX_COLS, Math.max(...body.map((x) => x.length)));
  return { caption, rows: body.map((x) => Array.from({ length: width }, (_, i) => x[i] || '')) };
}

// ---------- 워드 ----------
function paraText(p) {
  let s = '';
  for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) {
    if (m[0] === '<w:tab/>') s += '\t';
    else if (m[0] === '<w:br/>' || m[0] === '<w:cr/>') s += '\n';
    else s += unxml(m[1]);
  }
  return s;
}
function headingLevel(p) {
  const st = /<w:pStyle\s+w:val="([^"]*)"/.exec(p);
  if (!st) return 0;
  if (/^Title$/i.test(st[1])) return 1;
  const m = /^(?:Heading|제목)\s?(\d)$/i.exec(st[1]) || /^(\d)$/.exec(st[1]);
  return m ? Number(m[1]) : 0;
}

function readDocx(buf) {
  const z = openZip(buf);
  const xml = z.text('word/document.xml');
  if (!xml) throw new Error('워드 문서가 아니에요');
  const body = (/<w:body>([\s\S]*)<\/w:body>/.exec(xml) || [])[1] || xml;
  const lines = [];
  const headings = [];
  const tables = [];
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)) {
    const chunk = m[0];
    if (chunk.startsWith('<w:tbl>')) {
      const rows = [];
      for (const tr of chunk.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)) {
        const row = [];
        for (const tc of tr[0].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)) {
          row.push(Array.from(tc[1].matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)).map((p) => paraText(p[0]).trim()).filter(Boolean).join(' '));
        }
        rows.push(row);
        if (rows.length >= MAX_ROWS) break;
      }
      const t = shapeTable(rows);
      if (t) {
        tables.push({ name: `표 ${tables.length + 1}`, ...t });
        lines.push(rows.map((r) => r.join('\t')).join('\n'));
      }
      continue;
    }
    const text = paraText(chunk).trim();
    if (!text) continue;
    const lv = headingLevel(chunk);
    if (lv) headings.push({ level: lv, text });
    const bullet = /<w:numPr>/.test(chunk) || /<w:pStyle\s+w:val="List/.test(chunk);
    lines.push(bullet ? `- ${text}` : text);
  }
  return { text: lines.join('\n'), tables, headings, meta: {} };
}

// ---------- PDF ----------
// pdf.js(Mozilla)로 글자와 위치를 읽어 줄로 묶고, 칸이 맞는 줄이 이어지면 표로 본다.
function pdfjsRoot() {
  let dir = path.dirname(require.resolve('pdfjs-dist/package.json'));
  // 설치본: app.asar 안의 ESM은 바로 못 읽을 수 있어 풀어 둔 곳(app.asar.unpacked)을 쓴다
  const unpacked = dir.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  if (unpacked !== dir && fs.existsSync(unpacked)) dir = unpacked;
  return dir;
}
let pdfjsP = null;
function loadPdfjs() {
  if (!pdfjsP) pdfjsP = import(pathToFileURL(path.join(pdfjsRoot(), 'legacy', 'build', 'pdf.mjs')).href);
  return pdfjsP;
}

function linesFromItems(items) {
  const pts = [];
  for (const it of items) {
    if (!it || typeof it.str !== 'string' || !it.transform || !it.str.trim()) continue;
    pts.push({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0, h: Math.abs(it.transform[3]) || it.height || 10 });
  }
  pts.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const p of pts) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - p.y) <= Math.max(2, p.h * 0.4)) last.items.push(p);
    else lines.push({ y: p.y, items: [p] });
  }
  return lines.map((l) => {
    l.items.sort((a, b) => a.x - b.x);
    const cells = [];
    let cur = null;
    for (const it of l.items) {
      const gap = cur ? it.x - cur.end : Infinity;
      if (cur && gap < Math.max(6, it.h * 1.2)) {
        cur.s += (gap > it.h * 0.15 && !/\s$/.test(cur.s) ? ' ' : '') + it.s;
        cur.end = it.x + it.w;
      } else {
        cur = { s: it.s, x: it.x, end: it.x + it.w };
        cells.push(cur);
      }
    }
    return { y: l.y, cells: cells.map((c) => ({ s: c.s.trim(), x: c.x })) };
  });
}

// 칸이 둘 이상인 줄이 이어지고 칸 수가 같으면 표
function tablesFromLines(lines) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) {
      const w = Math.max(...run.map((l) => l.cells.length));
      out.push({ name: `표 ${out.length + 1}`, caption: '', rows: run.map((l) => Array.from({ length: w }, (_, i) => (l.cells[i] ? l.cells[i].s : ''))) });
    }
    run = [];
  };
  for (const l of lines) {
    if (l.cells.length >= 2 && (!run.length || l.cells.length === run[0].cells.length)) run.push(l);
    else {
      flush();
      if (l.cells.length >= 2) run.push(l);
    }
  }
  flush();
  return out;
}

async function readPdf(buf) {
  const pdfjs = await loadPdfjs();
  const root = pdfjsRoot();
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    // pdf.js는 끝이 '/'인 경로만 받는다(Windows의 '\\'는 '/'로 바꿈)
    cMapUrl: `${path.join(root, 'cmaps').replace(/\\/g, '/')}/`,
    cMapPacked: true,
    standardFontDataUrl: `${path.join(root, 'standard_fonts').replace(/\\/g, '/')}/`,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    if (err && /password/i.test(`${err.name} ${err.message}`)) throw new Error('암호가 걸린 PDF는 읽지 않아요');
    throw new Error('PDF를 열지 못했어요');
  }
  const pages = Math.min(doc.numPages, MAX_PDF_PAGES);
  const texts = [];
  const tables = [];
  let total = 0;
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const lines = linesFromItems(tc.items);
    let n = 0;
    for (const t of tablesFromLines(lines)) tables.push({ ...t, name: `${i}쪽 표 ${++n}` });
    const pageText = lines.map((l) => l.cells.map((c) => c.s).join('\t')).join('\n');
    texts.push(pageText);
    total += pageText.length;
    page.cleanup();
    if (total > MAX_TEXT) break;
  }
  const numPages = doc.numPages;
  await task.destroy().catch(() => {});
  const text = texts.join('\n\n');
  return { text, tables, headings: [], meta: { pages: numPages, readPages: pages, scanned: !text.replace(/\s/g, '').length } };
}

// ---------- 글 ----------
function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.subarray(3).toString('utf8'), encoding: 'UTF-8' };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'UTF-16' };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'UTF-16' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'UTF-8' };
  } catch {
    try {
      return { text: new TextDecoder('euc-kr').decode(buf), encoding: 'EUC-KR(CP949)' };
    } catch {
      return { text: buf.toString('latin1'), encoding: 'latin1' };
    }
  }
}

// 구분자로 나뉜 글(따옴표 안의 구분자·줄바꿈 포함)
function parseDelimited(text, delim) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= MAX_ROWS) return rows;
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function guessDelim(lines) {
  const nonEmpty = lines.filter((l) => l.trim()).slice(0, 20);
  for (const d of ['\t', ',', ';', '|']) {
    // 따옴표 안의 구분자는 빼고 센다
    const counts = nonEmpty.map((l) => l.replace(/"[^"]*"/g, '').split(d).length - 1);
    if (counts.length >= 2 && counts[0] >= 1 && counts.every((c) => c === counts[0])) return d;
  }
  return null;
}

// 글 안에서 탭으로 나뉜 줄이 이어지면 표로
function tabBlocks(lines) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) out.push({ name: `표 ${out.length + 1}`, caption: '', rows: run.map((l) => l.split('\t').map((c) => c.trim())) });
    run = [];
  };
  for (const l of lines) {
    const n = l.split('\t').length;
    if (n >= 2 && (!run.length || n === run[0].split('\t').length)) run.push(l);
    else {
      flush();
      if (n >= 2) run.push(l);
    }
  }
  flush();
  return out;
}

function readText(buf, kind) {
  const { text, encoding } = decodeText(buf);
  const clean = text.replace(/\u0000/g, '').slice(0, MAX_TEXT);
  const lines = clean.split(/\r?\n/);
  let tables = [];
  const delim = guessDelim(lines) || (kind === 'csv' ? ',' : null);
  let allTable = false;
  if (delim) {
    const t = shapeTable(parseDelimited(clean, delim));
    if (t) {
      tables.push({ name: '표 1', ...t });
      allTable = true; // 글 전체가 표
    }
  }
  if (!tables.length && kind !== 'csv') tables = tabBlocks(lines).map((t) => ({ ...t, ...(shapeTable(t.rows) || {}) }));
  return { text: clean, tables, headings: [], meta: { encoding, allTable } };
}

// ---------- 이 PC에서 하는 요약 ----------
const NUM = (s) => Number(String(s).replace(/[,\s원₩]/g, ''));
const isNum = (s) => /\d/.test(String(s)) && /^-?[\d,]+(\.\d+)?\s*원?$/.test(String(s).trim());
const won = (n) => (Math.round(n * 100) / 100).toLocaleString('ko-KR');

const DATE_RE = /(\d{4}\s*년\s*\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?|\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}\s*월\s*\d{1,2}\s*일|매월\s*\d{1,2}\s*일)/;
const TODO_RE = /(까지|해야|하세요|해 주세요|한다\.?$|합니다\.?$|제출|확인|정리|보낸다|연락|준비|신청|납부)/;
const AMOUNT_RE = /(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(원|만원|억원|USD|달러)/g;

const linesOf = (text) => String(text).split(/\n+/).map((l) => l.trim()).filter(Boolean);

function tableStats(t) {
  const [head, ...body] = t.rows;
  const stats = [];
  if (!head || !body.length) return { head: head || [], stats, rows: body.length, cols: (head || []).length };
  for (let c = 0; c < head.length; c++) {
    const vals = body.map((r) => r[c]).filter((v) => v !== '' && v != null);
    if (vals.length < 2 || !vals.every(isNum)) continue;
    const nums = vals.map(NUM);
    stats.push({ col: head[c] || `${c + 1}번째 칸`, sum: nums.reduce((a, b) => a + b, 0), max: Math.max(...nums), last: nums[nums.length - 1], count: nums.length });
  }
  return { head, stats, rows: body.length, cols: head.length };
}

const BALANCE_RE = /잔액|기말|누계|잔고|balance/i; // 더하면 뜻이 없는 칸은 마지막 값으로
// 미리보기 표에서 큰 정수는 쉼표를 넣어 읽기 쉽게(엑셀로 저장하는 값은 그대로)
const pretty = (v) => (/^-?\d{4,}$/.test(String(v)) && !/^(19|20)\d{2}$/.test(String(v)) ? Number(v).toLocaleString('ko-KR') : v);
const mdCell = (v) => String(v == null ? '' : v).replace(/\|/g, '/').replace(/\s*\n\s*/g, ' ').slice(0, 60);

// ---------- 통장 내역 점검 (1.0.1, 2026-12-18 사용자 요청: 쉬운 입력의 대가로 생기는 중복·잔액 불일치를 먼저 잡기) ----------
// 입금·출금(맡기신·찾으신) 칸이 있는 표를 통장 내역으로 본다. 같은 줄 두 번, 잔액 흐름(앞 잔액 + 입금 − 출금)이 끊긴 곳, 외화 통화를 찾는다.
const BK_COL = {
  date: /일자|일시|날짜|거래일|date/i,
  desc: /적요|내용|기재|받는분|보낸분|메모|거래처|description|memo/i,
  in: /입금|맡기신|deposit|credit/i,
  out: /출금|찾으신|지급|withdraw|debit/i,
  bal: /잔액|잔고|거래후|balance/i,
  cur: /통화|currency/i,
};
const bkNum = (v) => { const s = String(v == null ? '' : v).replace(/[,\s원₩$]/g, ''); return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : 0; };
function bankCheck(t) {
  const [head, ...body] = (t && t.rows) || [];
  if (!head || body.length < 1) return null;
  const h = head.map((x) => String(x || '').replace(/\s/g, ''));
  const col = {};
  for (const [k, re] of Object.entries(BK_COL)) col[k] = h.findIndex((c, i) => re.test(c) && !Object.values(col).includes(i) && !(k !== 'bal' && BK_COL.bal.test(c)));
  if (col.in < 0 || col.out < 0) return null;
  const rows = body.map((r, i) => ({ n: i + 2, date: col.date >= 0 ? String(r[col.date] || '').trim() : '', desc: col.desc >= 0 ? String(r[col.desc] || '').trim() : '', in: bkNum(r[col.in]), out: bkNum(r[col.out]), bal: col.bal >= 0 && String(r[col.bal] || '').trim() !== '' ? bkNum(r[col.bal]) : null, cur: col.cur >= 0 ? String(r[col.cur] || '').trim().toUpperCase() : '' })).filter((r) => r.in || r.out);
  if (!rows.length) return null;
  const r2 = (v) => Math.round(v * 100) / 100;
  const seen = new Map(), dups = [];
  for (const r of rows) {
    const k = [r.date, r.in, r.out, r.desc, r.bal == null ? '' : r.bal].join('|'); // 잔액 칸이 있으면 잔액까지 같아야 같은 줄(같은 날 같은 금액 두 번은 정상일 수 있음)
    if (seen.has(k)) dups.push({ row: r, first: seen.get(k) }); else seen.set(k, r);
  }
  // 잔액 흐름: 위에서 아래로 오래된 순(asc)인지 최근 순(desc)인지 맞는 쪽을 고름
  let order = null, breaks = [];
  const wb = rows.filter((r) => r.bal != null);
  if (wb.length >= 2) {
    const chk = (asc) => { const out = []; for (let i = 1; i < wb.length; i++) { const [p, c] = asc ? [wb[i - 1], wb[i]] : [wb[i], wb[i - 1]]; const want = r2(p.bal + c.in - c.out); if (Math.abs(want - c.bal) >= 0.01) out.push({ row: c, want, got: c.bal }); } return out; };
    const a = chk(true), d = chk(false);
    order = a.length <= d.length ? 'asc' : 'desc';
    breaks = order === 'asc' ? a : d;
  }
  const lastRow = wb.length ? (order === 'desc' ? wb[0] : wb[wb.length - 1]) : null;
  const curs = [...new Set(rows.map((r) => r.cur).filter((c) => c && !/^(KRW|원|₩|WON)$/.test(c)))];
  return {
    count: rows.length,
    inN: rows.filter((r) => r.in).length, inSum: r2(rows.reduce((s, r) => s + r.in, 0)),
    outN: rows.filter((r) => r.out).length, outSum: r2(rows.reduce((s, r) => s + r.out, 0)),
    last: lastRow ? { bal: lastRow.bal, date: lastRow.date } : null,
    order, dups, breaks, curs,
  };
}
function bankCheckMd(b, name) {
  const out = ['', `**통장 내역 점검** · ${mdCell(name)}`];
  out.push(`- 입금 ${b.inN}건 ${won(b.inSum)} · 출금 ${b.outN}건 ${won(b.outSum)}${b.last ? ` · 마지막 잔액 ${won(b.last.bal)}${b.last.date ? ` (${mdCell(b.last.date)})` : ''}` : ''}`);
  if (b.dups.length) {
    out.push(b.last ? `- **같은 줄이 두 번** ${b.dups.length}건 (잔액까지 같음): 같은 거래를 두 번 받은 파일일 수 있어요. ERP에 올리기 전에 확인하세요.` : `- **같아 보이는 줄** ${b.dups.length}건 (날짜·금액·적요가 같음): 같은 날 같은 금액을 두 번 주고받은 것인지, 파일에 두 번 들어간 것인지 확인하세요.`);
    for (const d of b.dups.slice(0, 5)) out.push(`  - ${d.row.n}번째 줄 = ${d.first.n}번째 줄: ${mdCell(d.row.date)} ${d.row.in ? '입금 ' + won(d.row.in) : '출금 ' + won(d.row.out)} ${mdCell(d.row.desc)}`);
  }
  if (b.breaks.length) {
    out.push(`- **잔액 흐름이 끊긴 곳** ${b.breaks.length}군데 (앞 잔액 + 입금 − 출금 ≠ 이 줄 잔액): 빠진 줄이나 겹친 줄이 있을 수 있어요.`);
    for (const x of b.breaks.slice(0, 5)) out.push(`  - ${x.row.n}번째 줄 ${mdCell(x.row.date)}: 계산 ${won(x.want)}, 통장 ${won(x.got)}, 차이 ${won(x.got - x.want)}`);
  } else if (b.order) out.push('- 잔액 흐름: 모든 줄이 앞 잔액 + 입금 − 출금과 맞아요 ✓');
  if (b.curs.length) out.push(`- **외화**: ${b.curs.map(mdCell).join(', ')} 통장이 섞여 있어요. ERP 쉬운 화면 '돈 기록'에서 통화를 골라 외화 금액과 환율로 적어요.`);
  out.push('- ERP 쉬운 화면에 이미 적은 돈과 같은 줄은 ERP에 통장을 올릴 때 경고 전표로 따로 두고 확인받아요.');
  return out;
}

function buildSummary(r) {
  const lines = linesOf(r.text);
  const out = [];
  const bits = [KIND_NAME[r.kind] || r.kind];
  if (r.meta.pages) bits.push(`${r.meta.pages}쪽${r.meta.readPages < r.meta.pages ? `(앞 ${r.meta.readPages}쪽만 읽음)` : ''}`);
  if (r.meta.sheets) bits.push(`시트 ${r.meta.sheets}개`);
  bits.push(`글 ${r.text.replace(/\s/g, '').length.toLocaleString()}자`);
  if (r.tables.length) bits.push(`표 ${r.tables.length}개`);
  if (r.meta.encoding && r.meta.encoding !== 'UTF-8') bits.push(`글자 코드 ${r.meta.encoding}`);
  const meta = bits.join(' · ');

  if (r.meta.scanned) {
    out.push('**글자가 없는 PDF예요.** 스캔한 그림이라 이 PC에서는 글을 읽지 못했어요. 글자 인식(OCR)이 된 PDF로 다시 넣어 주세요.');
    return { meta, markdown: out.join('\n') };
  }

  const proseOn = !r.meta.allTable; // 글 전체가 표(CSV)면 문장 요약은 건너뜀
  const title = (r.headings.find((h) => h.level === 1) || {}).text || (r.kind === 'xlsx' || !proseOn ? '' : (lines[0] || '').split('\t')[0]);
  const headSet = new Set([title, ...r.headings.map((h) => h.text)]);
  out.push('### 요약 (이 PC에서 뽑은 것)');
  if (title) out.push(`- **제목:** ${mdCell(title)}`);
  if (r.kind === 'xlsx' && r.meta.sheetNames) out.push(`- **시트:** ${r.meta.sheetNames.map(mdCell).join(', ')}`);
  const subs = r.headings.filter((h) => h.level >= 2).map((h) => h.text);
  if (subs.length) out.push(`- **소제목 ${subs.length}개:** ${subs.slice(0, 8).map(mdCell).join(' · ')}${subs.length > 8 ? ' …' : ''}`);
  const prose = (proseOn ? lines : []).filter((l) => !l.includes('\t') && !headSet.has(l) && l.length >= 8 && !isNum(l) && !/^\[.*\]$/.test(l)).slice(0, 3);
  if (prose.length) out.push(`- **앞부분:** ${prose.map((s) => mdCell(s.replace(/^-\s*/, ''))).join(' / ')}`);

  const dates = [];
  for (const l of proseOn ? lines : []) {
    if (DATE_RE.test(l) && !l.includes('\t') && !dates.includes(l)) dates.push(l);
    if (dates.length >= 5) break;
  }
  if (dates.length) {
    out.push('', '**날짜·기한**');
    for (const d of dates) out.push(`- ${mdCell(d.replace(/^-\s*/, ''))}`);
  }

  const todos = (proseOn ? lines : []).filter((l) => !l.includes('\t') && TODO_RE.test(l) && l.length <= 120 && !dates.includes(l) && !headSet.has(l)).slice(0, 5);
  if (todos.length) {
    out.push('', '**할 일로 보이는 것**');
    for (const t of todos) out.push(`- ${mdCell(t.replace(/^-\s*/, ''))}`);
  }

  if (!r.tables.length) {
    const amounts = [];
    for (const l of lines) for (const m of l.matchAll(AMOUNT_RE)) amounts.push({ v: NUM(m[1]) * (m[2] === '만원' ? 1e4 : m[2] === '억원' ? 1e8 : 1), raw: m[0], line: l });
    if (amounts.length) {
      amounts.sort((a, b) => b.v - a.v);
      out.push('', '**금액**');
      for (const a of amounts.slice(0, 4)) out.push(`- ${mdCell(a.raw)}: ${mdCell(a.line.replace(/^-\s*/, ''))}`);
    }
  }

  for (const t of r.tables.slice(0, 3)) { const b = bankCheck(t); if (b) out.push(...bankCheckMd(b, t.name)); }

  if (r.tables.length) {
    out.push('', `**표 ${r.tables.length}개**`);
    for (const t of r.tables.slice(0, 3)) {
      const st = tableStats(t);
      const sums = st.stats.slice(0, 4).map((s) => (BALANCE_RE.test(s.col) ? `${mdCell(s.col)} 마지막 ${won(s.last)}` : /합계|계$/.test(s.col) ? `${mdCell(s.col)} ${won(s.sum)}` : `${mdCell(s.col)} 합계 ${won(s.sum)}`)).join(', ');
      out.push('', `**${mdCell(t.name)}**${t.caption ? ` (${mdCell(t.caption)})` : ''} · ${st.rows}줄 × ${st.cols}칸${sums ? ` · ${sums}` : ''}`);
      const show = t.rows.slice(0, 9);
      if (show.length >= 2) {
        out.push(`| ${show[0].map(mdCell).join(' | ')} |`);
        out.push(`| ${show[0].map(() => '---').join(' | ')} |`);
        for (const row of show.slice(1)) out.push(`| ${row.map((c) => mdCell(pretty(c))).join(' | ')} |`);
        if (t.rows.length > show.length) out.push(`(나머지 ${t.rows.length - show.length}줄은 [표 → 엑셀]에)`);
      }
    }
    if (r.tables.length > 3) out.push('', `(표 ${r.tables.length - 3}개 더 있어요. [표 → 엑셀]로 모두 저장)`);
  }
  return { meta, markdown: out.join('\n') };
}

// ---------- 들어오는 곳 ----------
async function analyze(name, buf) {
  const kind = kindOf(name);
  if (!kind) return { ok: false, message: '엑셀(.xlsx)·워드(.docx)·PDF·글(.txt·.csv) 파일만 읽어요.' };
  if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, message: '빈 파일이에요.' };
  const real = sniff(buf);
  if ((kind === 'xlsx' || kind === 'docx') && real !== 'zip') return { ok: false, message: '확장자와 내용이 맞지 않아요(옛 .xls·.doc 형식이면 새 형식으로 저장해 주세요).' };
  if (kind === 'pdf' && real !== 'pdf') return { ok: false, message: 'PDF 파일이 아니에요.' };
  let r;
  try {
    if (kind === 'xlsx') r = readXlsx(buf);
    else if (kind === 'docx') r = readDocx(buf);
    else if (kind === 'pdf') r = await readPdf(buf);
    else r = readText(buf, kind);
  } catch (err) {
    return { ok: false, message: err.message || String(err) };
  }
  const base = { ok: true, id: crypto.randomUUID(), name: path.basename(String(name)).slice(0, 200), kind, text: String(r.text || '').slice(0, MAX_TEXT), tables: r.tables || [], headings: r.headings || [], meta: r.meta || {} };
  const s = buildSummary(base);
  return { ...base, metaText: s.meta, markdown: s.markdown };
}

function publicResult(r) {
  return { ok: true, id: r.id, name: r.name, kind: r.kind, meta: r.metaText, markdown: r.markdown, tableCount: r.tables.length };
}

// AI로 보낼 글(표는 탭 나눔). 주민·카드번호 가리기는 부르는 쪽(main.js)에서
function textForAi(r, max = 20000) {
  return String(r.text || '').slice(0, max);
}

module.exports = { analyze, publicResult, textForAi, kindOf, readXlsx, readDocx, readText, decodeText, parseDelimited, shapeTable, linesFromItems, tablesFromLines, tableStats, buildSummary, bankCheck };
