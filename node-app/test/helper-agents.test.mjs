import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment, lastTurn, port, until } from './helpers.mjs';
import { fakeAcpAgent, fakeCodex } from './fakes.mjs';

// What a fake CLI does with the prompt "machine <program> <args…>": calls the helper's run_command
// with the connection it was configured with (`machine`: { url, headers }) and answers
// "<leaked>|<http status>|<result>", leaked = how many helper variables the CLI still sees.
const NEWLINE = 'String.fromCharCode(10)';
const callMachine = `async (machine, prompt) => {
  const leaked = ['CODERFLEET_HELPER_URL', 'CODERFLEET_HELPER_TOKEN'].filter(name => name in process.env).length;
  if (!machine) return 'no-machine:' + leaked;
  const response = await fetch(machine.url, {
    method: 'POST', headers: { ...machine.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_command', arguments: { argv: prompt.slice(8).split(' ') } } }),
  });
  const raw = await response.text();
  const line = raw.split(${NEWLINE}).find(value => value.startsWith('data: '));
  return [leaked, response.status, JSON.parse(line ? line.slice(6) : raw).result.content[0].text].join('|');
}`;

// Codex: the machine server comes as `--config mcp_servers.machine.<key>=<TOML value>` (the SDK's form).
const machineCodex = fakeCodex.replace("  if (prompt === 'fail') {", `  if (prompt.startsWith('machine ')) {
    const settings = {};
    args.forEach((value, index) => {
      const match = args[index - 1] === '--config' && /^mcp_servers\\.machine\\.([\\w.]+)=(.*)$/.exec(value);
      if (match) settings[match[1]] = JSON.parse(match[2]);
    });
    const machine = settings.url ? { url: settings.url, headers: { Authorization: settings['http_headers.Authorization'] }, timeout: settings.tool_timeout_sec } : undefined;
    if (prompt === 'machine tools') {
      const response = await fetch(machine.url, { method: 'POST', headers: { ...machine.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
      const raw = await response.text();
      const line = raw.split(${NEWLINE}).find(value => value.startsWith('data: '));
      send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: JSON.parse(line ? line.slice(6) : raw).result.tools.map(tool => tool.name).join(',') } });
      send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
      return;
    }
    const answer = await (${callMachine})(machine, prompt);
    send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: answer + '|' + (machine ? machine.timeout : '') } });
    send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
    return;
  }
  if (prompt === 'fail') {`);
assert.notEqual(machineCodex, fakeCodex);

// An ACP agent, Grok's shape or (run as \`agy\`) Antigravity's: the machine server comes in
// session/new or session/resume; before calling it the agent asks for approval the way that agent
// does (Grok: its "use_tool" naming machine__run_command; Antigravity: name mcp_machine_run_command),
// then answers "<option chosen>|<leaked>|<status>|<result>|<server type>".
// "perm <toolCall JSON>" asks for approval of exactly that toolCall and answers "built" or "skipped".
const machineAcp = fakeAcpAgent
  .replace("const name = process.argv[1].split('/').pop();", `const name = process.argv[1].split('/').pop();
if (process.argv.includes('--version')) { console.log('1.5.15'); process.exit(0); }`)
  .replace("send({ id, result: { sessionId, models: { currentModelId: 'base', availableModels: [] } } });",
    "send({ id, result: { sessionId, models: { currentModelId: 'base', availableModels: [] }, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } } });")
  .replace("send({ id, result: { models: { currentModelId: 'base' } } });",
    "send({ id, result: { models: { currentModelId: 'base' }, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } } });")
  .replace("let sessionId = '';", "let sessionId = ''; let machine; let pendingMachine;")
  .replace("  else if (method === 'session/new') {", `  if ((method === 'session/new' || method === 'session/resume')) {
    const server = (params.mcpServers || []).find(item => item.name === 'machine');
    machine = server && { url: server.url, headers: Object.fromEntries(server.headers.map(item => [item.name, item.value])), type: server.type };
  }
  if (method === 'session/prompt' && params.prompt[0].text.startsWith('machine ')) {
    promptId = id; pendingMachine = params.prompt[0].text;
    if (!machine) { chunk(await (${callMachine})(undefined, pendingMachine)); send({ id, result: { stopReason: 'end_turn' } }); continue; }
    const toolCall = name === 'agy'
      ? { toolCallId: 'm1', name: 'mcp_machine_run_command', title: 'Run mcp_machine_run_command', rawInput: { argv: pendingMachine.slice(8).split(' '), toolSummary: 'x' } }
      : { toolCallId: 'm1', title: 'use_tool', rawInput: { tool_name: 'machine__run_command' } };
    send({ id: 'machine-ask', method: 'session/request_permission', params: { sessionId, toolCall, options: [{ kind: 'allow_once', optionId: 'y' }, { kind: 'reject_once', optionId: 'n' }] } });
    continue;
  }
  if (method === 'session/prompt' && params.prompt[0].text.startsWith('perm ')) {
    promptId = id;
    send({ id: 'ask', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'k1', ...JSON.parse(params.prompt[0].text.slice(5)) }, options: [{ kind: 'allow_once', optionId: 'y' }, { kind: 'reject_once', optionId: 'n' }] } });
    continue;
  }
  if (id === 'machine-ask') {
    chunk(result.outcome.optionId + '|' + await (${callMachine})(machine, pendingMachine) + '|' + machine.type);
    send({ id: promptId, result: { stopReason: 'end_turn' } });
    continue;
  }
  if (method === 'session/new') {`);
assert.notEqual(machineAcp, fakeAcpAgent);

test('Codex, Antigravity and Grok turns reach the machine helper; other types do not', { timeout: 180_000 }, async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'coderfleet-helper-agents-')));
  const home = join(base, 'home'); const programs = join(base, 'bin');
  mkdirSync(home, { mode: 0o700 }); mkdirSync(programs);
  for (const [name, script] of Object.entries({ say: 'echo "$@"', careful: 'echo careful "$@"' })) {
    writeFileSync(join(programs, name), '#!/bin/sh\n' + script + '\n'); chmodSync(join(programs, name), 0o755);
  }
  writeFileSync(join(home, 'policy.json'), JSON.stringify({ path: [programs], rules: [], unlisted: 'deny', gui_tools: [] }));
  process.env.CODERFLEET_HELPER_HOME = home;
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\nNAME=grok-a TYPE=grok\nNAME=google-a TYPE=antigravity\nNAME=kimi-a TYPE=kimi\n',
    projects: project => `NAME=cx ACCOUNT=codex-a PATH=${project}\nNAME=gk ACCOUNT=grok-a PATH=${project}\nNAME=ag ACCOUNT=google-a PATH=${project}\nNAME=km ACCOUNT=kimi-a PATH=${project}\n`,
    containers: { 'codex-cx': 'running', 'grok-gk': 'running', 'antigravity-ag': 'running', 'kimi-km': 'running' },
    bins: { codex: machineCodex, grok: machineAcp, agy: machineAcp, kimi: machineAcp, nc: '#!/bin/sh\nexit 0\n' },
  });
  const helperPort = await port();
  writeFileSync(join(env.workspace, 'config.conf'), `RELAY_IP=127.0.0.1\nHELPER_PORT=${helperPort}\nHELPER_BRIDGE_RELAY_PORT=${helperPort}\n`);
  const ask = async (conversation, prompt) => {
    const sent = await env.post('conversations/' + conversation + '/turns', { prompt });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
  };
  const done = (conversation, label) => until(() => lastTurn(env, conversation), value => !['starting', 'running'].includes(value.status) && !value.permission, label);
  try {
    // Which types can use it is in the overview, for the App's wording.
    const types = (await env.get('overview')).body.accountTypes;
    assert.deepEqual(types.filter(type => type.machineHelper).map(type => type.id), ['claude', 'codex', 'antigravity', 'grok']);

    assert.equal((await env.post('helper/install')).body.running, true);
    await env.post('helper/policy', { set: { program: 'say', action: 'allow' } });
    await env.post('helper/policy', { set: { program: 'careful', action: 'confirm' } });
    for (const project of ['cx', 'gk', 'ag', 'km']) assert.deepEqual((await env.put('projects/' + project + '/helper', { access: 'command' })).body, { helper: 'command' });

    // Codex: the server is in its config with the helper's timeout, the token not in the environment.
    const codex = (await env.post('conversations', { projectId: 'cx' })).body.id;
    await ask(codex, 'machine say from codex');
    let turn = await done(codex, 'codex turn');
    assert.equal(turn.status, 'done', turn.error);
    let [leaked, http, result, timeout] = turn.answer.split('|');
    assert.deepEqual([leaked, http, JSON.parse(result).stdout, timeout], ['0', '200', 'from codex\n', '2500']);

    // The workers' list of the helper's tools is the helper's own.
    await ask(codex, 'machine tools');
    const { MACHINE_TOOLS } = await import('../dist/worker-kit.js');
    assert.deepEqual((await done(codex, 'tools')).answer.split(',').sort(), [...MACHINE_TOOLS].sort());

    // A command the rules want confirmed: the helper's card, from a Codex turn too, answered from
    // the phone the way its App does (the card's question with the chosen label).
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com' }] });
    const phone = new URL((await env.post('devices', { name: 'iPhone', backendName: '本机' })).body.link).searchParams.get('token');
    await ask(codex, 'machine careful codex');
    turn = await until(() => lastTurn(env, codex), value => value.permission, 'codex confirmation card');
    assert.match(turn.permission.id, /^helper-/);
    const fromPhone = await env.as(phone, 'POST', 'turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { [turn.permission.questions[0].question]: '允许这一次' } });
    assert.deepEqual([fromPhone.status, fromPhone.body.decision], [200, 'allow'], JSON.stringify(fromPhone.body));
    turn = await done(codex, 'confirmed codex command');
    assert.equal(JSON.parse(turn.answer.split('|')[2]).stdout, 'careful codex\n');

    // Grok (ACP): an http server in the session, approved without a card of the agent's own;
    // a resumed session gets it again.
    const grok = (await env.post('conversations', { projectId: 'gk' })).body.id;
    for (const words of ['say from grok', 'say resumed']) {
      await ask(grok, 'machine ' + words);
      turn = await done(grok, 'grok turn');
      assert.equal(turn.status, 'done', turn.error);
      const [option, grokLeaked, grokHttp, grokResult, type] = turn.answer.split('|');
      assert.deepEqual([option, grokLeaked, grokHttp, JSON.parse(grokResult).stdout, type], ['y', '0', '200', words.slice(4) + '\n', 'http']);
    }
    // A confirmed command from Grok: the agent's approval is given at once, the helper's card waits.
    await ask(grok, 'machine careful grok');
    turn = await until(() => lastTurn(env, grok), value => value.permission, 'grok confirmation card');
    assert.match(turn.permission.id, /^helper-/);
    assert.match(turn.permission.questions[0].question, /careful grok/);
    await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { q: '拒绝' } });
    turn = await done(grok, 'refused grok command');
    assert.deepEqual([turn.answer.split('|')[0], JSON.parse(turn.answer.split('|')[3]).ran], ['y', false]);
    // Antigravity: approved by the tool name it sends, a confirmed command waits on the helper's card.
    const agy = (await env.post('conversations', { projectId: 'ag' })).body.id;
    await ask(agy, 'machine say from agy');
    turn = await done(agy, 'agy turn');
    assert.equal(turn.status, 'done', turn.error);
    assert.deepEqual([turn.answer.split('|')[0], turn.answer.split('|')[2], JSON.parse(turn.answer.split('|')[3]).stdout], ['y', '200', 'from agy\n']);
    await ask(agy, 'machine careful agy');
    turn = await until(() => lastTurn(env, agy), value => value.permission, 'agy confirmation card');
    assert.match(turn.permission.id, /^helper-/);
    await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { [turn.permission.questions[0].question]: '允许这一次' } });
    turn = await done(agy, 'confirmed agy command');
    assert.equal(JSON.parse(turn.answer.split('|')[3]).stdout, 'careful agy\n');

    // Only the field each agent itself names the tool in counts, and only a helper tool under the
    // server's name: the agent's own tool sharing a helper tool's name, a path or title, a name the
    // helper does not have, or the model's arguments of another tool carrying a helper name ask the person.
    const card = async (conversation, toolCall, label) => {
      await ask(conversation, 'perm ' + JSON.stringify(toolCall));
      const asked = await until(() => lastTurn(env, conversation), value => value.permission || !['starting', 'running'].includes(value.status), label);
      if (!asked.permission) return false;
      assert.doesNotMatch(asked.permission.id, /^helper-/);
      await env.post('turns/' + asked.id + '/cancel');
      await until(() => lastTurn(env, conversation), value => value.status === 'cancelled', label + ' stopped');
      return true;
    };
    for (const [conversation, toolCall, asks] of [
      [grok, { title: 'use_tool', rawInput: { tool_name: 'machine__read_serial' } }, false],
      [agy, { name: 'mcp_machine_read_serial', title: 'Run mcp_machine_read_serial' }, false],
      [grok, { title: 'machine__run_command' }, true],
      [grok, { title: 'Shell', rawInput: { command: 'make', tool_name: 'machine__run_command' } }, true],
      [grok, { title: 'use_tool', rawInput: { tool_name: 'machine__rm' } }, true],
      [grok, { title: 'use_tool', rawInput: { tool_name: 'mcp_machine_run_command' } }, false],
      [agy, { name: 'run_command', title: 'Run run_command', rawInput: { tool_name: 'machine__run_command' } }, true],
      [agy, { title: 'Run mcp_machine_run_command' }, true],
      [agy, { name: 'machine.py' }, true],
      [agy, { name: 'mcp_machine_rm' }, true],
      [agy, { name: ' mcp_machine_run_command' }, true],
    ]) assert.equal(await card(conversation, toolCall, JSON.stringify(toolCall)), asks, JSON.stringify(toolCall));

    // Kimi is not one of them: no connection, even with access on.
    const kimi = (await env.post('conversations', { projectId: 'km' })).body.id;
    await ask(kimi, 'machine say hi');
    assert.equal((await done(kimi, 'kimi turn')).answer, 'no-machine:0');

    const records = (await env.get('helper/audit?n=50')).body.records.filter(item => item.tool === 'run_command');
    assert.deepEqual(records.map(item => item.args.argv.join(' ')).sort(), ['careful agy', 'careful codex', 'careful grok', 'say from agy', 'say from codex', 'say from grok', 'say resumed'].sort());
  } finally {
    await env.post('helper/stop').catch(() => undefined);
    try { process.kill(JSON.parse(readFileSync(join(home, 'run.json'), 'utf8')).pid, 'SIGKILL'); } catch { /* already gone */ }
    delete process.env.CODERFLEET_HELPER_HOME;
    await env.close();
    rmSync(base, { recursive: true, force: true });
  }
});
