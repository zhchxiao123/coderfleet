// CoderFleet's own tools in a conversation (agent-tools.ts): the agent of a Claude, Codex or Antigravity turn manages the
// 定时 of its project through the `coderfleet` MCP server its worker serves on the container's loopback, without the user's
// confirmation; the backend holds it to its project and its own account and leaves 领航自己合并 to the user.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isAgentTool } from '../dist/agent-tools.js';
import { guardReason } from '../dist/guard.js';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeAcpAgent, fakeClaude, fakeCodex } from './fakes.mjs';

// "cf <tool> <JSON arguments>": the fake calls that tool of the `coderfleet` server it was configured with and answers
// "<isError>|<text>" (Claude and Antigravity put the permission answer in front).
const NEWLINE = 'String.fromCharCode(10)';
const callCoderFleet = `async (server, prompt) => {
  if (!server) return 'no-coderfleet';
  const [, name, ...rest] = prompt.split(' ');
  const response = await fetch(server.url, {
    method: 'POST', headers: { ...server.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: name === 'list' ? 'tools/list' : 'tools/call', params: name === 'list' ? {} : { name, arguments: JSON.parse(rest.join(' ') || '{}') } }),
  });
  const raw = await response.text();
  const line = raw.split(${NEWLINE}).find(value => value.startsWith('data: '));
  const body = JSON.parse(line ? line.slice(6) : raw);
  if (name === 'list') return body.result.tools.map(tool => tool.name).join(',');
  if (body.error) return 'true|' + body.error.message;
  return body.result.isError + '|' + body.result.content[0].text;
}`;

const cfClaude = fakeClaude.replace("  } else if (prompt === 'forkme') {", `  } else if (typeof prompt === 'string' && prompt.startsWith('cf ')) {
    const server = (JSON.parse(flag('--mcp-config') || '{}').mcpServers ?? {}).coderfleet;
    const name = prompt.split(' ')[1];
    const allowed = name === 'list' ? { behavior: '-' } : await ask('mcp__coderfleet__' + name, {});
    say(allowed.behavior + '|' + await (${callCoderFleet})(server, prompt));
    finish();
  } else if (prompt === 'forkme') {`);
assert.notEqual(cfClaude, fakeClaude);

const cfCodex = fakeCodex.replace("  if (prompt === 'fail') {", `  if (prompt.startsWith('cf ')) {
    const settings = {};
    args.forEach((value, index) => {
      const match = args[index - 1] === '--config' && /^mcp_servers\\.coderfleet\\.([\\w.]+)=(.*)$/.exec(value);
      if (match) settings[match[1]] = JSON.parse(match[2]);
    });
    const server = settings.url ? { url: settings.url, headers: { Authorization: settings['http_headers.Authorization'] } } : undefined;
    send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: await (${callCoderFleet})(server, prompt) } });
    send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
    return;
  }
  if (prompt === 'fail') {`);
assert.notEqual(cfCodex, fakeCodex);

// Antigravity (\`agy\`): asks for approval of mcp_coderfleet_<tool> first, as it does for any MCP tool.
const cfAcp = fakeAcpAgent
  .replace("const name = process.argv[1].split('/').pop();", `const name = process.argv[1].split('/').pop();
if (process.argv.includes('--version')) { console.log('1.5.15'); process.exit(0); }`)
  .replace("send({ id, result: { sessionId, models: { currentModelId: 'base', availableModels: [] } } });",
    "send({ id, result: { sessionId, models: { currentModelId: 'base', availableModels: [] }, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } } });")
  .replace("send({ id, result: { models: { currentModelId: 'base' } } });",
    "send({ id, result: { models: { currentModelId: 'base' }, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } } });")
  .replace("let sessionId = '';", "let sessionId = ''; let coderfleet; let pendingCall;")
  .replace("  else if (method === 'session/new') {", `  if (method === 'session/new' || method === 'session/resume') {
    const server = (params.mcpServers || []).find(item => item.name === 'coderfleet');
    coderfleet = server && { url: server.url, headers: Object.fromEntries(server.headers.map(item => [item.name, item.value])) };
  }
  if (method === 'session/prompt' && params.prompt[0].text.startsWith('cf ')) {
    promptId = id; pendingCall = params.prompt[0].text;
    const toolCall = { toolCallId: 'c1', name: 'mcp_coderfleet_' + pendingCall.split(' ')[1], title: 'coderfleet', rawInput: {} };
    send({ id: 'cf-ask', method: 'session/request_permission', params: { sessionId, toolCall, options: [{ kind: 'allow_once', optionId: 'y' }, { kind: 'reject_once', optionId: 'n' }] } });
    continue;
  }
  if (id === 'cf-ask') {
    chunk(result.outcome.optionId + '|' + await (${callCoderFleet})(coderfleet, pendingCall));
    send({ id: promptId, result: { stopReason: 'end_turn' } });
    continue;
  }
  if (method === 'session/new') {`);
assert.notEqual(cfAcp, fakeAcpAgent);

const RULE = { kind: 'daily', time: '09:00' };

test('CoderFleet\'s own tools are named as each agent spells them, and the guard leaves them to the backend', () => {
  for (const name of ['mcp__coderfleet__schedule', 'coderfleet__list_schedules', 'mcp_coderfleet_schedule']) assert.equal(isAgentTool(name), true, name);
  for (const name of ['mcp__coderfleet__run_command', 'schedule', 'mcp__machine__schedule', 'coderfleet.py']) assert.equal(isAgentTool(name), false, name);
  // Its `check` is a shell command the backend runs in a sandbox, not one the agent runs: no card for what it says.
  assert.equal(guardReason({ name: 'mcp_coderfleet_schedule', input: { check: 'git push --force origin main' } }, '/workspace', false), '');
  assert.equal(guardReason({ name: 'use_tool', input: { tool_name: 'coderfleet__schedule', check: 'rm -rf /' } }, '/workspace', false), '');
});

test('a conversation manages the 定时 of its own project itself: no confirmation, its own account, no merging', { timeout: 180_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\nNAME=claude-b TYPE=claude\nNAME=codex-a TYPE=codex\nNAME=google-a TYPE=antigravity\n',
    projects: project => `NAME=web ACCOUNT=claude-a PATH=${project}\nNAME=other ACCOUNT=claude-b PATH=${project}\nNAME=cx ACCOUNT=codex-a PATH=${project}\nNAME=ag ACCOUNT=google-a PATH=${project}\n`,
    containers: { 'claude-web': 'running', 'claude-other': 'running', 'codex-cx': 'running', 'antigravity-ag': 'running' },
    bins: { claude: cfClaude, codex: cfCodex, agy: cfAcp },
  });
  const ask = async (conversation, prompt) => {
    const sent = await env.post('conversations/' + conversation + '/turns', { prompt });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const turn = await until(() => lastTurn(env, conversation), value => value?.prompt === prompt && !['queued', 'starting', 'running'].includes(value.status), 'turn: ' + prompt);
    assert.equal(turn.status, 'done', turn.error);
    // Never a card for the user: not asked, not by the guard.
    assert.equal(turn.permission, undefined);
    return turn.answer;
  };
  const cf = (tool, args) => 'cf ' + tool + ' ' + JSON.stringify(args);
  const list = async () => (await env.get('schedules')).body;
  try {
    const web = (await env.post('conversations', { projectId: 'web' })).body.id;
    // Claude: the server is there with its two tools, and a call is allowed without asking (not an auto turn).
    assert.equal(await ask(web, 'cf list'), '-|list_schedules,schedule');
    const made = await ask(web, cf('schedule', { action: 'create', title: '每日 PR 审查', text: '审查打开的 PR，列出问题', rule: RULE, job: false }));
    assert.match(made, /^allow\|false\|建好了定时「每日 PR 审查」：每天 09:00，下次 .*，项目 web，账号 claude-a$/);
    let [item] = await list();
    assert.deepEqual([item.projectId, item.account, item.title, item.prompt, item.enabled, item.merge], ['web', 'claude-a', '每日 PR 审查', '审查打开的 PR，列出问题', true, false]);

    // Held to its project and its own account; 领航自己合并 stays the user's.
    assert.match(await ask(web, cf('schedule', { action: 'create', text: 'x', rule: RULE, account: 'claude-b' })), /^allow\|true\|对话里不能设 account/);
    assert.match(await ask(web, cf('schedule', { action: 'create', text: 'x', rule: RULE, project: 'other' })), /^allow\|true\|对话里不能设 project/);
    assert.match(await ask(web, cf('schedule', { action: 'change', id: item.id, job: true, merge: true })), /^allow\|true\|对话里不能设 merge/);
    assert.match(await ask(web, cf('schedule', { action: 'create', rule: RULE })), /^allow\|true\|要有项目、要做的事和时间/);

    // here: on this conversation itself, once; it may not name another conversation.
    const here = await ask(web, cf('schedule', { action: 'create', here: true, text: '半小时后看看 CI', rule: { kind: 'once', inMinutes: 30 } }));
    assert.match(here, /^allow\|false\|建好了定时「半小时后看看 CI」：一次 .*，接着对话「/);
    const mine = (await list()).find(entry => entry.prompt === '半小时后看看 CI');
    assert.deepEqual([mine.conversationId, mine.rule.kind, mine.job], [web, 'once', false]);
    assert.match(await ask(web, cf('schedule', { action: 'create', conversation: 'abc', text: 'x', rule: RULE })), /^allow\|true\|对话里不能设 conversation/);
    assert.match(await ask(web, cf('schedule', { action: 'remove', id: mine.id })), /^allow\|false\|删除了定时/);

    // What it does changes at once too (no confirmation); the time and on/off as well.
    assert.match(await ask(web, cf('schedule', { action: 'change', id: item.id, text: '审查并合并 PR', rule: { kind: 'every', hours: 6 } })), /^allow\|false\|改好了定时「每日 PR 审查」：每隔 6 小时.*（改了要做的事）$/);
    assert.match(await ask(web, cf('schedule', { action: 'change', id: item.id, enabled: false })), /已关/);
    [item] = await list();
    assert.deepEqual([item.prompt, item.label, item.enabled], ['审查并合并 PR', '每隔 6 小时', false]);

    // Another project's 定时: not listed, not changed, not deleted.
    const others = (await env.post('schedules', { projectId: 'other', prompt: '别的项目的事', rule: RULE, confirmed: true })).body;
    const listed = await ask(web, cf('list_schedules', {}));
    assert.match(listed, new RegExp('^allow\\|false\\|- ' + item.id + '「每日 PR 审查」【web · claude-a】每隔 6 小时，已关：审查并合并 PR（还没跑过）$'));
    assert.match(await ask(web, cf('schedule', { action: 'remove', id: others.id })), /^allow\|true\|这个项目里没有定时/);
    assert.match(await ask(web, cf('schedule', { action: 'change', id: others.id, enabled: false })), /^allow\|true\|这个项目里没有定时/);
    assert.equal((await list()).find(entry => entry.id === others.id).enabled, true);

    // Codex: the same server in its config.
    const cx = (await env.post('conversations', { projectId: 'cx' })).body.id;
    assert.match(await ask(cx, cf('schedule', { action: 'create', title: '跑测试', text: '跑一遍测试', rule: { kind: 'every', hours: 4 } })), /^false\|建好了定时「跑测试」：每隔 4 小时.*项目 cx，账号 codex-a$/);
    const fromCodex = (await list()).find(entry => entry.projectId === 'cx');
    assert.equal((await ask(cx, cf('list_schedules', {}))).split('\n').length, 1);
    assert.match(await ask(cx, cf('schedule', { action: 'remove', id: fromCodex.id })), /^false\|删除了定时「跑测试」/);
    assert.equal((await list()).some(entry => entry.projectId === 'cx'), false);

    // Antigravity: its approval request for the tool is answered without asking.
    const ag = (await env.post('conversations', { projectId: 'ag' })).body.id;
    assert.match(await ask(ag, cf('schedule', { action: 'create', text: '看看新 Issue', rule: RULE })), /^y\|false\|建好了定时「看看新 Issue」：每天 09:00.*项目 ag，账号 google-a$/);

    // A loop that keeps making them stops at the limit.
    for (let index = (await list()).filter(entry => entry.projectId === 'web').length; index < 20; index += 1) {
      await env.post('schedules', { projectId: 'web', prompt: 'p' + index, rule: RULE, confirmed: true });
    }
    assert.match(await ask(web, cf('schedule', { action: 'create', text: 'one more', rule: RULE })), /^allow\|true\|这个项目已经有 20 个定时/);
  } finally { await env.close(); }
});

test('close_branch: offered only on a branch the user opened; merged only once its commits are really in the branch it started from, else refused with why; drop throws it away', { timeout: 180_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=cx ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-cx': 'running' }, bins: { codex: cfCodex },
  });
  const git = (directory, ...args) => execFileSync('git', ['-C', directory, '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { encoding: 'utf8' }).trim();
  const ask = async (conversation, prompt) => {
    const sent = await env.post('conversations/' + conversation + '/turns', { prompt });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const turn = await until(() => lastTurn(env, conversation), value => value?.prompt === prompt && !['queued', 'starting', 'running'].includes(value.status), 'turn: ' + prompt);
    assert.equal(turn.status, 'done', turn.error);
    return turn.answer;
  };
  const cf = (tool, args) => 'cf ' + tool + ' ' + JSON.stringify(args);
  const jobOf = async conversation => (await env.get('conversations/' + conversation + '/job')).body.job;
  /** A conversation working on a branch of its own, its first turn over. */
  const branch = async () => {
    const conversation = (await env.post('conversations', { projectId: 'cx' })).body.id;
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'hello', job: true })).status, 200);
    await until(() => lastTurn(env, conversation), value => value?.status === 'done', 'the first turn');
    const job = await jobOf(conversation);
    return { conversation, job, work: join(env.project, '.coderfleet-work', job.id) };
  };
  try {
    git(env.project, 'init', '-q', '-b', 'main');
    writeFileSync(join(env.project, 'readme.md'), 'one\n');
    git(env.project, 'add', 'readme.md'); git(env.project, 'commit', '-q', '-m', 'first');

    // A branch the user opened: the tool is there.
    const { conversation, job, work } = await branch();
    assert.equal(await ask(conversation, 'cf list'), 'list_schedules,schedule,close_branch');
    // Nothing committed yet: refused, with why; the branch stays open.
    assert.match(await ask(conversation, cf('close_branch', { how: 'merged' })), /^true\|分支 cf\/\S+ 上没有提交，没有东西合进去：先合进去再调 close_branch（how: merged）；不要这些改动就用 how: drop$/);
    // Committed but left in the worktree, uncommitted work beside it: refused, naming it.
    writeFileSync(join(work, 'port.txt'), '8080\n');
    git(work, 'add', 'port.txt'); git(work, 'commit', '-q', '-m', 'port');
    writeFileSync(join(work, 'notes.txt'), 'draft\n');
    assert.match(await ask(conversation, cf('close_branch', { how: 'merged' })), /^true\|工作目录里还有没提交的东西：（没加进 git）notes\.txt。要的就提交并合并，不要的就删掉/);
    rmSync(join(work, 'notes.txt'));
    // Committed, not merged: refused.
    assert.match(await ask(conversation, cf('close_branch', { how: 'merged' })), /^true\|分支 cf\/\S+ 的提交 [0-9a-f]{12} 还不在 main 里：先合进去再调 close_branch/);
    // Merged into another branch than the one it started from: not merged either.
    git(env.project, 'branch', 'side');
    git(env.project, 'checkout', '-q', 'side'); git(env.project, 'merge', '-q', '--no-edit', job.branch); git(env.project, 'checkout', '-q', 'main');
    assert.match(await ask(conversation, cf('close_branch', { how: 'merged' })), /^true\|.*还不在 main 里/);
    assert.match(await ask(conversation, cf('close_branch', { how: 'later' })), /^true\|how 只能是 merged 或 drop/);
    assert.equal((await jobOf(conversation)).state, 'open');
    assert.equal(existsSync(work), true);
    // Really in main: closed as merged, its worktree and branch gone; the conversation goes on in the project. (After the
    // look at the facts the last turn's end brought has passed: else that look closes it first, as it may.)
    await new Promise(resolve => setTimeout(resolve, 1000));
    git(env.project, 'merge', '-q', '--no-edit', job.branch);
    assert.match(await ask(conversation, cf('close_branch', { how: 'merged' })), /^false\|分支已关：改动已经在 main 里，工作目录 \S+ 和分支 cf\/\S+ 已删除。接下来这个对话回到 \/workspace 里做。$/);
    const merged = await jobOf(conversation);
    assert.deepEqual([merged.state, merged.mergedInto], ['merged', 'main']);
    assert.equal(existsSync(work), false);
    assert.equal(git(env.project, 'branch', '--list', job.branch), '');
    // Closed: not offered any more, and refused if called. (Its first turn after is told the worktree is gone.)
    assert.match(await ask(conversation, 'hi'), /前面那件事已经收尾，改动合并进了 main 分支/);
    assert.equal(await ask(conversation, 'cf list'), 'list_schedules,schedule');
    assert.match(await ask(conversation, cf('close_branch', { how: 'drop' })), /^true\|There is no tool called close_branch$/);

    // Dropped: worktree and branch removed, nothing merged, whatever was in it.
    const other = await branch();
    writeFileSync(join(other.work, 'x.txt'), 'x\n');
    git(other.work, 'add', 'x.txt'); git(other.work, 'commit', '-q', '-m', 'x');
    writeFileSync(join(other.work, 'y.txt'), 'y\n');
    assert.match(await ask(other.conversation, cf('close_branch', { how: 'drop' })), /^false\|分支已丢掉，工作目录 \S+ 和分支 cf\/\S+ 已删除/);
    assert.equal((await jobOf(other.conversation)).state, 'dropped');
    assert.equal(existsSync(other.work), false);
    assert.equal(git(env.project, 'branch', '--list', other.job.branch), '');
    assert.equal(existsSync(join(env.project, 'x.txt')), false);

    // A branch of 领航's (its task decides): the tool is not offered, and a call is refused.
    const owned = await branch();
    const file = join(env.root, 'state', 'jobs.json');
    const all = JSON.parse(readFileSync(file, 'utf8'));
    all[owned.conversation] = { ...all[owned.conversation], owner: { taskId: 't1' }, target: 'main', targetFrom: 'user', checkout: 'main' };
    writeFileSync(file, JSON.stringify(all));
    assert.equal(await ask(owned.conversation, 'cf list'), 'list_schedules,schedule');
    assert.match(await ask(owned.conversation, cf('close_branch', { how: 'drop' })), /^true\|There is no tool called close_branch$/);
    assert.equal((await jobOf(owned.conversation)).state, 'open');
    assert.equal(existsSync(owned.work), true);
  } finally { await env.close(); }
});
