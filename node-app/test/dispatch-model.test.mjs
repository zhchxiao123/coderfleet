// 派活选模型: how 领航 picks the account and model for new work. The rule itself (planWork), the setting in config.conf,
// and 领航 using both against a stand-in backend kept in memory (the scripted model the other 领航 tests use).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lead, planWork, workReason } from '../dist/lead.js';
import { readDispatch, writeDispatch } from '../dist/conf.js';
import { FLOWS, flowMessage } from '../dist/flows.js';
import { environment, lastTurn, systemModel, until } from './helpers.mjs';
import { fakeClaude } from './fakes.mjs';
import { rig as world } from './lead-world.mjs';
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
async function rig(script, { refuse = new Set(), lists = { 'claude-a': ['opus', 'haiku', 'claude-fable-5-2'], 'codex-a': null }, tracker = true, rules = RULES } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'cf-dispatch-lead-'));
  const conversations = [];
  const started = [];
  /** What each new conversation was told, and how it was started. */
  const sent = [];
  const llm = await systemModel((prompt, results, body) => script(prompt.split('## 用户刚对你说\n')[1] ?? '', results, prompt, body));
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
    projects: () => [{ ...project(['codex-a', 'codex', 10], ['claude-a', 'claude', 40]), tracker }],
    dispatchRules: () => rules,
    modelIds: async (_project, account) => lists[account],
    start: async (projectId, account, text, attachments, mode, model) => {
      if (refuse.has(account)) throw new Error(account + ' 的登录目录不在容器里，重启这个项目后才能用');
      started.push({ account, model });
      sent.push({ account, text, mode: { job: mode.job, answer: mode.answer } });
      return { conversationId: open(account, model).id, turnId: 't' + started.length, job: false, reason: '' };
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
  return { llm, conversations, started, sent, lines, say, did: () => lines().filter(line => line.type === 'did'), close: () => llm.close() };
}

test('领航 judges the 难度; the account and model come from 派活选模型, and its line says why', { timeout: 60_000 }, async () => {
  let tools;
  const r = await rig((said, results, prompt, body) => {
    tools ??= body.tools;
    if (results) return /没做成|没有|不行|没成功|Validation failed/.test(results.join()) ? '没办成：' + results.join() : '办好了。';
    if (/难的/.test(said)) return [['start_work', { project: 'app', text: '重写派发', difficulty: '难' }]];
    if (/用 opus/.test(said)) return [['start_work', { project: 'app', text: '查个问题', difficulty: '一般', model: 'opus' }]];
    if (/没有的模型/.test(said)) return [['start_work', { project: 'app', text: 'x', difficulty: '一般', model: 'gpt-9' }]];
    if (/没难度/.test(said)) return [['start_work', { project: 'app', text: 'x' }]];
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

test('new work that cannot start as the first choice goes once to the next', { timeout: 60_000 }, async () => {
  const r = await rig((said, results) => {
    if (results) return /没做成|没有|不行|没成功|Validation failed/.test(results.join()) ? '没办成：' + results.join() : '办好了。';
    if (/难的/.test(said)) return [['start_work', { project: 'app', text: '重写派发', difficulty: '难' }]];
    if (/点名/.test(said)) return [['start_work', { project: 'app', account: 'claude-a', text: 'x', difficulty: '难' }]];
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

  } finally { await r.close(); }
});

test('the backend keeps 派活选模型 for the desktop only, and the conversation 领航 opens runs on the model it picked', { timeout: 120_000 }, async () => {
  const llm = await systemModel((prompt, results) => {
    if (!(prompt.split('## 用户刚对你说\n')[1] ?? '')) return [['nothing', {}]];
    return results ? '办好了。' : [['start_work', { project: 'app', text: '重写派发', difficulty: '难' }]];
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

test('the first message of work along a mattpocock skill: a slash command for Claude Code, the skill by name for every other agent', () => {
  assert.equal(flowMessage('claude', 'to-spec', ' 写成需求 '), '/to-spec 写成需求');
  assert.equal(flowMessage('claude', 'grilling', ''), '/grilling');
  // With files, Claude Code would read the command as words: named instead, as for the others.
  assert.equal(flowMessage('claude', 'implement', '#12', { attachments: true }), '用 skill「implement」（照它的 SKILL.md 做）：\n\n#12');
  assert.equal(flowMessage('codex', 'implement', '#12'), '用 skill「implement」（照它的 SKILL.md 做）：\n\n#12');
  // A whole spec in branch work: the branch it is on is the one the user takes in.
  // Branch work: its directory's facts go first, so even Claude Code is told the skill by name; a whole spec builds on the branch it is on.
  assert.equal(flowMessage('claude', 'implement', '#12', { branch: true }), '用 skill「implement」（照它的 SKILL.md 做）：\n\n#12');
  assert.match(flowMessage('claude', 'implement-spec', '#7', { branch: true }), /^用 skill「implement-spec」（照它的 SKILL.md 做）：\n\n#7\n\n集成分支就用你现在所在的这个分支/);
  assert.equal(flowMessage('claude', 'implement-spec', '#7'), '/implement-spec #7');
  // Every flow is a skill the App ships.
  const shipped = fileURLToPath(new URL('../template/skills/mattpocock/', import.meta.url));
  for (const flow of FLOWS) assert.ok(existsSync(join(shipped, flow.skill, 'SKILL.md')), flow.skill);
});

test('领航 opens work along the skill that fits: the account type decides how it is said, implement goes in its own branch, the spec and its tickets do not', { timeout: 60_000 }, async () => {
  let tools;
  const r = await rig((said, results, prompt, body) => {
    tools ??= body.tools;
    if (results) return /没有|不能|用不了|只能|Validation|must be/i.test(results.join()) ? '没办成：' + results.join() : '办好了。';
    if (/写需求/.test(said)) return [['start_work', { project: 'app', text: '把刚才说的登录改版写成需求', skill: 'to-spec', account: 'claude-a' }]];
    if (/做 #12/.test(said)) return [['start_work', { project: 'app', text: '#12', skill: 'implement', account: 'codex-a' }]];
    if (/乱填/.test(said)) return [['start_work', { project: 'app', text: 'x', skill: 'nope' }]];
    return '没事';
  }, { rules: { order: [], models: {} } });
  try {
    assert.equal(await r.say('把这个写需求'), '办好了。');
    const start = tools.find(item => item.name === 'start_work');
    assert.ok(start.input_schema.properties.skill.enum.includes('implement-spec'));
    assert.match(r.llm.requests[0].prompt, /## 怎么开活[\s\S]*to-spec：需求已经聊清楚/);
    assert.deepEqual(r.sent.at(-1), { account: 'claude-a', text: '/to-spec 把刚才说的登录改版写成需求', mode: { job: false, answer: false } });
    assert.match(r.did().at(-1).reason, /按 to-spec 做，不开分支/);
    assert.equal(await r.say('做 #12'), '办好了。');
    assert.deepEqual(r.sent.at(-1), { account: 'codex-a', text: '用 skill「implement」（照它的 SKILL.md 做）：\n\n#12', mode: { job: true, answer: false } });
    // A skill not in the list never starts anything (the tool's own list refuses it before 领航's check does).
    assert.match(await r.say('乱填一个'), /没办成：/);
    assert.equal(r.started.length, 2);
  } finally { await r.close(); }
});

test('a project that has not said where its issue tracker is: the skills that need it are refused with what to do; the rest run', { timeout: 60_000 }, async () => {
  const r = await rig((said, results) => {
    if (results) return /没配 issue 跟踪/.test(results.join()) ? '没办成：' + results.join() : '办好了。';
    if (/写需求/.test(said)) return [['start_work', { project: 'app', text: '写成需求', skill: 'to-spec' }]];
    if (/配一下/.test(said)) return [['start_work', { project: 'app', text: '用 GitHub', skill: 'setup-matt-pocock-skills', account: 'claude-a' }]];
    if (/想想/.test(said)) return [['start_work', { project: 'app', text: '登录要不要改', skill: 'grilling', account: 'claude-a' }]];
    return '没事';
  }, { tracker: false, rules: { order: [], models: {} } });
  try {
    assert.match(await r.say('写需求'), /没办成：.*项目 app 还没配 issue 跟踪（没有 docs\/agents\/issue-tracker\.md），to-spec 用不了：先 ask_user 问用户/);
    assert.equal(r.started.length, 0);
    assert.match(r.llm.requests[0].prompt, /- app（账号：[^\n]*）（没配 issue 跟踪）/);
    assert.equal(await r.say('配一下'), '办好了。');
    assert.equal(r.sent.at(-1).text, '/setup-matt-pocock-skills 用 GitHub');
    assert.equal(await r.say('帮我想想'), '办好了。');
    assert.equal(r.sent.at(-1).text, '/grilling 登录要不要改');
  } finally { await r.close(); }
});

test('a conversation 领航 opened with to-spec: when its turn ends, 领航 may tell it to go on with to-tickets, in its agent\'s form; other conversations get no such step', { timeout: 60_000 }, async () => {
  const r = await world();
  try {
    const spec = r.w.conv('写需求', { account: 'a' });
    const other = r.w.conv('别的对话', { account: 'a' });
    const at = new Date().toISOString();
    r.seed([{ id: 'd1', at, type: 'did', action: 'start', conversationId: spec.id, conversation: '写需求', projectId: 'app', turnId: 't0', asked: '', said: 'x', reason: '', evidence: [], undo: '', flow: 'to-spec' }],
      { enabled: true, since: new Date(Date.now() - 1000).toISOString(), handled: [], rules: [], manual: [], dismissed: {}, pending: [], limits: {} });
    const events = [];
    r.w.script = ({ event }) => { if (/这一轮结束了/.test(event)) events.push(event); return /这一轮结束了/.test(event) ? [['nothing', {}]] : '没事'; };
    const lead = r.lead();
    r.w.turn(spec, { answer: '建好了 issue #99' });
    r.w.turn(other, { answer: '做完了' });
    await r.scans(lead);
    const told = events.find(event => event.includes('写需求'));
    assert.match(told, /4\. 这个对话是你按 to-spec 开的[\s\S]*reply 原样回「\/to-tickets 把刚写好的这份 spec 拆成票」让它接着拆票/);
    assert.doesNotMatch(events.find(event => event.includes('别的对话')), /to-tickets/);
  } finally { await r.close(); }
});
