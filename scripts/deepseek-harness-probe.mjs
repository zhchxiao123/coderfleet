// Research only. Run with a built node-app and the absolute paths of Node and dsh/lib/bin.js.
// Each turn uses the real worker in a fresh process. Script the model and backend replies.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { ACP_AGENTS, runWorker } from '../node-app/dist/acp-worker.js';
import { ControlMailbox } from '../node-app/dist/control.js';
import { applyEvent } from '../node-app/dist/tasks.js';

if (process.argv[2] === '--worker') {
  ACP_AGENTS.dsh = {
    label: 'DeepSeek Harness', command: [process.argv[3], process.argv[4], '--profile', 'acp'],
    requireDefaultMode: false,
  };
  process.exitCode = await runWorker(JSON.parse(process.argv[5]));
} else {
  const [runtime, cli] = process.argv.slice(2);
  assert.ok(runtime && cli && [runtime, cli].every(p => isAbsolute(p) && existsSync(p)),
    'Expected absolute paths to the Node executable and @deepseek-ai/dsh/lib/bin.js');
  await probe(runtime, cli);
}

// Minimal Messages stream for the official DeepSeek adapter.
function reply(res, model, block) {
  const stop = block.type === 'tool_use' ? 'tool_use' : 'end_turn';
  const usage = { input_tokens: 10, output_tokens: 2 };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  function event(type, fields = {}) {
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
  }
  event('message_start', { message: {
    id: randomUUID(), type: 'message', role: 'assistant', model, content: [], usage, stop_reason: null, stop_sequence: null,
  } });
  event('content_block_start', { index: 0, content_block: stop === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } });
  const delta = stop === 'tool_use' ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
    : { type: 'text_delta', text: block.text };
  event('content_block_delta', { index: 0, delta });
  event('content_block_stop', { index: 0 });
  event('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage });
  event('message_stop');
  res.end();
}

async function probe(runtime, cli) {
  const root = mkdtempSync(join(tmpdir(), 'cf-dsh-'));
  const cwd = join(root, 'project');
  const other = join(root, 'worktree');
  const home = join(root, 'home');
  for (const dir of [cwd, other, home]) mkdirSync(dir);
  let respond;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    respond(body, res);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env = {
      PATH: process.env.PATH, HOME: home, DSH_HOME: join(home, '.dsh'), DSH_TELEMETRY_DISABLED: '1',
      DEEPSEEK_API_KEY: 'sk-' + '0'.repeat(32), DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    };
    async function turn(prompt, session_id = '', directory = cwd) {
      const task_id = randomUUID();
      const spec = {
        task_id, agent: 'dsh', cwd: directory, prompt, session_id, env_auth: true, auto: false,
        // Fixed fixture for this release. The app must read opaque values from configOptions.
        model: prompt === 'model' ? JSON.stringify(['deepseek-official', 'deepseek-v4-pro']) : '',
        control_token: randomBytes(32).toString('hex'), control_directory: join(root, task_id),
        state_path: join(root, task_id + '.json'), permission_timeout: 10,
      };
      const mailbox = new ControlMailbox(spec.control_directory, task_id, spec.control_token);
      const requests = [];
      const view = { id: task_id, answer: '', tools: [], blocks: [] };
      respond = (body, res) => {
        requests.push(body);
        if (prompt === 'interrupt') {
          mailbox.submit(randomUUID(), 'interrupt', {});
          return;
        }
        if (prompt === 'mcp' && requests.length === 1) {
          return reply(res, body.model, {
            type: 'tool_use', id: 'call_mcp', name: 'mcp__coderfleet__list_schedules', input: {},
          });
        }
        if (prompt === 'shell' && requests.length === 1) {
          return reply(res, body.model, {
            type: 'tool_use', id: 'call_shell', name: 'bash', input: { command: 'printf cf-check', description: 'Print a test string' },
          });
        }
        if ((prompt === 'allow' || prompt === 'deny') && requests.length === 1) {
          return reply(res, body.model, {
            type: 'tool_use', id: 'call_' + prompt, name: 'write',
            input: { file_path: join(root, prompt), content: 'proof', sandbox_permissions: 'danger-full-access', justification: 'Test one temporary file' },
          });
        }
        reply(res, body.model, { type: 'text', text: 'answer-' + prompt });
      };
      const child = spawn(process.execPath, [import.meta.filename, '--worker', runtime, cli, JSON.stringify(spec)],
        { env, cwd: directory, stdio: ['ignore', 'pipe', 'inherit'], timeout: 45000 });
      const exited = once(child, 'close');
      for await (const line of createInterface({ input: child.stdout })) {
        const event = JSON.parse(line);
        applyEvent(view, event);
        if (event.subtype === 'coderfleet_tool_call') {
          assert.equal(event.name, 'list_schedules');
          mailbox.submit(randomUUID(), 'tool_result', { call_id: event.call_id, text: 'fixture-schedules' });
        }
        if (event.subtype === 'coderfleet_permission_pending') {
          const tool = view.tools.find(t => t.id === view.permission.toolId);
          console.log('Approval:', view.permission.title, 'linked tool:', tool?.title, 'input keys:', Object.keys(event.tool_input));
          const allowed = prompt === 'allow' && tool?.title === 'write' && tool.input?.file_path === join(root, 'allow');
          mailbox.submit(randomUUID(), 'approval', { tool_call_id: event.tool_call_id, decision: allowed ? 'allow' : 'deny' });
        }
      }
      const [code] = await exited;
      const { error, sessionId: id } = view;
      if (directory === other) {
        assert.equal(code, 1);
        assert.equal(requests.length, 0);
        assert.match(error, /cwd|workspace|directory/i);
        console.log('Cross-directory resume refused:', error);
      } else if (prompt === 'interrupt') {
        assert.equal(code, 143, error);
        assert.equal(view.interrupted, true);
        assert.equal(requests.length, 1);
      } else {
        assert.equal(code, 0, error);
        assert.ok(id);
        if (session_id) assert.equal(id, session_id);
        assert.equal(view.answer, 'answer-' + prompt);
        if (prompt === 'first') console.log('Model:', requests[0].model, 'MCP:', requests[0].tools.map(t => t.name).filter(n => n.includes('schedule')));
        if (prompt === 'model') assert.equal(requests[0].model, 'deepseek-v4-pro');
        if (prompt === 'shell') {
          assert.equal(view.tools[0]?.status, 'completed', view.tools[0]?.output);
          assert.match(view.tools[0].output, /cf-check/);
        }
        if (prompt === 'mcp') assert.match(JSON.stringify(requests[1].messages), /fixture-schedules/);
        if (prompt === 'resume') assert.match(JSON.stringify(requests[0].messages), /answer-first/);
        if (prompt === 'deny' || prompt === 'allow') {
          assert.equal(view.tools[0]?.status, prompt === 'deny' ? 'denied' : 'completed', view.tools[0]?.output);
          assert.equal(existsSync(join(root, prompt)), prompt === 'allow');
          if (prompt === 'allow') assert.equal(readFileSync(join(root, prompt), 'utf8'), 'proof');
        }
      }
      console.log('PASS', prompt, 'exit', code, 'requests', requests.length);
      return id;
    }
    const id = await turn('first');
    await turn('resume', id);
    await turn('moved', id, other);
    await turn('mcp', id);
    await turn('model');
    await turn('shell');
    await turn('deny');
    await turn('allow');
    await turn('interrupt');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}
