import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ControlMailbox } from '../dist/control.js';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeAgy } from './fakes.mjs';

const agyEnvironment = options => environment({
  accounts: 'NAME=google-a TYPE=antigravity\nNAME=codex-a TYPE=codex\nNAME=kimi-a TYPE=kimi\n',
  projects: project => `NAME=agy ACCOUNT=google-a PATH=${project}\nNAME=other ACCOUNT=kimi-a PATH=${project}\n`,
  bins: { agy: fakeAgy }, containers: { 'antigravity-agy': 'running' }, ...options,
});

test('Antigravity turns run in the persistent project container and survive a service restart', async () => {
  const env = await agyEnvironment();
  try {
    const projects = (await env.get('projects')).body;
    assert.deepEqual(projects.map(item => [item.id, item.chat, item.state]), [['agy', true, 'running'], ['other', true, 'missing']]);
    assert.deepEqual((await env.get('projects/agy/models')).body, [{ id: 'flash', label: 'Gemini Flash' }]);
    const conversation = (await env.post('conversations', { projectId: 'agy' })).body.id;

    // First turn: new native session with the selected model.
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'hello', model: 'flash' })).status, 200);
    let turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'first turn');
    assert.equal(turn.answer, 'echo:hello:flash');
    assert.equal(turn.sessionId, 'native-1');
    assert.equal(turn.controlToken, undefined);
    const files = await readdir(join(env.project, '.coderfleet-tasks'));
    assert.ok(files.some(name => /^node-workers-[0-9a-f]{16}$/.test(name)));
    assert.ok(files.includes(turn.id + '.sdk.json') && files.includes(turn.id + '.exit'));
    assert.equal((await env.get('conversations')).body[0].name, 'hello');

    // Second turn resumes the saved native session.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'again', model: '' });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'resumed turn');
    assert.equal(turn.answer, 'echo:again:base:resumed=native-1');

    // Approval survives a service restart while the worker keeps running in the container.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'approve', model: '' });
    turn = await until(() => lastTurn(env, conversation), value => value.permission, 'permission');
    assert.equal(turn.permission.title, 'Write file');
    assert.equal(turn.tools[0].status, 'waiting');
    await env.restart();
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: 'wrong', decision: 'allow' })).status, 409);
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'allow' })).status, 200);
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'approved turn');
    assert.equal(turn.answer, 'written');
    assert.equal(turn.tools[0].status, 'completed');
    // The agent finished the call without sending its result.
    assert.equal(turn.tools[0].outputUnreported, true);
    assert.equal(turn.permission, undefined);

    // Deny.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'approve', model: '' });
    turn = await until(() => lastTurn(env, conversation), value => value.permission, 'second permission');
    await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'deny' });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'denied turn');
    assert.equal(turn.answer, 'refused');
    assert.equal(turn.tools[0].status, 'denied');

    // Auto mode approves without asking.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'approve', model: '', auto: true });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done' || value.permission, 'auto turn');
    assert.equal(turn.permission, undefined);
    assert.equal(turn.answer, 'written');
    // Without image support in the agent, images are listed as paths in the prompt.
    const upload = (await env.post('projects/' + (await env.get('conversations')).body.find(item => item.id === conversation).projectId + '/uploads',
      { name: 'b.webp', data: Buffer.from('RIFF').toString('base64') })).body;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'look', model: '', images: [upload.path] });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'image turn');
    assert.match(turn.answer, new RegExp('^echo:look\\n\\n\\[Attached images:\\n\\S+/\\.coderfleet-uploads/' + upload.path.split('/').pop() + '\\]'));

    // 插话: a message sent while the turn runs goes into it as another prompt; the turn ends with the newest prompt's answer.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow', model: '' });
    turn = await until(() => lastTurn(env, conversation), value => value.answer === 'working' && value.controlReady, 'slow turn');
    assert.ok(turn.capabilities.includes('message'));
    const sent = await env.post('conversations/' + conversation + '/turns', { prompt: 'overlap', model: '' });
    assert.equal(sent.body.delivered, 'message');
    assert.equal(sent.body.turn.id, turn.id);
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'steered turn');
    assert.equal(turn.prompt, 'slow');
    assert.match(turn.answer, /working[\s\S]*steered:overlap$/);

    // Cancel a running turn, then continue the conversation.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'slow', model: '' });
    turn = await until(() => lastTurn(env, conversation), value => value.answer === 'working', 'slow turn');
    const slowId = turn.id;
    assert.equal((await env.post('turns/' + turn.id + '/cancel')).status, 200);
    turn = await until(async () => (await env.get('conversations/' + conversation + '/turns')).body.find(item => item.id === slowId), value => value.status === 'cancelled', 'cancelled turn');
    assert.equal(turn.interrupted, true);
    await env.post('conversations/' + conversation + '/turns', { prompt: 'after', model: '' });
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'turn after cancel');
    assert.equal(turn.answer, 'echo:after:base:resumed=native-1');

    // A stopped container is reported before anything is dispatched.
    assert.equal((await env.post('projects/agy/stop')).status, 200);
    await until(() => env.get('projects'), value => value.body[0].state === 'exited', 'stopped container');
    const refused = await env.post('conversations/' + conversation + '/turns', { prompt: 'late', model: '' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /not running/);
  } finally { await env.close(); }
});

test('Antigravity asks its questions as a card, and the answers go back as the form it asked for', async () => {
  const env = await agyEnvironment();
  try {
    const conversation = (await env.post('conversations', { projectId: 'agy' })).body.id;
    const ask = async (prompt, extra = {}) => {
      await env.post('conversations/' + conversation + '/turns', { prompt, model: '', ...extra });
      return until(() => lastTurn(env, conversation), value => value.permission || value.status === 'done', prompt);
    };
    const finished = () => until(() => lastTurn(env, conversation), value => value.status === 'done', 'finished turn');

    // The card: each question once, with its options; the call's own row waits with it.
    let turn = await ask('question');
    assert.deepEqual(turn.permission.questions.map(question => [question.question, question.multiSelect, question.options.map(option => option.label)]),
      [['喜欢哪种颜色？', false, ['红', '蓝']], ['要哪些水果？', true, ['苹果', '香蕉', '梨']]]);
    assert.deepEqual(turn.tools.map(tool => [tool.title, tool.status]), [['Run ask_question', 'waiting']]);
    assert.equal(turn.answer, '');
    // The waiting turn as both Apps get it: the desktop's and the phone's card tests draw this very record
    // (QUESTION_CARD_FIXTURE=1 writes it again after a change to what the backend sends).
    if (process.env.QUESTION_CARD_FIXTURE) {
      const listed = (await env.get('conversations')).body.find(item => item.id === conversation);
      await writeFile(new URL('../../mobile/test/fixtures/question_card.json', import.meta.url),
        JSON.stringify({ conversation: listed, turns: (await env.get('conversations/' + conversation + '/turns')).body }, null, 1) + '\n');
    }
    // An approval decision is not an answer, and another card's answer is not this one's.
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'allow' })).status, 400);
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: 'wrong', answers: { '喜欢哪种颜色？': '蓝' } })).status, 409);
    // Picked options go back by their values; words of the person's own as the question's free-form answer.
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { '喜欢哪种颜色？': '蓝', '要哪些水果？': '苹果, 梨, 还要桃子, 多放点' } })).status, 200);
    // The same card answered again (the other device): gone.
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { '喜欢哪种颜色？': '红', '要哪些水果？': '梨' } })).status, 409);
    turn = await finished();
    assert.equal(turn.answer, 'form:' + JSON.stringify({ action: 'accept', content: { q1: '2', q2: ['1', '3'], q2_other: '还要桃子, 多放点' } }));
    // The call's row keeps what was answered: the agent reports nothing back for it.
    assert.deepEqual(turn.tools.map(tool => [tool.status, tool.outputUnreported]), [['completed', undefined]]);
    assert.equal((await env.get('turns/' + turn.id + '/tools/' + encodeURIComponent(turn.tools[0].id))).body.output, '喜欢哪种颜色？ → 蓝\n要哪些水果？ → 苹果, 梨, 还要桃子, 多放点');
    assert.equal(turn.permission, undefined);

    // Only words of the person's own: the free-form answer alone.
    turn = await ask('question');
    await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { '喜欢哪种颜色？': '绿', '要哪些水果？': '香蕉' } });
    assert.equal((await finished()).answer, 'form:' + JSON.stringify({ action: 'accept', content: { q1_other: '绿', q2: ['2'] } }));

    // Auto mode approves tools without asking, but a question is still the person's to answer.
    turn = await ask('question', { auto: true });
    assert.equal(turn.permission.questions.length, 2);
    // Stopping the turn takes the card away and tells the agent nobody answered.
    assert.equal((await env.post('turns/' + turn.id + '/cancel')).status, 200);
    const stopped = turn.id;
    turn = await until(async () => (await env.get('conversations/' + conversation + '/turns')).body.find(item => item.id === stopped), value => value.status === 'cancelled', 'stopped turn');
    assert.equal(turn.permission, undefined);

    // A page to open elsewhere is not a question this App shows: declined, and the turn goes on.
    turn = await ask('url');
    assert.equal(turn.permission, undefined);
    assert.equal(turn.answer, 'form:' + JSON.stringify({ action: 'decline' }));
  } finally { await env.close(); }
});

test('an ACP agent this App has not seen ask by form is not told it may: its question stays its own text, answered by the next message', async () => {
  const env = await agyEnvironment({ bins: { agy: fakeAgy, kimi: fakeAgy }, containers: { 'antigravity-agy': 'running', 'kimi-other': 'running' } });
  try {
    const conversation = (await env.post('conversations', { projectId: 'other' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'question', model: '' });
    let turn = await until(() => lastTurn(env, conversation), value => value.status === 'done' || value.permission, 'asked in text');
    // No card, no answer capability; the turn ends on the question and the session is kept for the reply.
    assert.equal(turn.permission, undefined);
    assert.deepEqual(turn.capabilities, ['approval', 'interrupt']);
    assert.match(turn.answer, /喜欢哪种颜色？\n- \[1\] 红/);
    await env.post('conversations/' + conversation + '/turns', { prompt: '蓝', model: '' });
    turn = await until(() => lastTurn(env, conversation), value => value.prompt === '蓝' && value.status === 'done', 'reply');
    assert.equal(turn.answer, 'echo:蓝:base:resumed=native-1');
  } finally { await env.close(); }
});

test('a form as Antigravity sends it reads as questions, and the answers fill it', async () => {
  const { formFields, formContent } = await import('../dist/acp-worker.js');
  const recorded = JSON.parse(await readFile(new URL('./fixtures/antigravity-elicitation.json', import.meta.url), 'utf8'));
  const fields = formFields(recorded.request.params.requestedSchema);
  assert.deepEqual(fields.map(field => [field.key, field.question, field.multiple, field.choices.map(choice => choice.label), field.other]),
    [['q1', '你喜欢哪种颜色？', false, ['红', '蓝'], 'q1_other'], ['q2', '你要哪些水果？', true, ['苹果', '香蕉', '梨'], 'q2_other']]);
  assert.deepEqual(formContent(fields, { '你喜欢哪种颜色？': '蓝', '你要哪些水果？': '苹果' }), { content: recorded.reply.content, unsent: {} });
  // One pick on a single choice; a second label reads as words of the person's own.
  assert.deepEqual(formContent(fields, { '你喜欢哪种颜色？': '红, 蓝', '你要哪些水果？': '梨, 梨' }).content, { q1: '1', q1_other: '蓝', q2: ['3'] });
  // A question left out stays out of the form.
  assert.deepEqual(formContent(fields, { '你要哪些水果？': '香蕉' }).content, { q2: ['2'] });

  // Plain lists of values, a label holding the separator, a question in words, and two questions with the same words.
  const plain = formFields({ type: 'object', properties: {
    size: { type: 'string', enum: ['S', 'M, L'] }, note: { type: 'string', title: 'Why?' },
    a: { type: 'array', title: 'Same', items: { type: 'string', enum: ['x'] } }, b: { type: 'string', title: 'Same', enum: ['y'] },
  } });
  assert.deepEqual(plain.map(field => [field.question, field.choices.length, field.other]), [['size', 2, undefined], ['Why?', 0, 'note'], ['Same', 1, undefined], ['Same (2)', 1, undefined]]);
  // Words where the form has no place for them do not go, and are said not to have gone.
  assert.deepEqual(formContent(plain, { size: 'M, L', 'Why?': 'because, really', Same: 'x', 'Same (2)': 'z' }), { content: { size: 'M, L', note: 'because, really', a: ['x'] }, unsent: { 'Same (2)': 'z' } });
  // A label is matched as it is written, spaces and all.
  const spaced = formFields({ type: 'object', properties: { pick: { type: 'string', enum: [' padded ', 'plain'] } } });
  assert.deepEqual(formContent(spaced, { pick: ' padded ' }), { content: { pick: ' padded ' }, unsent: {} });
  // A form a question card cannot ask is not shown as one.
  assert.equal(formFields({ type: 'object', properties: { count: { type: 'integer' } } }), undefined);
  assert.equal(formFields({ type: 'object', properties: {} }), undefined);
});

test('a question nobody answers in time closes by itself: the agent is told there was no answer and goes on', async () => {
  // The worker itself, with a deadline of one second (the service's is ten minutes).
  const root = await mkdtemp(join(tmpdir(), 'coderfleet-question-timeout-'));
  try {
    await mkdir(join(root, 'bin'));
    await writeFile(join(root, 'bin', 'agy'), fakeAgy, { mode: 0o755 });
    const spec = { task_id: 'slow-1', cwd: root, prompt: 'question', images: [], auto: false, session_id: '', model: '', env_auth: false, agent: 'antigravity',
      state_path: join(root, 'state.json'), control_directory: join(root, 'control'), control_token: 'a'.repeat(64), permission_timeout: 1 };
    await writeFile(join(root, 'spec.json'), JSON.stringify(spec));
    const worker = spawn(process.execPath, [fileURLToPath(new URL('../dist/acp-worker.js', import.meta.url)), '--spec', join(root, 'spec.json'), '--task-marker', 'test'],
      { env: { ...process.env, HOME: root, PATH: join(root, 'bin') + ':' + process.env.PATH }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    worker.stdout.on('data', data => { out += data; });
    const code = await new Promise(resolve => worker.on('exit', resolve));
    const events = out.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(code, 0);
    assert.deepEqual(events.filter(event => /question/.test(event.subtype ?? '')).map(event => [event.subtype, event.status]),
      [['coderfleet_question_pending', undefined], ['coderfleet_question_closed', 'timed_out']]);
    assert.ok(events.some(event => event.type === 'assistant' && event.message.content[0].text === 'form:{"action":"cancel"}'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a project image without agy fails the turn with a plain reason', async () => {
  // Give only this simulated image's worker a private PATH. An agy installed on the
  // developer's machine must never be started by the missing-CLI test.
  const node = "#!/bin/sh\nPATH=\"$FAKE_BIN\" exec '" + process.execPath.replaceAll("'", "'\\''") + "' \"$@\"\n";
  const env = await agyEnvironment({ bins: { node } });
  try {
    const conversation = (await env.post('conversations', { projectId: 'agy' })).body.id;
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'hello' })).status, 200);
    const turn = await until(() => lastTurn(env, conversation), value => value.status === 'failed', 'failed turn');
    assert.equal(turn.error, '这个项目的镜像里没装 Antigravity，换个账号或给镜像装上 agy');
  } finally { await env.close(); }
});

test('a relay account refuses a container attached to a non-internal network', async () => {
  const env = await agyEnvironment({ network: 'bridge' });
  try {
    const created = (await env.post('conversations', { projectId: 'agy' })).body;
    const response = await env.post('conversations/' + created.id + '/turns', { prompt: 'hello' });
    assert.equal(response.status, 409);
    assert.match(response.body.error, /non-internal network bridge/);
    assert.deepEqual(await readdir(env.project), []);
  } finally { await env.close(); }
});

test('the control mailbox carries a command to the worker and its reply back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coderfleet-control-test-'));
  try {
    const token = 'a'.repeat(64);
    const directory = join(root, 'task.control');
    const worker = new ControlMailbox(directory, 'task-1', token);
    const service = new ControlMailbox(directory, 'task-1', token);
    worker.publish('accepting');
    service.submit('from-service', 'approval', { tool_call_id: 'x', decision: 'allow' });
    const [command] = worker.pending();
    assert.equal(command.id, 'from-service');
    assert.deepEqual(command.payload, { tool_call_id: 'x', decision: 'allow' });
    worker.acknowledge(command.id, { ok: true });
    assert.deepEqual([service.reply('from-service').status, worker.pending().length], ['accepted', 0]);
    assert.equal(JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')).generation, worker.generation);
    // Another run's capability cannot read this run's channel.
    assert.throws(() => new ControlMailbox(directory, 'task-1', 'b'.repeat(64)).state(), /another Task run/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Antigravity forks at any finished turn via ACP session/fork (_meta.jetbrains.air.fork.messageId)', async () => {
  const env = await agyEnvironment();
  try {
    const source = (await env.post('conversations', { projectId: 'agy' })).body.id;
    await env.post('conversations/' + source + '/turns', { prompt: 'first', model: '' });
    const turn1 = await until(() => lastTurn(env, source), t => t.status === 'done', 'turn 1');
    await env.post('conversations/' + source + '/turns', { prompt: 'second', model: '' });
    const turn2 = await until(() => lastTurn(env, source), t => t.prompt === 'second' && t.status === 'done', 'turn 2');

    const turns = (await env.get('conversations/' + source + '/turns')).body;
    assert.deepEqual(turns.map(t => [t.id, t.forkable]), [[turn1.id, true], [turn2.id, true]]);

    // Fork at turn 1 (earlier turn) after turn 2 has already finished.
    const fork = (await env.post('conversations/' + source + '/fork', { turnId: turn1.id })).body;
    assert.equal(fork.name, 'first · 分叉');
    assert.deepEqual([fork.fork.source_session_id, fork.fork.message_uuid, fork.fork.target_session_id, fork.fork.inherited_task_ids],
      ['native-1', 'agy-msg-first', '', [turn1.id]]);

    // First turn calls session/fork with _meta.jetbrains.air.fork.messageId and receives a new session ID.
    await env.post('conversations/' + fork.id + '/turns', { prompt: 'branch', model: '' });
    let turn = await until(() => lastTurn(env, fork.id), t => t.prompt === 'branch' && t.status === 'done', 'fork turn');
    assert.equal(turn.sessionId, 'native-1-fork');
    assert.equal(turn.answer, 'echo:branch:base:forked=native-1@agy-msg-first');

    // Second turn resumes the forked session instead of forking again.
    await env.post('conversations/' + fork.id + '/turns', { prompt: 'more', model: '' });
    turn = await until(() => lastTurn(env, fork.id), t => t.prompt === 'more' && t.status === 'done', 'second fork turn');
    assert.equal(turn.sessionId, 'native-1-fork');
    assert.equal(turn.answer, 'echo:more:base:resumed=native-1-fork');
    assert.equal((await lastTurn(env, source)).id, turn2.id);
  } finally { await env.close(); }
});

test('Antigravity refuses forking explicitly when the container CLI does not advertise sessionCapabilities.fork', async () => {
  const noForkAgy = fakeAgy.replace('sessionCapabilities: { resume: {}, close: {}, fork: {} }', 'sessionCapabilities: { resume: {}, close: {} }');
  const env = await agyEnvironment({ bins: { agy: noForkAgy } });
  try {
    const source = (await env.post('conversations', { projectId: 'agy' })).body.id;
    await env.post('conversations/' + source + '/turns', { prompt: 'first', model: '' });
    const turn1 = await until(() => lastTurn(env, source), t => t.status === 'done', 'turn 1');
    const fork = (await env.post('conversations/' + source + '/fork', { turnId: turn1.id })).body;
    await env.post('conversations/' + fork.id + '/turns', { prompt: 'branch', model: '' });
    const failed = await until(() => lastTurn(env, fork.id), t => t.status === 'failed', 'failed fork');
    assert.match(failed.error, /cannot fork/);
  } finally { await env.close(); }
});
