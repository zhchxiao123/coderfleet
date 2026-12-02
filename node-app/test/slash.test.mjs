import assert from 'node:assert/strict';
import { test } from 'node:test';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeClaude } from './fakes.mjs';
import { normalizeCommands, offered, slashName, slashRefusal } from '../dist/slash.js';

test('what counts as a slash command, and when one is refused', () => {
  assert.equal(slashName('/compact'), 'compact');
  assert.equal(slashName('/code-review high'), 'code-review');
  assert.equal(slashName('/codex:rescue\nmore'), 'codex:rescue');
  // Only at the very start, and only a name: a path or a lone slash is ordinary text.
  for (const text of ['see /compact', ' /compact', '/', '/ compact', '/workspace/src/a.ts', '//comment']) assert.equal(slashName(text), '', text);

  assert.equal(slashRefusal('hello', { images: 1, jobStart: true }), '');
  assert.equal(slashRefusal('/context', { images: 0, jobStart: false }), '');
  assert.match(slashRefusal('/clear', { images: 0, jobStart: false }), /新对话/);
  assert.match(slashRefusal('/model opus', { images: 0, jobStart: false }), /模型/);
  assert.match(slashRefusal('/context', { images: 1, jobStart: false }), /附件/);
  assert.match(slashRefusal('/context', { images: 0, jobStart: true }), /做完为止/);

  // One entry per name, descriptions on one line and cut; the refused and the internal ones are not offered.
  const list = normalizeCommands([{ name: 'a', description: 'x\n  y', argumentHint: '[n]' }, { name: 'a', description: 'again' }, { name: 'bad name' }, { name: 'clear' }, { name: '_x' }, { name: 'long', description: 'd'.repeat(500) }, 'junk']);
  assert.deepEqual(list.map(item => item.name), ['a', 'clear', '_x', 'long']);
  assert.deepEqual(list[0], { name: 'a', description: 'x y', argumentHint: '[n]' });
  assert.equal(list[3].description.length, 200);
  assert.deepEqual(offered(list).map(item => item.name), ['a', 'long']);
});

test('Claude Code slash commands: listed for the composer, run as typed, refused where they would not run', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  try {
    // Nothing is listed before the account's first turn in the project.
    assert.deepEqual((await env.get('projects/app/commands')).body, []);
    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'hello' });
    await until(() => lastTurn(env, conversation), value => value.status === 'done', 'first turn');
    // What that turn's Claude Code reported: without the terminal-only, the refused and the internal ones, each name once.
    const list = await until(async () => (await env.get('projects/app/commands')).body, value => value.length > 0, 'command list');
    assert.deepEqual(list, [
      { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '[instructions]' },
      { name: 'context', description: 'Show context usage', argumentHint: '' },
      { name: 'code-review', description: 'Review the diff for bugs', argumentHint: '' },
    ]);
    // It survives a restart of the service.
    await env.restart();
    assert.equal((await env.get('projects/app/commands')).body.length, 3);

    // What a command prints is the turn's answer.
    await env.post('conversations/' + conversation + '/turns', { prompt: '/context' });
    let turn = await until(() => lastTurn(env, conversation), value => value.status !== 'starting' && value.status !== 'running', '/context');
    assert.equal(turn.status, 'done', turn.error);
    assert.equal(turn.prompt, '/context');
    assert.equal(turn.answer, '## Context Usage\n\n**Tokens:** 29.1k / 1m (3%)');

    // /compact prints nothing: the turn says what happened.
    await env.post('conversations/' + conversation + '/turns', { prompt: '/compact keep the file names' });
    turn = await until(() => lastTurn(env, conversation), value => value.status !== 'starting' && value.status !== 'running', '/compact');
    assert.equal(turn.status, 'done', turn.error);
    assert.equal(turn.answer, '> 已压缩上下文：31.4k → 8.1k tokens');

    // Refused, with the reason, and no turn is started.
    const count = (await env.get('conversations/' + conversation + '/turns')).body.length;
    for (const [body, reason] of [
      [{ prompt: '/clear' }, /新对话/], [{ prompt: '/model opus' }, /模型/], [{ prompt: '/context', job: true }, /做完为止/],
    ]) {
      const refused = await env.post('conversations/' + conversation + '/turns', body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.match(refused.body.error, reason);
    }
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    const upload = (await env.post('projects/app/uploads', { name: 'shot.png', data: png })).body;
    const withFile = await env.post('conversations/' + conversation + '/turns', { prompt: '/context', images: [upload.path] });
    assert.equal(withFile.status, 400);
    assert.match(withFile.body.error, /附件/);
    assert.equal((await env.get('conversations/' + conversation + '/turns')).body.length, count);

    // Sent while an answer runs, a command is not put into it: it waits and runs as a turn of its own.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'fold' });
    await until(() => lastTurn(env, conversation), value => value.answer === 'working' && value.capabilities?.includes('message'), 'running turn');
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: '/context' })).body.delivered, 'queued');
    turn = await until(() => lastTurn(env, conversation), value => value.prompt === '/context' && value.status === 'done' && value.id !== turn.id, 'queued command', 400);
    assert.equal(turn.answer, '## Context Usage\n\n**Tokens:** 29.1k / 1m (3%)');
    const folded = (await env.get('conversations/' + conversation + '/turns')).body.find(item => item.prompt === 'fold');
    assert.equal(folded.answer, 'working\n\n folded:');
  } finally { await env.close(); }
});

test('思考强度 and the next-message suggestion: the levels come with the model list, the pick reaches Claude Code, the guess comes back with the turn', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\nNAME=codex-a TYPE=codex\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\nNAME=other ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'claude-app': 'running', 'codex-other': 'running' }, bins: { claude: fakeClaude },
  });
  try {
    // Each model says which levels it takes, lowest first, named the same for every client; a model without levels offers none.
    const models = (await env.get('projects/app/models')).body;
    const all = [{ id: 'low', label: '低' }, { id: 'medium', label: '中' }, { id: 'high', label: '高' }, { id: 'xhigh', label: '更高' }, { id: 'max', label: '最高' }];
    assert.deepEqual(models.map(item => [item.id, item.efforts]), [['', all], ['opus', all], ['claude-fable-5-2', [all[0], all[2]]], ['haiku', undefined]]);

    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'hello', model: 'opus', effort: 'high' });
    let turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'first turn');
    assert.equal(turn.answer, 'echo:hello:opus:effort=high');
    assert.equal(turn.requestedEffort, 'high');
    // Claude Code guesses nothing after a session's first turn.
    assert.equal(turn.suggestion, undefined);

    // Without a pick the model's own default applies; the guess at the next message comes with the turn and survives a restart.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'again' });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'second turn');
    assert.equal(turn.answer, 'echo:again::resumed=claude-session-1');
    assert.equal(turn.requestedEffort, undefined);
    assert.equal(turn.suggestion, 'run the tests');
    await env.restart();
    turn = await lastTurn(env, conversation);
    assert.deepEqual([turn.suggestion, turn.answer], ['run the tests', 'echo:again::resumed=claude-session-1']);
    const first = (await env.get('conversations/' + conversation + '/turns')).body.find(item => item.prompt === 'hello');
    assert.equal(first.requestedEffort, 'high');

    // A level that does not exist, or one for an agent that takes none, is refused.
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'x', effort: 'extreme' })).status, 400);
    const other = (await env.post('conversations', { projectId: 'other' })).body.id;
    const refused = await env.post('conversations/' + other + '/turns', { prompt: 'x', effort: 'high' });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /思考强度/);
  } finally { await env.close(); }
});
