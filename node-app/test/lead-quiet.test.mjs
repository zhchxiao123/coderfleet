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

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const ago = ms => new Date(Date.now() - ms).toISOString();
const asks = lead => lead.view().items.filter(item => item.type === 'ask');

test('a card closed without an answer on it says how, leaves the main thread, and stays only when its operation did not run', { timeout: 60_000 }, async t => {
  const r = await rig({ delegated: true }); t.after(r.close);
  r.seed(null, on);
  const lead = r.lead();
  const waiting = (name, id) => {
    const c = r.w.conv(name);
    const turn = r.w.turn(c, { status: 'running', prompt: '干活', createdAt: ago(5000) });
    turn.permission = { id, title: 'Bash', details: JSON.stringify({ command: 'git push origin main' }), allow: true, toolId: id, askedAt: ago(1000) };
    c.attention = true;
    return { c, turn };
  };
  const late = waiting('没人批的', 'p-late'), passed = waiting('在对话里批了的', 'p-ok'), refused = waiting('在对话里拒了的', 'p-no');
  // The model settles none of them: each is the user's, a card.
  r.w.script = () => [['nothing', {}]];
  await r.scans(lead, 12);
  assert.equal(asks(lead).filter(item => item.kind === 'approval' && !item.resolved).length, 3);
  // Each wait ends away from its card: nobody answered in time, approved in the conversation, refused there.
  const end = ({ c, turn }, how) => { turn.closed = { [turn.permission.id]: how }; delete turn.permission; c.attention = false; };
  end(late, 'timed_out'); end(passed, 'approved'); end(refused, 'denied');
  await r.scans(lead, 6);
  const of = entry => asks(lead).find(item => item.conversationId === entry.c.id);
  assert.deepEqual([of(late).resolved.by, of(late).resolved.how, of(late).threadRole], ['elsewhere', 'timeout', 'main']);
  assert.match(of(late).alert, /^没人批，超时自动拒了，这个操作没做：/);
  assert.deepEqual([of(passed).resolved.how, of(passed).threadRole, of(passed).alert], ['approved', 'activity', undefined]);
  assert.deepEqual([of(refused).resolved.how, of(refused).threadRole], ['denied', 'main']);
  assert.match(of(refused).alert, /^被拒了，这个操作没做：/);
  // Kept with the line: a restart reads the same.
  const again = r.lead();
  assert.equal(asks(again).find(item => item.conversationId === late.c.id).resolved.how, 'timeout');
});

test('a card the user answered in the conversation itself, or that 领航 moved past, is not in the main thread', { timeout: 60_000 }, async t => {
  const r = await rig({ delegated: true }); t.after(r.close);
  r.seed(null, on);
  const lead = r.lead();
  const c = r.w.conv('列表改版'), other = r.w.conv('导出');
  r.w.turn(c, { status: 'done', prompt: '列表怎么改', answer: '有两个方案：A 分页，B 无限滚动，选哪个？', createdAt: ago(2000), finishedAt: ago(1000) });
  r.w.turn(other, { status: 'done', prompt: '导出怎么做', answer: 'CSV 还是 Excel？', createdAt: ago(2000), finishedAt: ago(1000) });
  r.w.script = ({ event, results }) => results ? '' : /选哪个/.test(event) ? [['ask_user', { question: '列表用分页还是无限滚动', lean: 'A 分页', conversation: c.id }]]
    : /CSV/.test(event) ? [['ask_user', { question: '导出成 CSV 还是 Excel', lean: 'CSV', conversation: other.id }]] : '没事';
  await r.scans(lead, 12);
  assert.equal(asks(lead).filter(item => !item.resolved).length, 2);
  // The user types the answer in one conversation; a check round of the job machinery moves the other on.
  r.w.turn(c, { status: 'running', prompt: '用分页' });
  await r.scans(lead, 6);
  const mine = asks(lead).find(item => item.conversationId === c.id);
  assert.deepEqual([mine.resolved.by, mine.resolved.how, mine.threadRole], ['elsewhere', 'you', 'activity']);
});

const leadLines = lead => lead.view().items.filter(item => item.type === 'lead');

test('领航 speaks of a task when there is a result or a decision, and keeps the rest for the task\'s record', { timeout: 60_000 }, async t => {
  const r = await rig({ delegated: true }); t.after(r.close);
  r.seed(null, on);
  const lead = r.lead();
  // It goes on by itself: what it says of that is the record's, not the user's to read in the main thread.
  const going = r.w.conv('TestFlight 核查');
  r.w.turn(going, { status: 'done', prompt: '查下为什么没出包', answer: '查到一半，要我接着查吗？', createdAt: ago(2000), finishedAt: ago(1000) });
  r.w.check = undefined;
  r.w.script = ({ prompt, event, results }) => /整体核对/.test(prompt) ? [['nothing', {}]] : results ? '让它接着查了。' : /接着查吗/.test(event) ? [['reply', { conversation: going.id, text: '接着查', reason: '只读，接着查' }]] : '没事';
  await r.scans(lead, 12);
  const routine = leadLines(lead).find(item => item.text === '让它接着查了。');
  assert.ok(routine, 'the line is kept');
  assert.deepEqual([routine.quiet, routine.threadRole], [true, 'activity']);
  assert.ok(lead.view().board.tasks.some(task => task.history.some(note => note.text === '让它接着查了。')), 'and it is in the task\'s record');
});

test('one hand-back, one thing said: the check\'s result when nothing else asks, the card alone when one does', { timeout: 60_000 }, async t => {
  const r = await rig({ delegated: true }); t.after(r.close);
  r.seed(null, on);
  const lead = r.lead();
  // Handed back with nothing to decide: the overall check's result is what the user reads.
  const plainC = r.w.conv('导出功能');
  r.w.turn(plainC, { status: 'done', prompt: '做导出', answer: '做完了，测试都过了。', createdAt: ago(2000), finishedAt: ago(1000) });
  r.w.script = ({ results }) => results ? '' : [['nothing', {}]];
  await r.scans(lead, 14);
  const result = leadLines(lead).find(item => /^整体核对过了，等你验收：/.test(item.text));
  assert.ok(result, 'the result is said, without the task\'s title in front');
  assert.equal(result.quiet, undefined);
  assert.notEqual(result.threadRole, 'activity');
  // Handed back with a decision for the user: the session's card is the message; the check's 等你 is kept for the record only.
  const asking = r.w.conv('列表改版');
  r.w.turn(asking, { status: 'done', prompt: '列表怎么改', answer: '有两个方案：A 分页，B 无限滚动，选哪个？', createdAt: ago(2000), finishedAt: ago(1000) });
  r.w.script = ({ event, results }) => results ? '核对了方案，出了卡片问你。' : /选哪个/.test(event) ? [['ask_user', { question: '列表用分页还是无限滚动', lean: 'A 分页', conversation: asking.id }]] : [['nothing', {}]];
  r.w.check = [['assess_task', { verdict: 'blocked', summary: '两个方案都可行', evidence: '读了回答', next: '分页还是无限滚动' }]];
  await r.scans(lead, 14);
  const cards = asks(lead).filter(item => !item.resolved && (item.conversationId === asking.id || item.taskId));
  assert.equal(cards.length, 1, 'one card, not a second one from the check');
  assert.equal(cards[0].kind, 'decide');
  const said = leadLines(lead).filter(item => /出了卡片问你|^整体核对：/.test(item.text));
  assert.ok(said.length >= 1);
  for (const line of said) assert.deepEqual([line.quiet, line.threadRole], [true, 'activity'], line.text);
});
