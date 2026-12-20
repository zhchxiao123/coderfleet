import assert from 'node:assert/strict';
import { fakeCodex } from './fakes.mjs';

// What a fake CLI does with the prompt "machine <program> <args…>": calls the helper's run_command
// with the connection it was configured with (`machine`: { url, headers }) and answers
// "<leaked>|<http status>|<result>", leaked = how many helper variables the CLI still sees.
const NEWLINE = 'String.fromCharCode(10)';
export const callMachine = `async (machine, prompt) => {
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
export const machineCodex = fakeCodex.replace("  if (prompt === 'fail') {", `  if (prompt.startsWith('machine ')) {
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
