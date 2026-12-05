import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeCodex } from './fakes.mjs';

test('Codex turns run through codex app-server in the container', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    // The account's own picker list: hidden models left out, in Codex's order.
    assert.deepEqual((await env.get('projects/web/models')).body, [
      { id: 'gpt-a', label: 'GPT A', title: 'GPT A model' }, { id: 'gpt-b', label: 'GPT B', title: 'GPT B model' },
    ]);
    // Reused afterwards: the picker opens without running Codex in the container again.
    await env.get('projects/web/models');
    assert.equal(readFileSync(join(env.root, 'docker.log'), 'utf8').split('\n').filter(line => line.includes('"debug","models"')).length, 1);
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'hello' });
    let turn = await until(() => lastTurn(env, conversation), value => !['starting', 'running'].includes(value.status), 'first turn');
    assert.equal(turn.status, 'done', turn.error);
    // 固定规矩 through Codex's own hook (guard.ts), given on the command line and trusted alone: no bypass of hook trust.
    // After it, the thread's settings as the fake writes them: its own sandbox off, no approvals.
    assert.match(turn.answer, /^echo:hello:app-server -c hooks\.PreToolUse=\[\{matcher = "\*", hooks = \[\{type = "command", command = "'\S+' '\S+\/guard-hook\.js' codex '\S+\/guard\.sock'", timeout = 720, onFailure = "block"\}\]\}\] -c hooks\.state=\{"\/<session-flags>\/config\.toml:pre_tool_use:0:0" = \{trusted_hash = "sha256:[0-9a-f]{64}"\}\} --sandbox danger-full-access --cd \S+ --approval never$/);
    assert.doesNotMatch(turn.answer, /bypass-hook-trust/);
    assert.deepEqual(turn.tools.map(tool => [tool.title, tool.status, tool.detail]), [['Shell', 'completed', 'ls']]);
    assert.equal(turn.sessionId, 'thread-1');

    await env.post('conversations/' + conversation + '/turns', { prompt: 'again' });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'resumed turn');
    assert.match(turn.answer, /^echo:again:app-server -c .*--approval never resume thread-1$/);

    await env.post('conversations/' + conversation + '/turns', { prompt: 'fail' });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'failed', 'failed turn');
    assert.equal(turn.error, 'quota exceeded');

    // Auto mode runs the same way; the chosen model is passed on; images are localImage inputs.
    const upload = (await env.post('projects/web/uploads', { name: 'a.jpg', data: Buffer.from('ffd8ffe0', 'hex').toString('base64') })).body;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'pic', images: [upload.path], auto: true, model: 'gpt-a' });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'auto turn');
    assert.match(turn.answer, /--sandbox danger-full-access/);
    assert.match(turn.answer, /--approval never/);
    assert.match(turn.answer, /--model gpt-a /);
    assert.match(turn.answer, new RegExp('--image \\S+/\\.coderfleet-uploads/' + upload.path.split('/').pop()));

    // 插话: a message sent while the turn runs goes into it (turn/steer), images too.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    turn = await until(() => lastTurn(env, conversation), value => value.answer === 'working' && value.controlReady, 'slow turn');
    assert.ok(turn.capabilities.includes('message'));
    const sent = (await env.post('conversations/' + conversation + '/turns', { prompt: 'also this', images: [upload.path] })).body;
    assert.deepEqual([sent.delivered, sent.turn.id], ['message', turn.id]);
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'steered turn');
    assert.equal(turn.prompt, 'slow');
    assert.match(turn.answer, /working[\s\S]*steered:also this\[localImage\]$/);
    assert.deepEqual((await env.get('conversations/' + conversation + '/follow-ups')).body, []);

    // Stopped: turn/interrupt.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow' });
    turn = await until(() => lastTurn(env, conversation), value => value.prompt === 'slow' && value.status === 'running' && value.controlReady, 'second slow turn');
    await env.post('turns/' + turn.id + '/cancel');
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'cancelled', 'cancelled turn');
    assert.equal(turn.interrupted, true);
  } finally { await env.close(); }
});
