'use strict';
// 세무 실무 모듈(1.0): 홈택스 세목별 신고 정리본(마크다운)에서 옆 창 도움말 자료를 만든다.
// 사용: node scripts/build-hometax-help.js <홈택스신고_통합본.md> [출력 json]
// - 01 공통과 02~07 세목(양도·상속·증여·부가·종소·법인)만 쓴다. 08 이후(기타 세목, 상용 프로그램 비교, 구현 설계)는 넣지 않는다.
// - 글은 원문 그대로 두고, 주소(https://…)만 뺀다. '확인 필요' 표시는 하나도 빼지 않는다(개수를 세어 맞지 않으면 멈춤).
const fs = require('node:fs');
const path = require('node:path');

const PARTS = [
  { no: '01', id: 'common', name: '공통 절차' },
  { no: '02', id: 'yangdo', name: '양도소득세' },
  { no: '03', id: 'sangsok', name: '상속세' },
  { no: '04', id: 'jeungyeo', name: '증여세' },
  { no: '05', id: 'vat', name: '부가가치세' },
  { no: '06', id: 'income', name: '종합소득세' },
  { no: '07', id: 'corp', name: '법인세' },
];
const CHECK_RE = /확인 필요/g;
const count = (s) => (String(s).match(CHECK_RE) || []).length;

function split(md) {
  const out = {};
  const re = /^# (\d{2})\. (.+)$/gm;
  const marks = [];
  let m;
  while ((m = re.exec(md))) marks.push({ no: m[1], title: m[2], at: m.index });
  for (let i = 0; i < marks.length; i++) out[marks[i].no] = { title: marks[i].title, body: md.slice(marks[i].at, i + 1 < marks.length ? marks[i + 1].at : md.length) };
  return out;
}

function clean(body) {
  return body
    .replace(/^# \d{2}\. (.+)$/m, '## $1')
    .replace(/\s*\(?https?:\/\/[^\s)]+\)?/g, '') // 주소만 뺀다
    .replace(/구현 시 유의할 세목 특성/g, '알아 둘 세목 특성')
    .replace(/구현 시 유의할 점/g, '알아 둘 점')
    .replace(/\s*\(구현용\)/g, '')
    .replace(/\s*— 구현 대상 방식/g, '')
    .replace(/\n-{3,}\s*$/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function build(src) {
  const md = fs.readFileSync(src, 'utf8');
  const sec = split(md);
  const legend = (/## 표기 규칙\s*\n([\s\S]*?)\n## /.exec(md) || [])[1] || '';
  const items = [];
  for (const p of PARTS) {
    const s = sec[p.no];
    if (!s) throw new Error(`${p.no}장(${p.name})이 원자료에 없어요`);
    const markdown = clean(s.body);
    const before = count(s.body);
    const after = count(markdown);
    if (before !== after) throw new Error(`${p.name}: 확인 필요 표시가 ${before}개에서 ${after}개로 바뀌었어요`);
    if (/https?:\/\//.test(markdown)) throw new Error(`${p.name}: 주소가 남았어요`);
    items.push({ id: p.id, name: p.name, title: s.title, markdown, checks: after });
  }
  const created = (/작성일:\s*([0-9-]+)/.exec(md) || [])[1] || '';
  return {
    source: `홈택스 세목별 신고 루틴·메뉴 정리(${created}, 국세청 공개 안내문·보도자료·동영상 대본·법령 기준)`,
    legend: legend.trim(),
    items,
  };
}

if (require.main === module) {
  const src = process.argv[2];
  if (!src) {
    console.error('사용: node scripts/build-hometax-help.js <홈택스신고_통합본.md> [출력 json]');
    process.exit(1);
  }
  const out = process.argv[3] || path.join(__dirname, '..', 'src', 'main', 'hometax-help-data.json');
  const data = build(src);
  fs.writeFileSync(out, JSON.stringify(data, null, 1) + '\n');
  for (const it of data.items) console.log(`${it.name}: ${it.markdown.length}자, 확인 필요 ${it.checks}개`);
}

module.exports = { build, clean, split, PARTS };
