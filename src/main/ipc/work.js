'use strict';
// 셸 통로: 지난 작업(tasks:*)과 지시함·루틴(routines:*). 채널 설명은 channels.js.
// c: main.js가 넘기는 함수
function setupWorkIpc({ handle }, c) {
  // AI 도우미 작업(0.9.0)
  handle('tasks:list', () => c.taskCall((b) => b.list()));
  handle('tasks:get', (id) => c.taskCall((b) => b.get(String(id || ''))));
  handle('tasks:new', (req) => c.taskCall((b) => b.create({ project: String(req?.project || '') })));
  handle('tasks:append', (req) => c.taskCall((b) => b.append(String(req?.id || ''), req?.msg && typeof req.msg === 'object' ? req.msg : {})));
  handle('tasks:rename', (req) => c.taskCall((b) => b.rename(String(req?.id || ''), String(req?.title || ''))));
  handle('tasks:remove', (id) => c.taskCall((b) => b.remove(String(id || ''))));
  handle('tasks:set-project', (req) => c.taskCall((b) => b.setProject(String(req?.id || ''), String(req?.project || ''))));
  handle('tasks:project-add', (name) => c.taskCall((b) => b.addProject(String(name || ''))));
  handle('tasks:project-rename', (req) => c.taskCall((b) => b.renameProject(String(req?.id || ''), String(req?.name || ''))));
  handle('tasks:project-del', (id) => c.taskCall((b) => b.removeProject(String(id || ''))));

  // 업무 지시함·루틴(0.8.0)
  handle('routines:get', () => c.routinesState());
  handle('routines:history-del', (id) => c.routineCall((b) => b.removeHistory(String(id || ''))));
  handle('routines:history-clear', () => c.routineCall((b) => b.clearHistory()));
  handle('routines:block-save', (req) => c.routineCall((b) => {
    const h = req && req.fromHistory ? b.historyItem(req.fromHistory) : null;
    b.saveBlock(h ? { name: h.text.slice(0, 30), text: h.text, mode: h.mode } : { id: req?.id, name: req?.name, text: req?.text, mode: req?.mode });
  }));
  handle('routines:block-del', (id) => c.routineCall((b) => b.removeBlock(String(id || ''))));
  handle('routines:set-save', (req) => c.routineCall((b) => b.saveSet({ id: req?.id, name: req?.name, blockIds: req?.blockIds, trigger: req?.trigger, startUrl: req?.startUrl, enabled: !!req?.enabled })));
  handle('routines:set-enable', (req) => c.routineCall((b) => b.setEnabled(String(req?.id || ''), !!req?.on)));
  handle('routines:set-del', (id) => c.routineCall((b) => b.removeSet(String(id || ''))));
  handle('routines:run', (id) => c.runRoutineSet(String(id || ''), 'manual'));
}

module.exports = { setupWorkIpc };
