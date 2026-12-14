// What 领航's rebuild (docs/plans/lead-rebuild.html) needs from the pi SDK shipped in dist/vendor/pi, pinned here so an
// upgrade of pi that changes one of them fails loudly:
//   a session kept in a file goes on after it is opened again; words said while it runs are taken in (steer) or run one
//   more round when it would stop (followUp); the thinking level reaches the request (Anthropic and OpenAI Responses) and
//   the output is not capped at a short answer; pi's own read / ls / bash run on a backend given to them (领航's 工作间,
//   lead-workspace.ts; what the engine makes of all six tools there is in lead-workspace.test.mjs) and never on this
//   machine; two sessions run at once.
// The model is the scripted stand-in the 领航 tests use (helpers.mjs systemModel, Anthropic's API).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemModel } from './helpers.mjs';

const sdk = await import(new URL('../dist/vendor/pi/index.js', import.meta.url).href);
const PROVIDER = 'coderfleet-system';
/** A request's conversation in one line: `role:words ‖ …`, tool calls and results named. */
const said = body => body.messages.map(message => message.role + ':' + (typeof message.content === 'string' ? message.content
  : message.content.map(block => block.type === 'text' ? block.text
    : block.type === 'tool_result' ? '[result ' + (Array.isArray(block.content) ? block.content.map(part => part.text ?? '').join('') : block.content) + ']'
      : '[' + block.type + ' ' + (block.name ?? '') + ']').join(''))).join(' ‖ ');
const note = { name: 'note', label: 'note', description: '记一句', parameters: { type: 'object', properties: { text: { type: 'string' } } }, executionMode: 'sequential',
  execute: async () => ({ content: [{ type: 'text', text: '记下了' }], details: undefined }) };

/** A session on the stand-in model, set up as lead-engine.ts sets its own: no project files read, only the tools given. */
async function session(root, baseUrl, { sessionManager, tools = [note], thinkingLevel = 'high', cwd = root, api = 'anthropic-messages' }) {
  const runtime = await sdk.ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null });
  runtime.registerProvider(PROVIDER, { name: 'stand-in', baseUrl, apiKey: PROVIDER, api,
    models: [{ type: 'chat', id: 'demo', name: 'demo', reasoning: true, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 32_000 }] });
  await runtime.setRuntimeApiKey(PROVIDER, 'sk-stand-in');
  const nothing = { diagnostics: [] };
  const made = await sdk.createAgentSession({
    cwd, agentDir: root, modelRuntime: runtime, model: runtime.getModel(PROVIDER, 'demo'), thinkingLevel, noTools: 'builtin', customTools: tools,
    resourceLoader: {
      getExtensions: () => ({ extensions: [], errors: [], runtime: sdk.createExtensionRuntime() }),
      getSkills: () => ({ skills: [], ...nothing }), getPrompts: () => ({ prompts: [], ...nothing }), getThemes: () => ({ themes: [], ...nothing }),
      getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => '你是领航。', getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources: () => {}, reload: async () => {},
    },
    sessionManager: sessionManager ?? sdk.SessionManager.inMemory(cwd),
    settingsManager: sdk.SettingsManager.inMemory({ compaction: { enabled: true }, retry: { enabled: false } }),
  });
  return made.session;
}
const scratch = () => mkdtempSync(join(tmpdir(), 'lead-engine-contract-'));
const local = model => 'http://127.0.0.1:' + model.port;

test('a session kept in a file goes on with what was said before, in the same file', async () => {
  const root = scratch();
  const model = await systemModel((_prompt, _results, body) => body.messages.length <= 1 ? '第一句的回答：蓝色' : '第二句的回答');
  try {
    const directory = join(root, 'sessions');
    const first = sdk.SessionManager.create(root, directory);
    let live = await session(root, local(model), { sessionManager: first });
    await live.prompt('第一句：我喜欢的颜色是蓝色，记住');
    const file = first.getSessionFile();
    live.dispose();
    assert.ok(statSync(file).size > 0);

    const opened = sdk.SessionManager.open(file, directory);
    live = await session(root, local(model), { sessionManager: opened });
    await live.prompt('第二句：我喜欢什么颜色？');
    live.dispose();
    const seen = said(model.requests.at(-1).body);
    assert.match(seen, /第一句：我喜欢的颜色是蓝色/);
    assert.match(seen, /第一句的回答：蓝色/);
    assert.match(seen, /第二句/);
    assert.equal(opened.getSessionFile(), file);
    assert.equal(readdirSync(directory, { recursive: true }).filter(name => String(name).endsWith('.jsonl')).length, 1);
  } finally { await model.close(); }
});

test('words said while it runs go into its very next request; a follow-up runs one more round when it would stop', async () => {
  const root = scratch();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const slow = { ...note, name: 'slow', description: '慢的一步', execute: async () => { await gate; return { content: [{ type: 'text', text: '慢的一步做完了' }], details: undefined }; } };
  const model = await systemModel((_prompt, _results, body) => {
    const all = said(body);
    return !all.includes('[tool_use slow]') ? [['slow', {}]] : all.includes('收尾时再做这件') && all.includes('第一轮答完') ? '第二轮答完' : '第一轮答完';
  });
  try {
    const live = await session(root, local(model), { tools: [slow] });
    const running = live.prompt('做一件慢的事');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(live.isStreaming, true);
    await live.steer('插一句：顺便把端口也打出来');
    await live.followUp('收尾时再做这件');
    release();
    await running;
    live.dispose();
    const second = said(model.requests[1].body);
    assert.match(second, /慢的一步做完了/);
    assert.match(second, /插一句：顺便把端口也打出来/);
    assert.ok(model.requests.length >= 3, 'the follow-up ran a round of its own');
    assert.match(said(model.requests.at(-1).body), /第一轮答完.*收尾时再做这件/s);
  } finally { await model.close(); }
});

test('the thinking level reaches the request and the output is not capped short (Anthropic)', async () => {
  const root = scratch();
  const model = await systemModel(() => '好');
  try {
    let live = await session(root, local(model), { thinkingLevel: 'high' });
    await live.prompt('想一想');
    live.dispose();
    const high = model.requests.at(-1).body;
    assert.equal(high.thinking?.type, 'enabled');
    assert.ok(high.thinking.budget_tokens >= 1024);
    assert.equal(high.max_tokens, 32_000);

    live = await session(root, local(model), { thinkingLevel: 'off' });
    await live.prompt('不用想');
    live.dispose();
    assert.notEqual(model.requests.at(-1).body.thinking?.type, 'enabled');
  } finally { await model.close(); }
});

test('the thinking level reaches an OpenAI Responses request', async () => {
  const root = scratch();
  const seen = [];
  // Only the request is looked at: the stand-in answers with an error.
  const server = createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => { seen.push({ url: request.url, body: JSON.parse(raw) }); response.writeHead(500, { 'content-type': 'application/json' }); response.end('{"error":{"message":"stand-in"}}'); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const live = await session(root, 'http://127.0.0.1:' + server.address().port + '/v1', { api: 'openai-responses', thinkingLevel: 'high' });
    await live.prompt('想一想').catch(() => {});
    live.dispose();
    assert.equal(seen[0].url, '/v1/responses');
    assert.equal(seen[0].body.reasoning?.effort, 'high');
    assert.equal(seen[0].body.max_output_tokens, 32_000);
  } finally { await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); }
});

test("pi's own read, ls and bash run on the backend given to them, at the workspace's paths, never on this machine", async () => {
  const root = scratch();
  // The session's directory is a path inside 领航's workspace container; it does not exist here.
  const home = '/lead';
  const calls = [];
  const files = { '/projects/coderfleet/README.md': '# coderfleet\n工作间里读到的', '/lead/记忆.md': '手机验收用 iPhone 17 模拟器' };
  const read = sdk.createReadToolDefinition(home, { operations: {
    access: async path => { calls.push('access ' + path); if (!(path in files)) throw new Error('ENOENT'); },
    detectImageMimeType: async () => null,
    readFile: async path => { calls.push('readFile ' + path); return Buffer.from(files[path]); },
  } });
  const ls = sdk.createLsToolDefinition(home, { operations: {
    exists: async () => true, stat: async path => ({ isDirectory: () => !/\.\w+$/.test(path) }),
    readdir: async path => { calls.push('readdir ' + path); return ['README.md', 'src']; },
  } });
  const bash = sdk.createBashToolDefinition(home, { operations: {
    exec: async (command, cwd, { onData }) => { calls.push('exec [' + cwd + '] ' + command); onData(Buffer.from('* main\n  cf/port-env\n')); return { exitCode: 0 }; },
  } });
  const model = await systemModel((_prompt, results) => !results
    ? [['read', { path: '/projects/coderfleet/README.md' }], ['read', { path: '记忆.md' }], ['ls', { path: '/projects/coderfleet' }], ['bash', { command: 'git -C /projects/coderfleet branch' }]]
    : '看完了');
  try {
    const live = await session(root, local(model), { tools: [read, ls, bash], cwd: home });
    await live.prompt('看看项目');
    live.dispose();
    const back = said(model.requests.at(-1).body);
    assert.ok(calls.includes('readFile /projects/coderfleet/README.md'), 'an absolute path is handed over as it is');
    assert.ok(calls.includes('readFile /lead/记忆.md'), "a relative path is resolved against the session's directory");
    assert.ok(calls.some(call => call.startsWith('readdir /projects/coderfleet')));
    assert.ok(calls.includes('exec [/lead] git -C /projects/coderfleet branch'));
    assert.match(back, /工作间里读到的/);
    assert.match(back, /iPhone 17/);
    assert.match(back, /cf\/port-env/);
    assert.ok(!calls.some(call => call.includes(root)), 'nothing was looked for under a directory of this machine');
  } finally { await model.close(); }
});

test('two sessions run at once, each with its own answer', async () => {
  const root = scratch();
  const model = await systemModel((_prompt, _results, body) => '答：' + said(body).slice(-8), { pace: 40 });
  try {
    const main = await session(root, local(model), {});
    const task = await session(root, local(model), {});
    let both = false;
    const watch = setInterval(() => { if (main.isStreaming && task.isStreaming) both = true; }, 10);
    await Promise.all([main.prompt('主线：现在都在忙什么'), task.prompt('任务会话：这一轮交回了什么')]);
    clearInterval(watch);
    const answers = [main, task].map(live => live.messages.at(-1).content.map(block => block.text ?? '').join(''));
    main.dispose(); task.dispose();
    assert.equal(both, true);
    assert.match(answers[0], /现在都在忙什么/);
    assert.match(answers[1], /这一轮交回了什么/);
  } finally { await model.close(); }
});
