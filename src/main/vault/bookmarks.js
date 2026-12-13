'use strict';
// 북마크: 나무 구조(폴더·주소), 표준 북마크 HTML(크롬·엣지·웨일·파이어폭스가 내보내는 형식) 읽기·쓰기,
// PC에 설치된 크롬 계열 브라우저의 Bookmarks(JSON) 파일 읽기.
// 여기 있는 함수는 파일·화면을 모른다(시험하기 쉽게). 저장은 store.js, 화면은 vault 창이 맡는다.

const crypto = require('node:crypto');

const MAX_ITEMS = 20000; // 한 번에 다루는 북마크 수 상한
const MAX_DEPTH = 24;
const MAX_TITLE = 300;
const MAX_URL = 4000;

const newId = () => crypto.randomBytes(6).toString('hex');

function emptyTree() {
  return { version: 1, root: { id: 'root', type: 'folder', title: '북마크', children: [] } };
}

// 북마크로 둘 수 있는 주소만(http·https). javascript:, file:, data:, place: 같은 것은 버린다.
function cleanUrl(u) {
  const s = String(u || '').trim();
  if (!s || s.length > MAX_URL) return null;
  try {
    const p = new URL(s);
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : null;
  } catch {
    return null;
  }
}

function cleanTitle(t, fallback = '') {
  const s = String(t == null ? '' : t).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (s || fallback).slice(0, MAX_TITLE);
}

function folder(title, children = [], addDate = null) {
  return { id: newId(), type: 'folder', title: cleanTitle(title, '이름 없는 폴더'), addDate, children };
}

function bookmark(title, url, addDate = null) {
  const u = cleanUrl(url);
  if (!u) return null;
  return { id: newId(), type: 'url', title: cleanTitle(title, u), url: u, addDate };
}

// ---------- 나무 다루기 ----------

function walk(node, fn, parent = null, depth = 0) {
  if (fn(node, parent, depth) === false) return false;
  if (node.type === 'folder') {
    for (const c of node.children) if (walk(c, fn, node, depth + 1) === false) return false;
  }
  return true;
}

function find(tree, id) {
  let hit = null;
  walk(tree.root, (n, parent) => {
    if (n.id === id) {
      hit = { node: n, parent };
      return false;
    }
    return true;
  });
  return hit;
}

function count(node) {
  let urls = 0;
  let folders = 0;
  walk(node, (n) => {
    if (n.type === 'url') urls++;
    else if (n !== node) folders++;
  });
  return { urls, folders };
}

function findByUrl(tree, url) {
  const u = cleanUrl(url);
  if (!u) return [];
  const out = [];
  walk(tree.root, (n) => {
    if (n.type === 'url' && n.url === u) out.push(n);
  });
  return out;
}

function addBookmark(tree, { title, url, parentId = 'root' }) {
  const b = bookmark(title, url, Date.now());
  if (!b) throw new Error('북마크로 둘 수 없는 주소예요 (http·https만 돼요)');
  const p = find(tree, parentId);
  const target = p && p.node.type === 'folder' ? p.node : tree.root;
  if (count(tree.root).urls >= MAX_ITEMS) throw new Error('북마크가 너무 많아요');
  target.children.push(b);
  return b;
}

function addFolder(tree, { title, parentId = 'root' }) {
  const p = find(tree, parentId);
  const target = p && p.node.type === 'folder' ? p.node : tree.root;
  const f = folder(title, [], Date.now());
  target.children.push(f);
  return f;
}

function update(tree, id, { title, url }) {
  const hit = find(tree, id);
  if (!hit || id === 'root') throw new Error('북마크를 찾지 못했어요');
  const n = hit.node;
  if (title !== undefined) n.title = cleanTitle(title, n.type === 'url' ? n.url : '이름 없는 폴더');
  if (url !== undefined && n.type === 'url') {
    const u = cleanUrl(url);
    if (!u) throw new Error('주소를 확인해 주세요 (http·https만 돼요)');
    n.url = u;
  }
  return n;
}

function remove(tree, id) {
  const hit = find(tree, id);
  if (!hit || !hit.parent) return false;
  hit.parent.children = hit.parent.children.filter((c) => c.id !== id);
  return true;
}

// 같은 폴더 안에서 한 칸 위·아래로, 또는 다른 폴더로 옮긴다.
function move(tree, id, { dir, toFolderId }) {
  const hit = find(tree, id);
  if (!hit || !hit.parent) return false;
  const list = hit.parent.children;
  const i = list.indexOf(hit.node);
  if (toFolderId) {
    const dest = find(tree, toFolderId);
    if (!dest || dest.node.type !== 'folder') return false;
    let inside = false; // 폴더를 제 안으로 옮기지 않게
    walk(hit.node, (n) => {
      if (n.id === toFolderId) inside = true;
    });
    if (inside) return false;
    list.splice(i, 1);
    dest.node.children.push(hit.node);
    return true;
  }
  const j = dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= list.length) return false;
  [list[i], list[j]] = [list[j], list[i]];
  return true;
}

// 화면용 평평한 목록(들여쓰기 깊이 포함)
function flatten(tree) {
  const out = [];
  walk(tree.root, (n, parent, depth) => {
    if (n === tree.root) return true;
    out.push({ id: n.id, type: n.type, title: n.title, url: n.url || null, depth: depth - 1, parentId: parent ? parent.id : null });
    return true;
  });
  return out;
}

// 저장된 파일을 읽을 때 모양이 망가졌으면 고쳐서 받는다.
function sanitizeTree(raw) {
  const t = emptyTree();
  if (!raw || !raw.root || !Array.isArray(raw.root.children)) return t;
  let n = 0;
  const fix = (node, depth) => {
    if (n >= MAX_ITEMS || depth > MAX_DEPTH || !node) return null;
    if (node.type === 'folder' && Array.isArray(node.children)) {
      const f = { id: String(node.id || newId()), type: 'folder', title: cleanTitle(node.title, '이름 없는 폴더'), addDate: node.addDate || null, children: [] };
      for (const c of node.children) {
        const x = fix(c, depth + 1);
        if (x) f.children.push(x);
      }
      return f;
    }
    const u = cleanUrl(node.url);
    if (node.type !== 'url' || !u) return null;
    n++;
    return { id: String(node.id || newId()), type: 'url', title: cleanTitle(node.title, u), url: u, addDate: node.addDate || null };
  };
  for (const c of raw.root.children) {
    const x = fix(c, 1);
    if (x) t.root.children.push(x);
  }
  return t;
}

// ---------- 표준 북마크 HTML ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') {
      const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      try {
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
      } catch {
        return m;
      }
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, k) ? ENTITIES[k] : m;
  });
}
const stripTags = (s) => String(s).replace(/<[^>]*>/g, '');

function attr(tagText, name) {
  const re = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tagText);
  if (!m) return null;
  return decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
}

const toMs = (sec) => {
  const n = Number(sec);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : null;
};

// 표준 북마크 HTML을 읽어 폴더 하나로 돌려준다. 이상한 주소·지나친 깊이는 버린다.
function parseBookmarkHtml(html) {
  const src = String(html || '');
  if (src.length > 30 * 1024 * 1024) throw new Error('파일이 너무 커요');
  if (!/<dl/i.test(src) || !/<a\s/i.test(src)) throw new Error('북마크 HTML 파일이 아닌 것 같아요');
  const root = folder('가져온 북마크');
  const stack = [root];
  let pending = null; // 바로 다음 <DL>이 속할 폴더
  let started = false;
  let urls = 0;
  let skipped = 0;
  // 간단한 토큰 읽기: <DL>, </DL>, <H3 ...>제목</H3>, <A ...>제목</A>
  const tokenRe = /<\/dl\s*>|<dl\b[^>]*>|<h3\b([^>]*)>([\s\S]*?)<\/h3\s*>|<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let m;
  while ((m = tokenRe.exec(src))) {
    const tok = m[0];
    if (/^<\/dl/i.test(tok)) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (/^<dl/i.test(tok)) {
      if (!started) {
        started = true; // 맨 바깥 DL은 root
        pending = null;
        continue;
      }
      if (pending && stack.length < MAX_DEPTH) {
        stack.push(pending);
      } else {
        stack.push(stack[stack.length - 1]); // 짝 맞추기용
      }
      pending = null;
      continue;
    }
    const top = stack[stack.length - 1];
    if (m[2] !== undefined) {
      // 폴더
      const f = folder(decodeEntities(stripTags(m[2])), [], toMs(attr(` ${m[1]}`, 'add_date')));
      if (attr(` ${m[1]}`, 'personal_toolbar_folder') === 'true' && !f.title) f.title = '북마크바';
      top.children.push(f);
      pending = f;
      continue;
    }
    if (m[4] !== undefined) {
      if (urls >= MAX_ITEMS) {
        skipped++;
        continue;
      }
      const b = bookmark(decodeEntities(stripTags(m[4])), attr(` ${m[3]}`, 'href'), toMs(attr(` ${m[3]}`, 'add_date')));
      if (b) {
        top.children.push(b);
        urls++;
      } else skipped++;
    }
  }
  return { folder: root, urls, skipped };
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 표준 북마크 HTML로 쓰기. 크롬·엣지·웨일·파이어폭스에서 "북마크 가져오기 → HTML 파일"로 읽힌다.
function toBookmarkHtml(tree) {
  const lines = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- This is an automatically generated file.',
    '     It will be read and overwritten.',
    '     DO NOT EDIT! -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
  ];
  const sec = (ms) => (ms ? ` ADD_DATE="${Math.floor(ms / 1000)}"` : '');
  const write = (node, indent) => {
    const pad = '    '.repeat(indent);
    for (const c of node.children) {
      if (c.type === 'folder') {
        lines.push(`${pad}<DT><H3${sec(c.addDate)}>${esc(c.title)}</H3>`);
        lines.push(`${pad}<DL><p>`);
        write(c, indent + 1);
        lines.push(`${pad}</DL><p>`);
      } else {
        lines.push(`${pad}<DT><A HREF="${esc(c.url)}"${sec(c.addDate)}>${esc(c.title)}</A>`);
      }
    }
  };
  write(tree.root, 1);
  lines.push('</DL><p>');
  return lines.join('\n') + '\n';
}

// ---------- 크롬 계열 Bookmarks(JSON) 파일 ----------

// 크롬 시각: 1601-01-01부터 마이크로초
function chromeTimeToMs(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = Math.round(n / 1000 - 11644473600000);
  return ms > 0 ? ms : null;
}

function parseChromeBookmarks(jsonText, label = '브라우저') {
  let data;
  try {
    data = JSON.parse(String(jsonText || ''));
  } catch {
    throw new Error('북마크 파일을 읽지 못했어요');
  }
  if (!data || !data.roots) throw new Error('북마크 파일 형식이 아니에요');
  let urls = 0;
  let skipped = 0;
  const conv = (node, depth) => {
    if (!node || depth > MAX_DEPTH) return null;
    if (node.type === 'folder' || Array.isArray(node.children)) {
      const f = folder(node.name, [], chromeTimeToMs(node.date_added));
      for (const c of node.children || []) {
        const x = conv(c, depth + 1);
        if (x) f.children.push(x);
      }
      return f;
    }
    if (urls >= MAX_ITEMS) {
      skipped++;
      return null;
    }
    const b = bookmark(node.name, node.url, chromeTimeToMs(node.date_added));
    if (b) urls++;
    else skipped++;
    return b;
  };
  const root = folder(label);
  const names = { bookmark_bar: '북마크바', other: '기타 북마크', synced: '모바일 북마크' };
  for (const key of ['bookmark_bar', 'other', 'synced']) {
    const r = data.roots[key];
    if (!r) continue;
    const f = conv(r, 1);
    if (f && f.children.length) {
      f.title = names[key];
      root.children.push(f);
    }
  }
  return { folder: root, urls, skipped };
}

// 가져온 폴더를 나무에 붙인다. 이미 있는 주소는 빼고, 비게 된 폴더도 뺀다.
function mergeImported(tree, imported, { title } = {}) {
  const have = new Set();
  walk(tree.root, (n) => {
    if (n.type === 'url') have.add(n.url);
  });
  let added = 0;
  let dup = 0;
  const prune = (f) => {
    f.children = f.children.filter((c) => {
      if (c.type === 'folder') {
        prune(c);
        return c.children.length > 0;
      }
      if (have.has(c.url)) {
        dup++;
        return false;
      }
      have.add(c.url);
      added++;
      return true;
    });
  };
  const copy = sanitizeTree({ root: { children: [imported] } }).root.children[0] || folder(title || '가져온 북마크');
  prune(copy);
  if (title) copy.title = cleanTitle(title);
  copy.addDate = Date.now();
  if (count(tree.root).urls + added > MAX_ITEMS) throw new Error('북마크가 너무 많아요');
  if (added) tree.root.children.push(copy);
  return { added, dup, folderId: added ? copy.id : null };
}

// 다른 브라우저의 '북마크바'(즐겨찾기 모음) 폴더 이름
const BAR_RE = /^(북마크\s*바|북마크\s*표시줄|bookmarks\s*(bar|toolbar)|즐겨찾기\s*(모음|표시줄)|favorites\s*bar)$/i;

// 가져온 폴더 안에서 북마크바 폴더를 찾는다(맨 위 또는 한 단계 아래).
function findBarFolder(imported) {
  for (const c of imported.children || []) if (c.type === 'folder' && BAR_RE.test(c.title)) return { parent: imported, node: c };
  for (const c of imported.children || []) {
    if (c.type !== 'folder') continue;
    for (const d of c.children || []) if (d.type === 'folder' && BAR_RE.test(d.title)) return { parent: c, node: d };
  }
  return null;
}

// 가져오기(0.6.3): 북마크바에 있던 것은 탭 위 북마크 줄(나무의 맨 위)로, 나머지는 날짜 폴더로.
function mergeImportedWithBar(tree, imported, { title } = {}) {
  const copy = sanitizeTree({ root: { children: [imported] } }).root.children[0] || folder(title || '가져온 북마크');
  const hit = findBarFolder(copy);
  let barAdded = 0;
  let barDup = 0;
  if (hit) {
    hit.parent.children = hit.parent.children.filter((c) => c !== hit.node);
    const have = new Set();
    walk(tree.root, (n) => {
      if (n.type === 'url') have.add(n.url);
    });
    const keep = (f) => {
      f.children = f.children.filter((c) => {
        if (c.type === 'folder') {
          keep(c);
          return c.children.length > 0;
        }
        if (have.has(c.url)) {
          barDup++;
          return false;
        }
        have.add(c.url);
        barAdded++;
        return true;
      });
    };
    keep(hit.node);
    if (count(tree.root).urls + barAdded > MAX_ITEMS) throw new Error('북마크가 너무 많아요');
    tree.root.children.push(...hit.node.children);
  }
  const rest = mergeImported(tree, copy, { title });
  return { added: rest.added + barAdded, dup: rest.dup + barDup, bar: barAdded, folderId: rest.folderId };
}

// 탭 위 북마크 줄에 놓을 것: 나무 맨 위의 북마크와 폴더
function barItems(tree, max = 200) {
  return (tree.root.children || []).slice(0, max).map((n) => ({ id: n.id, type: n.type, title: n.title, url: n.type === 'url' ? n.url : null, count: n.type === 'folder' ? count(n).urls : 0 }));
}

module.exports = {
  BAR_RE,
  findBarFolder,
  mergeImportedWithBar,
  barItems,
  emptyTree,
  sanitizeTree,
  cleanUrl,
  addBookmark,
  addFolder,
  update,
  remove,
  move,
  find,
  findByUrl,
  flatten,
  count,
  parseBookmarkHtml,
  toBookmarkHtml,
  parseChromeBookmarks,
  chromeTimeToMs,
  mergeImported,
  MAX_ITEMS,
};
