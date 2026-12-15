// Local protocol fixtures for @deepseek-ai/dsh@0.3.0-rc.2. No CoderFleet credentials or network services needed.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Exercise the shipped worker in a fresh process, as docker exec does.
if (process.argv[2] === '--worker') {
  const { runWorker } = await import('../node-app/dist/acp-worker.js');
  const task_id = process.argv[4];
  const code = await runWorker({
    task_id, agent: 'dsh', cwd: process.cwd(), prompt: 'worker test', env_auth: true, auto: false, model: '',
    session_id: process.argv[3], state_path: join(process.env.HOME, task_id + '.json'), permission_timeout: 10,
    control_directory: join(process.env.HOME, task_id), control_token: randomBytes(32).toString('hex'),
  });
  process.exit(code);
}

const routes = {
  chat: ['openai-completions', '/team/v1', 'team/model-a'],
  responses: ['openai-responses', '/edge/v1', 'model-b'],
  messages: ['anthropic-messages', '/gateway', 'model-c'],
  gemini: ['google-generative-ai', '/google/v1beta', 'model-d'],
};
function stream(res, api, model, text, tool) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  function emit(data) {
    if (data.type) res.write('event: ' + data.type + '\n');
    res.write('data: ' + JSON.stringify(data) + '\n\n');
  }
  if (api === 'chat') {
    const delta = tool ? { tool_calls: [{ index: 0, id: 'call_1', type: 'function',
      function: { name: 'bash', arguments: JSON.stringify({ command: 'printf harness-ok', description: 'Print a test string' }) } }] } : { content: text };
    const chunk = { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model };
    emit({ ...chunk, choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] });
    emit({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] });
    res.write('data: [DONE]\n\n');
  } else if (api === 'messages') {
    const usage = { input_tokens: 10, output_tokens: 2 };
    emit({ type: 'message_start', message: { type: 'message', role: 'assistant', id: 'msg_test', model, content: [], usage } });
    emit({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    emit({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
    emit({ type: 'content_block_stop', index: 0 });
    emit({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage });
    emit({ type: 'message_stop' });
  } else if (api === 'responses') {
    const response = { id: 'resp_1', object: 'response', model, created_at: 1, output: [], status: 'in_progress' };
    const item = { id: 'msg_1', type: 'message', role: 'assistant', status: 'in_progress', content: [] };
    const part = { type: 'output_text', text: '', annotations: [] };
    const index = { output_index: 0, content_index: 0, item_id: item.id };
    emit({ type: 'response.created', response });
    emit({ type: 'response.output_item.added', output_index: 0, item });
    emit({ type: 'response.content_part.added', ...index, part });
    emit({ type: 'response.output_text.delta', ...index, delta: text });
    emit({ type: 'response.output_text.done', ...index, text });
    part.text = text;
    emit({ type: 'response.content_part.done', ...index, part });
    item.content.push(part);
    item.status = 'completed';
    emit({ type: 'response.output_item.done', output_index: 0, item });
    emit({ type: 'response.completed', response: { ...response, output: [item], status: 'completed', usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } });
  } else {
    emit({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 } });
  }
  res.end();
}

const root = mkdtempSync(join(tmpdir(), 'cf-providers-'));
const cwd = join(root, 'project');
mkdirSync(cwd);
const baseEnv = { PATH: process.env.PATH, HOME: root, DSH_HOME: join(root, 'dsh'), DSH_TELEMETRY_DISABLED: '1',
  HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1' };
async function gateway() {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const route = Object.keys(routes).find(name => path.startsWith(routes[name][1] + '/'));
    const headers = ['authorization', 'x-api-key', 'x-goog-api-key'].filter(header => req.headers[header]);
    const key = req.headers[headers[0]]?.replace(/^Bearer /, '');
    requests.push({ path, headers, key, body });
    if (!route) { res.writeHead(404).end(); return; }
    stream(res, route, body.model, 'reply-' + route, route === 'chat' && requests.length === 1);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { endpoint: 'http://127.0.0.1:' + server.address().port, requests,
    close() { server.close(); server.closeAllConnections(); } };
}

function overlay(route, endpoint, id, override) {
  const [api, path, model] = routes[route];
  const config = { api, apiKeyEnv: 'CF_MODEL_KEY', baseURL: endpoint + path, models: [{ id: override ?? model }], retryPolicy: { mode: 'normal', maxRetries: 0 } };
  return [{ id: 'llm-pi-ai', config: { providers: { [id]: config } } }, { id: 'acp', config: { provider: id, model: override ?? model } }];
}

async function turn(target, route, { sessionId, key = 'fixture-key', id = 'cf-' + route, model } = {}) {
  const path = join(root, randomUUID() + '.yml');
  writeFileSync(path, JSON.stringify(overlay(route, target.endpoint, id, model)), { mode: 0o600 });
  const env = { ...baseEnv, ...(key ? { CF_MODEL_KEY: key } : {}) };
  const child = spawn('dsh', ['--profile', 'acp', '--patch', path], { env, cwd, stdio: ['pipe', 'pipe', 'inherit'], timeout: 25000 });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let serial = 0, answer = '';
  function send(data) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n'); }
  async function rpc(method, params) {
    send({ method, params, id: ++serial });
    while (true) {
      const { value, done } = await lines.next();
      if (done) throw Error('Harness stopped before ' + method);
      const message = JSON.parse(value);
      if (message.id === serial && !message.method) {
        if (message.error) throw Error(message.error.message);
        return message.result;
      }
      const update = message.params?.update;
      if (update?.sessionUpdate === 'agent_message_chunk') answer += update.content.text;
      if (message.method === 'session/request_permission') send({ id: message.id, result: { outcome: { outcome: 'cancelled' } } });
    }
  }
  try {
    await rpc('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const session = await rpc(sessionId ? 'session/resume' : 'session/new', { cwd, mcpServers: [], sessionId });
    const selected = session.configOptions?.find(option => option.category === 'model')?.currentValue;
    sessionId ??= session.sessionId;
    const result = await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'probe-' + route }] });
    return { selected, answer, sessionId, stop: result.stopReason };
  } catch (error) {
    return { error: error.message };
  } finally {
    child.stdin.end();
    const [code, signal] = await exited;
    assert.equal(code, 0, 'Unexpected CLI exit: ' + (signal || code));
  }
}

async function throughWorker(launch, sessionId = '') {
  const { applyEvent } = await import('../node-app/dist/tasks.js');
  const key = readFileSync(launch.envFile, 'utf8').trim();
  assert.equal(key, 'CF_MODEL_KEY=worker-fixture');
  const env = { ...launch.env, ...baseEnv, CF_MODEL_KEY: key.slice('CF_MODEL_KEY='.length) };
  const id = randomUUID();
  const child = spawn(process.execPath, [import.meta.filename, '--worker', sessionId, id], {
    cwd, env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 25000,
  });
  const exited = once(child, 'close');
  const view = { id, answer: '', tools: [], blocks: [] };
  for await (const line of createInterface({ input: child.stdout })) applyEvent(view, JSON.parse(line));
  const [code] = await exited;
  assert.equal(code, 0, view.error);
  assert.equal(view.answer, 'reply-chat');
  assert.ok(view.sessionId);
  if (sessionId) assert.equal(view.sessionId, sessionId);
  return view.sessionId;
}

const expected = {
  chat: ['/team/v1/chat/completions', 'authorization'],
  responses: ['/edge/v1/responses', 'authorization'],
  messages: ['/gateway/v1/messages', 'x-api-key'],
  gemini: ['/google/v1beta/models/model-d:streamGenerateContent', 'x-goog-api-key'],
};
function verify(route, result, requests, key) {
  assert.equal(result.stop, 'end_turn', result.error);
  assert.equal(result.answer, 'reply-' + route);
  const model = routes[route][2];
  // This assertion records what the pinned CLI returned. Clients should consume opaque option values.
  assert.deepEqual(JSON.parse(result.selected), ['cf-' + route, model]);
  assert.ok(requests.length);
  for (const request of requests) {
    assert.equal(request.path, expected[route][0]);
    assert.deepEqual(request.headers, [expected[route][1]]);
    assert.equal(request.key, key);
    if (route !== 'gemini') assert.equal(request.body.model, model);
    assert.ok(request.body.tools.length);
  }
  console.log('PASS', route, requests[0].path, expected[route][1], 'requests', requests.length);
}

const a = await gateway();
const b = await gateway();
try {
  assert.equal(execFileSync('dsh', ['--version'], { env: baseEnv, cwd, encoding: 'utf8' }).trim(), '0.3.0-rc.2');
  const first = await turn(a, 'chat');
  verify('chat', first, a.requests, 'fixture-key');
  assert.equal(a.requests.length, 2);
  assert.deepEqual(a.requests[1].body.messages.at(-1), { role: 'tool', content: 'harness-ok', tool_call_id: 'call_1' });
  console.log('PASS shell result returned to the gateway');

  const sessionId = first.sessionId;
  assert.ok(sessionId);
  const resumed = await turn(a, 'chat', { sessionId, key: 'rotated' });
  verify('chat', resumed, a.requests.slice(2), 'rotated');
  assert.equal(resumed.sessionId, sessionId);
  assert.ok(a.requests[2].body.messages.some(message => message.content === 'reply-chat'));
  console.log('PASS resume and key rotation');

  const count = a.requests.length;
  const missing = await turn(a, 'chat', { key: '' });
  assert.match(missing.error, /no credential|CF_MODEL_KEY/i);
  const removed = await turn(a, 'chat', { sessionId, id: 'cf-new' });
  assert.ok(removed.error);
  const changedModel = await turn(a, 'chat', { sessionId, model: 'other-model' });
  assert.ok(changedModel.error);
  assert.equal(a.requests.length, count);
  assert.equal(b.requests.length, 0);
  console.log('PASS missing credential, removed provider and missing original model sent no request');

  // Characterize upstream behavior with two loopback ports, never change a real provider's endpoint.
  const moved = await turn(b, 'chat', { sessionId, key: 'second' });
  verify('chat', moved, b.requests, 'second');
  assert.ok(b.requests[0].body.messages.some(message => message.content === 'reply-chat'));
  console.log('OBSERVED a different endpoint received history when the provider ID was reused');

  const before = b.requests.length;
  const [messages, responses] = await Promise.all([
    turn(a, 'messages', { key: 'messages-key' }), turn(b, 'responses', { key: 'responses-key' }),
  ]);
  verify('messages', messages, a.requests.slice(count), 'messages-key');
  verify('responses', responses, b.requests.slice(before), 'responses-key');
  assert.notEqual(messages.sessionId, responses.sessionId);
  console.log('PASS concurrent providers with separate overlays and keys in the same DSH_HOME');
  const offset = a.requests.length;
  const gemini = await turn(a, 'gemini');
  verify('gemini', gemini, a.requests.slice(offset), 'fixture-key');

  const start = b.requests.length;
  const { addAccount } = await import('../node-app/dist/conf.js');
  const { harnessModels } = await import('../node-app/dist/dsh.js');
  const { accountExec } = await import('../node-app/dist/docker.js');
  const account = addAccount(root, { name: 'fixture', type: 'dsh', auth: 'env', proxy: 'off' }, {}, {
    name: 'Team', api: routes.chat[0], baseURL: b.endpoint + routes.chat[1], allowHttp: true,
    models: ['team/model-a', 'team/model-b'], apiKey: 'worker-fixture',
  });
  const [initialModel, nextModel] = harnessModels(account);
  const project = { account, accounts: [account] };
  const workerSession = await throughWorker(accountExec(project, initialModel.id));
  assert.notEqual(workerSession, sessionId);
  await throughWorker(accountExec(project, nextModel.id), workerSession);
  assert.equal(b.requests.length, start + 2);
  for (const req of b.requests.slice(start)) {
    assert.equal(req.key, 'worker-fixture');
    assert.equal(req.body.model, req === b.requests[start] ? 'team/model-a' : 'team/model-b');
  }
  assert.ok(b.requests[start + 1].body.messages.some(message => message.content === 'reply-chat'));
  console.log('PASS CoderFleet custom account, worker, model switch on resume and event reducer');
} finally {
  a.close();
  b.close();
  rmSync(root, { recursive: true, force: true });
}
