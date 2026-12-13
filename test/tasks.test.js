'use strict';
// AI 도우미 작업(0.9.0): 작업·프로젝트 저장 구조 시험
const test = require('node:test');
const assert = require('node:assert');
const { TaskBook, normalize, groupOf, titleFrom } = require('../src/main/tasks');

function book(t0 = new Date(2026, 11, 14, 9, 0).getTime()) {
  let saved = null;
  let now = t0;
  const b = new TaskBook({ load: () => saved, save: (d) => { saved = JSON.parse(JSON.stringify(d)); }, now: () => now });
  return { b, setNow: (v) => { now = v; }, saved: () => saved };
}

test('작업: 첫 질문으로 이름 짓고 대화가 차례로 쌓이고 다시 불러온다', () => {
  const { b, saved } = book();
  const t = b.create();
  assert.equal(b.list().tasks[0].title, '새 작업');
  b.append(t.id, { role: 'user', text: '회사의 급여와 법인조정, 개인소득세 신고를 하나로 묶어서 정리해 줘' });
  b.append(t.id, { role: 'ai', text: '**정리**: 세 가지예요' });
  b.append(t.id, { role: 'agent', goal: '홈택스 열어 줘', status: 'done', steps: ['홈택스 열기'], text: '열었어요' });
  b.append(t.id, { role: 'file', name: '표.xlsx', path: 'C:/x/표.xlsx' });
  const g = b.get(t.id);
  assert.equal(g.msgs.length, 4);
  assert.match(g.title, /^회사의 급여와 법인조정/);
  assert.ok(g.title.length <= 40);
  const again = new TaskBook({ load: () => saved(), save: () => {} });
  assert.equal(again.get(t.id).msgs[3].name, '표.xlsx');
  assert.throws(() => b.append(t.id, { role: 'user', text: '' }));
  assert.throws(() => b.append(t.id, { role: 'hacker', text: 'x' }));
});

test('작업 목록: 최근 것부터, 오늘·어제·지난 7일로 묶음', () => {
  const day = 86400000;
  const base = new Date(2026, 11, 14, 9, 0).getTime();
  const { b, setNow } = book(base - 3 * day);
  const old = b.create();
  b.append(old.id, { role: 'user', text: '배너 이미지 생성' });
  setNow(base - day);
  const y = b.create();
  b.append(y.id, { role: 'user', text: '어제 일' });
  setNow(base);
  const t = b.create();
  b.append(t.id, { role: 'user', text: '오늘 일' });
  const l = b.list().tasks;
  assert.deepEqual(l.map((x) => x.group), ['오늘', '어제', '지난 7일']);
  assert.equal(groupOf(base - 40 * day, base), '이전');
});

test('프로젝트: 만들고 옮기고 지우면 작업은 남는다', () => {
  const { b } = book();
  const t = b.create();
  const p = b.addProject('_국세청외_자료');
  b.setProject(t.id, p.id);
  assert.equal(b.list().projects[0].count, 1);
  b.removeProject(p.id);
  assert.equal(b.list().projects.length, 0);
  assert.equal(b.get(t.id).project, '');
  assert.throws(() => b.addProject('  '));
  b.rename(t.id, '새 이름');
  assert.equal(b.get(t.id).title, '새 이름');
  b.remove(t.id);
  assert.equal(b.list().tasks.length, 0);
});

test('저장된 자료가 깨져도 빈 목록으로 시작', () => {
  assert.deepEqual(normalize(null).tasks, []);
  const d = normalize({ tasks: [{ id: 'a', msgs: [{ role: 'user', text: 'x' }, { role: 'bad' }, null] }], projects: [{ name: '' }] });
  assert.equal(d.tasks[0].msgs.length, 1);
  assert.equal(d.projects.length, 0);
  assert.equal(titleFrom('  a   b  '), 'a b');
});
