'use strict';
// 세무 실무 모듈(1.0): 홈택스 세목별 신고 절차 도움말(옆 창)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../src/main/hometax-help');
const B = require('../scripts/build-hometax-help');

const SIX = [
  ['yangdo', '양도소득세'],
  ['sangsok', '상속세'],
  ['jeungyeo', '증여세'],
  ['vat', '부가가치세'],
  ['income', '종합소득세'],
  ['corp', '법인세'],
];
const checks = (s) => (String(s).match(/확인 필요/g) || []).length;

test('세목 6개 도움말이 모두 나옴(양도·상속·증여·부가·종소·법인)', () => {
  const ids = H.list().filter((x) => x.tax).map((x) => x.id);
  assert.deepEqual(ids, SIX.map((x) => x[0]));
  let shown = 0;
  for (const [id, name] of SIX) {
    const h = H.get(id);
    assert.ok(h, `${name} 도움말`);
    assert.equal(h.name, name);
    assert.match(h.markdown, new RegExp(`## ${name}`), `${name} 제목`);
    assert.match(h.markdown, /홈택스 메뉴 경로/, `${name} 메뉴 경로`);
    assert.match(h.markdown, /기한/, `${name} 기한`);
    assert.match(h.markdown, /세금신고 →|소득세 신고하기/, `${name} 진입 경로`);
    shown++;
  }
  assert.equal(shown, 6);
  assert.ok(H.get('common'), '공통 절차도 함께');
  assert.equal(H.get('nope'), null);
});

test('원자료의 확인 필요 표시가 도움말에 그대로 남음', () => {
  let total = 0;
  for (const it of H.DATA.items) {
    assert.equal(checks(it.markdown), it.checks, `${it.name}: 만들 때 센 개수와 같음`);
    assert.ok(checks(H.get(it.id).markdown) >= it.checks, `${it.name}: 화면에 보이는 도움말에도`);
    total += it.checks;
  }
  assert.equal(total, 14, '01~07장의 확인 필요 14개');
  assert.match(H.get('yangdo').markdown, /\[메뉴 이름 확인 필요\]/);
  assert.match(H.get('corp').markdown, /\| 변환신고\(회계프로그램 파일\) \| \[확인 필요\] \|/);
});

test('도움말은 안내만: 로그인·제출·납부·이체·전자서명은 직접', () => {
  for (const [id] of SIX) {
    const md = H.get(id).markdown;
    assert.ok(md.startsWith(H.SAFETY));
    assert.match(md, /로그인·신고서 제출·세금 납부·이체·전자서명은 브라우저와 AI가 하지 않으니/);
    assert.ok(!/https?:\/\//.test(md), '주소는 넣지 않음');
    assert.match(md, /출처: 홈택스 세목별 신고 루틴·메뉴 정리/);
  }
});

test('정리본 → 도움말 만들기: 주소만 빼고 확인 필요 표시는 지킴', () => {
  const md = [
    '# 홈택스', '작성일: 2026-12-13', '## 표기 규칙', '| 표기 | 뜻 |', '|---|---|', '| [확인 필요] | 직접 확인 |', '## 파일 구성',
    ...B.PARTS.map((p) => `# ${p.no}. ${p.name}\n\n## 2. 홈택스 메뉴 경로 [공식]\n출처: 보도자료 https://example.go.kr/a?b=1\n- 경로 [확인 필요]\n## 6. 구현 시 유의할 세목 특성\n1. 메모\n\n---\n`),
    '# 08. 기타 세목', '- [확인 필요] 여기는 넣지 않음',
  ].join('\n');
  const tmp = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'help-')), 'src.md');
  fs.writeFileSync(tmp, md);
  const d = B.build(tmp);
  assert.equal(d.items.length, 7);
  for (const it of d.items) {
    assert.equal(it.checks, 1);
    assert.ok(!it.markdown.includes('https://'));
    assert.match(it.markdown, /알아 둘 세목 특성/);
    assert.ok(!it.markdown.includes('여기는 넣지 않음'));
  }
  assert.match(d.source, /2026-12-13/);
});

test('원자료가 이 PC에 있으면 다시 만들어도 같음(작업 환경에서만)', { skip: !fs.existsSync('/mnt/project-files/docs/입력/홈택스신고_통합본.md') }, () => {
  const d = B.build('/mnt/project-files/docs/입력/홈택스신고_통합본.md');
  assert.deepEqual(d.items.map((x) => [x.id, x.checks, x.markdown.length]), H.DATA.items.map((x) => [x.id, x.checks, x.markdown.length]));
});
