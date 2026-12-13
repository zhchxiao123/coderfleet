import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeAcpAgent, fakeAgy, fakeClaude, fakeHermes, fakeOpencode, fakePiSdk } from './fakes.mjs';
import { environment, lastTurn, until } from './helpers.mjs';
import { sentFiles } from '../dist/files.js';
import { fileDeliveryHint } from '../dist/worker-kit.js';

const settled = value => !['starting', 'running'].includes(value.status);

/** A workspace with one project for `type`, its container running, and `bins` on the container PATH. */
function agentEnvironment(type, bins) {
  return environment({
    accounts: `NAME=${type}-a TYPE=${type}\n`, projects: project => `NAME=app ACCOUNT=${type}-a PATH=${project}\n`,
    containers: { [type + '-app']: 'running' }, bins,
  });
}

async function turn(env, conversation, prompt, model = '') {
  assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt, model })).status, 200);
  return until(() => lastTurn(env, conversation), settled, prompt);
}

for (const type of ['kimi', 'grok']) {
  test(type + ' conversations run through the ACP worker', { timeout: 120_000 }, async () => {
    const env = await agentEnvironment(type, { [type]: fakeAcpAgent });
    try {
      const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
      let result = await turn(env, conversation, 'hello', 'turbo');
      assert.equal(result.status, 'done', result.error);
      assert.equal(result.answer, type + ':hello:turbo');
      assert.equal(result.sessionId, type + '-session');
      result = await turn(env, conversation, 'again');
      assert.equal(result.answer, type + ':again:base:resumed=' + type + '-session');
      await env.post('conversations/' + conversation + '/turns', { prompt: 'approve' });
      result = await until(() => lastTurn(env, conversation), value => value.permission, 'permission');
      assert.deepEqual(result.tools.map(tool => [tool.title, tool.status, tool.detail]), [['Shell', 'waiting', 'make']]);
      await env.post('turns/' + result.id + '/permission', { id: result.permission.id, decision: 'allow' });
      result = await until(() => lastTurn(env, conversation), settled, 'approved');
      assert.equal(result.answer, 'built');
      assert.equal(result.tools[0].status, 'completed');
    } finally { await env.close(); }
  });
}

test('Grok lists its models in the container, its own default first; a shared container gets the account\'s GROK_HOME', { timeout: 60_000 }, async () => {
  const expected = tail => [
    { id: '', label: '默认（grok-4.7）' }, { id: 'default', label: 'Auto' }, { id: 'grok-4.7', label: 'grok-4.7' },
    { id: 'grok-4.6', label: 'grok-4.6' }, { id: tail, label: tail },
  ];
  const env = await agentEnvironment('grok', { grok: fakeAcpAgent });
  try {
    // A container of its own has GROK_HOME from compose; the fake docker exec here does not, so none is passed.
    assert.deepEqual((await env.get('projects/app/models')).body, expected('home-unset'));
  } finally { await env.close(); }
  const shared = await environment({
    accounts: 'NAME=codex-a TYPE=codex\nNAME=grok-a TYPE=grok\n',
    projects: project => `NAME=web ACCOUNT=codex-a SECONDARY_ACCOUNTS=grok-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { grok: fakeAcpAgent },
  });
  try {
    writeFileSync(join(shared.root, 'mounts.json'), JSON.stringify({ 'codex-web': ['/workspace', '/home/byclaw/.codex', '/home/byclaw/.grok'] }));
    assert.deepEqual((await shared.get('projects/web/models?account=grok-a')).body, expected('home-set'));
  } finally { await shared.close(); }
});

test('插话 goes into a running Grok turn through _x.ai/interject; Kimi, which takes none, gets it as the next turn', { timeout: 120_000 }, async () => {
  const env = await agentEnvironment('grok', { grok: fakeAcpAgent });
  try {
    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    let result = await until(() => lastTurn(env, conversation), value => value.answer === 'working' && value.controlReady, 'slow');
    assert.ok(result.capabilities.includes('message'));
    const sent = await env.post('conversations/' + conversation + '/turns', { prompt: 'also this' });
    assert.equal(sent.body.delivered, 'message');
    result = await until(() => lastTurn(env, conversation), settled, 'steered');
    assert.equal(result.status, 'done', result.error);
    assert.match(result.answer, /working[\s\S]*heard:also this$/);
    // Taken after the prompt ended: Grok runs it as a turn of its own, and the worker waits for that turn's end.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow-late' });
    await until(() => lastTurn(env, conversation), value => value.prompt === 'slow-late' && value.answer === 'working' && value.controlReady, 'slow-late');
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'too late' })).body.delivered, 'message');
    result = await until(() => lastTurn(env, conversation), settled, 'late');
    assert.equal(result.status, 'done', result.error);
    assert.match(result.answer, /late:too late$/);
    // Images are not taken mid-turn: the message waits for the next turn.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    result = await until(() => lastTurn(env, conversation), value => value.prompt === 'slow' && value.answer === 'working' && value.controlReady, 'slow again');
    const upload = (await env.post('projects/app/uploads', { name: 'shot.png', data: Buffer.from('png').toString('base64') })).body;
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'look', images: [upload.path] })).body.delivered, 'queued');
    await env.post('turns/' + result.id + '/cancel');
  } finally { await env.close(); }
  const kimi = await agentEnvironment('kimi', { kimi: fakeAcpAgent });
  try {
    const conversation = (await kimi.post('conversations', { projectId: 'app' })).body.id;
    await kimi.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    const result = await until(() => lastTurn(kimi, conversation), value => value.answer === 'working' && value.controlReady, 'kimi slow');
    assert.ok(!result.capabilities.includes('message'));
    assert.equal((await kimi.post('conversations/' + conversation + '/turns', { prompt: 'later' })).body.delivered, 'queued');
    await kimi.post('turns/' + result.id + '/cancel');
  } finally { await kimi.close(); }
});

test('a message to an agent that takes none mid-turn waits as the next turn, keeps when it was sent, and can be withdrawn', { timeout: 120_000 }, async () => {
  const env = await agentEnvironment('kimi', { kimi: fakeAcpAgent });
  try {
    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    let turn = await until(() => lastTurn(env, conversation), value => value.answer === 'working' && value.controlReady, 'slow turn');
    const queued = (await env.post('conversations/' + conversation + '/turns', { prompt: 'next one' })).body;
    assert.equal(queued.delivered, 'queued');
    const pending = (await env.get('conversations/' + conversation + '/follow-ups')).body;
    assert.deepEqual(pending.map(item => item.text), ['next one']);
    await env.post('turns/' + turn.id + '/cancel');
    turn = await until(() => lastTurn(env, conversation), value => value.prompt === 'next one' && value.status === 'done', 'follow-up turn');
    assert.match(turn.answer, /^kimi:next one:/);
    assert.deepEqual((await env.get('conversations/' + conversation + '/follow-ups')).body, []);
    // It says when the user sent it (while the slow turn ran), not when its own turn started; read again, the same.
    assert.equal(turn.sentAt, pending[0].createdAt);
    assert.ok(turn.sentAt < turn.createdAt, turn.sentAt + ' / ' + turn.createdAt);
    await env.restart();
    assert.deepEqual(await lastTurn(env, conversation).then(value => [value.sentAt, value.createdAt]), [turn.sentAt, turn.createdAt]);
    // A queued message can be withdrawn before it is sent.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    turn = await until(() => lastTurn(env, conversation), value => value.prompt === 'slow' && value.controlReady && value.status === 'running', 'second slow turn');
    const withdrawn = (await env.post('conversations/' + conversation + '/turns', { prompt: 'never mind' })).body.followUp;
    assert.equal((await env.delete('conversations/' + conversation + '/follow-ups/' + withdrawn.id)).status, 200);
    await env.post('turns/' + turn.id + '/cancel');
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'cancelled', 'cancelled turn');
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal((await lastTurn(env, conversation)).prompt, 'slow', 'the withdrawn message was not sent');
  } finally { await env.close(); }
});

test('OpenCode conversations run through the OpenCode SDK and a server in the container', { timeout: 120_000 }, async () => {
  const env = await agentEnvironment('opencode', { opencode: fakeOpencode });
  try {
    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    let result = await turn(env, conversation, 'hello', 'opencode/big-pickle');
    assert.equal(result.status, 'done', result.error);
    assert.equal(result.answer, 'opencode:hello:opencode/big-pickle:ses_1', 'streamed delta plus the missing rest, without the user text');
    assert.equal(result.sessionId, 'ses_1');
    result = await turn(env, conversation, 'again');
    assert.equal(result.answer, 'opencode:again:default:ses_1');

    await env.post('conversations/' + conversation + '/turns', { prompt: 'approve' });
    result = await until(() => lastTurn(env, conversation), value => value.permission, 'permission');
    assert.equal(result.permission.title, 'bash');
    assert.deepEqual(result.tools.map(tool => [tool.title, tool.status, tool.detail]), [['bash', 'waiting', 'make']]);
    await env.post('turns/' + result.id + '/permission', { id: result.permission.id, decision: 'deny' });
    result = await until(() => lastTurn(env, conversation), settled, 'denied');
    assert.equal(result.tools[0].status, 'denied');

    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    result = await until(() => lastTurn(env, conversation), value => value.answer === 'working', 'slow');
    await env.post('turns/' + result.id + '/cancel');
    result = await until(() => lastTurn(env, conversation), settled, 'cancelled');
    assert.equal(result.status, 'cancelled');
  } finally { await env.close(); }
});

test('Pi conversations run in-process through the Pi SDK', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coderfleet-pi-'));
  writeFileSync(join(dir, 'pi.mjs'), fakePiSdk);
  Object.assign(process.env, { CODERFLEET_PI_SDK: join(dir, 'pi.mjs'), FAKE_PI_STORE: join(dir, 'sessions') });
  const env = await agentEnvironment('pi', {});
  try {
    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    let result = await turn(env, conversation, 'hello');
    assert.equal(result.status, 'done', result.error);
    assert.equal(result.answer, 'echo:hello');
    assert.deepEqual(result.tools.map(tool => [tool.title, tool.status, tool.detail]), [['bash', 'completed', 'ls']]);
    const session = result.sessionId;
    result = await turn(env, conversation, 'again');
    assert.equal(result.answer, 'echo:again:resumed=' + session);
    assert.equal((await turn(env, conversation, 'offer report')).answer, '<!-- CF_SEND: report.html -->');
    result = await turn(env, conversation, 'fail');
    assert.equal(result.status, 'failed');
    assert.equal(result.error, 'no API key');
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    result = await until(() => lastTurn(env, conversation), value => value.answer === 'working' && value.controlReady, 'slow');
    await env.post('turns/' + result.id + '/cancel');
    result = await until(() => lastTurn(env, conversation), settled, 'cancelled');
    assert.equal(result.status, 'cancelled');
  } finally {
    delete process.env.CODERFLEET_PI_SDK;
    await env.close();
  }
});

test('Hermes conversations use stream-json, or plain text on an older CLI', { timeout: 120_000 }, async () => {
  const env = await agentEnvironment('hermes', { hermes: fakeHermes });
  try {
    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    let result = await turn(env, conversation, 'tools');
    assert.equal(result.status, 'done', result.error);
    assert.equal(result.answer, 'echo:tools');
    assert.deepEqual(result.tools.map(tool => [tool.title, tool.status, tool.detail]), [['terminal', 'completed', 'ls'], ['terminal', 'failed', 'false']]);
    assert.equal(result.sessionId, 'hermes-session');
    result = await turn(env, conversation, 'again');
    assert.equal(result.answer, 'echo:again:resumed=hermes-session');
    result = await turn(env, conversation, 'fail');
    assert.equal(result.error, 'provider quota exceeded');

    process.env.FAKE_HERMES_PLAIN = '1';
    const plain = (await env.post('conversations', { projectId: 'app' })).body.id;
    result = await turn(env, plain, 'hello');
    assert.equal(result.status, 'done', result.error);
    assert.equal(result.answer, 'echo:hello\n');
    assert.equal(result.sessionId, 'hermes-session');

    // In an account with its own system prompt Hermes must still see the rule, without overriding the account.
    const home = join(env.root, 'home', '.hermes');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'config.yaml'), 'agent:\n  system_prompt: existing rules\n');
    result = await turn(env, plain, 'offer report');
    assert.equal(result.prompt, 'offer report');
    assert.equal(result.answer, '<!-- CF_SEND: report.html -->:resumed=hermes-session\n');
  } finally {
    delete process.env.FAKE_HERMES_PLAIN;
    await env.close();
  }
});

// The agents can only offer the example file if their native prompt received the marker.
for (const [type, bins] of [
  ['claude', { claude: fakeClaude }],
  ['opencode', { opencode: fakeOpencode }],
  ['hermes', { hermes: fakeHermes }],
  ['antigravity', { agy: fakeAgy }],
  ['kimi', { kimi: fakeAcpAgent }],
  ['grok', { grok: fakeAcpAgent }],
]) {
  test(type + ' receives the file delivery instructions', async () => {
    const env = await agentEnvironment(type, bins);
    try {
      const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
      const result = await turn(env, conversation, 'offer report');
      assert.equal(result.status, 'done', result.error);
      assert.equal(result.prompt, 'offer report');
      assert.equal(result.answer, '<!-- CF_SEND: report.html -->');
    } finally { await env.close(); }
  });
}

test('file delivery examples resolve inside the active worktree and stay out of read-only reviews', () => {
  const cwd = '/workspace/.coderfleet-work/alpha/';
  assert.deepEqual(sentFiles(fileDeliveryHint({ cwd })), ['.coderfleet-work/alpha/report.html']);
  assert.equal(fileDeliveryHint({ cwd, read_only: true }), undefined);
});
