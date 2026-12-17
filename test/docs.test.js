'use strict';
// 일반 업무 모듈(1.0): 엑셀·워드·PDF·글 파일을 이 PC에서 읽어 요약과 표 만들기.
// 시험 파일은 test/fixtures/make-docs.py로 만든 것(형식마다 3개, 이름·숫자는 지어낸 것).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const D = require('../src/main/docs');
const { openZip } = require('../src/main/zip-read');

const DIR = path.join(__dirname, 'fixtures', 'docs');
const read = (f) => D.analyze(f, fs.readFileSync(path.join(DIR, f)));
const table = (r, i = 0) => r.tables[i].rows;

// 형식마다 3개: 무엇이 나와야 하는지
const CASES = {
  xlsx: [
    ['xlsx-1-매출.xlsx', (r) => {
      assert.deepEqual(table(r)[0], ['월', '거래처', '공급가액', '부가세', '합계']);
      assert.equal(table(r).length, 5);
      assert.match(r.markdown, /공급가액 합계 7,730,000/);
      assert.match(r.markdown, /합계 8,503,000/);
    }],
    ['xlsx-2-여러시트.xlsx', (r) => {
      assert.equal(r.meta.sheets, 3);
      assert.deepEqual(r.tables.map((t) => t.name), ['거래처', '잔액']);
      assert.deepEqual(table(r, 1)[1], ['가나상사', '500000', '1200000', '900000', '800000'], '수식은 저장된 값으로');
      assert.match(r.markdown, /기말 마지막 0/, '잔액 칸은 더하지 않고 마지막 값');
      assert.match(r.markdown, /분기 마감 전 잔액 확인/);
    }],
    ['xlsx-3-경비_제목줄.xlsx', (r) => {
      assert.equal(r.tables[0].caption, '2026년 12월 경비 정리', '맨 위 제목 줄은 표 이름으로');
      assert.deepEqual(table(r)[0], ['날짜', '항목', '금액', '비고']);
      assert.equal(table(r)[1][0], '2026-12-01', '엑셀 날짜 숫자를 날짜로');
      assert.match(r.markdown, /금액 합계 231,800/);
    }],
  ],
  docx: [
    ['docx-1-회의록.docx', (r) => {
      assert.match(r.markdown, /제목:\*\* 회의록: 연말 결산 준비/);
      assert.match(r.markdown, /소제목 2개:\*\* 결정 사항 · 할 일/);
      assert.match(r.markdown, /12월 20일까지 거래처에 조회서/);
      assert.match(r.text, /^- 재고 실사는/m, '목록 문단은 - 로');
    }],
    ['docx-2-견적서_표.docx', (r) => {
      assert.deepEqual(table(r)[0], ['품목', '수량', '단가', '금액']);
      assert.deepEqual(table(r)[3], ['파일철', '30', '1,500', '45,000']);
      assert.match(r.markdown, /금액 합계 473,000/);
    }],
    ['docx-3-긴안내.docx', (r) => {
      assert.equal(r.headings.filter((h) => h.level === 2).length, 8);
      assert.match(r.markdown, /소제목 8개/);
      assert.deepEqual(table(r)[0], ['서류', '제출처']);
      assert.match(r.markdown, /매월 6일/);
    }],
  ],
  pdf: [
    ['pdf-1-안내문.pdf', (r) => {
      assert.equal(r.meta.pages, 1);
      assert.match(r.markdown, /제목:\*\* 부가가치세 신고 안내/);
      assert.match(r.markdown, /2027년 1월 1일부터 1월 25일까지/, '한글 PDF 글자를 읽음');
    }],
    ['pdf-2-영문2쪽.pdf', (r) => {
      assert.equal(r.meta.pages, 2);
      assert.match(r.text, /Quarterly Report - Page 2/, '두 쪽 모두');
      assert.match(r.markdown, /10,000 USD/);
    }],
    ['pdf-3-견적서_표.pdf', (r) => {
      assert.ok(r.tables.length >= 1, 'PDF 안의 표를 찾음');
      assert.deepEqual(table(r)[0], ['품목', '수량', '단가', '금액']);
      assert.match(r.markdown, /금액 합계 473,000/);
    }],
  ],
  txt: [
    ['txt-1-메모.txt', (r) => {
      assert.match(r.markdown, /제목:\*\* 오늘 할 일/);
      assert.match(r.markdown, /12월 25일까지 원천세/);
      assert.match(r.markdown, /1,200,000원/);
    }],
    ['txt-2-거래내역.csv', (r) => {
      assert.deepEqual(table(r)[0], ['날짜', '적요', '입금', '출금', '잔액']);
      assert.equal(table(r)[2][2], '1,200,000', '따옴표 안의 쉼표');
      assert.match(r.markdown, /입금 합계 4,600,000/);
      assert.match(r.markdown, /잔액 마지막 8,100,000/);
    }],
    ['txt-3-옛한글.txt', (r) => {
      assert.equal(r.meta.encoding, 'EUC-KR(CP949)', '옛 한글 코드도 읽음');
      assert.match(r.markdown, /연말정산 자료 제출/);
      assert.deepEqual(table(r)[0], ['이름', '부서', '제출']);
    }],
  ],
};

let ok = 0;
for (const [fmt, list] of Object.entries(CASES)) {
  test(`${fmt} 시험 파일 3개: 요약과 표`, async () => {
    assert.equal(list.length, 3);
    for (const [f, check] of list) {
      const r = await read(f);
      assert.equal(r.ok, true, `${f}: ${r.message}`);
      assert.match(r.markdown, /### 요약 \(이 PC에서 뽑은 것\)/, `${f}: 요약`);
      assert.ok(r.metaText.length > 0);
      check(r);
      const pub = D.publicResult(r);
      assert.deepEqual(Object.keys(pub).sort(), ['id', 'kind', 'markdown', 'meta', 'name', 'ok', 'tableCount']);
      ok++;
    }
  });
}
test('형식별 성공 수: 4가지 × 3개 = 12개', () => {
  assert.equal(ok, 12);
});

test('모르는 형식·확장자만 바꾼 파일·빈 파일은 읽지 않음', async () => {
  assert.equal((await D.analyze('a.hwp', Buffer.from('x'))).ok, false);
  const fake = await D.analyze('가짜.xlsx', Buffer.from('그냥 글'));
  assert.equal(fake.ok, false);
  assert.match(fake.message, /확장자와 내용이 맞지 않아요/);
  assert.equal((await D.analyze('가짜.pdf', Buffer.from('글'))).ok, false);
  assert.equal((await D.analyze('빈.txt', Buffer.alloc(0))).ok, false);
});

test('글자 없는(스캔) PDF는 그렇다고 알려 줌', async () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
  const r = await D.analyze('스캔.pdf', pdf);
  assert.equal(r.ok, true);
  assert.match(r.markdown, /글자가 없는 PDF/);
});

test('zip 읽기: 압축 풀기 한도(압축 폭탄 막기)', () => {
  // 0만 60MB 넘게 든 항목 하나짜리 zip을 만든다(크기 칸만 크게 적음)
  const name = Buffer.from('big.xml');
  const data = zlib.deflateRawSync(Buffer.alloc(1000));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(70 * 1024 * 1024, 22); local.writeUInt16LE(name.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(70 * 1024 * 1024, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(0, 42);
  const cenOff = local.length + name.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(cenOff, 16);
  const z = openZip(Buffer.concat([local, name, data, cen, name, end]));
  assert.deepEqual(z.names, ['big.xml']);
  assert.throws(() => z.read('big.xml'), /너무 커요/);
});

test('CSV: 따옴표 안의 줄바꿈·쌍따옴표', () => {
  const rows = D.parseDelimited('a,b\n"x,1","줄\n바꿈"\n"say ""hi""",2\n', ',');
  assert.deepEqual(rows, [['a', 'b'], ['x,1', '줄\n바꿈'], ['say "hi"', '2']]);
});

test('AI로 보낼 글은 길이 한도 안에서', async () => {
  const r = await read('docx-3-긴안내.docx');
  assert.ok(D.textForAi(r, 100).length <= 100);
});
