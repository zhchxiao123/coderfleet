// 领航 coming to the user by itself: the patrol (code looks over the tasks every few minutes and wakes the task's kept conversation only
// when something is wrong), the alarms it sets for itself, and the daily brief. Time is a clock the test moves; the backend is the
// in-memory stand-in (lead-world.mjs) with a scripted model, so a model that was asked shows as a request.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { until } from './helpers.mjs';
import { rig, sleep } from './lead-world.mjs';
import { BUDGET_MORE } from '../dist/lead.js';
import { localDay } from '../dist/lead-spend.js';
import { ALARM_CHAIN, ALARMS_MAX, LEFT_MS, PATROL_EVERY_MS, PatrolError, QUIET_MS, briefDue, briefTime, findings, newAlarm } from '../dist/lead-patrol.js';

const MIN = 60_000;
const DAY = 86_400_000;
const iso = ms => new Date(ms).toISOString();
const on = { enabled: true, since: iso(Date.now() - 3_600_000), handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const idle = lead => until(() => lead.view().working, value => value === null, 'idle');
/** One look of the backend's loop, and whatever it started run to its end. */
const look = async lead => { lead.scan(); await sleep(20); await idle(lead); };
const heard = request => JSON.stringify(request.body.messages);
const unasked = (lead, kind) => lead.view().items.filter(item => item.type === 'lead' && item.proactive === kind);
/** A clock the test moves. */
const clock = (start = Date.now()) => { const time = { now: start, read: () => time.now, forward: ms => { time.now += ms; } }; return time; };

test('what a patrol finds, by facts alone: a hung turn, a failure nobody took up, a queued message, an account with nothing left, a task at rest', () => {
  const now = Date.parse('2026-12-14T10:00:00Z');
  const at = minutes => iso(now - minutes * MIN);
  const worker = extra => ({ id: 'c1', name: '导出', status: 'done', attention: false, delegated: true, job: false, card: false, account: 'a', used: 10, others: [], queued: [], ...extra });
  const task = (workers, extra = {}) => [{ id: 'k1', title: '报表', busy: false, assessed: false, workers, ...extra }];
  const kinds = (tasks, since) => findings(tasks, now, since).map(item => item.kind + ' ' + item.key);
  const running = minutes => worker({ status: 'running', live: { id: 't1', activityAt: at(minutes), waiting: false } });
  // A turn that puts something out, waits for an approval, or whose last output is not known, is not hung.
  assert.deepEqual(kinds(task([running(14)])), []);
  assert.deepEqual(kinds(task([worker({ status: 'running', live: { id: 't1', activityAt: at(60), waiting: true } })])), []);
  assert.deepEqual(kinds(task([worker({ status: 'running', live: { id: 't1', activityAt: '', waiting: false } })])), []);
  assert.deepEqual(kinds(task([running(16)])), ['quiet quiet:t1:' + at(16) + ':0']);
  assert.match(findings(task([running(16)]), now)[0].text, /对话「导出」（ID c1）这一轮还显示在跑，但已经 16 分钟没有任何输出和工具动静/);
  // The same silence has the same key until it has doubled; new output is a new key.
  assert.deepEqual(kinds(task([running(29)])), ['quiet quiet:t1:' + at(29) + ':0']);
  assert.deepEqual(kinds(task([running(31)])), ['quiet quiet:t1:' + at(31) + ':1']);
  // A task 领航 is on already, and a conversation it does not follow, are left alone.
  assert.deepEqual(kinds(task([running(40)], { busy: true })), []);
  assert.deepEqual(kinds(task([{ ...running(40), delegated: false }])), []);
  // A failed turn: only when nobody has it (no card), after a while, and only if it failed since 领航 was switched on.
  const failed = (minutes, extra = {}) => worker({ status: 'failed', last: { id: 't2', status: 'failed', finishedAt: at(minutes) }, ...extra });
  assert.deepEqual(kinds(task([failed(9)])), []);
  assert.deepEqual(kinds(task([failed(11, { card: true })])), []);
  assert.deepEqual(kinds(task([failed(11)])), ['failed failed:t2']);
  assert.deepEqual(kinds(task([failed(11)]), at(5)), []);
  // A message that waits for a conversation that is not running.
  const queued = worker({ last: { id: 't2', status: 'done', finishedAt: at(30) }, queued: [{ id: 'f1', createdAt: at(12) }, { id: 'f2', createdAt: at(1) }] });
  assert.deepEqual(kinds(task([queued], { assessed: true })), ['queued queued:c1:f1']);
  assert.match(findings(task([queued], { assessed: true }), now)[0].text, /有 2 条排队的消息 12 分钟了还没发出去/);
  // Its account has nothing left: said at once, with the accounts that still have room, in place of the plain finding.
  const others = [{ name: 'b', used: 40 }, { name: 'c', used: 100 }, { name: 'd', used: null }];
  const out = findings(task([failed(1, { used: 100, others })]), now);
  assert.deepEqual(out.map(item => item.key), ['quota:c1:a:t2']);
  assert.match(out[0].text, /上一轮失败了，要往下做，但它用的账号 a 额度用满了（100%）；这个项目里还有：b（已用 40%）、d（额度未知）/);
  assert.match(findings(task([failed(1, { used: 100 })]), now)[0].text, /这个项目里没有别的账号可换/);
  assert.deepEqual(kinds(task([worker({ used: 100, last: { id: 't2', status: 'done', finishedAt: at(1) } })], { assessed: true })), [], 'a full account with nothing waiting is nobody\'s trouble');
  // Every conversation stopped, no card, nobody checked the outcome: the task is at rest with no one on it.
  const done = (id, minutes, extra = {}) => worker({ id, last: { id: 't-' + id, status: 'done', finishedAt: at(minutes) }, ...extra });
  assert.deepEqual(kinds(task([done('c1', 30), done('c2', 11)])), ['idle idle:k1:c1@t-c1|c2@t-c2']);
  assert.deepEqual(kinds(task([done('c1', 30), done('c2', 9)])), [], 'not yet');
  assert.deepEqual(kinds(task([done('c1', 30), done('c2', 11)], { assessed: true })), [], 'checked, or waiting to be accepted');
  assert.deepEqual(kinds(task([done('c1', 30), done('c2', 11, { card: true })])), [], 'a card waits');
  assert.deepEqual(kinds(task([done('c1', 30), done('c2', 11, { job: true })])), [], 'a branch waits');
  assert.deepEqual(kinds(task([done('c1', 30), running(1)])), [], 'one still runs');
  assert.deepEqual(kinds(task([done('c1', 30), done('c2', 11)]), at(5)), [], 'came to rest before 领航 was on');
  assert.equal(QUIET_MS > PATROL_EVERY_MS && LEFT_MS > PATROL_EVERY_MS, true);
});

test('an alarm is bounded: a note, one of minutes or a time, a minute to seven days ahead, so many at once, so many in a row', () => {
  const now = Date.parse('2026-12-14T10:00:00Z');
  const where = { session: 'main', chain: 0 };
  const refused = (input, waiting = [], place = where) => { try { newAlarm(input, place, waiting, now, 'Asia/Shanghai'); return ''; } catch (error) { assert.ok(error instanceof PatrolError); return error.message; } };
  const alarm = newAlarm({ minutes: 20, note: ' 看测试跑完没有 ' }, { session: 'task-x', taskId: 'x', channel: 'project:app', chain: 1 }, [], now, 'Asia/Shanghai');
  assert.deepEqual([alarm.at, alarm.note, alarm.session, alarm.taskId, alarm.channel, alarm.chain, alarm.setAt], ['2026-12-14T10:20:00.000Z', '看测试跑完没有', 'task-x', 'x', 'project:app', 1, iso(now)]);
  // A clock reading is the workspace's zone's; a field a model fills with nothing (0, '') is not given.
  assert.equal(newAlarm({ at: '2026-12-15T09:00', minutes: 0, note: '看' }, where, [], now, 'Asia/Shanghai').at, '2026-12-15T01:00:00.000Z');
  assert.match(refused({ minutes: 20 }), /note 要写到时候看什么/);
  assert.match(refused({ note: '看' }), /minutes 和 at 写一个/);
  assert.match(refused({ minutes: 5, at: '2026-12-15T09:00', note: '看' }), /minutes 和 at 写一个/);
  assert.match(refused({ minutes: -3, note: '看' }), /minutes 要写成至少 1 的整数/);
  assert.match(refused({ at: '2026-12-14T10:00', note: '看' }), /至少要 1 分钟以后/);
  assert.match(refused({ at: '明天', note: '看' }), /at 要写成能读的时间/);
  assert.match(refused({ minutes: 8 * 24 * 60, note: '看' }), /最多定到 7 天以后/);
  assert.match(refused({ minutes: 60 * 24 * 60, note: '看' }), /最多定到 7 天以后/);
  assert.match(refused({ minutes: 5, note: '看' }, Array.from({ length: ALARMS_MAX }, () => alarm)), new RegExp('已经有 ' + ALARMS_MAX + ' 个闹钟在等'));
  assert.equal(refused({ minutes: 5, note: '看' }, [], { session: 'main', chain: ALARM_CHAIN }), '');
  assert.match(refused({ minutes: 5, note: '看' }, [], { session: 'main', chain: ALARM_CHAIN + 1 }), /不能再接着定：要反复做的事，告诉用户建一个定时/);
});

test('the brief is due once a day, from its time on, only if 领航 was on before that time; a time is HH:MM or nothing', () => {
  const zone = 'Asia/Shanghai';
  const at = reading => Date.parse(reading + '+08:00');
  const state = { briefAt: '09:00', briefed: '', since: '2026-12-10T00:00:00.000Z' };
  assert.equal(briefDue(state, at('2026-12-14T08:59'), zone), '');
  assert.equal(briefDue(state, at('2026-12-14T09:00'), zone), '2026-12-14');
  assert.equal(briefDue(state, at('2026-12-14T23:30'), zone), '2026-12-14');
  assert.equal(briefDue({ ...state, briefed: '2026-12-14' }, at('2026-12-14T23:30'), zone), '');
  // Days without one (the backend was down): still only today's.
  assert.equal(briefDue({ ...state, briefed: '2026-12-09' }, at('2026-12-14T14:00'), zone), '2026-12-14');
  assert.equal(briefDue({ ...state, briefAt: '' }, at('2026-12-14T14:00'), zone), '');
  // Switched on after today's time: the first one is tomorrow's.
  assert.equal(briefDue({ ...state, since: iso(at('2026-12-14T09:30')) }, at('2026-12-14T14:00'), zone), '');
  assert.equal(briefDue({ ...state, since: iso(at('2026-12-14T09:30')) }, at('2026-12-15T09:00'), zone), '2026-12-15');
  assert.deepEqual(['09:00', '7:05', ' 23:59 ', '', '24:00', '9', '09:60', 9, null].map(briefTime), ['09:00', '07:05', '23:59', '', undefined, undefined, undefined, undefined, undefined]);
});

test('a turn hung without any event is found within the patrol interval and put to the task\'s kept conversation, once; with nothing wrong no model is asked', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ delegated: true, clock: time.read });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('导出报表');
    const taskId = lead.taskLinks().get(c.id).taskId;
    r.w.script = ({ prompt, said }) => /巡查发现/.test(prompt) ? '「导出报表」卡住了，建议停下重来。' : said ? '记下了' : '没事';
    lead.say('这件事只许看，不许改线上配置', [], { taskId });
    await idle(lead);
    const before = r.llm.requests.length;
    const turn = r.w.turn(c, { status: 'running', prompt: '导出', activityAt: iso(time.now) });
    // It runs and puts things out: patrol after patrol, nothing is found and no model is asked.
    for (let round = 0; round < 3; round += 1) {
      await look(lead);
      time.forward(PATROL_EVERY_MS);
      turn.activityAt = iso(time.now);
    }
    assert.equal(r.llm.requests.length, before);
    assert.deepEqual(r.state().patrolled ?? [], []);
    // Then it hangs: no output, no event of any kind. Not long enough yet…
    time.forward(QUIET_MS - MIN);
    await look(lead);
    assert.equal(r.llm.requests.length, before);
    // …and at the next patrol after it has been silent long enough, the task's kept conversation is woken with what was found.
    time.forward(PATROL_EVERY_MS);
    await look(lead);
    assert.equal(r.llm.requests.length, before + 1);
    const request = r.llm.requests.at(-1);
    assert.match(request.prompt, /巡查发现[\s\S]*对话「导出报表」（ID c1）这一轮还显示在跑，但已经 19 分钟没有任何输出和工具动静/);
    assert.match(heard(request), /这件事只许看，不许改线上配置/, 'what was said in the task is there to read');
    // It has the task's session's tools, as for anything else of the task: look, set an alarm, act on the task's own conversations,
    // ask the user on a card; nothing that is the user's alone (speaking for them anywhere, 定时, answering cards).
    const tools = request.body.tools.map(item => item.name);
    for (const name of ['read_conversation', 'read_task', 'wake_me', 'suggest_task', 'reply', 'stop', 'start_work', 'ask_user', 'nothing']) assert.ok(tools.includes(name), name);
    for (const name of ['send', 'schedule', 'answer_card', 'start_saved_task', 'propose_project', 'add_rule']) assert.ok(!tools.includes(name), name);
    // What it says is said to the user, in its thread and the task's record, and both Apps are told to notify.
    const [line] = unasked(lead, 'patrol');
    assert.deepEqual([line.text, line.taskId], ['「导出报表」卡住了，建议停下重来。', taskId]);
    assert.equal(lead.view().board.tasks.find(item => item.id === taskId).history[0].text, '「导出报表」卡住了，建议停下重来。');
    assert.deepEqual(lead.notices().map(item => [item.id, item.kind, item.text]), [[line.id, 'patrol', '「导出报表」卡住了，建议停下重来。']]);
    // The same thing is not told twice, also after a restart…
    time.forward(PATROL_EVERY_MS);
    await look(lead);
    const again = r.lead();
    await look(again);
    assert.equal(r.llm.requests.length, before + 1);
    // …until it changes: the silence has doubled.
    time.forward(QUIET_MS);
    await look(again);
    assert.equal(r.llm.requests.length, before + 2);
    assert.match(r.llm.requests.at(-1).prompt, /已经 39 分钟没有任何输出/);
    // It puts something out again: nothing is wrong any more.
    turn.activityAt = iso(time.now);
    time.forward(PATROL_EVERY_MS);
    await look(again);
    assert.equal(r.llm.requests.length, before + 2);
  } finally { await r.close(); }
});

test('nothing is patrolled while 巡查 is off, the task is paused, or 领航 is off', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ delegated: true, clock: time.read });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('导出报表');
    const taskId = lead.taskLinks().get(c.id).taskId;
    r.w.turn(c, { status: 'running', prompt: '导出', activityAt: iso(time.now - 20 * MIN) });
    r.w.script = ({ prompt }) => /巡查发现/.test(prompt) ? [['nothing', {}]] : '没事';
    const round = async () => { time.forward(PATROL_EVERY_MS); await look(lead); return r.llm.requests.length; };
    lead.setPatrol(false);
    assert.equal(lead.view().patrol, false);
    assert.equal(await round(), 0);
    lead.setPatrol(true);
    lead.boardAction({ action: 'pause', id: taskId, paused: true });
    assert.equal(await round(), 0);
    lead.boardAction({ action: 'pause', id: taskId, paused: false });
    lead.setEnabled(false);
    assert.equal(await round(), 0);
    lead.setEnabled(true);
    assert.equal(await round(), 1);
    // Looked at and found to be nothing: nothing is said to the user, and it is not put to the model again.
    assert.deepEqual(unasked(lead, 'patrol'), []);
    assert.equal(await round(), 1);
    assert.throws(() => lead.setPatrol('yes'), /巡查只能是开或关/);
  } finally { await r.close(); }
});

test('a failure nobody took up: the patrol\'s run says to that conversation only what 领航 may say there by itself', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ delegated: true, clock: time.read });
  try {
    // (The failed turn's own event went down with a crash: marked handled, nothing written about it.)
    r.seed(null, { ...on, handled: ['t:t2'] });
    const lead = r.lead();
    const c = r.w.conv('同步脚本');
    const failed = r.w.turn(c, { status: 'failed', error: 'ECONNRESET', prompt: '跑同步', createdAt: iso(time.now - 12 * MIN), finishedAt: iso(time.now - 11 * MIN) });
    assert.equal(failed.id, 't2');
    const answers = [];
    r.w.script = ({ prompt, results }) => {
      if (!/巡查发现/.test(prompt)) return '没事';
      if (results) { answers.push(results[0]); return answers.length === 1 ? [['reply', { conversation: c.id, text: '连接断了，再跑一次同步', reason: '连接失败，重试' }]] : '同步连接断了，让它重跑了一次'; }
      return [['reply', { conversation: c.id, text: '把改动推到主分支再重试', reason: '重试' }]];
    };
    await look(lead);
    assert.match(r.llm.requests[0].prompt, /对话「同步脚本」（ID c1）上一轮失败了，已经 11 分钟没人接手，也没有卡片在等用户/);
    // What cannot be taken back is refused, as after a finished turn; the retry goes out with its boundary, as 领航's own.
    assert.match(answers[0], /没做成：这句话里有合并、推送/);
    assert.equal(r.w.counts.send, 1);
    assert.match(r.w.turns[c.id].at(-1).prompt, /^连接断了，再跑一次同步\n（这句是领航替我回的/);
    const did = lead.view().items.find(item => item.type === 'did');
    assert.deepEqual([did.action, did.said], ['reply', '连接断了，再跑一次同步']);
    // What it says of what it did is said to the user, as something it came with by itself.
    assert.deepEqual(unasked(lead, 'patrol').map(item => item.text), ['同步连接断了，让它重跑了一次']);
    assert.deepEqual(r.state().patrolled, ['failed:t2']);
  } finally { await r.close(); }
});

test('a task whose conversations all stopped with nothing pending is found; when the model cannot be asked, the finding itself is told once', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ delegated: true, clock: time.read });
  try {
    r.seed(null, { ...on, handled: ['t:t2'] });
    const lead = r.lead();
    const c = r.w.conv('整理文档');
    r.w.turn(c, { status: 'done', answer: '整理好了', prompt: '整理', createdAt: iso(time.now - 12 * MIN), finishedAt: iso(time.now - 11 * MIN) });
    // (The overall check that comes by itself is asked of the same model, which is down: the task is left unchecked.)
    r.w.check = undefined;
    r.w.script = () => { throw new Error('down'); };
    await look(lead);
    assert.ok(r.llm.requests.length >= 1);
    const held = lead.view().board.tasks[0];
    assert.deepEqual([held.status, held.label], ['held', '停着']);
    assert.match(held.guide, /上次核对没做成/);
    assert.deepEqual(unasked(lead, 'patrol'), [], 'the check was on its way when the patrol came by');
    time.forward(PATROL_EVERY_MS);
    await look(lead);
    const [line] = unasked(lead, 'patrol');
    assert.match(line.text, /^巡查「整理文档」发现下面的情况，我没能处理（系统模型服务出错），你看一眼：\n- 这件任务的 1 个对话都停下了（最后一个停在 16 分钟前），没有卡片在等用户，也还没有核对结论：现在没有人在推进$/);
    const asked = r.llm.requests.length;
    time.forward(PATROL_EVERY_MS);
    await look(lead);
    assert.equal(r.llm.requests.length, asked, 'told: not asked again');
  } finally { await r.close(); }
});

test('a turn 领航 read and found nothing in is not the patrol\'s to find again', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ delegated: true, clock: time.read });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('整理文档');
    r.w.turn(c, { status: 'done', answer: '整理好了', prompt: '整理', createdAt: iso(time.now - 12 * MIN), finishedAt: iso(time.now - 11 * MIN) });
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['nothing', {}]] : '不该问到';
    await look(lead);
    assert.equal(r.llm.requests.length, 1);
    // (Nothing pending in its task: the overall check came by itself.)
    assert.equal(r.checks.length, 1);
    assert.equal(lead.view().items.filter(item => item.type === 'seen').length, 1);
    time.forward(PATROL_EVERY_MS);
    await look(lead);
    assert.equal(r.llm.requests.length, 1);
  } finally { await r.close(); }
});

test('an alarm whose run is stopped before it looked (领航 switched off) waits again', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ clock: time.read });
  let release = () => {};
  try {
    r.seed(null, on);
    const lead = r.lead();
    r.w.script = ({ prompt, said, results }) => /闹钟到了/.test(prompt) ? new Promise(resolve => { release = () => resolve('看过了，没事。'); })
      : results ? '好' : said ? [['wake_me', { minutes: 5, note: '看部署' }]] : '没事';
    lead.say('5 分钟后看部署');
    await idle(lead);
    time.forward(6 * MIN);
    lead.scan();
    await until(() => r.llm.requests.filter(request => /闹钟到了/.test(request.prompt)).length, count => count === 1, 'the alarm\'s run asked the model');
    assert.deepEqual(r.state().alarms, [], 'off the list while its run goes on');
    lead.setEnabled(false);
    await idle(lead);
    assert.deepEqual(r.state().alarms.map(item => item.note), ['看部署']);
    assert.deepEqual(unasked(lead, 'alarm'), []);
  } finally { release(); await r.close(); }
});

test('wake_me: an alarm survives a restart and comes back in the same kept conversation with its note, for one run that opens no work', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ clock: time.read });
  try {
    r.seed(null, on);
    const lead = r.lead();
    r.w.script = ({ prompt, said, results }) => /闹钟到了/.test(prompt) ? '测试跑完了，都过了。'
      : results ? '好，20 分钟后我回来看。' : said ? [['wake_me', { minutes: 20, note: '看 c1 的测试跑完没有' }]] : '没事';
    lead.say('20 分钟后帮我看看测试');
    await idle(lead);
    assert.match(r.llm.requests.at(-1).results[0], /^定好了：\w+ · \d\d-\d\d \d\d:\d\d · 看 c1 的测试跑完没有。到时候会在这里叫醒你一次。$/);
    const [alarm] = r.state().alarms;
    assert.deepEqual([alarm.at, alarm.note, alarm.session, alarm.chain], [iso(time.now + 20 * MIN), '看 c1 的测试跑完没有', 'main', 0]);
    // The backend restarts; not due yet: nothing.
    const again = r.lead();
    const before = r.llm.requests.length;
    time.forward(19 * MIN);
    await look(again);
    assert.equal(r.llm.requests.length, before);
    // Stopped, it waits; started again, it comes: one run, in 领航's own kept conversation, with the note.
    again.setEnabled(false);
    time.forward(2 * MIN);
    await look(again);
    assert.equal(r.llm.requests.length, before);
    assert.equal(r.state().alarms.length, 1);
    again.setEnabled(true);
    await look(again);
    assert.equal(r.llm.requests.length, before + 1);
    const request = r.llm.requests.at(-1);
    assert.match(request.prompt, /## 你给自己定的闹钟到了（不是用户说的话）[\s\S]*看 c1 的测试跑完没有/);
    assert.match(heard(request), /20 分钟后帮我看看测试[\s\S]*好，20 分钟后我回来看。/);
    const tools = request.body.tools.map(item => item.name);
    for (const name of ['start_work', 'send', 'stop', 'schedule', 'run_schedule', 'answer_card', 'reply', 'follow']) assert.ok(!tools.includes(name), name);
    assert.deepEqual(unasked(again, 'alarm').map(item => item.text), ['测试跑完了，都过了。']);
    assert.deepEqual(r.state().alarms, []);
    await look(again);
    assert.equal(r.llm.requests.length, before + 1, 'once');
  } finally { await r.close(); }
});

test('alarms are listed and cancelled by the model, each kept conversation its own; an alarm\'s run may set the next only so many times; a paused task\'s alarm waits', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ delegated: true, clock: time.read });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('压测');
    const taskId = lead.taskLinks().get(c.id).taskId;
    const results = [];
    let plan = [];
    r.w.script = ({ prompt, results: got }) => {
      if (got) results.push(got[0]);
      // An alarm's run sets the next one, and says what it was told.
      if (/闹钟到了/.test(prompt)) return got ? got[0] : [['wake_me', { minutes: 10, note: '接着看压测' }]];
      return plan.shift()?.(got) ?? '好';
    };
    const say = async (words, steps, scope = {}) => { plan = steps; lead.say(words, [], scope); await idle(lead); };
    await say('半小时后看压测', [() => [['wake_me', { minutes: 30, note: '看压测结果' }]]], { taskId });
    await say('明早提醒我看账单', [() => [['wake_me', { minutes: 600, note: '看账单' }]]]);
    const [inTask, inMain] = r.state().alarms;
    assert.deepEqual([inTask.session.startsWith('task-'), inTask.taskId, inMain.session, inMain.taskId], [true, taskId, 'main', undefined]);
    // From the task only its own is seen; from 领航's own thread, both. A cancelled one is gone; another conversation's cannot be.
    await say('这件任务定了哪些闹钟', [() => [['list_alarms', {}]], () => [['cancel_alarm', { id: inMain.id }]]], { taskId });
    assert.deepEqual(results.slice(-2), [inTask.id + ' · ' + results.at(-2).split(' · ')[1] + ' · 看压测结果', '没有这个闹钟：' + inMain.id]);
    await say('定了哪些闹钟', [() => [['list_alarms', {}]], () => [['cancel_alarm', { id: inMain.id }]]]);
    assert.match(results.at(-2), new RegExp(inTask.id + ' · .* · 看压测结果\\n' + inMain.id + ' · .* · 看账单'));
    assert.equal(results.at(-1), '取消了');
    assert.deepEqual(r.state().alarms.map(item => item.id), [inTask.id]);
    // The task is paused: its alarm waits. Resumed, it comes back in the task's kept conversation, and may say there what a patrol's run may.
    lead.boardAction({ action: 'pause', id: taskId, paused: true });
    time.forward(31 * MIN);
    const before = r.llm.requests.length;
    await look(lead);
    assert.equal(r.llm.requests.length, before);
    lead.boardAction({ action: 'pause', id: taskId, paused: false });
    await look(lead);
    const request = r.llm.requests.find(item => /闹钟到了/.test(item.prompt));
    assert.match(heard(request), /半小时后看压测/);
    assert.ok(request.body.tools.some(item => item.name === 'reply'));
    // Each run set the next: three in a row, then no more.
    for (let round = 0; round < ALARM_CHAIN + 1; round += 1) { time.forward(11 * MIN); await look(lead); }
    assert.deepEqual(r.state().alarms, []);
    const said = unasked(lead, 'alarm').map(item => item.text);
    assert.equal(said.length, ALARM_CHAIN + 1);
    for (const words of said.slice(0, ALARM_CHAIN)) assert.match(words, /^定好了：/);
    assert.match(said.at(-1), /闹钟已经一个接一个定了 3 次，不能再接着定：要反复做的事，告诉用户建一个定时/);
    assert.equal(unasked(lead, 'alarm')[0].taskId, taskId);
  } finally { await r.close(); }
});

test('the brief: once a day at 简报时间, written by the model in 领航\'s own conversation from facts; not twice, one after days down, none while off', { timeout: 60_000 }, async () => {
  // (Tomorrow by the clock, so that everything the stand-in backend stamps with the real time is before it.)
  const midnight = Math.floor(Date.now() / DAY) * DAY + DAY;
  const time = clock(midnight + 8 * 60 * MIN + 59 * MIN);
  const r = await rig({ clock: time.read });
  try {
    r.seed(null, { ...on, briefAt: '09:00', patrol: false });
    const lead = r.lead();
    const c = r.w.conv('导出报表');
    lead.setFollow(c.id, true);
    r.w.turn(c, { status: 'failed', error: '超时', prompt: '导出' });
    r.w.accounts = [{ name: 'a', type: 'claude', used: 62 }, { name: 'b', type: 'codex', used: null }];
    // (The failed turn goes to the task's session, which hands it to the user on a card.)
    r.w.script = ({ prompt, said, event, results }) => results ? '' : /今天的简报/.test(prompt) ? '等你的：「导出报表」失败了，要你定怎么办。额度：a 62%。' : said ? '在'
      : /失败了/.test(event) ? [['ask_user', { question: '这一轮失败了：超时', conversation: c.id }]] : '没事';
    lead.say('在吗');
    await idle(lead);
    await look(lead);
    assert.equal(lead.view().items.filter(item => item.type === 'ask' && item.kind === 'decide').length, 1, 'a card waits');
    const before = r.llm.requests.length;
    assert.equal(lead.view().briefAt, '09:00');
    // 08:59: not yet. 09:00: one run, in 领航's own kept conversation, from facts gathered in code.
    await look(lead);
    assert.equal(r.llm.requests.length, before);
    time.forward(MIN);
    await look(lead);
    assert.equal(r.llm.requests.length, before + 1);
    const request = r.llm.requests.at(-1);
    assert.match(request.prompt, /## 今天的简报[\s\S]*等用户回的卡片（1）：\n- 【导出报表】这一轮失败了：超时[\s\S]*各账号额度：a 已用 62%、b 额度未知/);
    assert.match(heard(request), /在吗/);
    const tools = request.body.tools.map(item => item.name);
    assert.ok(tools.includes('suggest_task'));
    for (const name of ['start_work', 'send', 'schedule', 'reply', 'nothing']) assert.ok(!tools.includes(name), name);
    const [line] = unasked(lead, 'brief');
    assert.deepEqual([line.text, line.taskId, line.channel], ['等你的：「导出报表」失败了，要你定怎么办。额度：a 62%。', undefined, undefined]);
    assert.deepEqual(lead.notices().map(item => item.kind), ['brief']);
    // Not twice a day.
    time.forward(5 * 60 * MIN);
    await look(lead);
    assert.equal(r.llm.requests.length, before + 1);
    // The backend was down for three days: one brief when it is back, not one for each day missed.
    time.forward(3 * DAY);
    const again = r.lead();
    await look(again);
    await look(again);
    assert.equal(r.llm.requests.length, before + 2);
    assert.match(r.llm.requests.at(-1).prompt, /从 \d\d-\d\d 09:00 到现在/);
    // Off, or no time set: none.
    again.setEnabled(false);
    time.forward(DAY);
    await look(again);
    assert.equal(r.llm.requests.length, before + 2);
    again.setBriefAt('');
    again.setEnabled(true);
    await look(again);
    assert.equal(r.llm.requests.length, before + 2);
    assert.equal(again.view().briefAt, '');
    // A time set that has passed today: the first brief at it is tomorrow's.
    assert.throws(() => again.setBriefAt('25:00'), /简报时间写成 09:00 这样的时间；留空就是不发/);
    again.setBriefAt('7:05');
    assert.equal(again.view().briefAt, '07:05');
    await look(again);
    assert.equal(r.llm.requests.length, before + 2);
    // (Switching it off closed the card: something else to say tomorrow.)
    again.boardAction({ action: 'create', goal: '给导出补测试' });
    time.forward(DAY);
    await look(again);
    assert.equal(r.llm.requests.length, before + 3);
    assert.equal(unasked(again, 'brief').length, 3);
  } finally { await r.close(); }
});

test('no brief is written when there is nothing to say; the brief may suggest a task, which nobody starts', { timeout: 60_000 }, async () => {
  const midnight = Math.floor(Date.now() / DAY) * DAY + DAY;
  const time = clock(midnight + 9 * 60 * MIN);
  const r = await rig({ clock: time.read });
  try {
    r.seed(null, { ...on, briefAt: '09:00' });
    const lead = r.lead();
    r.w.script = ({ prompt, results }) => !/今天的简报/.test(prompt) ? '没事' : results ? '今天建议先做「补测试」，我提了一条建议。' : [['suggest_task', { goal: '给导出补测试', title: '导出补测试' }]];
    await look(lead);
    assert.equal(r.llm.requests.length, 0);
    assert.equal(r.state().briefed, iso(time.now).slice(0, 10), 'today is done with');
    // Something to say the next day: a task put off.
    lead.boardAction({ action: 'create', goal: '补测试' });
    time.forward(DAY);
    await look(lead);
    assert.match(r.llm.requests[0].prompt, /放在「稍后」的任务（1）：\n- 补测试/);
    assert.deepEqual(unasked(lead, 'brief').map(item => item.text), ['今天建议先做「补测试」，我提了一条建议。']);
    const suggested = lead.view().board.tasks.filter(item => item.state === 'suggested');
    assert.deepEqual(suggested.map(item => [item.title, item.goal, item.conversations.length, item.history[0].evidence]), [['导出补测试', '给导出补测试', 0, '简报']]);
    assert.equal(r.w.counts.start, 0);
  } finally { await r.close(); }
});

// ── With what holds 领航 back (lead-spend.ts): the daily cap, a task's budget ─────────────────────────────

/** What was spent before the backend started: today's amount so far (the stand-in backend's day is UTC's). */
const spentToday = (r, usd) => {
  mkdirSync(join(r.directory, 'lead'), { recursive: true });
  writeFileSync(join(r.directory, 'lead', 'spend.json'), JSON.stringify({ days: { [localDay(new Date(), 'UTC')]: { runs: 9, requests: 9, input: 9, output: 9, usd } }, tasks: {} }));
};

test('at the daily cap what 领航 does unasked waits as any event does, its own thread\'s alarm and brief too, while the user is answered; the cap raised, each runs once, listed while it goes on and with its steps under what it said', { timeout: 60_000 }, async () => {
  // (Tomorrow by the clock, as for the brief above; the day that is spent is the real one.)
  const midnight = Math.floor(Date.now() / DAY) * DAY + DAY;
  const time = clock(midnight + 9 * 60 * MIN + MIN);
  const r = await rig({ delegated: true, clock: time.read });
  let release = () => {};
  try {
    r.seed(null, { ...on, spendCap: 5, briefAt: '09:00',
      alarms: [{ id: 'a1', at: iso(time.now - MIN), note: '看部署好了没有', setAt: iso(time.now - 10 * MIN), session: 'main', chain: 0 }] });
    spentToday(r, 5);
    const lead = r.lead();
    const c = r.w.conv('导出报表');
    const taskId = lead.taskLinks().get(c.id).taskId;
    r.w.turn(c, { status: 'running', prompt: '导出', activityAt: iso(time.now - 20 * MIN) });
    r.w.script = ({ prompt, said, results }) => /巡查发现/.test(prompt) ? (results ? '「导出报表」卡住了，建议停下重来。' : { text: '先看看这件任务。', calls: [['read_task', { task: taskId }]] })
      : /闹钟到了/.test(prompt) ? new Promise(resolve => { release = () => resolve('部署好了。'); })
        : /今天的简报/.test(prompt) ? '今天先看「导出报表」。' : said ? '在' : '没事';
    const told = () => lead.view().items.filter(item => item.type === 'note' && /今天的花费到上限了/.test(item.text));
    // All three are due, and none is put to the model, however often it looks: the alarm stays set, today's brief unwritten, the finding untold.
    assert.equal(lead.mayAdvance(), false);
    await look(lead);
    time.forward(PATROL_EVERY_MS);
    await look(lead);
    assert.equal(r.llm.requests.length, 0);
    assert.deepEqual([lead.view().going, r.state().alarms.map(item => item.id), r.state().briefed, r.state().patrolled], [[], ['a1'], '', []]);
    assert.equal(told().length, 1, 'the user is told once');
    // What the user says is answered all the same.
    lead.say('在吗');
    await idle(lead);
    assert.deepEqual(r.llm.requests.map(request => request.prompt.includes('在吗')), [true]);
    // The cap raised: each is taken up. While the alarm's run goes on it is listed as any event's run, by what it is.
    lead.setSpendCap(50);
    await until(() => unasked(lead, 'patrol'), lines => lines.length === 1, 'the patrol\'s finding told');
    await until(() => lead.view().going, going => going.length === 1 && going[0].label === '闹钟', 'the alarm\'s run listed');
    assert.deepEqual([lead.view().working, lead.view().run, lead.view().going[0].unasked], ['闹钟', null, undefined]);
    release();
    await idle(lead);
    assert.deepEqual(['patrol', 'alarm', 'brief'].map(kind => unasked(lead, kind).map(item => item.text)), [['「导出报表」卡住了，建议停下重来。'], ['部署好了。'], ['今天先看「导出报表」。']]);
    assert.deepEqual([r.state().alarms, r.state().briefed], [[], iso(time.now).slice(0, 10)]);
    // What the patrol's run did is folded with the line it wrote: its steps, as for any event's run.
    const [line] = unasked(lead, 'patrol');
    assert.match(line.run, /^[a-f0-9]{12}$/);
    assert.deepEqual(line.steps.map(step => [step.title, step.status, step.summary]), [['核对任务进展', 'completed', '先看看这件任务。']]);
    assert.equal(lead.view().items.filter(item => item.steps).length, 1, 'a run that called nothing has no steps');
  } finally { release(); await r.close(); }
});

test('what a patrol\'s run says to a conversation by itself is one of the task\'s rounds; out of rounds the task\'s findings wait and the budget card asks, once', { timeout: 60_000 }, async () => {
  const time = clock();
  const r = await rig({ delegated: true, clock: time.read });
  try {
    // (The failed turns' own events went down with a crash: marked handled, nothing written about them.)
    r.seed(null, { ...on, handled: ['t:t2', 't:t3'] });
    const lead = r.lead();
    const c = r.w.conv('同步脚本');
    const taskId = lead.taskLinks().get(c.id).taskId;
    const task = () => lead.view().board.tasks.find(item => item.id === taskId);
    lead.boardAction({ action: 'budget', id: taskId, budget: 1 });
    r.w.turn(c, { status: 'failed', error: 'ECONNRESET', prompt: '跑同步', createdAt: iso(time.now - 12 * MIN), finishedAt: iso(time.now - 11 * MIN) });
    r.w.script = ({ prompt, results }) => !/巡查发现/.test(prompt) ? '没事' : results ? '好了' : [['reply', { conversation: c.id, text: '连接断了，再跑一次同步', reason: '连接失败，重试' }]];
    await look(lead);
    assert.equal(r.w.counts.send, 1);
    assert.deepEqual([task().rounds, task().spent], [1, true]);
    assert.match(task().history.map(item => item.text).join('\n'), /回了「同步脚本」：连接断了，再跑一次同步/);
    // It fails again. The task has no round left: the finding is not put to the model, and one card asks whether the task goes on.
    const again = r.w.turns[c.id].at(-1);
    assert.equal(again.id, 't3');
    Object.assign(again, { status: 'failed', error: 'ECONNRESET', finishedAt: iso(time.now) });
    Object.assign(r.w.byId(c.id), { status: 'failed', last: { id: again.id, finishedAt: again.finishedAt } });
    const before = r.llm.requests.length;
    const cards = () => lead.view().items.filter(item => item.type === 'ask' && item.kind === 'budget');
    for (let round = 0; round < 3; round += 1) { time.forward(PATROL_EVERY_MS); await look(lead); }
    assert.equal(r.llm.requests.length, before);
    assert.deepEqual([cards().length, r.w.counts.send, r.state().patrolled], [1, 1, ['failed:t2']]);
    // Yes: another budget's worth, and the finding is taken up.
    await lead.answerAsk(cards()[0].id, { answer: BUDGET_MORE });
    await idle(lead);
    assert.deepEqual([r.w.counts.send, task().rounds, task().spent, r.state().patrolled], [2, 2, false, ['failed:t2', 'failed:t3']]);
  } finally { await r.close(); }
});

test('patrol notices an active repair with no new evidence even while a task is busy, once per investigation',()=>{
  const now=Date.parse('2026-12-16T10:00:00Z');
  const worker={id:'c1',name:'通知',status:'running',delegated:true,attention:false,job:true,card:false,account:'a',used:2,others:[],queued:[],
    live:{id:'t1',activityAt:iso(now),waiting:false},
    investigation:{id:'r1',since:iso(now-QUIET_MS-1),issues:['duplicate-alert']}};
  const tasks=[{id:'k',title:'列表同步',busy:true,workers:[worker]}];
  const [first]=findings(tasks,now);
  assert.equal(first?.kind,'progress');
  assert.match(first.text,/duplicate-alert/);
  assert.equal(findings(tasks,now+QUIET_MS)[0].key,first.key);
  assert.deepEqual(findings(tasks,now-QUIET_MS),[]);
  worker.live.waiting=true;
  assert.deepEqual(findings(tasks,now),[]);
});
