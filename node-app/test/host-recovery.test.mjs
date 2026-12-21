import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TaskRunner } from '../dist/tasks.js';
import { WorkspaceStore } from '../dist/store.js';
import { environment } from './helpers.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cf-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = { name: 'app', path: join(root, 'project'), record: {}, container: 'never' };
  const mailbox = join(project.path, '.coderfleet-tasks');
  mkdirSync(mailbox, { recursive: true });
  const store = new WorkspaceStore(root, () => undefined);
  const turn = {
    origin: 'node',
    id: 'turn',
    conversationId: 'chat',
    projectId: 'app',
    status: 'running',
    account: 'bot',
    launchedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    prompt: 'once',
    tools: [],
    blocks: [],
    answer: '',
    logOffset: 0,
  };
  store.saveConversation({ id: 'chat', projectId: 'app', createdAt: turn.createdAt, name: 'chat' });
  store.createTurn(turn, project.path);
  const reboot = () => {
    const fresh = new WorkspaceStore(root, () => undefined);
    return [new TaskRunner(fresh, 'never', () => project), fresh.liveTurns()[0]];
  };
  return { store, turn, mailbox, log: join(mailbox, 'turn.log'), reboot };
}
const event = (content) =>
  JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: content } } }) + '\n';

test('a worker finishes while the controller is down, partial bytes in its mirror are not applied twice', async (t) => {
  const { store, turn, mailbox, log, reboot } = fixture(t);
  const prefix = event('第一个');
  const bytes = Buffer.from(prefix + event('第二个'));
  writeFileSync(log, bytes);
  appendFileSync(store.logPath(turn.id), bytes.subarray(0, Buffer.byteLength(prefix) + 15));
  writeFileSync(join(mailbox, 'turn.exit'), '0');
  const [runner, current] = reboot();
  await runner.tick(current);
  assert.equal(current.status, 'done');
  assert.equal(readFileSync(store.logPath(turn.id), 'utf8'), bytes.toString());
  assert.equal(current.answer.match(/第一个/g)?.length, 1);
});

test('a long event spanning many frames cannot hide the last answer or the exit', async (t) => {
  const { store, turn, mailbox, log, reboot } = fixture(t);
  const bytes = Buffer.from(JSON.stringify({ type: 'ignored', picture: 'x'.repeat(4 * 1024 * 1024) }) + '\n' + event('收齐'));
  writeFileSync(log, bytes);
  writeFileSync(join(mailbox, 'turn.exit'), '0');
  const [runner, current] = reboot();
  for (let i = 0; i < 30 && current.status === 'running'; i++) await runner.tick(current);
  assert.equal(current.logOffset, bytes.length);
  assert.match(current.answer, /收齐/);
  assert.equal(readFileSync(store.logPath(turn.id)).length, bytes.length);
});

test('an expired tool request in historical bytes must not create a schedule', async (t) => {
  const { mailbox, log, reboot } = fixture(t);
  writeFileSync(
    log,
    JSON.stringify({
      type: 'system',
      subtype: 'coderfleet_tool_call',
      task_id: 'turn',
      call_id: 'late',
      expiresAt: 1,
      name: 'schedule',
      arguments: { action: 'create' },
    }) + '\n'
  );
  writeFileSync(join(mailbox, 'turn.exit'), '0');
  const [runner, current] = reboot();
  let count = 0;
  runner.onToolCall = () => count++;
  await runner.tick(current);
  assert.equal(count, 0);
});

test('unknown hosts never fall through to the controller, including existing-chat schedules', async (t) => {
  const env = await environment({ accounts: 'NAME=bot TYPE=codex\n', projects: (p) => 'NAME=app ACCOUNT=bot PATH=' + p + '\n' });
  t.after(() => env.close());
  const chat = (await env.post('conversations', { projectId: 'app' })).body;
  const item = (
    await env.post('schedules', { conversation: chat.id, prompt: 'once', rule: { kind: 'once', inMinutes: 5 }, confirmed: true })
  ).body;
  writeFileSync(join(env.workspace, 'projects.conf'), 'NAME=app ACCOUNT=bot PATH=' + env.project + ' HOST=missing\n');
  assert.notEqual((await env.post('conversations', { projectId: 'app' })).status, 201);
  await env.post('schedules/' + item.id + '/run');
  const updated = (await env.get('schedules')).body.find((row) => row.id === item.id);
  assert.equal(updated.last.result, 'failed');
});

test('a late title reply cannot consume the refresh queued while synchronizing the last log frame', async (t) => {
  const { Titles } = await import('../dist/titles.js');
  const { turn, store } = fixture(t);
  const workspace = join(store.logPath(turn.id), '../..');
  writeFileSync(join(workspace, 'models.conf'), 'NAME=m MODEL=m API_KEY=fake BASE_URL=http://127.0.0.1:1\n');
  let finish;
  const first = new Promise((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  const titles = new Titles(store, workspace, async () => (++calls === 1 ? first : '恢复会话标题'));
  turn.prompt = '重启后恢复会话标题';
  store.saveTurn(turn);
  titles.observe(turn);
  titles.tick();
  assert.equal(calls, 1);
  turn.status = 'done';
  store.saveTurn(turn);
  titles.observe(turn);
  finish('旧请求的标题');
  await new Promise((resolve) => setImmediate(resolve));
  titles.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.conversation(turn.conversationId).name, '恢复会话标题');
});
