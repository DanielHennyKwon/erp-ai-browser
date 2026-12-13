'use strict';
// 업무 지시함·루틴(0.8.0): 저장 구조와 실행 조건 시험
const test = require('node:test');
const assert = require('node:assert');
const { RoutineBook, normalize, normTrigger, isDue, triggerText, MIN_EVERY } = require('../src/main/routines');

function book(t0 = new Date(2026, 11, 14, 8, 0).getTime()) {
  let saved = null;
  let now = t0;
  const b = new RoutineBook({ load: () => saved, save: (d) => { saved = JSON.parse(JSON.stringify(d)); }, now: () => now });
  return { b, tick: (ms) => { now += ms; }, setNow: (v) => { now = v; }, saved: () => saved };
}

test('지시 기록: 같은 지시는 하나로 합치고 다시 불러온다', () => {
  const { b, saved } = book();
  b.addHistory({ mode: 'agent', text: '안 읽은 메일 열어 줘', host: 'mail.example.com' });
  b.addHistory({ mode: 'agent', text: '  안 읽은 메일 열어 줘 ', host: 'mail.example.com' });
  b.addHistory({ mode: 'ask', text: '이 페이지 요약해 줘' });
  const s = b.snapshot();
  assert.strictEqual(s.history.length, 2);
  assert.strictEqual(s.history[0].text, '이 페이지 요약해 줘');
  assert.strictEqual(s.history[1].count, 2);
  const again = new RoutineBook({ load: () => saved(), save: () => {} });
  assert.strictEqual(again.snapshot().history.length, 2);
  b.removeHistory(s.history[0].id);
  assert.strictEqual(b.snapshot().history.length, 1);
  b.clearHistory();
  assert.strictEqual(b.snapshot().history.length, 0);
});

test('마디: 저장·고치기·삭제하면 세트에서도 빠진다', () => {
  const { b } = book();
  const s1 = b.saveBlock({ name: '메일', text: '안 읽은 메일 열어 줘', mode: 'agent' });
  const id = s1.blocks[0].id;
  b.saveBlock({ id, name: '메일 보기', text: '안 읽은 메일 열어 줘', mode: 'agent' });
  assert.strictEqual(b.snapshot().blocks.length, 1);
  assert.strictEqual(b.block(id).name, '메일 보기');
  const b2 = b.saveBlock({ name: '요약', text: '요약해 줘', mode: 'ask' }).blocks.find((x) => x.name === '요약').id;
  b.saveSet({ name: '아침', blockIds: [id, b2], trigger: { type: 'none' } });
  b.removeBlock(id);
  const set = b.snapshot().sets[0];
  assert.deepStrictEqual(set.blockIds, [b2]);
  assert.throws(() => b.saveBlock({ name: 'x', text: '   ' }));
});

test('세트: 이름·마디가 있어야 하고 시간 루틴은 시작 주소가 있어야 한다', () => {
  const { b } = book();
  const id = b.saveBlock({ name: 'a', text: 'do', mode: 'agent' }).blocks[0].id;
  assert.throws(() => b.saveSet({ name: '', blockIds: [id] }));
  assert.throws(() => b.saveSet({ name: 's', blockIds: [] }));
  assert.throws(() => b.saveSet({ name: 's', blockIds: [id], trigger: { type: 'daily', at: '09:00' }, enabled: true }));
  b.saveSet({ name: 's', blockIds: [id], trigger: { type: 'daily', at: '09:00' }, startUrl: 'https://example.com', enabled: true });
  assert.throws(() => b.saveSet({ name: 't', blockIds: [id], startUrl: 'javascript:alert(1)', trigger: { type: 'every', minutes: 30 }, enabled: true }));
  const s = b.snapshot().sets[0];
  assert.strictEqual(s.startUrl, 'https://example.com/');
  const noTrig = b.saveSet({ name: 'm', blockIds: [id] }).sets.find((x) => x.name === 'm');
  assert.throws(() => b.setEnabled(noTrig.id, true));
});

test('조건: 너무 잦은 반복은 최소 간격으로 올리고 잘못된 값은 직접 실행이 된다', () => {
  assert.strictEqual(normTrigger({ type: 'every', minutes: 1 }).minutes, MIN_EVERY);
  assert.strictEqual(normTrigger({ type: 'daily', at: '25:99' }).type, 'none');
  assert.strictEqual(normTrigger({ type: 'site', host: 'https://www.HomeTax.go.kr/x' }).host, 'hometax.go.kr');
  assert.strictEqual(normTrigger({ type: 'weird' }).type, 'none');
  assert.match(triggerText({ type: 'daily', at: '09:00', days: [1, 2, 3, 4, 5] }), /월·화·수·목·금요일 09:00/);
});

test('매일 정해진 시각: 그 시각 몇 분 안에 한 번만 돈다', () => {
  const { b, setNow } = book(new Date(2026, 11, 14, 8, 0).getTime());
  const id = b.saveBlock({ name: 'a', text: 'do', mode: 'agent' }).blocks[0].id;
  b.saveSet({ name: 's', blockIds: [id], trigger: { type: 'daily', at: '09:00', days: [] }, startUrl: 'https://example.com', enabled: true });
  assert.strictEqual(b.due(new Date(2026, 11, 14, 8, 59)).length, 0);
  assert.strictEqual(b.due(new Date(2026, 11, 14, 9, 1)).length, 1);
  setNow(new Date(2026, 11, 14, 9, 1).getTime());
  b.markRun(b.snapshot().sets[0].id, '끝');
  assert.strictEqual(b.due(new Date(2026, 11, 14, 9, 2)).length, 0);
  assert.strictEqual(b.due(new Date(2026, 11, 14, 9, 30)).length, 0);
  assert.strictEqual(b.due(new Date(2026, 11, 15, 9, 0)).length, 1);
});

test('몇 분마다 / 사이트 열면: 간격과 대기 시간을 지킨다', () => {
  const { b, setNow } = book(new Date(2026, 11, 14, 8, 0).getTime());
  const id = b.saveBlock({ name: 'a', text: 'do', mode: 'agent' }).blocks[0].id;
  b.saveSet({ name: 'e', blockIds: [id], trigger: { type: 'every', minutes: 30 }, startUrl: 'https://example.com', enabled: true });
  b.saveSet({ name: 'h', blockIds: [id], trigger: { type: 'site', host: 'hometax.go.kr' }, enabled: true });
  const e = b.snapshot().sets.find((x) => x.name === 'e');
  const h = b.snapshot().sets.find((x) => x.name === 'h');
  assert.ok(!isDue(e, new Date(2026, 11, 14, 8, 10)));
  assert.ok(isDue(e, new Date(2026, 11, 14, 8, 31)));
  assert.ok(!isDue(h, new Date(2026, 11, 14, 8, 1), ['www.naver.com']));
  assert.ok(isDue(h, new Date(2026, 11, 14, 8, 1), ['www.hometax.go.kr']));
  setNow(new Date(2026, 11, 14, 8, 1).getTime());
  b.markRun(h.id, '끝');
  assert.ok(!isDue(b.set(h.id), new Date(2026, 11, 14, 8, 10), ['hometax.go.kr']));
  b.setEnabled(e.id, false);
  assert.ok(!isDue(b.set(e.id), new Date(2026, 11, 14, 12, 0)));
});

test('저장된 자료가 깨져도 빈 지시함으로 시작한다', () => {
  const d = normalize({ history: 'x', blocks: [{ text: '' }, { name: 'a', text: 'b', mode: 'zzz' }], sets: [{ name: 's', blockIds: ['nope'] }] });
  assert.strictEqual(d.blocks.length, 1);
  assert.strictEqual(d.blocks[0].mode, 'agent');
  assert.deepStrictEqual(d.sets[0].blockIds, []);
  assert.deepStrictEqual(normalize(null).history, []);
});
