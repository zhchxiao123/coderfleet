// CoderFleet's own tools in a conversation (agent-tools.ts): the agent of a Claude, Codex or Antigravity turn manages the
// 定时 of its project through the `coderfleet` MCP server its worker serves on the container's loopback, without the user's
// confirmation; the backend holds it to its project and its own account and leaves 领航自己合并 to the user.
import assert from 'node:assert/strict';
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
    assert.equal(await ask(web, 'cf list'), '-|list_schedules,schedule,list_continuations,schedule_continuation');
    const made = await ask(web, cf('schedule', { action: 'create', title: '每日 PR 审查', text: '审查打开的 PR，列出问题', rule: RULE, job: false }));
    assert.match(made, /^allow\|false\|建好了定时「每日 PR 审查」：每天 09:00，下次 .*，项目 web，账号 claude-a$/);
    let [item] = await list();
    assert.deepEqual([item.projectId, item.account, item.title, item.prompt, item.enabled, item.merge], ['web', 'claude-a', '每日 PR 审查', '审查打开的 PR，列出问题', true, false]);

    // Held to its project and its own account; 领航自己合并 stays the user's.
    assert.match(await ask(web, cf('schedule', { action: 'create', text: 'x', rule: RULE, account: 'claude-b' })), /^allow\|true\|对话里不能设 account/);
    assert.match(await ask(web, cf('schedule', { action: 'create', text: 'x', rule: RULE, project: 'other' })), /^allow\|true\|对话里不能设 project/);
    assert.match(await ask(web, cf('schedule', { action: 'change', id: item.id, job: true, merge: true })), /^allow\|true\|对话里不能设 merge/);
    assert.match(await ask(web, cf('schedule', { action: 'create', rule: RULE })), /^allow\|true\|要有项目、要做的事和时间/);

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

    // One-shot 续聊 of this conversation: create, replace, list, remove; HTTP list matches.
    assert.match(await ask(web, cf('list_continuations', {})), /还没有待续聊/);
    assert.match(await ask(web, cf('schedule_continuation', { action: 'create', inMinutes: 30, text: '接着查 CI' })), /^allow\|false\|设好了：.*会往本对话再发「接着查 CI」/);
    const [wake] = (await env.get('continuations')).body;
    assert.equal(wake.conversationId, web);
    assert.equal(wake.text, '接着查 CI');
    assert.match(await ask(web, cf('schedule_continuation', { action: 'create', inHours: 2, text: '改做别的' })), /替换了原先的续聊/);
    assert.equal((await env.get('continuations')).body.length, 1);
    assert.equal((await env.get('continuations')).body[0].text, '改做别的');
    assert.match(await ask(web, cf('list_continuations', {})), /改做别的/);
    assert.match(await ask(web, cf('schedule_continuation', { action: 'remove' })), /取消了这个对话的待续聊/);
    assert.deepEqual((await env.get('continuations')).body, []);
  } finally { await env.close(); }
});
