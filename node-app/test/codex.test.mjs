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

test('Codex asks its questions as a card; the answers go into the turn it keeps running', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    const ask = async () => {
      await env.post('conversations/' + conversation + '/turns', { prompt: 'question' });
      return until(() => lastTurn(env, conversation), value => value.permission || value.status !== 'running' && value.status !== 'starting', 'question');
    };
    const finished = id => until(async () => (await env.get('conversations/' + conversation + '/turns')).body.find(item => item.id === id), value => !['starting', 'running'].includes(value.status), 'finished turn');

    // The card: each question once (a question without choices is answered in words); the message that carried them is not written out as well.
    let turn = await ask();
    assert.deepEqual(turn.permission.questions.map(question => [question.question, question.multiSelect, question.options.map(option => option.label)]),
      [['喜欢哪种颜色？（单选）', false, ['红', '蓝']], ['要哪些水果？', false, []]]);
    assert.equal(turn.answer, '');
    assert.ok(turn.capabilities.includes('answer'));
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: 'wrong', answers: { '要哪些水果？': '梨' } })).status, 409);
    // The answers go into the running turn as the person's message, each under its question; the other device's answer comes too late.
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { '喜欢哪种颜色？（单选）': '蓝', '要哪些水果？': '苹果, 梨' } })).status, 200);
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { '喜欢哪种颜色？（单选）': '红', '要哪些水果？': '梨' } })).status, 409);
    turn = await finished(turn.id);
    assert.equal(turn.status, 'done', turn.error);
    assert.equal(turn.permission, undefined);
    // Once answered, the questions stay in the conversation as Codex wrote them, above the answer.
    assert.equal(turn.answer, '喜欢哪种颜色？（单选）\n- 红\n- 蓝\n\n要哪些水果？\n\nsteered:喜欢哪种颜色？（单选） → 蓝\n要哪些水果？ → 苹果, 梨');
    // What was answered stays in the conversation, as a message of the person's.
    assert.deepEqual(turn.blocks.filter(block => block.kind === 'user').map(block => block.text), ['喜欢哪种颜色？（单选） → 蓝\n要哪些水果？ → 苹果, 梨']);

    // Typed in the box instead: that is the answer, and the card goes.
    turn = await ask();
    const typed = (await env.post('conversations/' + conversation + '/turns', { prompt: '蓝，都要' })).body;
    assert.deepEqual([typed.delivered, typed.turn.id], ['message', turn.id]);
    turn = await finished(turn.id);
    assert.equal(turn.permission, undefined);
    assert.match(turn.answer, /^喜欢哪种颜色？（单选）[\s\S]*steered:蓝，都要$/);
    assert.equal(turn.answer.split('要哪些水果？').length - 1, 1, 'the questions are written once');

    // Stopped with the card open: the card goes, and the questions stay in the conversation as Codex wrote them.
    turn = await ask();
    assert.equal((await env.post('turns/' + turn.id + '/cancel')).status, 200);
    turn = await finished(turn.id);
    assert.equal(turn.status, 'cancelled');
    assert.equal(turn.permission, undefined);
    assert.match(turn.answer, /^喜欢哪种颜色？（单选）\n- 红\n- 蓝/);
  } finally { await env.close(); }
});

test('a message as Codex sends it with questions reads as questions, not as text', async () => {
  const { translate } = await import('../dist/codex-worker.js');
  const recorded = JSON.parse(readFileSync(new URL('./fixtures/codex-question.json', import.meta.url), 'utf8')).notification;
  const step = translate({ task_id: 't' }, recorded.method, recorded.params, 'recorded-turn');
  assert.deepEqual(step.ask.questions, [{ title: '你喜欢哪种颜色？（单选）', options: ['红', '蓝'] }, { title: '你要哪些水果？（多选，请在文本框中填写所有选中的水果：苹果、香蕉、梨）', options: [] }]);
  assert.match(step.ask.text, /^你喜欢哪种颜色？/);
  // Two questions with the same words are told apart.
  const twice = JSON.parse(JSON.stringify(recorded.params));
  twice.item.questions = [{ title: 'Same', options: ['a'] }, { title: 'Same', options: null }];
  assert.deepEqual(translate({ task_id: 't' }, recorded.method, twice, 'recorded-turn').ask.questions.map(question => question.title), ['Same', 'Same (2)']);
  // Another turn's message is not this turn's question.
  assert.deepEqual(translate({ task_id: 't' }, recorded.method, recorded.params, 'other-turn'), {});
});

