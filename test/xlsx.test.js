'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { buildXlsx, toNumber, parseMarkdownTables, sheetNames, crc32 } = require('../src/main/xlsx');
const { defaultFileName } = require('../src/main/tables');

test('toNumber: 금액은 숫자로, 번호·날짜는 글자로', () => {
  assert.equal(toNumber('1,234,000'), 1234000);
  assert.equal(toNumber('-12,000원'), -12000);
  assert.equal(toNumber('(5,000)'), -5000);
  assert.equal(toNumber('△3,000'), -3000);
  assert.equal(toNumber('₩ 9,900'), 9900);
  assert.equal(toNumber('12.5'), 12.5);
  assert.equal(toNumber('0'), 0);
  assert.equal(toNumber('2026-12-01'), null);
  assert.equal(toNumber('010-1234-5678'), null);
  assert.equal(toNumber('1234567890'), null); // 사업자등록번호
  assert.equal(toNumber('110123456789'), null); // 계좌번호
  assert.equal(toNumber('00123'), null); // 0으로 시작하는 코드
  assert.equal(toNumber('12.5%'), null);
  assert.equal(toNumber('▲1,000'), null);
  assert.equal(toNumber('=SUM(A1)'), null);
  assert.equal(toNumber(''), null);
});

test('parseMarkdownTables: AI 답 속 표를 소제목 이름으로 읽는다', () => {
  const md = '## 비교 결과\n\n| 항목 | 웹 | ERP |\n|---|---:|---:|\n| **매출** | 1,000 | 900 |\n| 비용 | 10 | 10 |\n\n글\n\n| a | b |\n| --- | --- |\n| 1 | 2 |';
  const t = parseMarkdownTables(md);
  assert.equal(t.length, 2);
  assert.equal(t[0].name, '비교 결과');
  assert.deepEqual(t[0].rows, [['항목', '웹', 'ERP'], ['매출', '1,000', '900'], ['비용', '10', '10']]);
  assert.equal(t[1].name, '비교 결과');
  assert.equal(parseMarkdownTables('표 없음').length, 0);
});

test('sheetNames: 엑셀 금지 글자·길이·겹침 정리', () => {
  assert.deepEqual(sheetNames(['a/b', 'a/b', '', 'x'.repeat(40)]), ['a b', 'a b 2', '표 3', 'x'.repeat(28)]);
});

test('defaultFileName: 화면 제목과 한국 날짜', () => {
  assert.equal(defaultFileName('거래처 / 잔액', new Date('2026-12-12T20:00:00Z')), '거래처_잔액_표_20261213.xlsx');
  assert.equal(defaultFileName('', new Date('2026-12-12T00:00:00Z')), '표_표_20261212.xlsx');
});

// zip을 풀어 파일 이름 → 내용
function unzip(buf) {
  const out = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const crc = buf.readUInt32LE(i + 14);
    const csize = buf.readUInt32LE(i + 18);
    const nlen = buf.readUInt16LE(i + 26);
    const name = buf.slice(i + 30, i + 30 + nlen).toString('utf8');
    const data = zlib.inflateRawSync(buf.slice(i + 30 + nlen, i + 30 + nlen + csize));
    assert.equal(crc32(data), crc, `crc ${name}`);
    out[name] = data.toString('utf8');
    i += 30 + nlen + csize;
  }
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50);
  return out;
}

test('buildXlsx: 시트마다 표, 숫자는 숫자 칸, 수식은 만들지 않음', () => {
  const buf = buildXlsx([
    { name: '거래처 잔액', rows: [['거래처', '잔액', '사업자번호'], ['누리<출판>', '1,500,000', '1234567890'], ['=cmd|x', '(2,000)', '']] },
    { name: '거래처 잔액', rows: [['a', 'b'], ['1.5', 'x']] },
  ], { title: '테스트' });
  const f = unzip(buf);
  assert.ok(f['[Content_Types].xml'].includes('sheet2.xml'));
  assert.ok(f['xl/workbook.xml'].includes('name="거래처 잔액"') && f['xl/workbook.xml'].includes('name="거래처 잔액 2"'));
  const s1 = f['xl/worksheets/sheet1.xml'];
  assert.ok(s1.includes('<c r="B2" s="2"><v>1500000</v></c>'));
  assert.ok(s1.includes('<c r="B3" s="2"><v>-2000</v></c>'));
  assert.ok(s1.includes('누리&lt;출판&gt;'));
  assert.ok(s1.includes('<t xml:space="preserve">1234567890</t>'));
  assert.ok(s1.includes('<t xml:space="preserve">=cmd|x</t>'));
  assert.ok(!s1.includes('<f>'));
  assert.ok(s1.includes('state="frozen"'));
  assert.ok(f['xl/worksheets/sheet2.xml'].includes('<c r="A2" s="3"><v>1.5</v></c>'));
  assert.throws(() => buildXlsx([]), /표가 없습니다/);
});
