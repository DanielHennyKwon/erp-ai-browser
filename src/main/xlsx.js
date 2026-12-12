'use strict';
// 표 자료를 엑셀(.xlsx) 파일로 만든다. 바깥 라이브러리 없이 Node 기본 기능(zlib)만 쓴다.
// 칸은 모두 "글자" 또는 "숫자"로만 쓴다. 수식은 만들지 않으므로 '='로 시작하는 칸도 글자 그대로 들어간다.

const zlib = require('node:zlib');

const MAX_ROWS = 10000;
const MAX_COLS = 100;
const MAX_CELL = 2000;

// ---------- 숫자 읽기 ----------
// "1,234,000", "-12,000원", "(5,000)", "△3,000", "12.5" 는 숫자로. 날짜·전화번호·사업자번호·코드·0으로 시작하는 번호는 글자로 둔다.
function toNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  let s = String(raw == null ? '' : raw).replace(/ /g, ' ').trim();
  if (!s || s.length > 30) return null;
  let neg = false;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) { neg = true; s = paren[1].trim(); }
  s = s.replace(/^₩\s*/, '').replace(/\s*원$/, '').trim();
  if (/^[-−△▲]/.test(s)) {
    if (s[0] === '▲') return null; // ▲는 '증가' 표시로도 써서 숫자로 바꾸지 않는다
    if (neg) return null;
    neg = true;
    s = s.slice(1).trim();
  } else if (s[0] === '+') {
    s = s.slice(1).trim();
  }
  let ok = false;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) ok = true; // 천 단위 쉼표
  else if (/^(0|[1-9]\d{0,8})(\.\d+)?$/.test(s)) ok = true; // 쉼표 없는 수는 9자리까지만 (사업자·계좌번호 보호)
  else if (/^0\.\d+$/.test(s)) ok = true;
  if (!ok) return null;
  const n = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

// ---------- 마크다운 표 읽기 (AI 답 속 표) ----------
function parseMarkdownTables(md) {
  const lines = String(md || '').split(/\r?\n/);
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]*)`/g, '$1'));
  const out = [];
  let lastHeading = '';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const h = /^#{1,6}\s+(.*)/.exec(l);
    if (h) { lastHeading = h[1].replace(/\*\*/g, '').trim(); continue; }
    if (/^\s*\|/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const rows = [cells(l)];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
      i--;
      out.push({ name: lastHeading || `표 ${out.length + 1}`, rows });
    }
  }
  return out;
}

// ---------- 시트 이름 ----------
function sheetNames(names) {
  const used = new Set();
  return names.map((n, i) => {
    let base = String(n || '').replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28) || `표 ${i + 1}`;
    if (/^'|'$/.test(base)) base = base.replace(/^'+|'+$/g, '') || `표 ${i + 1}`;
    let name = base;
    let k = 2;
    while (used.has(name.toLowerCase())) name = `${base.slice(0, 26)} ${k++}`;
    used.add(name.toLowerCase());
    return name;
  });
}

// ---------- XML ----------
const xmlEsc = (s) => String(s)
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// 화면 폭: 한글 등 넓은 글자는 2칸으로 센다.
function textWidth(s) {
  let w = 0;
  for (const ch of String(s)) w += ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
  return w;
}

// rows: 문자열 2차원 배열. 첫 줄은 머리글로 굵게, 틀 고정.
function sheetXml(rows, { header = true } = {}) {
  const R = rows.slice(0, MAX_ROWS).map((r) => (Array.isArray(r) ? r : []).slice(0, MAX_COLS));
  const ncol = Math.max(1, ...R.map((r) => r.length));
  const widths = new Array(ncol).fill(6);
  let body = '';
  R.forEach((row, ri) => {
    let cs = '';
    for (let ci = 0; ci < row.length; ci++) {
      const v = row[ci];
      const text = v == null ? '' : String(v).slice(0, MAX_CELL);
      if (text === '' && typeof v !== 'number') continue;
      const ref = `${colName(ci)}${ri + 1}`;
      const isHead = header && ri === 0;
      const num = isHead ? null : toNumber(v);
      if (num != null) {
        const style = Number.isInteger(num) ? 2 : 3;
        cs += `<c r="${ref}" s="${style}"><v>${num}</v></c>`;
        widths[ci] = Math.max(widths[ci], textWidth(num.toLocaleString('en-US')) + 2);
      } else {
        cs += `<c r="${ref}" t="inlineStr" s="${isHead ? 1 : 4}"><is><t xml:space="preserve">${xmlEsc(text)}</t></is></c>`;
        widths[ci] = Math.max(widths[ci], Math.min(60, textWidth(text) + 2));
      }
    }
    body += `<row r="${ri + 1}">${cs}</row>`;
  });
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, w)}" customWidth="1"/>`).join('');
  const pane = header && R.length > 1
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `${pane}<cols>${cols}</cols><sheetData>${body}</sheetData></worksheet>`;
}

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.##"/></numFmts>' +
  '<fonts count="2"><font><sz val="10"/><name val="맑은 고딕"/><family val="3"/><charset val="129"/></font>' +
  '<font><b/><sz val="10"/><name val="맑은 고딕"/><family val="3"/><charset val="129"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F2"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
  '<border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right>' +
  '<top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="5">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
  '<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

// tables: [{name, rows}] → xlsx 파일 내용(Buffer). 표 하나가 시트 하나.
function buildXlsx(tables, { title = '' } = {}) {
  const list = (tables || []).filter((t) => t && Array.isArray(t.rows) && t.rows.length);
  if (!list.length) throw new Error('엑셀로 만들 표가 없습니다.');
  const names = sheetNames(list.map((t) => t.name));
  const files = [];
  const add = (name, text) => files.push({ name, data: Buffer.from(text, 'utf8') });
  add('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
    '</Types>');
  add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '</Relationships>');
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  add('docProps/core.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${xmlEsc(String(title).slice(0, 200))}</dc:title><dc:creator>ERP AI Browser</dc:creator>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`);
  add('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${names.map((n, i) => `<sheet name="${xmlEsc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  add('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    '</Relationships>');
  add('xl/styles.xml', STYLES);
  list.forEach((t, i) => add(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(t.rows, { header: t.header !== false })));
  return zip(files);
}

// ---------- zip (압축 방식 deflate) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  // 파일 안 시각은 1980-01-01 고정(내용과 무관)
  const dosTime = 0;
  const dosDate = (0 << 9) | (1 << 5) | 1;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const comp = zlib.deflateRawSync(f.data);
    const crc = crc32(f.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(f.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

module.exports = { buildXlsx, toNumber, parseMarkdownTables, sheetNames, crc32 };
