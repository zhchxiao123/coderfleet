import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conversationEvents, leadEvents, leadNotices, notificationText, scheduleEvents, scheduleFailures, watchConversations } from '../dist/notifications.js';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeClaude } from './fakes.mjs';

const item = (id, values = {}) => ({ id, projectId: 'web', name: 'name ' + id, status: 'done', attention: false, turns: 1, ...values });

test('a turn that ends or a question that comes up is an event; nothing else is', () => {
  const events = conversationEvents(
    [item('a', { status: 'running' }), item('b', { status: 'running' }), item('c'), item('d', { status: 'running' }), item('e'), item('f', { status: 'running' })],
    [item('a'), item('b', { status: 'failed' }), item('c', { turns: 2 }), item('d', { attention: true, status: 'running' }), item('e'), item('f', { status: 'cancelled' }), item('new')],
  );
  assert.deepEqual(events.map(event => event.conversation.id + ':' + event.kind), ['a:done', 'b:failed', 'c:done', 'd:attention']);
  assert.deepEqual(notificationText(events[1]), { title: 'name b', body: 'web · 失败了' });
});

test('the watcher notifies about a real backend: approval, then the finished turn', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  const controller = new AbortController();
  const events = [];
  try {
    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    let polls = 0;
    const watching = watchConversations({
      signal: controller.signal, wait: 1_000,
      changes: async (since, wait) => { polls++; return (await env.get('conversations/changes?since=' + since + '&wait=' + wait)).body; },
      onEvent: event => events.push(event.kind + ':' + event.conversation.id),
    });
    await until(async () => polls, count => count >= 2, 'baseline');
    await env.post('conversations/' + conversation + '/turns', { prompt: 'tool' });
    const turn = await until(() => lastTurn(env, conversation), value => value.permission, 'permission');
    await until(async () => events, list => list.length === 1, 'attention event');
    await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'allow' });
    await until(async () => events, list => list.length === 2, 'done event');
    assert.deepEqual(events, ['attention:' + conversation, 'done:' + conversation]);
    controller.abort();
    await watching;
  } finally {
    controller.abort();
    await env.close();
  }
});

test('a 定时 run that did not start is notified once, from the same change feed, with what it was and why', () => {
  const failure = { id: 's1', at: '2026-12-06T04:00:00.000Z', projectId: 'web', label: '每天 12:00', name: '每日审查', prompt: '审查 PR', note: '容器没有启动起来' };
  assert.deepEqual(scheduleFailures([failure, { id: '', at: 'x' }]), [failure]);
  const [event] = scheduleEvents([], [failure]);
  assert.equal(event.kind, 'schedule');
  assert.equal(event.conversation.id, '');
  // Told by its name (title or short stand-in), never the whole prompt; a backend older than titles gives none.
  assert.deepEqual(notificationText(event), { title: '定时没开始：每天 12:00', body: '每日审查 · 容器没有启动起来' });
  const [older] = scheduleEvents([], scheduleFailures([{ ...failure, name: undefined }]));
  assert.equal(notificationText(older).body, '审查 PR · 容器没有启动起来');
  assert.deepEqual(scheduleEvents([failure], [failure]), []);
  assert.equal(scheduleEvents([failure], [{ ...failure, at: '2026-12-07T04:00:00.000Z' }]).length, 1);
});

test('the watcher hands each list it gets to the App (its menu-bar icon), and null while the backend does not answer', async () => {
  const controller = new AbortController();
  const lists = [];
  const answers = [
    { etag: '1', conversations: [item('a', { turn: 'you', says: '要你批准或回答' })] },
    { unchanged: true },
    { etag: '2', conversations: [item('a', { turn: 'you', says: '要你批准或回答' }), item('b', { status: 'running', turn: 'ai', says: '在做' })] },
    new Error('connection refused'),
  ];
  await watchConversations({
    signal: controller.signal, wait: 1,
    changes: async () => {
      const next = answers.shift();
      if (!next) { controller.abort(); throw new Error('done'); }
      if (next instanceof Error) throw next;
      return next;
    },
    onEvent: () => undefined,
    onList: list => lists.push(list && list.map(entry => entry.id + ':' + entry.turn + ':' + entry.says)),
  });
  assert.deepEqual(lists, [['a:you:要你批准或回答'], ['a:you:要你批准或回答', 'b:ai:在做'], null]);
});

test('task review notifications ignore the baseline, suppress a simultaneous done, and keep unrelated attention',async()=>{
  const controller = new AbortController(), events = [];
  const n = {id:'t',version:'c1:v1',verdict:'ready',title:'检查登录',conversations:['c1']};
  const list = [item('c1'),item('c2',{attention:true})];
  const answers = [
    {etag:'a',conversations:[item('c1',{status:'running'}),item('c2')],taskNotices:[{...n,id:'old'}]},
    {etag:'b',conversations:list,taskNotices:[n]},
    {etag:'c',conversations:list,taskNotices:[{...n,title:'新名称'}]},
    {etag:'d',conversations:list,taskNotices:[{...n,version:'c1:v2',verdict:'gap'}]},
  ];
  await watchConversations({
    signal:controller.signal,
    changes:async()=>{if (!answers.length) controller.abort(); return answers.shift();},
    onEvent:event=>events.push(event),
  });
  assert.deepEqual(events.map(e=>e.kind),['attention','task','task']);
  assert.equal(events[1].task.id,'t');
  assert.deepEqual(notificationText(events[1]),{title:'领航 · 等你验收',body:'检查登录'});
  assert.equal(notificationText(events[2]).title,'领航 · 待补充');
});

test('what 领航 said unasked (a brief, a patrol\'s finding, an alarm) notifies once each, never for what was there at the start', async () => {
  const controller = new AbortController(), events = [];
  const brief = { id: 'b1', at: '2026-12-14T01:00:00.000Z', kind: 'brief', text: '等你的有 1 件：「导出报表」失败了' };
  const found = { id: 'p1', at: '2026-12-14T02:00:00.000Z', kind: 'patrol', text: '「导出报表」卡住了' };
  const answers = [
    { etag: 'a', conversations: [], leadNotices: [{ ...brief, id: 'old' }] },
    { etag: 'b', conversations: [], leadNotices: [{ ...brief, id: 'old' }, brief] },
    { etag: 'c', conversations: [], leadNotices: [brief, found, { id: '', kind: 'alarm', text: 'x' }] },
    { etag: 'd', conversations: [] },
  ];
  await watchConversations({
    signal: controller.signal,
    changes: async () => { if (!answers.length) controller.abort(); return answers.shift(); },
    onEvent: event => events.push(event),
  });
  assert.deepEqual(events.map(event => [event.kind, event.lead.id]), [['lead', 'b1'], ['lead', 'p1']]);
  assert.deepEqual(events.map(notificationText), [{ title: '领航 · 今日简报', body: brief.text }, { title: '领航 · 巡查发现', body: found.text }]);
  assert.deepEqual(leadEvents([], leadNotices([{ id: 'a1', kind: 'alarm', text: '测试跑完了' }, { id: 'x1', kind: 'new', text: '别的' }])).map(notificationText),
    [{ title: '领航 · 闹钟到了', body: '测试跑完了' }, { title: '领航', body: '别的' }]);
});
