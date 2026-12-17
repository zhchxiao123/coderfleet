// What 领航 puts in front of the user, and what it must not get in the way of: the rules of the quiet main thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rig } from './lead-world.mjs';

test('an answer-only part stays read-only for what 领航 sends until the user speaks in its conversation themselves', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({ results }) => results ? '已派' : [['start_work', { project: 'app', text: '调研切换动效，只给结论', deliverable: 'answer' }]];
  lead.say('调研一下切换动效'); await r.settle(lead);
  const c = r.w.conversations[0];
  assert.equal(lead.assignmentOf(c.id).answerOnly, true);
  // A turn of the job machinery (a check round) is not the user speaking.
  r.w.turn(c, { prompt: '核对一下', checkRound: true });
  assert.equal(lead.assignmentOf(c.id).answerOnly, true);
  // The user types there: from then on the conversation goes as far as they told it, and the task's record says so once.
  r.w.turn(c, { prompt: '可以，写进设计规范然后开始改代码吧' });
  assert.equal(lead.assignmentOf(c.id).answerOnly, false);
  assert.equal(lead.assignmentOf(c.id).answerOnly, false);
  const task = lead.view().board.tasks[0];
  assert.equal(task.history.filter(note => /不再带「不要改文件」/.test(note.text)).length, 1);
  // Kept across a restart.
  assert.equal(r.lead().assignmentOf(c.id).answerOnly, false);
});

test('the user\'s own answer on a card reaches an answer-only conversation as their message would: not read-only', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({ results }) => results ? '已派' : [['start_work', { project: 'app', text: '查一下首页为什么慢，只给结论', deliverable: 'answer' }]];
  lead.say('首页为什么慢'); await r.settle(lead);
  const c = r.w.conversations[0], turn = r.w.turns[c.id][0];
  turn.status = c.status = 'done'; turn.answer = '原因是图片没压缩。要不要我直接改掉？'; turn.finishedAt = c.last.finishedAt = new Date(Date.now() + 6000).toISOString();
  r.w.script = () => [['nothing', {}]];
  r.w.check = [['assess_task', { verdict: 'blocked', summary: '原因找到了：图片没压缩', evidence: '读了它的回答', next: '要不要让它直接改' }]];
  await r.scans(lead, 12);
  const card = lead.view().items.find(item => item.type === 'ask' && item.conversationId === c.id && !item.resolved);
  assert.ok(card, 'the turn that ended with a question is handed to the user');
  assert.equal(lead.assignmentOf(c.id).answerOnly, true);
  await lead.answerAsk(card.id, { answer: '改吧，顺便把大图也压一下' });
  assert.equal(r.w.counts.send, 1);
  assert.equal(lead.assignmentOf(c.id).answerOnly, false);
});
