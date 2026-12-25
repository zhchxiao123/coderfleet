import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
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
    assert.match(turn.answer, /^echo:hello:app-server -c hooks\.PreToolUse=\[\{matcher = "\*", hooks = \[\{type = "command", command = "'\S+' '\S+\/guard-hook\.js' codex '\S+\/guard\.sock'", timeout = 720, onFailure = "block"\}\]\}\] -c hooks\.state=\{"\/<session-flags>\/config\.toml:pre_tool_use:0:0" = \{trusted_hash = "sha256:[0-9a-f]{64}"\}\} --sandbox danger-full-access --cd \S+ --approval never --config mcp_servers\.coderfleet\.url="http:\/\/127\.0\.0\.1:\d+\/mcp" --config mcp_servers\.coderfleet\.http_headers\.Authorization="Bearer [0-9a-f]{64}"$/);
    assert.doesNotMatch(turn.answer, /bypass-hook-trust/);
    assert.deepEqual(turn.tools.map(tool => [tool.title, tool.status, tool.detail]), [['Shell', 'completed', 'ls']]);
    assert.equal(turn.sessionId, 'thread-1');

    await env.post('conversations/' + conversation + '/turns', { prompt: 'again' });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'resumed turn');
    assert.match(turn.answer, /^echo:again:app-server -c .*--approval never --config mcp_servers\.coderfleet\.url=\S+ --config mcp_servers\.coderfleet\.http_headers\.Authorization="Bearer [0-9a-f]{64}" resume thread-1$/);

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

test('a turn shows one card: Codex\'s question and a call held for approval do not take each other\'s place unseen', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    const seen = (what, test) => until(() => lastTurn(env, conversation), test, what);
    const written = turn => turn.answer.split('发到哪个分支？').length - 1;

    // The question waits, then Codex goes on to a call 固定规矩 holds: the approval takes the card, and the question
    // stays in the conversation as text (it can still be answered in words).
    await env.post('conversations/' + conversation + '/turns', { prompt: 'ask then push', auto: true });
    let turn = await seen('question card', value => value.permission?.questions);
    const asked = turn.permission.id;
    assert.equal(written(turn), 0, 'on the card only');
    turn = await seen('approval card', value => value.permission && !value.permission.questions);
    assert.match(turn.permission.details, /git push --force origin main/);
    assert.equal(written(turn), 1, 'the question is written out when its card gives way');
    // The question's card is gone for good: an answer to it is refused, and the approval is still there to settle.
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: asked, answers: { '发到哪个分支？': 'dev' } })).status, 409);
    assert.equal((await lastTurn(env, conversation)).permission.id, turn.permission.id);
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'allow' })).status, 200);
    turn = await seen('approved turn', value => value.status === 'done');
    assert.match(turn.answer, /pushed$/);
    assert.equal(written(turn), 1);
    assert.equal(turn.permission, undefined);

    // The other way round: a call waits for approval, then the question comes. The approval keeps its card (it is not
    // replaced, and can still be settled); the question is written out.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'push then ask', auto: true });
    turn = await seen('approval card first', value => value.prompt === 'push then ask' && value.permission);
    assert.equal(turn.permission.questions, undefined);
    const approval = turn.permission.id;
    turn = await seen('question written out', value => written(value) === 1);
    assert.equal(turn.permission.id, approval, 'the approval card is still the one shown');
    assert.equal(turn.permission.questions, undefined);
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: approval, decision: 'deny' })).status, 200);
    turn = await seen('denied turn', value => value.status === 'done');
    assert.match(turn.answer, /denied$/);
    assert.equal(written(turn), 1);
    assert.equal(turn.permission, undefined);
  } finally { await env.close(); }
});

test('the computer and a paired phone see the same Codex question; answered on one, it is gone on the other and the same turn goes on', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com/' }] });
    const phone = new URL((await env.post('devices', { name: 'iPhone', backendName: '本机' })).body.link).searchParams.get('token');
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    // Each client's own way in: the App on the computer, and the phone with its device token.
    const computer = { get: path => env.get(path), post: (path, body) => env.post(path, body) };
    const handset = { get: path => env.as(phone, 'GET', path), post: (path, body) => env.as(phone, 'POST', path, body) };
    const turnsOf = async client => (await client.get('conversations/' + conversation + '/turns')).body;
    const answers = { '喜欢哪种颜色？（单选）': '蓝', '要哪些水果？': '苹果, 梨' };
    const fixture = { conversation: undefined, waiting: undefined, answered: undefined };

    for (const [name, asker, answerer, other] of [['phone answers', computer, handset, computer], ['computer answers', handset, computer, handset]]) {
      await asker.post('conversations/' + conversation + '/turns', { prompt: 'question' });
      // Both see the same card on the same turn.
      const [first, second] = await Promise.all([answerer, other].map(client => until(async () => (await turnsOf(client)).at(-1), value => value.permission?.questions, name + ': card')));
      assert.deepEqual(first.permission, second.permission);
      assert.equal(first.id, second.id);
      assert.deepEqual(first.permission.questions.map(question => question.question), Object.keys(answers));
      // What the other client's long poll holds: it answers when the turn changes.
      const before = (await other.get('conversations/' + conversation + '/changes?since=&wait=0')).body.etag;
      if (name === 'phone answers') { fixture.conversation = (await computer.get('conversations')).body.find(item => item.id === conversation); fixture.waiting = await turnsOf(computer); }
      const poll = other.get('conversations/' + conversation + '/changes?since=' + encodeURIComponent(before) + '&wait=8000');
      assert.equal((await answerer.post('turns/' + first.id + '/permission', { id: first.permission.id, answers })).status, 200);
      // The other client is told, and its card is gone; answering there now is too late.
      const change = (await poll).body;
      assert.ok(change.turns.some(turn => turn.id === first.id), name + ': the waiting client hears of the turn');
      const closed = await until(async () => (await turnsOf(other)).find(turn => turn.id === first.id), value => !value.permission, name + ': card gone');
      assert.equal((await other.post('turns/' + first.id + '/permission', { id: first.permission.id, answers })).status, 409);
      // Codex goes on in the turn it asked in: the same turn ends with its reply to the answer, on both.
      const [mine, theirs] = await Promise.all([answerer, other].map(client => until(async () => (await turnsOf(client)).find(turn => turn.id === first.id), value => value.status === 'done', name + ': done')));
      assert.equal(mine.answer, theirs.answer);
      assert.match(mine.answer, /^喜欢哪种颜色？（单选）[\s\S]*steered:喜欢哪种颜色？（单选） → 蓝\n要哪些水果？ → 苹果, 梨$/);
      assert.equal((await turnsOf(other)).filter(turn => turn.prompt === 'question').length, name === 'phone answers' ? 1 : 2, 'no turn was added for the answer');
      assert.equal(closed.id, first.id);
      if (name === 'phone answers') fixture.answered = await turnsOf(computer);
    }
    // The turn as both Apps get it, waiting and answered: the desktop's and the phone's card tests draw these very
    // records (QUESTION_CARD_FIXTURE=1 writes them again after a change to what the backend sends).
    if (process.env.QUESTION_CARD_FIXTURE) writeFileSync(new URL('../../mobile/test/fixtures/codex_question_card.json', import.meta.url), JSON.stringify(fixture, null, 1) + '\n');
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


test('Codex offers files during a turn, on both a new and a resumed thread', { timeout: 60_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    writeFileSync(join(env.project, 'report.html'), '<p>Done</p>');
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    const path = 'conversations/' + conversation + '/turns';
    for (const prefix of ['', 'resumed:thread-1\n']) {
      await env.post(path, { prompt: 'sendfile' });
      const turn = await until(() => lastTurn(env, conversation), t => t.answer || t.error, 'file offer');
      assert.equal(turn.status, 'running', turn.error);
      assert.equal(turn.prompt, 'sendfile');
      assert.equal(turn.answer, prefix + '<!-- CF_SEND: report.html -->');
      const url = 'turns/' + turn.id + '/files?path=report.html';
      assert.equal((await env.get(url + '&preview=1')).body.content, '<p>Done</p>');
      assert.equal(Buffer.from((await env.get(url)).body.data, 'base64').toString(), '<p>Done</p>');
      assert.equal((await env.post(path, { prompt: 'continue' })).body.delivered, 'message');
      await until(() => lastTurn(env, conversation), t => t.status === 'done', 'turn finished');
    }
  } finally { await env.close(); }
});

test('Codex conversations fork at any finished turn via thread/fork (lastTurnId), never fork twice, and support chained forks', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const source = (await env.post('conversations', { projectId: 'web' })).body.id;
    await env.post('conversations/' + source + '/turns', { prompt: 'first' });
    const turn1 = await until(() => lastTurn(env, source), t => t.status === 'done', 'turn 1');
    await env.post('conversations/' + source + '/turns', { prompt: 'second' });
    const turn2 = await until(() => lastTurn(env, source), t => t.prompt === 'second' && t.status === 'done', 'turn 2');

    // Both finished turns are forkable and carry no internal forkPoint in the public payload.
    const sourceTurns = (await env.get('conversations/' + source + '/turns')).body;
    assert.deepEqual(sourceTurns.map(t => [t.id, t.forkable, t.forkPoint]), [[turn1.id, true, undefined], [turn2.id, true, undefined]]);

    // Fork at the earlier turn (turn 1) after turn 2 has already finished.
    const fork = (await env.post('conversations/' + source + '/fork', { turnId: turn1.id })).body;
    assert.equal(fork.name, 'first · 分叉');
    assert.deepEqual([fork.fork.source_session_id, fork.fork.message_uuid, fork.fork.target_session_id, fork.fork.inherited_task_ids],
      ['thread-1', 'turn-first', '', [turn1.id]]);
    const listed = (await env.get('conversations')).body.find(item => item.id === fork.id);
    assert.deepEqual(listed.forkedFrom, { conversationId: source, turnId: turn1.id });
    const inheritedTurns = (await env.get('conversations/' + fork.id + '/turns')).body;
    assert.deepEqual(inheritedTurns.map(t => [t.id, t.inherited, t.forkable]), [[turn1.id, true, false]]);

    // First turn of the fork calls thread/fork with lastTurnId=turn-first and records the new thread ID.
    await env.post('conversations/' + fork.id + '/turns', { prompt: 'branch' });
    let turn = await until(() => lastTurn(env, fork.id), t => t.prompt === 'branch' && t.status === 'done', 'fork turn');
    assert.equal(turn.sessionId, 'thread-1-fork');
    assert.match(turn.answer, /fork thread-1@turn-first$/);

    // Second turn resumes the forked thread instead of forking again.
    await env.post('conversations/' + fork.id + '/turns', { prompt: 'more' });
    turn = await until(() => lastTurn(env, fork.id), t => t.prompt === 'more' && t.status === 'done', 'second fork turn');
    assert.equal(turn.sessionId, 'thread-1-fork');
    assert.match(turn.answer, /resume thread-1-fork$/);
    assert.doesNotMatch(turn.answer, / fork /);
    // Source conversation stays untouched.
    assert.equal((await lastTurn(env, source)).id, turn2.id);

    // Chained fork (fork of a fork): inherits source + fork turns up to `branch`.
    const branchTurn = (await env.get('conversations/' + fork.id + '/turns')).body.find(t => t.prompt === 'branch');
    const grandFork = (await env.post('conversations/' + fork.id + '/fork', { turnId: branchTurn.id })).body;
    assert.deepEqual(grandFork.fork.inherited_task_ids, [turn1.id, branchTurn.id]);
    await env.post('conversations/' + grandFork.id + '/turns', { prompt: 'leaf' });
    const leaf = await until(() => lastTurn(env, grandFork.id), t => t.prompt === 'leaf' && t.status === 'done', 'chained fork turn');
    assert.equal(leaf.sessionId, 'thread-1-fork-fork');
    assert.match(leaf.answer, /fork thread-1-fork@turn-branch$/);

    // If the first turn of a fork fails AFTER thread/fork returned a new thread ID, the next turn resumes it instead of forking twice.
    const fragile = (await env.post('conversations/' + source + '/fork', { turnId: turn2.id })).body;
    await env.post('conversations/' + fragile.id + '/turns', { prompt: 'fail' });
    const failed = await until(() => lastTurn(env, fragile.id), t => t.prompt === 'fail' && t.status === 'failed', 'failed first fork turn');
    assert.equal(failed.sessionId, 'thread-1-fork');
    await env.post('conversations/' + fragile.id + '/turns', { prompt: 'recover' });
    const recovered = await until(() => lastTurn(env, fragile.id), t => t.prompt === 'recover' && t.status === 'done', 'recovered fork turn');
    assert.match(recovered.answer, /resume thread-1-fork$/);
    assert.doesNotMatch(recovered.answer, / fork /);
  } finally { await env.close(); }
});
