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

// An ACP agent (Grok's shape): the machine server comes in session/new or session/resume; before
// calling it the agent asks for approval of "use_tool" naming machine__run_command, then answers
// "<option chosen>|<leaked>|<status>|<result>". "ask <title>" asks for approval of a tool with that title only.
const machineAcp = fakeAcpAgent
  .replace("let sessionId = '';", "let sessionId = ''; let machine; let pendingMachine;")
  .replace("  else if (method === 'session/new') {", `  if ((method === 'session/new' || method === 'session/resume')) {
    const server = (params.mcpServers || []).find(item => item.name === 'machine');
    machine = server && { url: server.url, headers: Object.fromEntries(server.headers.map(item => [item.name, item.value])), type: server.type };
  }
  if (method === 'session/prompt' && params.prompt[0].text.startsWith('machine ')) {
    promptId = id; pendingMachine = params.prompt[0].text;
    if (!machine) { chunk(await (${callMachine})(undefined, pendingMachine)); send({ id, result: { stopReason: 'end_turn' } }); continue; }
    send({ id: 'machine-ask', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'm1', title: 'use_tool', rawInput: { tool_name: 'machine__run_command' } }, options: [{ kind: 'allow_once', optionId: 'y' }, { kind: 'reject_once', optionId: 'n' }] } });
    continue;
  }
  if (method === 'session/prompt' && params.prompt[0].text.startsWith('ask ')) {
    promptId = id;
    send({ id: 'ask', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'k1', title: params.prompt[0].text.slice(4) }, options: [{ kind: 'allow_once', optionId: 'y' }, { kind: 'reject_once', optionId: 'n' }] } });
    continue;
  }
  if (method === 'session/prompt' && params.prompt[0].text.startsWith('askname ')) {
    // Antigravity's shape: the tool's name in \`name\`, a title made from it.
    promptId = id;
    const toolName = params.prompt[0].text.slice(8);
    send({ id: 'ask', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'k1', name: toolName, title: 'Run ' + toolName, rawInput: { toolSummary: 'x' } }, options: [{ kind: 'allow_once', optionId: 'y' }, { kind: 'reject_once', optionId: 'n' }] } });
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
    accounts: 'NAME=codex-a TYPE=codex\nNAME=grok-a TYPE=grok\nNAME=kimi-a TYPE=kimi\n',
    projects: project => `NAME=cx ACCOUNT=codex-a PATH=${project}\nNAME=gk ACCOUNT=grok-a PATH=${project}\nNAME=km ACCOUNT=kimi-a PATH=${project}\n`,
    containers: { 'codex-cx': 'running', 'grok-gk': 'running', 'kimi-km': 'running' },
    bins: { codex: machineCodex, grok: machineAcp, kimi: machineAcp, nc: '#!/bin/sh\nexit 0\n' },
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
    for (const project of ['cx', 'gk', 'km']) assert.deepEqual((await env.put('projects/' + project + '/helper', { access: 'command' })).body, { helper: 'command' });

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
    // Approval by title alone: a helper tool under the server's name is given at once; the agent's
    // own tool that shares a helper tool's name, a path that starts with the server's name, or a
    // name the helper does not have still ask the person.
    for (const prompt of ['ask machine__read_serial', 'askname mcp_machine_run_command']) {
      await ask(grok, prompt);
      turn = await done(grok, 'helper tool: ' + prompt);
      assert.equal(turn.answer, 'built', prompt);
    }
    for (const prompt of ['ask run_command', 'ask machine.py', 'ask machine__rm', 'ask  machine__run_command', 'askname run_command', 'askname mcp_machine_rm', 'ask Run mcp_machine_run_command']) {
      await ask(grok, prompt);
      turn = await until(() => lastTurn(env, grok), value => value.permission, 'own tool card: ' + prompt);
      assert.doesNotMatch(turn.permission.id, /^helper-/);
      await env.post('turns/' + turn.id + '/cancel');
      await until(() => lastTurn(env, grok), value => value.status === 'cancelled', 'own tool stopped');
    }

    // Kimi is not one of them: no connection, even with access on.
    const kimi = (await env.post('conversations', { projectId: 'km' })).body.id;
    await ask(kimi, 'machine say hi');
    assert.equal((await done(kimi, 'kimi turn')).answer, 'no-machine:0');

    const records = (await env.get('helper/audit?n=50')).body.records.filter(item => item.tool === 'run_command');
    assert.deepEqual(records.map(item => item.args.argv.join(' ')).sort(), ['careful codex', 'careful grok', 'say from codex', 'say from grok', 'say resumed'].sort());
  } finally {
    await env.post('helper/stop').catch(() => undefined);
    try { process.kill(JSON.parse(readFileSync(join(home, 'run.json'), 'utf8')).pid, 'SIGKILL'); } catch { /* already gone */ }
    delete process.env.CODERFLEET_HELPER_HOME;
    await env.close();
    rmSync(base, { recursive: true, force: true });
  }
});
