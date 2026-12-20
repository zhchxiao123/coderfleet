import assert from 'node:assert/strict';
import { once } from 'node:events';
import { statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { LeadNotifications, reminders } from '../dist/lead-notifications.js';
import { deviceAllowed } from '../dist/server.js';
import { environment, until } from './helpers.mjs';
import { fakeClaude } from './fakes.mjs';

test('outbound selection uses actionable task versions, cards, failed schedules and the user’s turn', () => {
  const conversation = { id: 'c', turn: 'you', name: '登录页', status: 'failed', turnId: 't' };
  const tasks = ['ready', 'blocked', 'gap', 'done', 'working'].map(verdict => ({ id: verdict, title: '作品', version: 'v1', verdict }));
  const events = reminders([conversation, { ...conversation, turn: 'ai', attention: true, waitingId: 'skip' },
    { ...conversation, status: 'done', turn: '' }, { ...conversation, lead: true, attention: true, waitingId: 'ask' }],
    tasks, [{ id: 'ask', kind: 'approval', conversationId: 'c', permissionId: 'p' }, { id: 'b', kind: 'budget' }],
    [{ id: 's', at: 'now', name: '每日检查' }]);
  assert.deepEqual(events.map(e => e.label), ['等你验收', '任务卡住了', '任务待补充', '等你批准', '任务预算用完了', '对话失败', '定时没开始']);
  assert.equal(new Set(events.map(e => e.key)).size, events.length);
  for (const method of ['GET', 'PUT']) {
    assert.equal(deviceAllowed(method, 'lead-notifications', 'chat'), false);
    assert.equal(deviceAllowed(method, 'lead-notifications', 'full'), true);
  }
});

test('backend → loopback ntfy without a polling client: approval, redaction, restart, throttling and disable', { timeout: 90000 }, async t => {
  const received = [];
  const fake = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ method: req.method, url: req.url, auth: req.headers.authorization, body, at: Date.now() });
    res.end('{}');
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  t.after(() => fake.close());
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  t.after(() => env.close());
  const path = 'lead-notifications';
  const url = 'http://127.0.0.1:' + fake.address().port + '/test-topic';
  const token = 'synthetic-test-only';
  assert.deepEqual((await env.get(path)).body, { enabled: false, configured: false, hasToken: false, last: '' });
  for (const bad of ['', 'http://example.invalid/test', url + '?key=private', url + '/other', 'https://user:private@example.invalid/test']) {
    const reply = await env.put(path, { enabled: true, url: bad, token });
    assert.equal(reply.status, 400);
    assert.doesNotMatch(JSON.stringify(reply.body), /private|synthetic|test-topic/);
  }
  const saved = await env.put(path, { enabled: true, url, token });
  assert.deepEqual(saved.body, { enabled: true, configured: true, hasToken: true, last: '' });
  assert.equal(statSync(join(env.root, 'state', 'lead-notifications.json')).mode & 0o777, 0o600);
  async function start(name) {
    const id = (await env.post('conversations', { projectId: 'app', name })).body.id;
    const route = 'conversations/' + id + '/turns';
    await env.post(route, { prompt: 'tool' });
    return until(async () => (await env.get(route)).body.at(-1), turn => turn?.permission, 'worker permission');
  }
  const first = await start('修复登录页');
  await until(() => received.length, n => n === 1, 'first ntfy post');
  const second = await start('密码 password=private');
  await until(() => received.length, n => n === 2, 'second ntfy post');
  assert.match(received[0].body, /等你批准或回答 · 修复登录页/);
  assert.ok(received[1].at - received[0].at >= 2800);
  for (const item of received) {
    assert.deepEqual([item.method, item.url, item.auth], ['POST', '/test-topic', 'Bearer ' + token]);
    assert.doesNotMatch(item.body, /test-topic|synthetic|private|password|Bash|command|密码/);
  }
  await env.restart();
  assert.deepEqual((await env.get(path)).body, saved.body);
  for (const turn of [first, second]) await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'allow' });
  await sleep(1200);
  assert.equal(received.length, 2, 'no replay on restart or ordinary completion');
  assert.equal((await env.put(path, { enabled: false })).body.hasToken, true);
  const third = await start('停用期间');
  await sleep(900);
  assert.equal(received.length, 2);
  assert.equal((await env.put(path, { enabled: true, url: url + '-new' })).body.hasToken, false);
  await sleep(900);
  assert.equal(received.length, 2, 'enabling does not replay old waits');
  await env.post('turns/' + third.id + '/permission', { id: third.permission.id, decision: 'deny' });
});

test('a new task verdict reaches ntfy once, a redirect never receives its secrets and stale queued cards drop', async t => {
  const env = await environment({ accounts: '', projects: () => '' });
  t.after(() => env.close());
  const posts = [];
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    posts.push([req.url, body]);
    res.writeHead(307, { Location: '/redirected' });
    res.end('private error from ntfy');
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => http.close());
  let tasks = [{ id: 't1', title: '发布检查', version: 'version-1', verdict: 'gap' }];
  const channel = new LeadNotifications(env.root, () => reminders([], tasks, [], []));
  t.after(() => channel.close());
  channel.save({ enabled: true, url: 'http://127.0.0.1:' + http.address().port + '/topic', token: 'test-only' });
  tasks = [{ ...tasks[0], verdict: 'ready' }, { ...tasks[0], id: 't2', verdict: 'blocked' }];
  channel.changed();
  channel.changed();
  await until(() => channel.view().last, result => result.includes('失败'), 'redirect failed safely');
  assert.doesNotMatch(JSON.stringify(channel.view()), /test-only|topic|private/);
  tasks.pop();
  channel.changed();
  await sleep(3200);
  assert.deepEqual(posts, [['/topic', '领航 · 等你验收 · 发布检查 #t1']]);
});
