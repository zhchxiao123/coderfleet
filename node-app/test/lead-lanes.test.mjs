// 领航 on several things at once: its own thread, each channel's, each task's are lanes of their own. The user's words never wait
// behind an event, one task's events never behind another's, and what stops in one task's conversations is taken up in order, in
// the conversation kept for that task (what was said in the task is there to read), approvals and questions as well.
// Words said while 领航 is on the user's line before go into that run, which answers both.
// The backend is the in-memory stand-in (lead-world.mjs); the model's answers can be held back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from './helpers.mjs';
import { CHECKING, rig, sleep } from './lead-world.mjs';
import { run } from '../dist/lead-engine.js';
import { systemModel } from './helpers.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const ago = ms => new Date(Date.now() - ms).toISOString();
const ended = (w, c, extra = {}) => w.turn(c, { status: 'done', answer: '查完了，要我接着改吗？', ...extra, createdAt: ago(1000), finishedAt: ago(0) });
const idle = lead => until(() => lead.view().working, value => value === null, 'idle');
const heard = request => JSON.stringify(request.body.messages);
const replies = lead => lead.view().items.filter(item => item.type === 'lead').map(item => item.text);
/** The conversation an event the model is told of is about: the first one its facts name. */
const about = event => /（ID (c\d+)）/.exec(event)?.[1] ?? '';
/** An answer the test lets go when it wants: `held(n)` waits for n of them to be asked for, `go()` lets all of them through. */
function gate() {
  const waiting = [];
  return {
    hold: answer => new Promise(resolve => waiting.push(() => resolve(answer))),
    held: count => until(() => waiting.length, value => value >= count, count + ' answers held'),
    count: () => waiting.length,
    go: () => { for (const release of waiting.splice(0)) release(); },
  };
}

test('the user\'s words are answered while events are still looked at; two tasks\' events go on at once, one task\'s in order', { timeout: 60_000 }, async () => {
  const r = await rig();
  const events = gate();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const one = r.w.conv('登录页改版');
    const two = r.w.conv('账单导出');
    const also = r.w.conv('登录页改版 · 手机端');
    // Two tasks; the first has two conversations.
    lead.setFollow(one.id, true);
    lead.setFollow(two.id, true);
    const task = lead.taskLinks().get(one.id).taskId;
    lead.boardAction({ action: 'link', id: task, conversation: also.id, delegate: true });
    assert.equal(lead.taskLinks().get(also.id).taskId, task);
    ended(r.w, one, { prompt: '查登录页' });
    ended(r.w, two, { prompt: '查账单' });
    r.w.script = ({ event, said, results }) => results ? '' : event ? events.hold([['reply', { conversation: about(event), text: '接着改', reason: '只读，接着办' }]]) : said ? '在，听着呢' : '没事';
    lead.scan();
    // Both are with the model before either is answered.
    await events.held(2);
    assert.equal(r.llm.requests.length, 2);
    assert.match(r.llm.requests[0].prompt, /对话「登录页改版」/);
    assert.match(r.llm.requests[1].prompt, /对话「账单导出」/);
    // The user's words: not queued behind them, and answered while they are still held.
    const receipt = lead.say('在吗');
    assert.equal(receipt.queued, undefined);
    await until(() => replies(lead), value => value.includes('在，听着呢'), 'the answer to the user');
    assert.equal(events.count(), 2, 'both events are still with the model');
    assert.equal(r.w.counts.send, 0);
    // A turn ends in the first task's other conversation meanwhile: it waits for what the task is on, and for nothing else.
    ended(r.w, also, { prompt: '查手机端登录页' });
    for (let index = 0; index < 5; index += 1) { lead.scan(); await sleep(5); }
    const told = () => r.llm.requests.filter(request => /现在要你处理的事/.test(request.prompt) && !request.results);
    assert.equal(told().length, 2, 'the task\'s next event has not started');
    events.go();
    await events.held(1);
    assert.match(told()[2].prompt, /对话「登录页改版 · 手机端」/);
    // It is read in the task's conversation: what was settled about the first is there.
    assert.match(heard(told()[2]), /对话「登录页改版」[\s\S]*"name":"reply"/);
    assert.doesNotMatch(heard(told()[2]), /账单导出/);
    events.go();
    await idle(lead);
    assert.equal(r.w.counts.send, 3);
  } finally { events.go(); await r.close(); }
});

test('a follow-up 领航 suggests from inside a task keeps the short title it gave', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('支付回调');
    r.w.script = ({ event, results }) => results ? '' : /这一轮结束了/.test(event) ? [['suggest_task', { goal: '回调修好以后，把签名校验的回归用例也补上吧', title: '签名校验回归用例' }]] : '没事';
    ended(r.w, c, { prompt: '查回调为什么丢', answer: '查到了，是签名校验的问题' });
    await r.settle(lead);
    const suggested = lead.view().board.tasks.filter(item => item.state === 'suggested');
    assert.deepEqual(suggested.map(item => [item.title, item.goal]), [['签名校验回归用例', '回调修好以后，把签名校验的回归用例也补上吧']]);
  } finally { await r.close(); }
});

test('what stops in a task\'s conversation is read in the conversation kept for the task, a question asked there too', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('支付回调');
    const taskId = lead.taskLinks().get(c.id).taskId;
    r.w.script = ({ event, said, results }) => results ? '' : said ? '记下了' : /这一轮结束了/.test(event) ? [['reply', { conversation: about(event), text: '接着查', reason: '只读' }]] : '没事';
    lead.say('这件事只许看，不许改线上配置', [], { taskId });
    await idle(lead);
    const before = r.llm.requests.length;
    ended(r.w, c, { prompt: '查回调为什么丢' });
    await r.settle(lead);
    const event = r.llm.requests.slice(before).find(request => /这一轮结束了/.test(request.prompt));
    assert.ok(event, 'the finished turn was put to the model');
    // What the user said in the task is there, as said; how things stand is in the system prompt, not in what was said.
    assert.match(heard(event), /这件事只许看，不许改线上配置/);
    assert.match(heard(event), /记下了/);
    assert.doesNotMatch(heard(event), /# 现在的情况/);
    // The next thing that stops there reads what was settled about the one before.
    r.w.turns[c.id].at(-1).status = 'done';
    r.w.turns[c.id].at(-1).finishedAt = ago(0);
    ended(r.w, c, { prompt: '接着查', answer: '查到了，是签名校验的问题，要我修吗？' });
    const second = r.llm.requests.length;
    await r.settle(lead);
    const again = r.llm.requests.slice(second).find(request => /这一轮结束了/.test(request.prompt));
    assert.ok(again);
    assert.match(heard(again), /查完了，要我接着改吗？[\s\S]*"name":"reply"[\s\S]*查到了，是签名校验的问题/);
    // A question asked there is the task's too: it is put to the same kept conversation, what the user said in the task with it,
    // and what the conversation asked stays fenced material.
    const d = r.w.conv('支付回调 · 修复');
    const linked = lead.taskLinks().get(d.id).taskId;
    lead.say('修的时候别动签名密钥', [], { taskId: linked });
    await idle(lead);
    const third = r.llm.requests.length;
    r.w.turn(d, { status: 'running', permission: { id: 'p1', title: '选一个', details: '', questions: [{ question: '用哪个库', options: [{ label: 'zod' }, { label: 'yup' }] }] } });
    await r.settle(lead);
    const approval = r.llm.requests.slice(third).find(request => /用哪个库/.test(request.prompt));
    assert.ok(approval, 'the question was put to the model');
    assert.match(heard(approval), /修的时候别动签名密钥[\s\S]*<对话内容>\\n问题：用哪个库/);
  } finally { await r.close(); }
});

test('words said while 领航 is on the line before go into that run: one answer for both, nothing queued; 记住： and the like still wait their turn', { timeout: 60_000 }, async () => {
  const r = await rig();
  const first = gate();
  try {
    const lead = r.lead();
    let asked = 0;
    r.w.script = ({ prompt }) => { asked += 1; return asked === 1 ? first.hold('先看第一句') : /又说了一句/.test(prompt) ? '两句都办了' : '好'; };
    const a = lead.say('把登录页的报错查一下');
    await first.held(1);
    const b = lead.say('顺便看看注册页');
    assert.equal(b.into, a.id);
    assert.equal(b.queued, undefined);
    assert.deepEqual(r.state().pending.map(entry => entry.id), [a.id], 'only the first line waits for an answer');
    first.go();
    await idle(lead);
    assert.equal(r.llm.requests.length, 2, 'one run: its first words, then once more with what was said meanwhile');
    assert.match(r.llm.requests[1].prompt, /用户又说了一句[\s\S]*顺便看看注册页/);
    assert.match(heard(r.llm.requests[1]), /把登录页的报错查一下/);
    const lines = lead.view().items.filter(item => item.type === 'user' || item.type === 'lead');
    assert.deepEqual(lines.map(item => [item.type, item.text, item.into ?? item.requestId ?? '']), [['user', '把登录页的报错查一下', ''], ['user', '顺便看看注册页', a.id], ['lead', '两句都办了', a.id]]);
    assert.deepEqual(r.state().pending, []);
    // The next run has both in what was said, and neither again in 最近的记录.
    lead.say('还有别的吗');
    await idle(lead);
    const later = r.llm.requests.at(-1);
    assert.match(heard(later), /顺便看看注册页/);
    assert.doesNotMatch(later.prompt.split('## 用户刚对你说')[0], /用户：顺便看看注册页|用户：把登录页的报错查一下/);
    // What is an instruction by its wording stays a run of its own, judged by its own words: said while a run goes on, it waits.
    // And plain words said while others wait keep their place behind them.
    const second = gate();
    r.w.script = () => second.hold('好');
    lead.say('再查一下首页');
    await second.held(1);
    const alone = ['记住：首页的图都走 CDN', '记成规矩：文档改动直接批', '批准', '都批准吧。', '收下并合并', '这个对话交给领航'].map(words => lead.say(words));
    for (const item of alone) assert.deepEqual([item.text, item.into, item.queued], [item.text, undefined, true]);
    const behind = lead.say('首页顺便也看下加载速度');
    assert.deepEqual([behind.into, behind.queued], [undefined, true]);
    second.go();
    await second.held(1);
    second.go();
    await until(() => { second.go(); return lead.view().working; }, value => value === null, 'all answered');
    assert.equal(replies(lead).some(text => /记住了/.test(text)), true);
    const order = r.llm.requests.map(request => request.prompt.split('## 用户刚对你说\n')[1] ?? '').filter(Boolean);
    assert.deepEqual(order.slice(-6), ['再查一下首页', '记成规矩：文档改动直接批', '批准', '都批准吧。', '收下并合并', '这个对话交给领航', '首页顺便也看下加载速度'].slice(-6));
  } finally { first.go(); await r.close(); }
});

test('work for a request said into the run going on is that request\'s own task, not the first words\' in another project', { timeout: 60_000 }, async () => {
  for (const named of [true, false]) {
    const r = await rig();
    const first = gate();
    try {
      const [app] = r.host.projects();
      r.host.projects = () => [app, { ...app, id: 'web' }];
      const lead = r.lead();
      let heard = 0;
      r.w.script = ({ prompt }) => !/又说了一句/.test(prompt) ? first.hold([['start_work', { project: 'app', text: '发一个测试版', deliverable: 'answer' }]])
        : ++heard === 1 ? [['start_work', { ...(named ? { project: 'web' } : {}), text: '调研不开应用也能收通知', deliverable: 'answer' }]] : '都派出去了';
      const a = lead.say('app 发一个测试版');
      await first.held(1);
      // Said into the run (插话): one run, one answer, but its work is its own.
      const b = lead.say('web 我想做一个不开应用也能收通知的能力');
      assert.equal(b.into, a.id);
      first.go();
      await idle(lead);
      const tasks = lead.view().board.tasks.map(task => [task.id, task.project]);
      if (named) {
        assert.deepEqual(tasks.toSorted(), [[a.id, 'app'], [b.id, 'web']].toSorted());
      } else {
        // No project named for it: the card asks, about these words, and the choice opens their task.
        assert.deepEqual(tasks, [[a.id, 'app']]);
        const card = lead.view().items.findLast(item => item.kind === 'projectChoice' && !item.resolved);
        const { pendingStart } = r.lines().findLast(item => item.id === card.id);
        assert.deepEqual([pendingStart.from, pendingStart.words, card.options.toSorted()], [b.id, 'web 我想做一个不开应用也能收通知的能力', ['app', 'web']]);
        await lead.answerAsk(card.id, { answers: { project: 'web' } });
        await idle(lead);
        assert.deepEqual(lead.view().board.tasks.map(task => [task.id, task.project]).toSorted(), [[a.id, 'app'], [b.id, 'web']].toSorted());
      }
    } finally { first.go(); await r.close(); }
  }
});

test('words said while 领航 answers and not read yet can be moved: 插话 to 排队 and back, or taken back to edit; 排队 by default when set so', { timeout: 60_000 }, async () => {
  const r = await rig();
  const first = gate();
  try {
    const lead = r.lead();
    r.w.script = ({ prompt }) => /先看第一句/.test(prompt) ? '好' : /登录页/.test(prompt) && !/又说了一句/.test(prompt) ? first.hold('先看第一句') : '单独办了';
    const a = lead.say('把登录页的报错查一下');
    await first.held(1);
    const view = id => lead.view().items.find(item => item.id === id);
    // 插话, not read yet: it can wait for its own run instead.
    const b = lead.say('顺便看看注册页');
    assert.deepEqual([b.into, view(b.id).steering], [a.id, true]);
    await lead.queueWords(b.id);
    assert.deepEqual([view(b.id).into, view(b.id).queued, view(b.id).steering], [undefined, true, undefined]);
    // …and back into the run.
    lead.steerWords(b.id);
    assert.deepEqual([view(b.id).into, view(b.id).steering, view(b.id).queued], [a.id, true, undefined]);
    // Taken back: its words handed back to edit, and gone from the thread (its line stays, empty: the thread only grows).
    const c = lead.say('还有首页');
    assert.deepEqual(await lead.withdrawWords(c.id), { text: '还有首页', attachments: [] });
    assert.deepEqual([view(c.id).withdrawn, view(c.id).text], [true, '']);
    // With Enter set to 排队, words wait for their own run; 插话 sends one into the run going on.
    lead.setBusyEnter('queue');
    const d = lead.say('顺便看看个人页');
    assert.deepEqual([d.into, d.queued], [undefined, true]);
    lead.setBusyEnter('steer');
    first.go();
    await idle(lead);
    // b went into the first run; d ran by itself; c never ran.
    const prompts = r.llm.requests.map(request => request.prompt);
    assert.ok(prompts.some(prompt => /又说了一句[\s\S]*顺便看看注册页/.test(prompt)));
    assert.ok(!prompts.some(prompt => /还有首页/.test(prompt)));
    assert.ok(prompts.some(prompt => prompt.split('## 用户刚对你说\n')[1]?.startsWith('顺便看看个人页')));
    await assert.rejects(lead.withdrawWords(b.id), /已经在办了/);
    // After a restart the thread still reads so: b went into a, c is gone.
    const again = r.lead();
    assert.equal(again.view().items.find(item => item.id === b.id).into, a.id);
    assert.equal(again.view().items.find(item => item.id === c.id).withdrawn, true);
  } finally { first.go(); await r.close(); }
});

test('words given to a run that stops before its model saw them are not lost: they are the next run, by themselves', { timeout: 60_000 }, async () => {
  const r = await rig();
  const first = gate();
  try {
    const lead = r.lead();
    let asked = 0;
    r.w.script = ({ said }) => { asked += 1; return asked === 1 ? first.hold('先看第一句') : '单独办了：' + said.trim(); };
    const a = lead.say('把登录页的报错查一下');
    await first.held(1);
    const b = lead.say('顺便看看注册页');
    assert.equal(b.into, a.id);
    assert.equal(lead.stop(lead.view().run), true);
    await idle(lead);
    first.go();
    assert.equal(replies(lead).at(-1), '单独办了：顺便看看注册页');
    assert.equal(lead.view().items.find(item => item.type === 'lead' && item.text.startsWith('单独办了')).requestId, b.id);
    assert.deepEqual(r.state().pending, []);
    // Answered by itself, the line is no longer shown as part of the first's run.
    assert.equal(lead.view().items.find(item => item.id === b.id).into, undefined);
  } finally { first.go(); await r.close(); }
});

test('a slow main request blocks neither a task, another channel nor a read-only follow-up', async () => {
  const r=await rig(), answers=gate();
  try {
    const lead=r.lead(),c=r.w.conv('登录');
    const taskId=lead.boardAction({action:'convert',conversation:c.id});
    r.w.script=({said})=>said.includes('主线') ? answers.hold('主线好了') : '答复 '+said;
    const a=lead.say('主线里慢慢查');
    await answers.held(1);
    const others=[lead.say('任务里问的',[],{taskId}),lead.say('频道里的',[],{channel:'project:app'}),lead.say('目前进度如何？')];
    for(const b of others) assert.deepEqual([b.into,b.queued],[undefined,undefined]);
    const view=lead.view();
    assert.deepEqual(view.chatTurns.map(t=>t.id),[a,...others].map(b=>b.id));
    await until(()=>replies(lead),list=>list.length===3,'fast responses');
    assert.equal(lead.view().run,'u:'+a.id);
    for(const b of others) assert.ok(lead.view().items.some(i=>i.requestId===b.id && i.text.includes(b.text)));
    answers.go();await idle(lead);
    assert.equal(replies(lead).at(-1),'主线好了');
  } finally { answers.go();await r.close(); }
});

test('the runs going on for events are listed with what each is doing, and each can be stopped by itself; what a run did stays with the line it wrote', { timeout: 60_000 }, async () => {
  const r = await rig();
  const looks = gate(), answers = gate();
  try {
    r.seed(null, on);
    const box = r.room(['app']);
    const lead = r.lead();
    const one = r.w.conv('登录页改版');
    const two = r.w.conv('账单导出');
    lead.setFollow(one.id, true);
    lead.setFollow(two.id, true);
    const task = lead.taskLinks().get(one.id).taskId;
    ended(r.w, one, { prompt: '查登录页' });
    ended(r.w, two, { prompt: '查账单' });
    // Each looks into the project first, in 领航's 工作间 (held while it does), then lets its conversation go on.
    const exec = box.exec;
    box.exec = (command, options) => !command.includes('PRIVATE_PATH') ? exec(command, options)
      : looks.hold({ exitCode: 0 }).then(result => { options?.onData?.(Buffer.from('PRIVATE_OUTPUT')); return result; });
    r.w.script = ({ event, results }) => !event ? answers.hold('在，听着呢')
      : results ? (results.includes('做了') ? '' : [['reply', { conversation: about(event), text: '接着改', reason: '只读，接着办' }]])
      : { text: '先看一眼它改了什么。', calls: [['bash', { command: 'git diff --stat PRIVATE_PATH' }]] };
    lead.scan();
    await looks.held(2);
    // Both are on the page, each with its conversation, its task and the step it is on; neither is the run the box's 停止 names.
    let view = lead.view();
    assert.deepEqual(view.going.map(item => [item.conversation, item.label, item.step, item.steps.map(step => [step.title, step.target, step.status, step.summary])]), [
      ['登录页改版', '这一轮结束了', '正在运行命令', [['运行命令', 'git diff', 'running', '先看一眼它改了什么。']]],
      ['账单导出', '这一轮结束了', '正在运行命令', [['运行命令', 'git diff', 'running', '先看一眼它改了什么。']]]]);
    assert.deepEqual([view.going[0].conversationId, view.going[0].taskId, view.going[0].projectId], [one.id, task, 'app']);
    assert.equal(view.going[0].task, lead.view().board.tasks.find(item => item.id === task).title);
    assert.deepEqual([view.run, view.chatTurn, view.liveRun, view.step, view.working], [null, null, null, '', '登录页改版']);
    assert.doesNotMatch(JSON.stringify(view), /PRIVATE_/);
    // The user's words meanwhile are a run of their own: the box names that one, the list still the two events'.
    const mine = lead.say('在吗');
    await answers.held(1);
    view = lead.view();
    assert.deepEqual([view.run, view.working, view.going.length], ['u:' + mine.id, '你的话', 2]);
    // 停止 on the first: only that run ends, its step cut short, and the conversation is handed to the user.
    assert.equal(lead.stop(view.going[0].run), true);
    assert.equal(lead.view().going[0].step, '正在停止');
    looks.go();
    answers.go();
    await idle(lead);
    view = lead.view();
    assert.deepEqual(view.going, []);
    const card = view.items.find(item => item.type === 'ask' && item.conversationId === one.id);
    assert.equal(card.why, '你让我停下了，这件你来');
    assert.deepEqual(card.steps.map(step => [step.title, step.status]), [['运行命令', 'interrupted']]);
    // The other went through: what it did is folded with the line that says what it settled.
    const did = view.items.find(item => item.type === 'did' && item.conversationId === two.id);
    assert.deepEqual(did.steps.map(step => [step.title, step.target, step.status]), [['运行命令', 'git diff', 'completed'], ['回复对话', '「账单导出」', 'completed']]);
    assert.equal(r.w.counts.send, 1);
    // The user's own answer has no steps of an event's, and no line shows a run's steps twice.
    assert.equal(view.items.filter(item => item.steps).length, 2);
    // (What a line keeps of its looks, its 依据, is its own; the steps never carry a command or what it gave back.)
    assert.doesNotMatch(JSON.stringify(view.items.flatMap(item => item.steps ?? [])), /PRIVATE_/);
    // After a restart the steps are still with their lines (a call the old process left running reads as cut short).
    const again = r.lead().view();
    assert.deepEqual(again.items.find(item => item.id === did.id).steps, did.steps);
    assert.deepEqual(again.items.find(item => item.id === card.id).steps, card.steps);
  } finally { looks.go(); answers.go(); await r.close(); }
});

test('stopping 领航 ends what it was looking at for the conversations, not its answer to the user', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  const answers = gate();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('搜索优化');
    ended(r.w, c, { prompt: '查搜索慢' });
    r.w.script = ({ event }) => answers.hold(event ? [['reply', { text: '接着查', reason: '只读' }]] : '听到了');
    lead.scan();
    await answers.held(1);
    lead.say('先都停一下');
    await answers.held(2);
    lead.setEnabled(false);
    answers.go();
    await idle(lead);
    assert.equal(r.w.counts.send, 0, 'nothing went to the conversation');
    assert.equal(replies(lead).at(-1), '听到了');
  } finally { answers.go(); await r.close(); }
});

test('the engine: words added while the model writes its last words get one more round; added to a run that then ends, they are reported as not taken', { timeout: 60_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cf-engine-add-'));
  const llm = await systemModel(prompt => /插进来的话/.test(prompt) ? '两件都说完了' : '这是第一句的回答，写得慢一点', { pace: 15 });
  const config = { name: 'm', provider: 'anthropic', apiKey: 'sk-ant-test', model: 'm', baseUrl: 'http://127.0.0.1:' + llm.port, proxy: '', problem: '' };
  const tools = [{ name: 'finish', description: '结束', parameters: { type: 'object', properties: {} } }];
  try {
    let add, added = false;
    const taken = [];
    const result = await run({ llm: config, directory, system: 's', prompt: '第一句', tools, limitMs: 30_000, session: join(directory, 'kept'), call: async () => ({ output: '' }),
      onOpen: put => { add = put; }, onTaken: words => taken.push(words),
      onText: words => { if (words && !added) { added = true; assert.equal(add('插进来的话'), true); } } });
    assert.equal(result.text, '两件都说完了');
    assert.deepEqual(taken, ['插进来的话']);
    assert.equal(llm.requests.length, 2);
    assert.equal(add('太晚了'), false, 'a run that is over takes nothing');
  } finally { await llm.close(); }
  const ending = await systemModel(() => [['finish', {}]]);
  try {
    const taken = [];
    let add;
    const result = await run({ llm: { ...config, baseUrl: 'http://127.0.0.1:' + ending.port }, directory, system: 's', prompt: '第一句', tools, limitMs: 30_000,
      call: async () => { assert.equal(add('没赶上的话'), true); return { output: '完', end: true }; },
      onOpen: put => { add = put; }, onTaken: words => taken.push(words) });
    assert.equal(result.ended, true);
    assert.deepEqual(taken, []);
    assert.equal(ending.requests.length, 1);
  } finally { await ending.close(); }
});

test('a run whose end finds the host failing (the workspace taken away under it) ends quietly: nothing is left unhandled, and its lane is free again', { timeout: 60_000 }, async () => {
  const r = await rig();
  const check = gate();
  const unhandled = [];
  const note = reason => unhandled.push(reason);
  process.on('unhandledRejection', note);
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('登录页改版');
    lead.setFollow(c.id, true);
    ended(r.w, c);
    // The task's session reads the finished turn and leaves it; the overall check that comes by itself is held.
    r.w.script = ({ prompt, results }) => results ? '' : prompt.includes(CHECKING) ? check.hold('') : [['nothing', {}]];
    lead.scan();
    await check.held(1);
    // While the check is with the model, the host can no longer list its conversations (its directory was deleted).
    const conversations = r.host.conversations;
    r.host.conversations = () => { throw new Error('ENOENT: no such file or directory'); };
    check.go();
    await sleep(300);
    assert.deepEqual(unhandled, []);
    r.host.conversations = conversations;
    await idle(lead);
    // The task's lane is free: the user's word in the task is answered.
    r.w.script = ({ said, results }) => results ? '' : said ? '在，听着呢' : '';
    lead.say('还在吗', [], { taskId: lead.taskLinks().get(c.id).taskId });
    await idle(lead);
    assert.ok(replies(lead).includes('在，听着呢'));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', note);
    await r.close();
  }
});

test('sending is answered at once: what the run does before its first wait (finding its 工作间) comes after the receipt', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const box = r.room();
    let started = 0;
    const start = box.start.bind(box);
    // A 工作间 that holds whoever asks for it, as a walk of a big project used to.
    box.start = () => { started += 1; const until = Date.now() + 300; while (Date.now() < until) { /* busy */ } return start(); };
    r.w.script = () => '好';
    const lead = r.lead();
    const begun = Date.now();
    const item = lead.say('看一下登录页');
    assert.ok(Date.now() - begun < 100, 'the receipt did not wait for the run');
    assert.equal(item.type, 'user');
    assert.equal(started, 0);
    await idle(lead);
    assert.equal(started >= 1, true);
    assert.deepEqual(replies(lead), ['好']);
  } finally { await r.close(); }
});

test('a burst before the first token is taken together and an explicit separate request can finish first',async t=>{
  const r=await rig(), pending=gate();
  t.after(async()=>{pending.go();await r.close();});
  const lead=r.lead();
  let first=true;
  r.w.script=({said})=>{
    if(said.includes('另一件事')) return '独立完成';
    if(first) {first=false;return pending.hold('收到');}
    return '都收到了';
  };
  const a=lead.say('查一下页面变慢');
  const b=lead.say('顺便看看网络'), c=lead.say('也看看缓存');
  assert.deepEqual([b.into,c.into],[a.id,a.id]);
  const d=lead.say('另一件事，分析付款流程');
  assert.deepEqual([d.into,d.queued],[undefined,undefined]);
  await until(()=>replies(lead),list=>list.includes('独立完成'),'separate answer');
  await pending.held(1);
  pending.go();await idle(lead);
  assert.equal(replies(lead).length,2);
  const context=r.llm.requests.map(heard).join('');
  for(const word of ['顺便看看网络','也看看缓存']) assert.ok(context.includes(word));
  assert.deepEqual(r.state().pending,[]);
});

test('four active questions have separate stops and a fifth gets a snapshot without queuing',async t=>{
  const r=await rig(), gate1=gate();
  t.after(async()=>{gate1.go();await r.close();});
  const lead=r.lead();
  r.w.script=()=>gate1.hold('有进展');
  const list=Array.from({length:5},()=>lead.say('进度如何？'));
  assert.deepEqual(list.map(user=>!!user.queued),[false,false,false,false,false]);
  assert.match(lead.view().items.find(x=>x.requestId===list[4].id).text,/任务快照/);
  await gate1.held(4);
  assert.equal(lead.stop('u:'+list[1].id),true);
  await until(()=>lead.view().chatTurns,turns=>turns.length===3,'cancelled');
  assert.deepEqual(lead.view().chatTurns.map(t=>t.id),list.slice(0,4).filter((_,n)=>n!==1).map(t=>t.id));
  gate1.go();await idle(lead);
  assert.equal(replies(lead).length,4);
});

test('only the dependent worker waits, including after restart, and resumes once when its prerequisite is accepted',async t=>{
  const r=await rig(); t.after(r.close);
  r.seed(null,on);
  let lead=r.lead();
  const prep=r.w.conv('提供接口'), dependent=r.w.conv('接入接口'), independent=r.w.conv('配色');
  const first=lead.boardAction({action:'convert',conversation:prep.id});
  const id=lead.boardAction({action:'convert',conversation:dependent.id,delegate:true});
  lead.boardAction({action:'link',id,conversation:independent.id,delegate:true});
  lead.boardAction({action:'depends',id,conversation:dependent.id,dependency:first});
  assert.throws(()=>lead.boardAction({action:'depends',id:first,conversation:prep.id,dependency:id}),/循环/);
  lead=r.lead();
  const view=()=>lead.view().board.tasks.find(t=>t.id===id);
  assert.deepEqual(view().dependencies.map(d=>[d.worker,d.blocked]),[[dependent.id,true]]);
  assert.equal(view().canFinish,false);
  assert.throws(()=>lead.boardAction({action:'done',id}),/前置/);
  ended(r.w,dependent); ended(r.w,independent);
  const heard=[];
  r.w.check=[['assess_task',{verdict:'ready',summary:'接口和配色通过',evidence:'两个执行对话均已交回'}]];
  r.w.script=({event})=>{heard.push(about(event));return [['nothing',{}]];};
  lead.scan();await idle(lead);
  assert.deepEqual(heard,[independent.id]);
  lead.boardAction({action:'done',id:first});
  lead.tick();await idle(lead);
  lead.scan();await idle(lead);
  assert.deepEqual(heard,[independent.id,dependent.id]);
  assert.equal(view().dependencies[0].blocked,false);
  lead.boardAction({action:'reopen',id:first});
  assert.equal(view().dependencies[0].blocked,true);
});

test('stop during dispatch cancels a late worker and never resubmits its supplement',async t=>{
  const r=await rig(), started=gate();
  t.after(async()=>{started.go();await r.close();});
  const lead=r.lead(), open=r.host.start;
  r.host.start=async(...args)=>{await started.hold();return open(...args);};
  r.w.script=({results})=>results?'已安排':[['start_work',{project:'app',text:'修复登录页面'}]];
  lead.say('帮我修一下登录页面。');
  await started.held(1);
  lead.say('顺便检查注册页面');
  const item=lead.say('先停一下');
  assert.equal(item.queued,undefined);
  started.go();await idle(lead);
  assert.equal(r.w.counts.start,1);
  assert.equal(r.w.counts.stop,1);
  assert.equal(r.lead().view().board.tasks[0].stopped,true);
  assert.deepEqual(r.state().pending,[]);
});
