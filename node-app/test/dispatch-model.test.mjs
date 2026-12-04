// 派活选模型: how 领航 picks the account and model for new work. The rule itself (planWork), the setting in config.conf,
// and 领航 using both against a stand-in backend kept in memory (the scripted model the other 领航 tests use).
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lead, planWork, workReason } from '../dist/lead.js';
import { readDispatch, writeDispatch } from '../dist/conf.js';
import { TaskBoard } from '../dist/taskboard.js';
import { environment, lastTurn, systemModel, until } from './helpers.mjs';
import { fakeClaude } from './fakes.mjs';
import { deviceAllowed } from '../dist/server.js';

const project = (...accounts) => ({ id: 'app', defaultAccount: accounts[0]?.[0] ?? '', accounts: accounts.map(([name, type, used, paid]) => ({ name, type, used, ...(paid ? { paid } : {}) })) });
const RULES = { order: ['claude', 'codex'], models: { claude: ['haiku', '', 'claude-fable-5-2'], codex: ['gpt-mini', 'gpt', 'gpt-codex'] } };

test('new work goes to the first type in the order, the model its 难度 is set to', () => {
  // The project's usual account is the Codex one; the order puts Claude first.
  const both = { ...project(['codex-a', 'codex', 10], ['claude-a', 'claude', 40]) };
  const hard = planWork(both, { difficulty: '难' }, RULES);
  assert.deepEqual([hard.first.account, hard.first.model], ['claude-a', 'claude-fable-5-2']);
  assert.equal(hard.fallback.account, 'codex-a');
  assert.equal(hard.fallback.model, 'gpt-codex');
  assert.equal(workReason(hard.first, '难').filter(Boolean).join('；'), '难度难；账号 claude-a；按设置的顺序排第一；模型 claude-fable-5-2（Claude Code「难」的设置）');
  // A 难度 without a model set: the account's default, and the line says so.
  const middle = planWork(both, { difficulty: '一般' }, RULES).first;
  assert.deepEqual([middle.model, middle.modelNote], ['', 'Claude Code「一般」没设模型，用账号默认']);
  // Named: the account, or the model, as named; nothing named moves elsewhere on its own.
  assert.deepEqual([planWork(both, { account: 'codex-a', difficulty: '简单' }, RULES).first.model, planWork(both, { account: 'codex-a', difficulty: '简单' }, RULES).fallback], ['gpt-mini', undefined]);
  const opus = planWork(both, { model: 'opus' }, RULES);
  assert.deepEqual([opus.first.account, opus.first.model, opus.first.modelNote, opus.fallback], ['claude-a', 'opus', '点名的', undefined]);
  // With models set, the 难度 is needed (unless a model is named); only the three.
  assert.throws(() => planWork(both, {}, RULES), /difficulty 必填/);
  assert.throws(() => planWork(both, { difficulty: '很难' }, RULES), /只能是 简单、一般、难/);
  assert.throws(() => planWork(both, { account: 'nobody', difficulty: '难' }, RULES), /没有能对话的账号 nobody，可选：codex-a、claude-a/);
});

test('a nearly used-up first choice gives way to the next in the order, never to one that may be billed', () => {
  const full = planWork(project(['claude-a', 'claude', 95], ['codex-a', 'codex', 30]), { difficulty: '难' }, RULES);
  assert.deepEqual([full.first.account, full.first.model, full.fallback], ['codex-a', 'gpt-codex', undefined]);
  assert.match(full.first.note, /claude-a 的额度用到 95% 了，这件用 codex-a（30%）/);
  // Its usage unknown: kept, it is not taken for full. The next one's unknown: not a place to move to.
  assert.equal(planWork(project(['claude-a', 'claude', null], ['codex-a', 'codex', 5]), { difficulty: '难' }, RULES).first.account, 'claude-a');
  assert.equal(planWork(project(['claude-a', 'claude', 95], ['codex-a', 'codex', null]), { difficulty: '难' }, RULES).first.account, 'claude-a');
  // Signed in with keys from the environment: maybe billed by use, so the full one stays, and the line says why.
  const billed = planWork(project(['claude-a', 'claude', 95], ['codex-a', 'codex', 0, true]), { difficulty: '难' }, RULES).first;
  assert.equal(billed.account, 'claude-a');
  assert.match(billed.note, /可能按用量计费，不自动换/);
  // Nothing set: as before, the usual account, then the least used.
  const none = { order: [], models: {} };
  const before = planWork(project(['a', 'claude', 95], ['b', 'claude', 60], ['c', 'claude', 20]), {}, none).first;
  assert.deepEqual([before.account, before.model, before.modelNote], ['c', '', '']);
  // …and no second try when the first cannot start: the failure is reported, as before.
  assert.equal(planWork(project(['a', 'claude', 10], ['b', 'claude', 20]), {}, none).fallback, undefined);
  // With an order, the project's usual account still comes first within its type.
  const usual = { ...project(['claude-x', 'claude', 10], ['codex-a', 'codex', 10], ['claude-y', 'claude', 10]), defaultAccount: 'claude-y' };
  assert.equal(planWork(usual, { difficulty: '难' }, RULES).first.account, 'claude-y');
});

test('派活选模型 is kept in config.conf, refused when it names what does not exist', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'cf-dispatch-'));
  writeFileSync(join(workspace, 'config.conf'), 'PROXY_HOST=host.docker.internal\n');
  assert.deepEqual(readDispatch(workspace), { order: [], models: {} });
  writeDispatch(workspace, { order: ['claude', 'codex'], models: { claude: ['haiku', '', 'claude-fable-5-2'], codex: [] } });
  assert.deepEqual(readDispatch(workspace), { order: ['claude', 'codex'], models: { claude: ['haiku', '', 'claude-fable-5-2'] } });
  const file = readFileSync(join(workspace, 'config.conf'), 'utf8');
  assert.match(file, /^PROXY_HOST=host\.docker\.internal$/m);
  assert.match(file, /^DISPATCH_ORDER=claude,codex$/m);
  assert.match(file, /^DISPATCH_MODELS_CLAUDE=haiku,,claude-fable-5-2$/m);
  assert.throws(() => writeDispatch(workspace, { order: ['nope'], models: {} }), /不支持的账号类型 nope/);
  assert.throws(() => writeDispatch(workspace, { order: ['claude', 'claude'], models: {} }), /重复/);
  assert.throws(() => writeDispatch(workspace, { order: [], models: { claude: ['a b'] } }), /不能包含空白/);
  assert.throws(() => writeDispatch(workspace, { order: [], models: { claude: ['a', 'b', 'c', 'd'] } }), /最多 3 档/);
  // Cleared: the keys go, nothing else.
  writeDispatch(workspace, { order: [], models: {} });
  assert.deepEqual(readDispatch(workspace), { order: [], models: {} });
  assert.doesNotMatch(readFileSync(join(workspace, 'config.conf'), 'utf8'), /DISPATCH_/);
});

/** 领航 against a backend kept in memory: two accounts in one project, the rules above, a scripted model. */
async function rig(script, { refuse = new Set(), lists = { 'claude-a': ['opus', 'haiku', 'claude-fable-5-2'], 'codex-a': null } } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'cf-dispatch-lead-'));
  const conversations = [];
  const started = [];
  const assigned = [];
  const llm = await systemModel((prompt, results, body) => script(prompt.split('## 用户刚对你说\n')[1] ?? '', results, prompt, body));
  const board = new TaskBoard(join(directory, 'tasks'));
  const open = (account, model) => {
    const conversation = { id: 'c' + (conversations.length + 1), projectId: 'app', name: '新对话', status: 'running', attention: false, job: '', account };
    conversations.push(conversation);
    return conversation;
  };
  const host = {
    llm: () => ({ name: 'm', provider: 'anthropic', apiKey: 'sk-ant-test', model: 'm', baseUrl: 'http://127.0.0.1:' + llm.port, proxy: '', problem: '' }),
    models: () => ({ names: ['m'], chosen: '' }),
    conversations: () => conversations.map(item => ({ ...item })),
    turns: () => [], liveTurns: () => [], job: () => undefined,
    changes: async () => ({ files: [], added: 0, removed: 0 }),
    answer: async () => {}, send: async () => '', accept: async () => '', stop: async () => {}, exec: async () => '',
    file: () => { throw new Error('no files here'); },
    projects: () => [project(['codex-a', 'codex', 10], ['claude-a', 'claude', 40])],
    dispatchRules: () => RULES,
    modelIds: async (_project, account) => lists[account],
    tasks: board,
    playbooks: () => [{ id: 'feature', name: '新做或改一个行为', when: '改代码', says: '' }],
    start: async (projectId, account, text, attachments, mode, playbook, model) => {
      if (refuse.has(account)) throw new Error(account + ' 的登录目录不在容器里，重启这个项目后才能用');
      started.push({ account, model });
      return { conversationId: open(account, model).id, turnId: 't' + started.length, job: false, reason: '' };
    },
    assign: async (taskId, projectId, account, playbook, brief, conversation, model) => {
      assigned.push({ account, conversation, model });
      return { name: account, playbook: '新做或改一个行为', type: '', conversationId: conversation ?? open(account, model).id, turnId: 't' + assigned.length };
    },
  };
  mkdirSync(join(directory, 'lead'), { recursive: true });
  writeFileSync(join(directory, 'lead', 'state.json'), JSON.stringify({ enabled: true, since: new Date().toISOString(), handled: [], rules: [], manual: [], dismissed: {}, pending: [] }));
  const lead = new Lead(directory, host);
  const lines = () => { try { return readFileSync(join(directory, 'lead', 'thread.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch { return []; } };
  // The reply to these words: the first 领航 line after the user's own line with them.
  const say = async words => {
    const before = lines().length;
    lead.say(words);
    const reply = all => { const at = all.findIndex((line, index) => index >= before && line.type === 'user' && line.text === words); return at < 0 ? undefined : all.slice(at + 1).find(line => line.type === 'lead' || line.type === 'note'); };
    return reply(await until(() => lines(), value => reply(value) !== undefined, 'reply to ' + words)).text;
  };
  return { llm, board, conversations, started, assigned, lines, say, did: () => lines().filter(line => line.type === 'did'), close: () => llm.close() };
}

test('领航 judges the 难度; the account and model come from 派活选模型, and its line says why', { timeout: 60_000 }, async () => {
  let tools;
  const r = await rig((said, results, prompt, body) => {
    tools ??= body.tools;
    if (results) return /没做成|没有|不行|没成功|Validation failed/.test(results.join()) ? '没办成：' + results.join() : '办好了。';
    if (/难的/.test(said)) return [['start_work', { project: 'app', text: '重写派发', playbook: 'feature', difficulty: '难' }]];
    if (/用 opus/.test(said)) return [['start_work', { project: 'app', text: '查个问题', playbook: 'feature', difficulty: '一般', model: 'opus' }]];
    if (/没有的模型/.test(said)) return [['start_work', { project: 'app', text: 'x', playbook: 'feature', difficulty: '一般', model: 'gpt-9' }]];
    if (/没难度/.test(said)) return [['start_work', { project: 'app', text: 'x', playbook: 'feature' }]];
    return '没事';
  });
  try {
    assert.equal(await r.say('开一件难的'), '办好了。');
    // 领航 was told the setting and asked for the 难度, which it must give.
    const start = tools.find(item => item.name === 'start_work');
    assert.deepEqual(start.input_schema.properties.difficulty.enum, ['简单', '一般', '难']);
    assert.ok(start.input_schema.required.includes('difficulty'));
    assert.match(r.llm.requests[0].prompt, /## 派活选模型[\s\S]*类型顺序：Claude Code → Codex CLI[\s\S]*Claude Code：简单 haiku，一般 默认，难 claude-fable-5-2/);
    assert.deepEqual(r.started, [{ account: 'claude-a', model: 'claude-fable-5-2' }]);
    assert.match(r.did()[0].reason, /难度难；账号 claude-a；按设置的顺序排第一；模型 claude-fable-5-2（Claude Code「难」的设置）/);

    // Named by the user: that model, checked against the account's list.
    assert.equal(await r.say('这件用 opus'), '办好了。');
    assert.deepEqual(r.started.at(-1), { account: 'claude-a', model: 'opus' });
    assert.match(r.did()[1].reason, /模型 opus（点名的）/);
    assert.match(await r.say('用个没有的模型'), /账号 claude-a 没有模型 gpt-9，可选：opus、haiku、claude-fable-5-2/);
    // Without a 难度 the call is refused before anything happens.
    assert.match(await r.say('没难度'), /difficulty: missing/);
    assert.equal(r.started.length, 2);
  } finally { await r.close(); }
});

test('new work that cannot start as the first choice goes once to the next; work sent back to a conversation keeps its account', { timeout: 60_000 }, async () => {
  const r = await rig((said, results) => {
    if (results) return /没做成|没有|不行|没成功|Validation failed/.test(results.join()) ? '没办成：' + results.join() : '办好了。';
    if (/难的/.test(said)) return [['start_work', { project: 'app', text: '重写派发', playbook: 'feature', difficulty: '难' }]];
    if (/点名/.test(said)) return [['start_work', { project: 'app', account: 'claude-a', text: 'x', playbook: 'feature', difficulty: '难' }]];
    const task = said.match(/任务 (\w+)/)?.[1];
    if (/接着.*换 claude/.test(said)) return [['assign_task', { task, project: 'app', playbook: 'feature', conversation: 'c1', account: 'claude-a', difficulty: '简单' }]];
    if (/接着/.test(said)) return [['assign_task', { task, project: 'app', playbook: 'feature', conversation: 'c1', difficulty: '简单' }]];
    if (task) return [['assign_task', { task, project: 'app', playbook: 'feature', difficulty: '简单' }]];
    return '没事';
  }, { refuse: new Set(['claude-a']) });
  try {
    assert.equal(await r.say('开一件难的'), '办好了。');
    // claude-a could not open it: codex-a did, with Codex's model for 难, and the line says what happened.
    assert.deepEqual(r.started, [{ account: 'codex-a', model: 'gpt-codex' }]);
    assert.match(r.did()[0].reason, /账号 codex-a；claude-a 开不起来（claude-a 的登录目录不在容器里.*），换成 codex-a；模型 gpt-codex（Codex CLI「难」的设置）/);
    // Named: not moved elsewhere.
    assert.match(await r.say('点名用 claude 开'), /用账号 claude-a 开对话没成功：.*重启这个项目后才能用/);
    assert.equal(r.started.length, 1);

    // A task: a new conversation by the rules (codex-a is not refused for tasks here; claude-a is first and takes it).
    const task = r.board.create({ title: '改文案', project: 'app', goal: '改一句话', standard: '', by: '你' });
    assert.equal(await r.say('派一下任务 ' + task.id), '办好了。');
    assert.deepEqual(r.assigned.at(-1), { account: 'claude-a', conversation: undefined, model: 'haiku' });
    // Sent back to the conversation already on it: its own account (codex-a), its own model, and the line says so.
    assert.equal(await r.say('让 c1 接着做任务 ' + task.id), '办好了。');
    assert.deepEqual(r.assigned.at(-1), { account: 'codex-a', conversation: 'c1', model: undefined });
    assert.match(r.did().at(-1).reason, /账号 codex-a；接着原对话做，账号不换；模型照旧/);
    // Another account named for it: refused, never silently dropped.
    assert.match(await r.say('让 c1 接着做任务 ' + task.id + '，换 claude'), /用的是账号 codex-a，接着做不换账号/);
    assert.equal(r.assigned.length, 2);
  } finally { await r.close(); }
});

test('the backend keeps 派活选模型 for the desktop only, and the conversation 领航 opens runs on the model it picked', { timeout: 120_000 }, async () => {
  const llm = await systemModel((prompt, results) => {
    if (!(prompt.split('## 用户刚对你说\n')[1] ?? '')) return [['nothing', {}]];
    return results ? '办好了。' : [['start_work', { project: 'app', text: '重写派发', playbook: 'feature', difficulty: '难' }]];
  });
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  try {
    writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
    // Set on the desktop, never from a phone; a type whose agent takes no model is refused one.
    assert.equal(deviceAllowed('GET', 'dispatch-rules'), false);
    assert.equal(deviceAllowed('PUT', 'dispatch-rules'), false);
    assert.equal((await env.put('dispatch-rules', { order: ['claude'], models: { pi: ['', '', 'x'] } })).status, 400);
    assert.equal((await env.put('dispatch-rules', { order: ['nope'], models: {} })).status, 400);
    const saved = await env.put('dispatch-rules', { order: ['claude', 'codex'], models: { claude: ['haiku', '', 'claude-fable-5-2'] } });
    assert.deepEqual(saved.body, { order: ['claude', 'codex'], models: { claude: ['haiku', '', 'claude-fable-5-2'] } });
    assert.deepEqual((await env.get('dispatch-rules')).body, saved.body);

    await env.put('lead/settings', { enabled: true });
    assert.equal((await env.post('lead/messages', { text: '开一件难的' })).status, 200);
    const lead = async () => (await env.get('lead')).body.items;
    const [started] = await until(async () => (await lead()).filter(item => item.type === 'did'), value => value.length === 1, 'the start line');
    assert.match(started.reason, /难度难；账号 claude-a；按设置的顺序排第一；模型 claude-fable-5-2/);
    // Checked against Claude Code's own list, and the turn asked for it.
    const turn = await until(() => lastTurn(env, started.conversationId), value => value && value.status !== 'starting', 'the turn');
    assert.equal(turn.requestedModel, 'claude-fable-5-2');
  } finally { await env.close(); await llm.close(); }
});
