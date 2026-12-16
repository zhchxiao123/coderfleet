// A task as both Apps show it: where it stands (read from what is the case, by one function), what its conversation writes of
// it (update_task, bounded), a task 领航 does itself (open_task → deliver_task, no conversations), its 成果 under the home's
// deliverables/<task>/, 停下这件任务, and the merge rule an older board's 做完直接合 (and its per-conversation merge list) becomes.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CHECKING, rig, later } from './lead-world.mjs';
import { PHASE_LABELS, TASK_TEXT, phaseOf, stepStates, stepsFrom } from '../dist/lead-progress.js';
import { LeadFiles } from '../dist/lead-files.js';
import { homeFile } from '../dist/lead-workspace.js';

const none = { card: false, running: false, arranging: false, attending: false, back: false, checked: '', branch: false, stalled: '' };

test('where a task stands is read from facts only; only a card and a checked result are the user\'s', () => {
  const cases = [
    [{}, 'held'],
    [{ card: true, running: true }, 'ask'],
    [{ running: true }, 'work'],
    [{ arranging: true }, 'work'],
    [{ attending: true, back: true }, 'check'],
    [{ back: true }, 'check'],
    // A check that left no result, or a check that cannot come by itself: it stands still, it is not the user's.
    [{ back: true, stalled: '上次核对没做成' }, 'held'],
    [{ back: true, checked: 'gap' }, 'held'],
    [{ back: true, checked: 'ready' }, 'accept'],
    // A branch still waits to be taken in: not 待验收 yet.
    [{ back: true, checked: 'ready', branch: true }, 'held'],
  ];
  for (const [facts, phase] of cases) assert.equal(phaseOf({ ...none, ...facts }), phase, JSON.stringify(facts));
  assert.deepEqual(Object.entries(PHASE_LABELS).filter(([, label]) => label.startsWith('等你') || label === '待验收').map(([phase]) => phase), ['ask', 'accept']);
});

test('a step\'s state comes from its conversation and the task, not from what was written', () => {
  const fact = (extra = {}) => ({ running: false, card: false, failed: false, checked: false, back: false, ...extra });
  const steps = [
    { text: '读代码', by: 'c1', done: false }, { text: '改代码', by: 'c1' }, { text: '跑测试', by: 'c1' },
    { text: '你看一眼', by: 'user' }, { text: '写说明', by: 'lead' },
  ];
  const facts = { c1: fact({ running: true }) };
  // Written as not done, its conversation's first open step is the one it is on: those before done, after not reached.
  assert.deepEqual(stepStates(steps, id => facts[id], { busy: false, asked: false }), ['doing', 'todo', 'todo', 'todo', 'todo']);
  const marked = steps.map((step, index) => index < 2 ? { ...step, done: true } : step);
  assert.deepEqual(stepStates(marked, id => facts[id], { busy: true, asked: true }), ['done', 'done', 'doing', 'you', 'doing']);
  facts.c1 = fact({ card: true, running: true });
  assert.equal(stepStates(marked, id => facts[id], { busy: false, asked: false })[2], 'you');
  facts.c1 = fact({ back: true });
  assert.equal(stepStates(marked, id => facts[id], { busy: false, asked: false })[2], 'check');
  facts.c1 = fact({ back: true, checked: true });
  assert.equal(stepStates(marked, id => facts[id], { busy: false, asked: false })[2], 'done');
  facts.c1 = fact({ back: true, failed: true });
  assert.equal(stepStates(marked, id => facts[id], { busy: false, asked: false })[2], 'fail');
  // Its conversation is gone: only its own word is left.
  assert.deepEqual(stepStates(marked, () => undefined, { busy: false, asked: false }).slice(0, 3), ['done', 'done', 'todo']);
});

test('steps written by a run are bounded and name only the task\'s conversations, the user or 领航', () => {
  const many = Array.from({ length: 20 }, (_, index) => ({ text: '第 ' + index + ' 步 ' + 'x'.repeat(200), by: 'lead', note: 'n'.repeat(300) }));
  const steps = stepsFrom(many, new Set());
  assert.equal(steps.length, TASK_TEXT.steps);
  assert.ok(steps.every(step => step.text.length === TASK_TEXT.step && step.note.length === TASK_TEXT.note));
  assert.deepEqual(stepsFrom([{ text: '  ' }, { text: '看', by: 'c1', done: true }], new Set(['c1'])), [{ text: '看', by: 'c1', done: true }]);
  assert.throws(() => stepsFrom([{ text: '看', by: 'c9' }], new Set(['c1'])), /by 只能是/);
});

test('a task 领航 does itself: opened without a conversation, written with update_task, handed over to 待验收 with its files', async t => {
  const r = await rig();
  t.after(r.close);
  const lead = r.lead();
  lead.setEnabled(true);
  let id = '';
  const replies = [];
  r.w.script = ({ said, results }) => {
    if (!said.includes('对比')) return '没事';
    if (!results) return [['open_task', { goal: '对比一下两个分支的登录实现，顺便讲清楚断线重连有什么差别', title: '登录实现对比' }]];
    replies.push(results);
    const step = replies.length;
    if (step === 1) {
      id = /任务 ID (\S+?)。/.exec(JSON.stringify(results))?.[1] ?? '';
      mkdirSync(join(r.directory, 'lead', 'home', 'deliverables', id), { recursive: true });
      writeFileSync(join(r.directory, 'lead', 'home', 'deliverables', id, '对比.md'), '# 对比\n\nB 更省事\n');
      return [['update_task', { summary: '两个分支差在会话保存', next: '交给你验收', update: '决定只读代码，不跑测试', steps: [{ text: '读两个分支', by: 'lead', done: true }, { text: '写对比', by: 'lead' }] }]];
    }
    if (step === 2) return [['deliver_task', { summary: '对比写好了：B 更省事', evidence: '读过两个分支的 auth.ts', unconfirmed: '没跑测试，性能差异没法确认' }]];
    return '写好了，在成果里';
  };
  lead.say('对比一下两个分支的登录实现', []);
  await r.settle(lead);
  const task = lead.view().board.tasks.find(item => item.id === id);
  assert.ok(task, 'opened: ' + JSON.stringify(replies));
  assert.deepEqual(task.conversations, []);
  // Named by the short title 领航 gave it, not the user's words.
  assert.equal(task.title, '登录实现对比');
  assert.equal(r.w.counts.start, 0);
  assert.deepEqual([task.phase, task.label, task.status], ['accept', '待验收', 'wait']);
  assert.equal(task.summary, '对比写好了：B 更省事');
  assert.equal(task.assessment.unconfirmed, '没跑测试，性能差异没法确认');
  assert.equal(task.canFinish, true);
  assert.deepEqual(task.steps.map(step => [step.text, step.state]), [['读两个分支', 'done'], ['写对比', 'todo']]);
  assert.ok(task.history.some(note => note.text === '决定只读代码，不跑测试' && note.kind === 'lead'));
  assert.deepEqual(task.deliverables.map(file => [file.name, file.path, file.source]), [['对比.md', 'deliverables/' + id + '/对比.md', 'lead']]);
  // The tools a run writes a task with stay in the task the run is for: a second task is not opened inside the first.
  assert.equal(lead.view().board.tasks.length, 1);
  lead.boardAction({ action: 'done', id });
  assert.equal(lead.view().board.tasks[0].status, 'done');
});

test('update_task refuses an empty write and clips what it keeps; the user\'s words on the task are a line of 决定与更新', async t => {
  const r = await rig();
  t.after(r.close);
  const lead = r.lead();
  lead.setEnabled(true);
  const channel = lead.boardAction({ action: 'channel', name: '客户端', projects: ['app'] });
  const id = lead.boardAction({ action: 'create', channel, goal: '写说明' });
  lead.boardAction({ action: 'start', id });
  await r.settle(lead);
  const outputs = [];
  r.w.script = ({ said, results }) => {
    if (!said.includes('说明')) return '没事';
    if (results) { outputs.push(JSON.stringify(results)); return '好'; }
    return [['update_task', {}], ['update_task', { summary: '长'.repeat(2000), next: '下'.repeat(500) }]];
  };
  lead.boardAction({ action: 'reply', id, text: '说明写到哪了' });
  await r.settle(lead);
  assert.match(outputs.join(''), /至少写一样/);
  const task = lead.view().board.tasks[0];
  assert.equal(task.summary.length, TASK_TEXT.summary);
  assert.equal(task.next.length, TASK_TEXT.next);
  assert.ok(task.history.some(note => note.kind === 'you' && note.text.includes('说明写到哪了')), JSON.stringify(task.history));
});

test('停下这件任务 stops what runs there and holds the task, nothing else', async t => {
  const r = await rig();
  t.after(r.close);
  const lead = r.lead();
  lead.setEnabled(true);
  const channel = lead.boardAction({ action: 'channel', name: '客户端', projects: ['app'] });
  const id = lead.boardAction({ action: 'create', channel, goal: '检查登录' });
  r.w.script = ({ results }) => results ? '已派' : [['start_work', { project: 'app', text: '检查登录' }]];
  lead.boardAction({ action: 'start', id });
  await r.settle(lead);
  const other = r.w.conv('别的');
  r.w.turn(other, { status: 'running' });
  await lead.stopTask(id);
  const stopped = Object.values(r.w.turns).flat().filter(turn => turn.cancelRequested).map(turn => turn.conversationId);
  assert.deepEqual(stopped, [r.w.conversations[0].id]);
  const task = lead.view().board.tasks.find(item => item.id === id);
  assert.equal(task.paused, true);
  assert.ok(task.history.some(note => note.text === '你停下了这件任务'));
  assert.throws(() => lead.boardAction({ action: 'stop', id: lead.boardAction({ action: 'create', goal: '以后再说', later: true }) }), /只能停下当前任务/);
});

test('an older board\'s 做完直接合 (and its per-conversation merge list before it) grants nothing: one line per task not done says it is gone, once; older raised limits grant nothing either', async t => {
  const r = await rig();
  t.after(r.close);
  mkdirSync(join(r.directory, 'lead'), { recursive: true });
  const task = (id, extra) => ({ id, channel: '', title: id, goal: id, project: 'app', state: 'active', pinned: false, updated: later(), history: [{ at: later(), text: '你写的话' }], conversations: ['c1', 'c2'], delegated: ['c1', 'c2'], ...extra });
  const check = { turn: 'c1:t1|c2:t2', verdict: 'ready', summary: '旧的核对', evidence: '读过' };
  writeFileSync(join(r.directory, 'lead', 'board.json'), JSON.stringify({ channels: [], tasks: [
    task('switch', { autoMerge: true, reviews: { c1: { ...check, turn: 't1' } }, overall: check }),
    task('all', { project: 'web', mergeAllowed: ['c1', 'c2'] }),
    task('some', { project: 'api', mergeAllowed: ['c1'] }),
    task('finished', { project: 'old', state: 'done', autoMerge: true }),
    task('off', { project: 'docs', autoMerge: false }),
  ] }));
  // An older version's raised limits (main's 合并门槛): how big a merge under 做完直接合 could be, never a grant of its own.
  writeFileSync(join(r.directory, 'lead', 'state.json'), JSON.stringify({ limits: { app: { files: 20, lines: 800 }, docs: { files: 40, lines: 1600 } } }));
  const lead = r.lead();
  assert.deepEqual(lead.view().limits, []);
  assert.deepEqual(r.state().grants ?? {}, {});
  // (The older field stays in the file, unread.)
  assert.deepEqual(r.state().limits.app, { files: 20, lines: 800 });
  const notes = () => r.lines().filter(line => line.type === 'note' && /做完直接合/.test(line.text));
  assert.deepEqual(notes().map(line => line.text.match(/「(\w+)」/)[1]).sort(), ['all', 'switch']);
  assert.match(notes().find(line => line.text.includes('switch')).text, /^升级说明：「switch」开过的「做完直接合」没有了：合并现在都出卡片等你定；想让我在某个项目里直接合，就在那里的合并卡片上勾「以后直接合」/);
  // The board loads, says nothing of the old switch or checks of each conversation, and is written without them.
  const tasks = Object.fromEntries(lead.view().board.tasks.map(item => [item.id, item]));
  assert.ok(Object.values(tasks).every(item => !('autoMerge' in item) && !('reviews' in item)));
  assert.ok(tasks.some.history.some(note => note.text === '你写的话'));
  const saved = JSON.parse(readFileSync(join(r.directory, 'lead', 'board.json'), 'utf8'));
  assert.ok(saved.tasks.every(item => !('mergeAllowed' in item) && !('autoMerge' in item) && !('reviews' in item)));
  assert.equal(saved.tasks.find(item => item.id === 'switch').overall.summary, '旧的核对');
  // A restart says nothing again, and grants nothing.
  r.lead();
  assert.equal(notes().length, 2);
  assert.deepEqual(r.lead().view().limits, []);
});

test('a 成果 file opens on both Apps: previewed (text or image) or read whole, and nothing outside the home', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-lead-task-home-'));
  const home = join(root, 'home');
  mkdirSync(join(home, 'deliverables', 't1'), { recursive: true });
  writeFileSync(join(home, 'deliverables', 't1', '对比.md'), '# 对比\n');
  writeFileSync(join(home, 'deliverables', 't1', 'shot.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6300010000050001a5f645400000000049454e44ae426082', 'hex'));
  writeFileSync(join(root, 'state.json'), '{}');
  symlinkSync(join(root, 'state.json'), join(home, 'deliverables', 't1', 'link.md'));
  assert.deepEqual([homeFile(home, 'deliverables/t1/对比.md', 'preview')].map(file => [file.kind, file.content]), [['text', '# 对比\n']]);
  assert.equal(homeFile(home, 'deliverables/t1/shot.png', 'preview').kind, 'image');
  assert.equal(Buffer.from(homeFile(home, 'deliverables/t1/对比.md', 'raw').data, 'base64').toString(), '# 对比\n');
  for (const path of ['../state.json', 'deliverables/t1/link.md']) for (const mode of ['preview', 'raw']) assert.throws(() => homeFile(home, path, mode), error => error.status === 403, path + ' ' + mode);
});

test('a seeded playbook is written once: what the user changed or deleted stays so, and the marker is not in the home', () => {
  const state = mkdtempSync(join(tmpdir(), 'cf-lead-task-seed-'));
  const home = join(state, 'home');
  const files = () => { const f = new LeadFiles(home); f.initialize({ rules: '', memory: '', playbooks: [] }); return f; };
  const seeds = [{ name: '界面改动', text: '# 界面改动\n\n打开截图自己看\n' }];
  files().seed(seeds);
  const path = join(home, 'playbooks', readdirSync(join(home, 'playbooks'))[0]);
  assert.match(readFileSync(path, 'utf8'), /打开截图自己看/);
  writeFileSync(path, '# 界面改动\n\n我改过的\n');
  files().seed(seeds);
  assert.match(readFileSync(path, 'utf8'), /我改过的/);
  rmSync(path);
  files().seed(seeds);
  assert.deepEqual(readdirSync(join(home, 'playbooks')), []);
  assert.ok(!readdirSync(home).some(name => name.includes('seeded')));
  assert.deepEqual(JSON.parse(readFileSync(join(state, 'seeded.json'), 'utf8')), ['界面改动']);
});

test('the overall check is an event of the task\'s own lane: not while the task is paused or out of rounds, a round of its own, once for how the task stands', async t => {
  const r = await rig();
  t.after(r.close);
  const lead = r.lead();
  lead.setEnabled(true);
  const c = r.w.conv('登录页改版');
  lead.setFollow(c.id, true);
  const id = lead.taskLinks().get(c.id).taskId;
  lead.boardAction({ action: 'budget', id, budget: 1 });
  let checks = 0;
  r.w.script = ({ prompt, event, results }) => {
    if (results) return '';
    if (prompt.includes(CHECKING)) { checks += 1; return [['assess_task', { verdict: 'ready', summary: '改好了', evidence: '读过它的回答' }]]; }
    return /还差测试/.test(event) ? [['reply', { conversation: c.id, text: '把测试补上', reason: '原来交代的范围' }]] : [['nothing', {}]];
  };
  // Paused: what stopped there is not taken up, and nothing is checked.
  lead.boardAction({ action: 'pause', id, paused: true });
  r.w.turn(c, { status: 'done', answer: '改好了，还差测试', finishedAt: later() });
  await r.settle(lead);
  assert.equal(checks, 0);
  assert.equal(r.w.counts.send, 0);
  // Going on: its session sends it on (the task's one round), and the turn that comes of it ends.
  lead.boardAction({ action: 'pause', id, paused: false });
  await r.settle(lead);
  assert.equal(r.w.counts.send, 1);
  r.w.turn(c, { status: 'done', answer: '测试补上了', finishedAt: later() });
  await r.settle(lead);
  // Out of rounds: the user is asked whether it goes on; nothing is checked meanwhile.
  assert.equal(checks, 0);
  assert.ok(lead.view().items.some(item => item.type === 'ask' && item.kind === 'budget' && !item.resolved));
  lead.boardAction({ action: 'budget', id, budget: 2 });
  await r.settle(lead);
  await r.settle(lead);
  // The check came by itself, after its session was told of the last turn, and took the second round.
  assert.equal(checks, 1);
  const task = lead.view().board.tasks.find(item => item.id === id);
  assert.deepEqual([task.rounds, task.phase, task.label], [2, 'accept', '待验收']);
  // Once for how the task stands.
  for (let index = 0; index < 3; index += 1) await r.settle(lead);
  assert.equal(checks, 1);
});

test('the task\'s own session writes the task with update_task when one of its conversations stops; it cannot open another task there', async t => {
  const r = await rig();
  t.after(r.close);
  const lead = r.lead();
  lead.setEnabled(true);
  const c = r.w.conv('登录页改版');
  lead.setFollow(c.id, true);
  const id = lead.taskLinks().get(c.id).taskId;
  const results = [];
  r.w.script = ({ prompt, results: back }) => {
    if (prompt.includes(CHECKING)) return '';
    if (back) { results.push(...back); return ''; }
    return [['update_task', { summary: '桌面端改好了，手机端还没动', next: '派手机端', steps: [{ text: '改桌面端', by: c.id, done: true }, { text: '改手机端', by: 'lead' }] }], ['open_task', { goal: '另开一件' }]];
  };
  r.w.turn(c, { status: 'done', answer: '桌面端改好了', finishedAt: later() });
  await r.settle(lead);
  const task = lead.view().board.tasks.find(item => item.id === id);
  assert.deepEqual([task.summary, task.next], ['桌面端改好了，手机端还没动', '派手机端']);
  assert.deepEqual(task.steps.map(step => step.text), ['改桌面端', '改手机端']);
  assert.equal(lead.view().board.tasks.length, 1);
  assert.deepEqual(results, ['记下了', 'Tool open_task not found']);
});
