// Fake CLIs used by the tests and the UI preview.

export const fakeAgy = `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [command] = process.argv.slice(2);
if (command === '--version') { console.log('1.5.15'); process.exit(0); }
if (command === 'models') { console.log('flash\\tGemini Flash'); process.exit(0); }
if (command !== 'acp') process.exit(2);
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
let sessionId = ''; let model = 'base'; let promptId; let resumed = ''; let forms = false; let slow = false;
// ask_question as Antigravity 1.5.15 sends it (recorded): the tool call, then a form when the client takes forms, else the questions as text and the turn ends.
const QUESTIONS = [{ is_multi_select: false, options: ['红', '蓝'], question: '喜欢哪种颜色？' }, { is_multi_select: true, options: ['苹果', '香蕉', '梨'], question: '要哪些水果？' }];
const FORM = { type: 'object', properties: {
  q1: { type: 'string', title: '喜欢哪种颜色？', oneOf: [{ const: '1', title: '红' }, { const: '2', title: '蓝' }] },
  q1_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: 喜欢哪种颜色？' },
  q2: { type: 'array', title: '要哪些水果？', items: { anyOf: [{ const: '1', title: '苹果' }, { const: '2', title: '香蕉' }, { const: '3', title: '梨' }] } },
  q2_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: 要哪些水果？' },
} };
const askTool = status => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: status === 'in_progress' ? 'tool_call' : 'tool_call_update', toolCallId: 'q1', name: 'ask_question', status, kind: 'other', title: 'Run ask_question', rawInput: { questions: QUESTIONS } } } });
const chunk = text => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const options = { configOptions: [{ type: 'select', category: 'mode', id: 'mode', currentValue: 'auto' }, { type: 'select', category: 'model', id: 'model', currentValue: 'base' }] };
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialize') forms = Boolean(params.clientCapabilities?.elicitation?.form && params.clientCapabilities.elicitation.url);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } } });
  else if (method === 'session/new') { sessionId = 'native-1'; send({ id, result: { sessionId, ...options } }); }
  else if (method === 'session/resume') { sessionId = resumed = params.sessionId; send({ id, result: options }); }
  else if (method === 'session/set_config_option') { if (params.configId === 'model') model = params.value; send({ id, result: {} }); }
  else if (method === 'session/prompt' && slow) {
    // As Antigravity 1.5.15 does with a prompt sent while one runs: the running turn takes it, the earlier prompt ends at once.
    slow = false;
    send({ id: promptId, result: { stopReason: 'end_turn' } });
    promptId = id;
    chunk('steered:' + params.prompt.map(block => block.type === 'text' ? block.text : '[' + block.type + ']').join(''));
    send({ id, result: { stopReason: 'end_turn' } });
  } else if (method === 'session/prompt') {
    promptId = id;
    const text = params.prompt[0].text;
    if (text === 'approve') {
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Write file', status: 'pending' } } });
      send({ id: 'ask', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 't1', title: 'Write file', rawInput: { path: 'a.txt' } }, options: [{ kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }] } });
    } else if (text === 'question' || text === 'url') {
      askTool('in_progress'); askTool('pending');
      if (text === 'url') send({ id: 'form', method: 'elicitation/create', params: { sessionId, mode: 'url', elicitationId: 'e1', url: 'https://example.com/login', message: 'Sign in' } });
      else if (forms) send({ id: 'form', method: 'elicitation/create', params: { sessionId, toolCallId: 'q1', mode: 'form', message: 'The agent has 2 questions.', requestedSchema: FORM } });
      else { chunk('\\n喜欢哪种颜色？\\n- [1] 红\\n- [2] 蓝\\n'); send({ id, result: { stopReason: 'end_turn' } }); }
    } else if (text === 'slow') { slow = true; chunk('working'); }
    else if (text.startsWith('guard ')) {
      // Like Antigravity: every PreToolUse hook of ~/.gemini/config/hooks.json runs before the command.
      const handler = JSON.parse(readFileSync(process.env.HOME + '/.gemini/config/hooks.json', 'utf8')).coderfleet.PreToolUse[0].hooks[0];
      const hook = spawn('sh', ['-c', handler.command], { stdio: ['pipe', 'pipe', 'inherit'] });
      let out = '';
      hook.stdout.on('data', data => { out += data; });
      hook.on('close', () => {
        const reply = JSON.parse(out || 'null');
        // As Antigravity 1.5.15 does: a reply without a decision denies the call; \`ask\` is its ordinary course.
        chunk(reply === null || !reply.decision ? 'denied without a decision' : reply.decision === 'deny' ? 'denied:' + reply.reason : reply.decision === 'allow' ? 'allowed' : reply.decision === 'ask' ? 'ran' : 'unknown');
        send({ id: promptId, result: { stopReason: 'end_turn' } });
      });
      hook.stdin.end(JSON.stringify({ hookEventName: 'PreToolUse', toolCall: { id: 'call_1', name: 'run_command', args: { CommandLine: text.slice(6) } } }));
    } else { chunk('echo:' + text + ':' + model + (resumed ? ':resumed=' + resumed : '')); send({ id, result: { stopReason: 'end_turn' } }); }
  } else if (id === 'ask') {
    const allowed = result.outcome.optionId === 'yes';
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: allowed ? 'completed' : 'failed' } } });
    chunk(allowed ? 'written' : 'refused');
    send({ id: promptId, result: { stopReason: 'end_turn' } });
  } else if (id === 'form') {
    askTool('in_progress'); askTool('completed');
    chunk('form:' + JSON.stringify(result));
    send({ id: promptId, result: { stopReason: 'end_turn' } });
  } else if (method === 'session/cancel') { slow = false; send({ id: promptId, result: { stopReason: 'cancelled' } }); }
  else if (method === 'session/close') send({ id, result: {} });
}
`;


export const fakeClaude = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('2.1.330 (Claude Code)'); process.exit(0); }
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const resume = argv.find(value => value.startsWith('--resume='))?.slice(9) ?? (argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : '');
const model = argv.find(value => value.startsWith('--model='))?.slice(8) ?? '';
// Forking (--fork-session) continues the resumed history under --session-id.
const flag = name => argv.find(value => value.startsWith(name + '='))?.slice(name.length + 1) ?? (argv.includes(name) ? argv[argv.indexOf(name) + 1] : '');
const forked = argv.includes('--fork-session') ? flag('--session-id') : '';
let sessionId = forked || resume || 'claude-session-1';
const waiting = new Map();
let sequence = 0;
const ask = (tool, input) => new Promise(resolve => {
  const id = 'req-' + (++sequence);
  waiting.set(id, resolve);
  send({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: 'tool-' + sequence } });
});
// Claude Code hands a sub-agent's report back inside a frame: a note above, every line indented, its ID and usage below.
const handBack = report => '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:\\n'
  + report.split('\\n').map(line => '  ' + line).join('\\n') + '\\nagentId: a0123456789abcdef (use SendMessage with to: "a0123456789abcdef" to continue this agent)\\n<usage>subagent_tokens: 1200\\ntool_uses: 2\\nduration_ms: 900</usage>';
const subagent = (id, description, report) => {
  send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { description, prompt: '内部复审要求：' + description } }] } });
  send({ type: 'assistant', parent_tool_use_id: id, session_id: sessionId, message: { content: [{ type: 'tool_use', id: id + '-step', name: 'Bash', input: { command: 'git diff' } }] } });
  send({ type: 'user', parent_tool_use_id: id, session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: id + '-step', content: 'diff' }] } });
  send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: handBack(report) }] }] } });
};
const say = text => {
  // Like the SDK: every assistant message starts with message_start.
  send({ type: 'stream_event', session_id: sessionId, event: { type: 'message_start', message: { role: 'assistant' } } });
  send({ type: 'stream_event', session_id: sessionId, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  send({ type: 'assistant', session_id: sessionId, uuid: text === 'fork-source' ? 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' : crypto.randomUUID(),
    message: { role: 'assistant', content: [{ type: 'text', text }] } });
};
// Asked for in the initialize request (promptSuggestions): a guess at the user's next message, after the result; none on a session's first turn.
let suggesting = false;
const finish = (subtype = 'success', result = 'ok') => {
  send({ type: 'result', subtype, is_error: subtype !== 'success', result, session_id: sessionId });
  if (suggesting && resume && subtype === 'success') send({ type: 'prompt_suggestion', suggestion: 'run the tests', uuid: crypto.randomUUID(), session_id: sessionId });
};
let interrupt;
// Newer CLIs fold messages sent mid-turn into the running turn and report each
// message's progress as command_lifecycle events; no run of their own follows.
let folding;
const lifecycle = (uuid, state) => send({ type: 'command_lifecycle', command_uuid: uuid, state, uuid: crypto.randomUUID(), session_id: sessionId });
const DEMO = [
  '## 服务启动流程',
  '',
  '入口在 \`src/server.ts\`，启动时依次做三件事：',
  '',
  '1. 读取 \`config.json\`，校验端口和令牌；',
  '2. 载入会话和任务记录到内存；',
  '3. 监听 **127.0.0.1**，所有请求都要带令牌。',
  '',
  '\`\`\`ts',
  'const server = await serve(configPath);',
  "console.log('listening on', server.address());",
  '\`\`\`',
  '',
  '| 步骤 | 位置 |',
  '| --- | --- |',
  '| 读取配置 | \`readConfig\` |',
  '| 启动服务 | \`serve\` |',
  '',
  '> 端口目前写死在配置里，要改成读环境变量吗？',
  '',
  '整理好的说明在这里：',
  '<!-- CF_SEND: README.md -->',
].join('\\n');
// The slash commands of the account, as the initialize answer lists them (one twice, as plugins do; one bound to the terminal; one internal).
const SLASH = [
  { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '[instructions]' },
  { name: 'context', description: 'Show context usage', argumentHint: '' },
  { name: 'clear', description: 'Start a new conversation', argumentHint: '' },
  { name: 'model', description: 'Switch model', argumentHint: '[name]' },
  { name: 'doctor', description: 'Diagnose the installation', argumentHint: '' },
  { name: '__internal', description: 'Not for people', argumentHint: '' },
  { name: 'code-review', description: 'Review the diff\\n  for bugs', argumentHint: '' },
  { name: 'code-review', description: 'An older copy', argumentHint: '' },
];
createInterface({ input: process.stdin }).on('line', line => void handle(JSON.parse(line)));
async function handle(message) {
  if (message.type === 'control_request') {
    // The initialize answer lists the account's models, as \`/model\` shows them (Haiku takes no effort level).
    const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
    if (message.request.subtype === 'initialize') suggesting = message.request.promptSuggestions === true;
    const models = [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks', supportsEffort: true, supportedEffortLevels: LEVELS },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'For complex work', supportsEffort: true, supportedEffortLevels: LEVELS },
      { value: 'claude-fable-5-2', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2', description: 'For your toughest challenges', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
      { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: 'Fastest for quick answers' },
    ];
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id,
      response: message.request.subtype === 'initialize' ? { models, commands: SLASH } : {} } });
    if (message.request.subtype === 'interrupt') interrupt?.();
    return;
  }
  if (message.type === 'control_response') { waiting.get(message.response.request_id)?.(message.response.response); return; }
  if (message.type !== 'user') return;
  const prompt = message.message.content;
  if (folding) { lifecycle(message.uuid, 'queued'); folding.push(message); return; }
  if (prompt === 'forkme' && !resume) sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  send({ type: 'system', subtype: 'init', session_id: sessionId, model, slash_commands: SLASH.map(item => item.name), terminal_slash_commands: ['doctor'] });
  // Slash commands, as Claude Code runs them: only from a message that is nothing but text starting with one.
  if (prompt === '/context') {
    // What a command prints is one whole message, never streamed.
    send({ type: 'assistant', session_id: sessionId, uuid: crypto.randomUUID(), parent_tool_use_id: null, local_command_source: '<local-command-stdout>## Context Usage</local-command-stdout>',
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: '## Context Usage\\n\\n**Tokens:** 29.1k / 1m (3%)' }] } });
    send({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, session_id: sessionId });
    return;
  }
  if (typeof prompt === 'string' && prompt.startsWith('/compact')) {
    send({ type: 'system', subtype: 'status', status: 'compacting', session_id: sessionId });
    send({ type: 'system', subtype: 'compact_boundary', session_id: sessionId, compact_metadata: { trigger: 'manual', pre_tokens: 31409, post_tokens: 8126 } });
    send({ type: 'user', session_id: sessionId, message: { role: 'user', content: 'This session is being continued from a previous conversation.' } });
    send({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, session_id: sessionId });
    return;
  }
  const mode = argv.find(value => value.startsWith('--permission-mode='))?.slice(18) ?? (argv.includes('--permission-mode') ? argv[argv.indexOf('--permission-mode') + 1] : '');
  if (Array.isArray(prompt)) {
    // Text plus base64 image blocks.
    const text = prompt.filter(block => block.type === 'text').map(block => block.text).join('');
    const images = prompt.filter(block => block.type === 'image' || block.type === 'document').map(block => block.source.media_type + ':' + block.source.data.length);
    say('images:' + images.join(',') + ':' + text);
    finish();
  } else if (prompt === 'sendfile') {
    // Offers files with CF_SEND markers (the test writes them; one leaves the project), and quotes one in code, which is not an offer.
    say('写好了 <!-- CF_SEND: /workspace/out/report.txt --> 还有 <!-- CF_SEND: link.txt --> <!-- CF_SEND: ../secret.txt --> 和 \`<!-- CF_SEND: quoted.txt -->\`');
    finish();
  } else if (prompt === 'subagent') {
    // An Agent call whose own steps carry its ID (parent_tool_use_id).
    send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id: 'agent-1', name: 'Agent', input: { description: 'Review platform deployment-tag diff', subagent_type: 'general-purpose' } }] } });
    const steps = ['git status --short && git diff', 'cat src/test/MicrovmDeploymentTagTest.java', 'git grep -n AliyunMicrovmClient', 'sed -n 1,80p platform-web/src/main/Application.java', "git grep -n 'ownerKey' -- '*.java'", 'grep -n application-aliyun-microvm README.md', 'mvn -q -pl platform-provider-aliyun-agent-sandbox test'];
    for (const [index, command] of steps.entries()) {
      send({ type: 'stream_event', parent_tool_use_id: 'agent-1', session_id: sessionId, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sub-agent note ' } } });
      send({ type: 'assistant', parent_tool_use_id: 'agent-1', session_id: sessionId, message: { content: [{ type: 'tool_use', id: 's' + index, name: 'Bash', input: { command } }] } });
      send({ type: 'user', parent_tool_use_id: 'agent-1', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 's' + index, content: 'ok', is_error: index === 6 }] } });
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 'agent-1', content: 'Review done: one failing test.' }] } });
    say('审查完成：有一个测试没通过，其他改动没有问题。');
    finish();
  } else if (prompt === 'readimg') {
    // Read of a picture: the tool result is an image block.
    send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id: 'img-1', name: 'Read', input: { file_path: '/workspace/shot.png' } }] } });
    send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 'img-1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: process.env.FAKE_READ_IMAGE || 'iVBORw0KGgo=' } }] }] } });
    say('looked');
    finish();
  } else if (prompt === 'background' || prompt === 'background-short') {
    // A command left running in the background: the CLI does not exit while it runs, even with its input closed.
    const task = { task_id: 'bg-1', task_type: 'local_bash', description: 'Reinstall dependencies' };
    send({ type: 'system', subtype: 'background_tasks_changed', tasks: [task], session_id: sessionId });
    say('started');
    finish();
    if (prompt === 'background') setInterval(() => undefined, 1000);
    else setTimeout(() => {
      // It finished: the model is told and answers in a run of its own.
      send({ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: sessionId });
      say('installed');
      finish();
    }, 1000);
  } else if (prompt === 'forkme') {
    say('fork-source');
    finish();
  } else if (prompt === 'mode') {
    say('mode:' + mode);
    finish();
  } else if (prompt === 'long') {
    say('working');
    await new Promise(resolve => setTimeout(resolve, 1500));
    say(' long-done');
    finish();
  } else if (prompt === 'tool') {
    const decision = await ask('Bash', { command: 'ls' });
    send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' } }] } });
    send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'x', is_error: decision.behavior !== 'allow' }] } });
    say(decision.behavior === 'allow' ? 'ran' : 'denied:' + decision.message);
    finish();
  } else if (prompt === 'ask') {
    const decision = await ask('AskUserQuestion', { questions: [{ question: 'Pick one?', header: 'Choice', multiSelect: false, options: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }] }] });
    say('answer:' + JSON.stringify(decision.updatedInput.answers));
    finish();
  } else if (prompt.startsWith('请核对')) {
    // A job's reviewer (做完为止): every criterion it was given holds.
    const items = prompt.split('\\n').filter(line => line.startsWith('- [')).map(line => line.slice(6).split(' —— ')[0]);
    // In the author's session it hands the review to a sub-agent, whose steps carry its ID.
    const agent = prompt.includes('子 agent');
    if (agent) send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id: 'review-agent', name: 'Agent', input: { description: '独立复审', prompt: prompt.split('----')[1] } }] } });
    const parent = agent ? { parent_tool_use_id: 'review-agent' } : {};
    send({ type: 'assistant', ...parent, session_id: sessionId, message: { content: [{ type: 'tool_use', id: 'v1', name: 'Bash', input: { command: 'git diff --stat && npm test' } }] } });
    send({ type: 'user', ...parent, session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 'v1', content: '…' }] } });
    if (agent) send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 'review-agent', content: handBack(['逐条核过，都做到了。', '', '\`\`\`标准', ...items.map(item => '- [x] ' + item + ' —— 子复审核过'), '\`\`\`', '', '结论：通过'].join('\\n')) }] } });
    say([...(agent ? ['resume:' + resume, 'disallowed:' + flag('--disallowedTools')] : []), '逐条看了改动，也自己跑了一遍测试。', '', '\`\`\`标准', ...items.map(item => '- [x] ' + item + ' —— 看了改动并重跑，属实'), '\`\`\`', '', '没有发现必须改的问题。', '', '结论：通过'].join('\\n'));
    finish();
  } else if (prompt.endsWith('job-subreview')) {
    // A job's author that has its own sub-agent review the work first: one look-around call
    // without a verdict, then a review that wants changes; its criterion stays unmet.
    for (const id of ['ls-1', 'ls-2']) {
      send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] } });
      send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'readme.md' }] } });
    }
    subagent('look-1', '看看目录', '目录里有 readme.md。');
    subagent('sub-1', '第一次独立复审', ['先说结论：要改。', '', '\`\`\`标准', '- [ ] 子复审过关 —— a.txt 还没写', '\`\`\`', '', '**具体问题**', '', '1. a.txt 不存在。', '', '结论：要改'].join('\\n'));
    say(['复审说要改，我再改。', '', '\`\`\`标准', '- [ ] 子复审过关 —— 复审说 a.txt 还没写', '\`\`\`'].join('\\n'));
    finish();
  } else if (prompt.startsWith('你停下了') && prompt.includes('子复审过关')) {
    // The same author, sent back: now the sub-agent's review passes.
    subagent('sub-2', '第二次独立复审', ['\`\`\`标准', '- [x] 子复审过关 —— a.txt 写好了', '\`\`\`', '', '结论：通过'].join('\\n'));
    say(['改好了。', '', '\`\`\`标准', '- [x] 子复审过关 —— 第二次复审通过', '\`\`\`'].join('\\n'));
    finish();
  } else if (prompt.endsWith('job-done')) {
    // A job's author that met its one criterion.
    say(['写好了。', '', '\`\`\`标准', '- [x] 写好了 —— 加了 a.txt', '\`\`\`'].join('\\n'));
    finish();
  } else if (prompt.includes('做完的标准')) {
    // A job's author that cannot decide one of its criteria.
    say(['测试写好了，有一条要你来定。', '', '\`\`\`标准', '- [x] 启动流程有一条集成测试，从读配置跑到监听端口 —— \`npm test\` 14 项全过',
      '- [x] 测试不占用固定端口 —— 用端口 0，由系统分配', '- [?] 配置文件缺失时的行为 —— 现在是直接报错退出；要不要改成用默认配置启动？', '\`\`\`'].join('\\n'));
    finish();
  } else if (prompt.startsWith('请')) {
    send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'src/server.ts' } }] } });
    send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: '…' }] } });
    send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id: 'r2', name: 'Grep', input: { pattern: 'listen' } }] } });
    send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 'r2', content: '…' }] } });
    if (prompt.includes('检查')) {
      const tool = (id, name, input) => send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id, name, input }] } });
      const done = (id, error) => send({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: id, content: '…', is_error: error }] } });
      tool('c1', 'Bash', { command: 'npm test' }); done('c1', true);
      tool('c2', 'Read', { file_path: '/workspace/test/server.test.ts' }); done('c2', false);
      // A long command: rows must stay inside the chat column.
      tool('c4', 'Bash', { command: 'export GIT_DIR=/workspace/.git/worktrees/node-electron-worktree GIT_WORK_TREE=$PWD && git add node-app/ui node-app/test && git commit -q -m "feat: a very long commit message that keeps going and going"' }); done('c4', false);
      say('有一个测试失败，我先修复再重新构建。');
      tool('c3', 'Bash', { command: 'npm run build' });
      await new Promise(resolve => { interrupt = resolve; });
      finish('error_during_execution', '');
      return;
    }
    if (prompt.includes('修改')) {
      send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id: 'tool-' + (sequence + 1), name: 'Edit', input: { file_path: '/workspace/src/server.ts' } }] } });
      const decision = await ask('Edit', { file_path: '/workspace/src/server.ts', old_string: 'server.listen(8080)', new_string: 'server.listen(Number(process.env.PORT ?? 8080))' });
      say(decision.behavior === 'allow' ? '已修改端口配置。' : '好的，没有修改。');
      finish();
      return;
    }
    say(DEMO);
    finish();
  } else if (prompt === 'fold') {
    lifecycle(message.uuid, 'queued');
    lifecycle(message.uuid, 'started');
    folding = [];
    say('working');
    await new Promise(resolve => setTimeout(resolve, 1500));
    const folded = folding;
    folding = undefined;
    for (const item of folded) lifecycle(item.uuid, 'started');
    for (const item of folded) lifecycle(item.uuid, 'completed');
    say(' folded:' + folded.map(item => item.message.content).join(','));
    finish();
    lifecycle(message.uuid, 'completed');
  } else if (prompt === 'fail') {
    send({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'quota exceeded', errors: ['quota exceeded'], session_id: sessionId });
  } else if (prompt === 'stubborn') {
    // Ignores interrupts and the end of its input.
    say('working');
    setInterval(() => undefined, 1000);
  } else if (prompt === 'slow') {
    say('working');
    await new Promise(resolve => { interrupt = resolve; });
    finish('error_during_execution', '');
  } else {
    say('echo:' + prompt + ':' + model + (flag('--effort') ? ':effort=' + flag('--effort') : '') + (resume ? ':resumed=' + resume : '') + (forked ? ':forked=' + forked + '@' + flag('--resume-session-at') : ''));
    finish();
  }
}
`;


// Like `codex app-server` (what the Codex worker runs), for the fake Codex CLIs below. It lists the hooks a `-c`
// override declares (key, hash of the declaration, trust); a run carries out a hook only when hooks.state trusts that
// hash. A turn runs the fake's `onTurn` handler with `prompt`, `cwd`, `sandbox` and `resumed` set, and `args` = the
// command line followed by the thread's settings written as flags (--sandbox, --cd, --model, --image, --config key=JSON,
// resume <id>); the handler's events, in `codex exec --json`'s shapes, go out as app-server notifications. A message sent
// while a turn runs (turn/steer) ends it with "steered:<text>"; turn/interrupt ends it interrupted.
const codexAppServer = `
const argv = process.argv.slice(2);
let args = argv;
let prompt = ''; let cwd = ''; let sandbox = ''; let resumed = '';
let turnHandler = () => undefined;
const onTurn = handler => { turnHandler = handler; };
const hookOverride = list => list.find(item => item.startsWith('hooks.PreToolUse=')) || '';
const hookHash = override => 'sha256:' + process.getBuiltinModule('node:crypto').createHash('sha256').update(override).digest('hex');
const hookKey = '/<session-flags>/config.toml:pre_tool_use:0:0';
const out = value => process.stdout.write(JSON.stringify(value) + '\\n');
const ITEMS = { agent_message: 'agentMessage', command_execution: 'commandExecution', file_change: 'fileChange', mcp_tool_call: 'mcpToolCall', web_search: 'webSearch', reasoning: 'reasoning' };
let turnId = ''; let finished = false;
const complete = (status, error) => {
  if (finished) return;
  finished = true;
  out({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: turnId, status, items: [], ...(error ? { error } : {}) } } });
};
const send = event => {
  if (finished) return;
  if (event.type === 'thread.started') out({ method: 'thread/started', params: { thread: { id: event.thread_id } } });
  else if (event.type === 'item.started' || event.type === 'item.completed') {
    const item = event.item;
    out({ method: event.type === 'item.started' ? 'item/started' : 'item/completed', params: { threadId: 'thread', turnId, item: {
      id: item.id, type: ITEMS[item.type] || item.type, text: item.text, delivery: item.delivery ?? null, questions: item.questions ?? null, command: item.command, aggregatedOutput: item.aggregated_output, exitCode: item.exit_code, status: item.status,
    } } });
  } else if (event.type === 'turn.completed') complete('completed');
  else if (event.type === 'turn.failed') complete('failed', event.error);
};
const flags = (prefix, value) => value && typeof value === 'object' ? Object.entries(value).flatMap(([key, inner]) => flags(prefix + key + '.', inner)) : ['--config', prefix.slice(0, -1) + '=' + JSON.stringify(value)];
if (args[0] === 'app-server') {
  const override = hookOverride(argv);
  const start = override.indexOf('command = ') + 'command = '.length;
  const command = override ? JSON.parse(override.slice(start, override.indexOf(', timeout'))) : '';
  let input = '';
  process.stdin.on('data', chunk => {
    input += chunk;
    let end;
    while ((end = input.indexOf('\\n')) >= 0) {
      const { id, method, params } = JSON.parse(input.slice(0, end)); input = input.slice(end + 1);
      if (method === 'initialize') out({ id, result: {} });
      else if (method === 'hooks/list') out({ id, result: { data: [{ cwd: params.cwds[0], hooks: command ? [{ key: hookKey, eventName: 'preToolUse', command, source: 'sessionFlags', enabled: true, currentHash: hookHash(override), trustStatus: 'untrusted' }] : [] }] } });
      else if (method === 'thread/start' || method === 'thread/resume') {
        resumed = method === 'thread/resume' ? params.threadId : '';
        cwd = params.cwd; sandbox = params.sandbox;
        args = [...argv, '--sandbox', sandbox, '--cd', cwd, ...(params.model ? ['--model', params.model] : []), '--approval', params.approvalPolicy, ...(params.config ? flags('', params.config) : [])];
        out({ id, result: { thread: { id: resumed || 'new-thread' } } });
      } else if (method === 'turn/start') {
        turnId = 'turn-1';
        prompt = params.input.filter(item => item.type === 'text').map(item => item.text).join('\\n');
        args = [...args, ...params.input.filter(item => item.type === 'localImage').flatMap(item => ['--image', item.path]), ...(resumed ? ['resume', resumed] : [])];
        out({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } });
        setImmediate(() => turnHandler());
      } else if (method === 'turn/steer') {
        if (finished || params.expectedTurnId !== turnId) out({ id, error: { code: -32600, message: 'no active turn' } });
        else {
          out({ id, result: { turnId } });
          send({ type: 'item.completed', item: { id: 'steer', type: 'agent_message', text: 'steered:' + params.input.map(item => item.type === 'text' ? item.text : '[' + item.type + ']').join('') } });
          complete('completed');
        }
      } else if (method === 'turn/interrupt') { out({ id, result: {} }); complete('interrupted'); }
      else if (id !== undefined) out({ id, result: {} });
    }
  });
}
`;

export const fakeCodex = `#!/usr/bin/env node
const args0 = process.argv.slice(2);
if (args0[0] === 'debug' && args0[1] === 'models') {
  // Like the real catalog: hidden rows, out of order, and far larger than a default exec buffer.
  const row = (slug, display_name, visibility, priority) => ({ slug, display_name, description: display_name + ' model', visibility, priority, base_instructions: 'x'.repeat(600000) });
  // Written synchronously: exiting right after an asynchronous write would cut a catalog this large.
  require('node:fs').writeSync(1, JSON.stringify({ models: [row('gpt-review', 'Review', 'hide', 1), row('gpt-b', 'GPT B', 'list', 3), row('gpt-a', 'GPT A', 'list', 2)] }) + '\\n');
  process.exit(0);
}
${codexAppServer}
onTurn(async () => {
  prompt = prompt.trim();
  const resume = resumed;
  send({ type: 'thread.started', thread_id: resume || 'thread-1' });
  send({ type: 'turn.started' });
  if (prompt.split('\\n')[0] === 'slow') {
    send({ type: 'item.completed', item: { id: 'm0', type: 'agent_message', text: 'working' } });
    process.on('SIGINT', () => process.exit(130));
    setInterval(() => undefined, 1000);
    return;
  }
  if (prompt === 'fail') { send({ type: 'turn.failed', error: { message: 'quota exceeded' } }); process.exit(1); }
  // A question and a held call in the same turn, either first: the hook is run without blocking, as Codex runs it
  // while its question still waits. The turn ends once the hook has answered.
  if (prompt === 'ask then push' || prompt === 'push then ask') {
    const config = hookOverride(args);
    const start = config.indexOf('command = "') + 'command = "'.length;
    const hook = JSON.parse('"' + config.slice(start, config.indexOf('", timeout')) + '"');
    const question = () => send({ type: 'item.completed', item: { id: 'call_q', type: 'agent_message', text: '发到哪个分支？\\n- main\\n- dev', delivery: 'async', questions: [{ title: '发到哪个分支？', options: ['main', 'dev'] }] } });
    const push = () => {
      const run = require('node:child_process').spawn('sh', ['-c', hook], { stdio: ['pipe', 'pipe', 'inherit'] });
      let said = '';
      run.stdout.on('data', chunk => { said += chunk; });
      run.on('close', () => {
        send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: said.includes('"deny"') ? 'denied' : 'pushed' } });
        send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
      });
      run.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push --force origin main' }, tool_use_id: 'exec-1' }));
    };
    if (prompt === 'ask then push') { question(); setTimeout(push, 600); } else { push(); setTimeout(question, 600); }
    return;
  }
  if (prompt === 'question') {
    // As Codex 0.173.0 does (recorded): request_user_input_async posts the questions as a message that also carries
    // them apart, and the turn stays on, waiting for a message into it (turn/steer).
    send({ type: 'item.completed', item: { id: 'call_q', type: 'agent_message', text: '喜欢哪种颜色？（单选）\\n- 红\\n- 蓝\\n\\n要哪些水果？', delivery: 'async',
      questions: [{ title: '喜欢哪种颜色？（单选）', options: ['红', '蓝'] }, { title: '要哪些水果？', options: null }] } });
    return;
  }
  if (prompt.startsWith('guard ')) {
    // Like Codex: the PreToolUse hook of the config override runs before the shell command, and its answer decides.
    const config = hookOverride(args);
    const start = config.indexOf('command = "') + 'command = "'.length;
    // An untrusted hook is not run (Codex lists it as untrusted and skips it).
    const trusted = args.some(item => item.startsWith('hooks.state=') && item.includes(JSON.stringify(hookKey)) && item.includes(hookHash(config)));
    const hook = start > 10 && trusted ? JSON.parse('"' + config.slice(start, config.indexOf('", timeout')) + '"') : '';
    const run = hook ? require('node:child_process').spawnSync('sh', ['-c', hook], { encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: prompt.slice(6) }, tool_use_id: 'exec-1' }) }) : undefined;
    const said = run ? run.stdout.trim() : 'no hook';
    send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: said.includes('"deny"') ? 'denied:' + JSON.parse(said).hookSpecificOutput.permissionDecisionReason : said === '' ? 'ran' : 'other:' + said } });
    send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
    return;
  }
  if (prompt.startsWith('我收下')) {
    // The user accepted a job: where the changes go is the agent's call, and here it asks first.
    send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '还没有合并。这个分支是从 main 分出来的，但 main 之后有了新的提交，另外还有一个 release 分支。合并到哪个？' } });
    send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
    return;
  }
  if (prompt.startsWith('合并到')) {
    const { execFileSync } = await import('node:child_process');
    const cwd = args[args.indexOf('--cd') + 1];
    const git = (directory, ...rest) => execFileSync('git', ['-C', directory, '-c', 'user.name=Fake', '-c', 'user.email=fake@example.com', ...rest], { encoding: 'utf8' }).trim();
    const branch = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
    git(cwd, 'add', '-A');
    if (git(cwd, 'status', '--porcelain')) git(cwd, 'commit', '-q', '-m', 'job');
    const root = cwd.split('/.coderfleet-work/')[0];
    send({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'git -C ' + root + ' merge ' + branch, aggregated_output: git(root, 'merge', '--no-edit', branch), exit_code: 0, status: 'completed' } });
    send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '合并进了 ' + git(root, 'rev-parse', '--abbrev-ref', 'HEAD') + '，没有冲突。' } });
    send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
    return;
  }
  if (prompt.includes('做完的标准') && !prompt.startsWith('请核对')) {
    // A job's author (做完为止): lists what done means, with its evidence.
    send({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'npm test', aggregated_output: 'pass 12', exit_code: 0, status: 'completed' } });
    send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: ['改好了。', '', '\`\`\`标准',
      '- [x] 端口从环境变量 PORT 读取 —— 新增 \`src/port.ts\`，\`PORT=9000\` 启动后监听 9000',
      '- [x] 没设或不是正整数时用 8765 —— 补了 3 条测试，\`npm test\` 12 项全过',
      '- [x] README 写明怎么改端口 —— 加了一行说明', '\`\`\`'].join('\\n') } });
    send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
    return;
  }
  send({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'ls', status: 'in_progress' } });
  send({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'ls', aggregated_output: 'a.txt', exit_code: 0, status: 'completed' } });
  send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'echo:' + prompt + ':' + args.join(' ') } });
  send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
});
`;


// Generic ACP agent for Kimi (`kimi acp`) and Grok (`grok --no-auto-update agent stdio`).
// It exposes a model selector through `models` (session/set_model) and no modes. As Grok 2.0.9 does, \`grok\` takes
// \`_x.ai/interject\` while a prompt runs (\`slow\`); after \`slow-late\` the prompt ends first and Grok runs it as a turn of its own.
export const fakeAcpAgent = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
const name = process.argv[1].split('/').pop();
let sessionId = ''; let model = 'base'; let promptId; let resumed = ''; let running = '';
const chunk = text => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const queue = runningPromptId => send({ method: '_x.ai/queue/changed', params: { sessionId, entries: [], ...(runningPromptId ? { runningPromptId, runningKind: 'prompt' } : {}) } });
const end = () => { queue(''); send({ id: promptId, result: { stopReason: 'end_turn', _meta: { promptId: 'p' + promptId } } }); running = ''; };
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } });
  else if (method === 'session/new') { sessionId = name + '-session'; send({ id, result: { sessionId, models: { currentModelId: 'base', availableModels: [] } } }); }
  else if (method === 'session/resume') { sessionId = resumed = params.sessionId; send({ id, result: { models: { currentModelId: 'base' } } }); }
  else if (method === 'session/set_model') { model = params.modelId; send({ id, result: {} }); }
  else if (method === '_x.ai/interject' && name === 'grok') {
    send({ method: '_x.ai/session/interjection', params: { sessionId, text: params.text, interjectionId: params.interjectionId } });
    if (running === 'slow') { send({ id, result: { status: 'queued' } }); chunk(' heard:' + params.text); end(); }
    else if (running === 'slow-late') {
      end();
      queue('remote-turn-1');
      send({ id, result: { status: 'queued' } });
      setTimeout(() => { chunk('late:' + params.text); queue(''); }, 300);
    } else send({ id, error: { code: -32602, message: 'Invalid params' } });
  } else if (method === 'session/cancel') { if (running) { running = ''; queue(''); send({ id: promptId, result: { stopReason: 'cancelled' } }); } }
  else if (method === 'session/prompt') {
    promptId = id;
    // A dispatched brief comes with the task's text after it: its first line says what to do.
    const first = params.prompt[0].text.split('\\n')[0];
    if (first === 'slow' || first === 'slow-late') { running = first; queue('p' + id); chunk('working'); }
    else if (params.prompt[0].text === 'approve') {
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'k1', title: 'Shell', rawInput: { command: 'make' }, status: 'pending' } } });
      send({ id: 'ask', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'k1', title: 'Shell', rawInput: { command: 'make' } }, options: [{ kind: 'allow_once', optionId: 'y' }, { kind: 'reject_once', optionId: 'n' }] } });
    } else { chunk(name + ':' + params.prompt[0].text + ':' + model + (resumed ? ':resumed=' + resumed : '')); send({ id, result: { stopReason: 'end_turn' } }); }
  } else if (id === 'ask') {
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: result.outcome.optionId === 'y' ? 'completed' : 'failed' } } });
    chunk(result.outcome.optionId === 'y' ? 'built' : 'skipped');
    send({ id: promptId, result: { stopReason: 'end_turn' } });
  }
}
`;

// Fake Hermes CLI: stream-json when \`chat --help\` lists --format, plain text otherwise (FAKE_HERMES_PLAIN=1).
export const fakeHermes = `#!/usr/bin/env node
const args = process.argv.slice(2);
const plain = process.env.FAKE_HERMES_PLAIN === '1';
if (args.includes('--help')) { console.log(plain ? 'usage: hermes chat -q QUERY' : 'usage: hermes chat -q QUERY [--format stream-json]'); process.exit(0); }
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : '';
const query = args[args.indexOf('-q') + 1];
const session = resume || 'hermes-session';
if (plain) { console.log('echo:' + query + (resume ? ':resumed=' + resume : '')); console.error('Session: ' + session); process.exit(0); }
const send = value => console.log(JSON.stringify({ timestamp: Date.now(), ...value }));
send({ type: 'system', subtype: 'init', model: 'm', session_id: session });
if (query === 'tools') {
  send({ type: 'tool_use', name: 'terminal', input: { command: 'ls' } });
  send({ type: 'tool_result', name: 'terminal', output: 'a', is_error: false });
  send({ type: 'tool_use', name: 'terminal', input: { command: 'false' } });
  send({ type: 'tool_result', name: 'terminal', output: '', is_error: true });
}
if (query === 'fail') { send({ type: 'result', session_id: session, exit_code: 1, error: 'provider quota exceeded' }); process.exit(1); }
send({ type: 'text', text: 'echo:' + query });
send({ type: 'text', text: resume ? ':resumed=' + resume : '' });
send({ type: 'result', session_id: session, exit_code: 0, text: 'echo:' + query });
`;

// Fake Pi SDK module (loaded through CODERFLEET_PI_SDK).
export const fakePiSdk = `
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const store = process.env.FAKE_PI_STORE;
export const SessionManager = {
  create: cwd => ({ id: 'pi-' + Date.now().toString(36), cwd }),
  open: path => ({ id: path.split('/').pop(), resumed: true }),
  list: async () => existsSync(store) ? readdirSync(store).map(id => ({ id, path: join(store, id) })) : [],
};
export async function createAgentSession({ sessionManager }) {
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, sessionManager.id), '');
  const listeners = new Set();
  let aborted; const messages = [];
  const fire = event => { for (const listener of listeners) listener(event); };
  return { session: {
    sessionId: sessionManager.id, messages,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async prompt(text) {
      if (text === 'slow') {
        fire({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'working' } });
        await new Promise(resolve => { aborted = resolve; });
        messages.push({ role: 'assistant', stopReason: 'aborted' });
        return;
      }
      fire({ type: 'tool_execution_start', toolCallId: 'p1', toolName: 'bash', args: { command: 'ls' } });
      fire({ type: 'tool_execution_end', toolCallId: 'p1', toolName: 'bash', result: { content: [{ type: 'text', text: 'a' }] }, isError: false });
      fire({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'echo:' + text } });
      fire({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: sessionManager.resumed ? ':resumed=' + sessionManager.id : '' } });
      messages.push(text === 'fail' ? { role: 'assistant', stopReason: 'error', errorMessage: 'no API key' } : { role: 'assistant', stopReason: 'stop' });
    },
    async abort() { aborted?.(); },
    dispose() {},
  } };
}
`;

// Fake \`opencode serve\`: the HTTP routes and event stream the OpenCode SDK client uses.
export const fakeOpencode = `#!/usr/bin/env node
import { createServer } from 'node:http';
const port = Number(process.argv.find(arg => arg.startsWith('--port='))?.slice(7));
const sessions = new Set(['existing']);
const clients = new Set();
const waiting = new Map();
const publish = event => { for (const client of clients) client.write('data: ' + JSON.stringify(event) + '\\n\\n'); };
const json = (response, status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
const body = async request => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}; };
createServer(async (request, response) => {
  const path = new URL(request.url, 'http://x').pathname;
  if (path === '/event') { response.writeHead(200, { 'Content-Type': 'text/event-stream' }); response.write('data: {"type":"server.connected","properties":{}}\\n\\n'); clients.add(response); return; }
  if (request.method === 'POST' && path === '/session') { const id = 'ses_' + sessions.size; sessions.add(id); return json(response, 200, { id }); }
  let match = /^\\/session\\/([^/]+)$/.exec(path);
  // Sessions persist across server processes, as OpenCode stores them on disk.
  if (match && request.method === 'GET') return match[1].startsWith('ses_') ? json(response, 200, { id: match[1] }) : json(response, 404, { name: 'NotFoundError' });
  match = /^\\/session\\/([^/]+)\\/permissions\\/([^/]+)$/.exec(path);
  if (match) { const reply = (await body(request)).response; waiting.get(match[2])?.(reply); publish({ type: 'permission.replied', properties: { sessionID: match[1], requestID: match[2], reply } }); return json(response, 200, true); }
  match = /^\\/session\\/([^/]+)\\/abort$/.exec(path);
  if (match) { waiting.get('abort')?.(); return json(response, 200, true); }
  match = /^\\/session\\/([^/]+)\\/message$/.exec(path);
  if (!match) return json(response, 404, {});
  const sessionID = match[1];
  const input = await body(request);
  const text = input.parts[0].text;
  const model = input.model ? input.model.providerID + '/' + input.model.modelID : 'default';
  publish({ type: 'message.part.updated', properties: { part: { id: 'u1', sessionID, messageID: 'mu', type: 'text', text } } });
  publish({ type: 'message.updated', properties: { info: { id: 'ma', sessionID, role: 'assistant' } } });
  if (text === 'approve') {
    publish({ type: 'message.part.updated', properties: { part: { id: 't1', sessionID, messageID: 'ma', type: 'tool', callID: 'call1', tool: 'bash', state: { status: 'pending', input: {} } } } });
    publish({ type: 'message.part.updated', properties: { part: { id: 't1', sessionID, messageID: 'ma', type: 'tool', callID: 'call1', tool: 'bash', state: { status: 'running', input: { command: 'make' } } } } });
    publish({ type: 'permission.asked', properties: { id: 'per1', sessionID, permission: 'bash', patterns: ['make'], metadata: {}, tool: { messageID: 'ma', callID: 'call1' } } });
    const reply = await new Promise(resolve => waiting.set('per1', resolve));
    const ok = reply === 'once';
    publish({ type: 'message.part.updated', properties: { part: { id: 't1', sessionID, messageID: 'ma', type: 'tool', callID: 'call1', tool: 'bash', state: ok ? { status: 'completed', input: { command: 'make' }, output: 'ok' } : { status: 'error', input: { command: 'make' }, error: 'rejected' } } } });
  }
  if (text === 'slow') {
    publish({ type: 'message.part.updated', properties: { part: { id: 'x1', sessionID, messageID: 'ma', type: 'text', text: '' } } });
    publish({ type: 'message.part.delta', properties: { sessionID, messageID: 'ma', partID: 'x1', field: 'text', delta: 'working' } });
    await new Promise(resolve => waiting.set('abort', resolve));
    return json(response, 200, { info: { id: 'ma', role: 'assistant', error: { name: 'MessageAbortedError', data: { message: 'aborted' } } }, parts: [] });
  }
  const answer = 'opencode:' + text + ':' + model + ':' + sessionID;
  publish({ type: 'message.part.updated', properties: { part: { id: 'x2', sessionID, messageID: 'ma', type: 'text', text: '' } } });
  publish({ type: 'message.part.delta', properties: { sessionID, messageID: 'ma', partID: 'x2', field: 'text', delta: answer.slice(0, 9) } });
  await new Promise(resolve => setTimeout(resolve, 50));
  // The final part carries the rest; the worker must add only what the deltas missed.
  json(response, 200, { info: { id: 'ma', role: 'assistant' }, parts: [{ id: 'x2', type: 'text', text: answer }] });
}).listen(port, '127.0.0.1', () => console.log('opencode server listening on http://127.0.0.1:' + port));
`;

// A Codex for both sides of a job, working in the directory it was started for.
// As the author it does what the last line of its prompt says and answers with a line of JSON
// about how it was started, then its criteria: `write <file> <text>` (met), `stall` (never
// met), `ask` (the user has to decide), `fail`, anything else (no criteria). Told that it
// listed none it lists one, met; handed a review it writes "good" to state.txt.
// Told that the user accepted, or to \`merge\`, it commits what it has and merges its branch:
// into \`side\` when the repository has such a branch, else into what the project has checked
// out; when that does not merge it leaves everything as it was and asks.
// As the reviewer it wants changes while state.txt exists and does not say "good".
export const jobCodex = `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
${codexAppServer}
const git = (directory, ...rest) => execFileSync('git', ['-C', directory, ...rest], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const merge = () => {
  const root = dirname(dirname(cwd));
  const branch = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
  git(cwd, 'add', '-A');
  if (git(cwd, 'status', '--porcelain')) git(cwd, 'commit', '-q', '-m', 'job');
  // Told to merge into a spec's integration branch: in the directory that has it checked out, beside this one.
  const spec = /集成分支 (cf.spec-[a-f0-9]{12})：它检出在/.exec(prompt)?.[1];
  if (spec) { git(join(dirname(cwd), spec.slice(3)), 'merge', '-q', '--no-edit', branch); return '合并进了 ' + spec + '。'; }
  if (git(root, 'branch', '--list', 'side')) { git(root, 'fetch', '-q', '.', branch + ':side'); return '合并进了 side。'; }
  try { git(root, 'merge', '-q', '--no-edit', branch); return '合并进了 ' + git(root, 'rev-parse', '--abbrev-ref', 'HEAD') + '。'; }
  catch { git(root, 'merge', '--abort'); return '和那边现在的内容有冲突，没有合并。要合并到哪个分支？'; }
};
const block = (...lines) => ['\`\`\`标准', ...lines, '\`\`\`'].join('\\n');
onTurn(() => {
  prompt = prompt.trim();
  const reviewing = prompt.startsWith('请核对');
  send({ type: 'thread.started', thread_id: reviewing ? 'review-thread' : resumed || 'author-thread' });
  send({ type: 'turn.started' });
  // A task board's dispatch ends with its checklist and how to report back: the work is the last line naming one.
  const lines = prompt.split('\\n\\n---\\n这是任务面板')[0].split('\\n');
  const [verb, file, ...rest] = (lines.findLast(line => /^(write|stall|unchecked|ask|fail|slow|merge)( |$)/.test(line)) ?? lines.at(-1)).split(' ');
  let text;
  // Work held to a task's checklist: it is ticked on the task through cf-task, and no criteria block is written.
  const held = /只有这一份|按任务的验收标准核对/.test(prompt);
  const tool = held ? /node (\\S+cf-task\\.mjs) ([a-f0-9]{12}) check/.exec(prompt) : null;
  const listed = [...prompt.matchAll(/^(\\d+)\\. /gm)].map(match => Number(match[1]));
  // A reviewer's report quoted back to the author names its items as 第 N 条.
  const items = listed.length ? listed : [...prompt.matchAll(/第 (\\d+) 条/g)].map(match => Number(match[1]));
  const cf = (...words) => execFileSync(process.execPath, [tool[1], tool[2], ...words], { encoding: 'utf8' });
  if (reviewing && prompt.includes('\`\`\`核对')) {
    const state = join(cwd, 'state.txt');
    const bad = existsSync(state) && !readFileSync(state, 'utf8').includes('good');
    const report = ['\`\`\`核对', ...items.map(n => bad && n === 1 ? '- [ ] 第 1 条 —— state.txt 第 1 行应该是 good' : '- [x] 第 ' + n + ' 条 —— 看过了'), '\`\`\`'].join('\\n');
    text = sandbox + '\\n' + report + '\\n结论：' + (bad ? '要改' : '通过');
  } else if (!reviewing && tool) {
    if (prompt.startsWith('我收下') || verb === 'merge') text = merge();
    else {
      // The checklist is not in the prompt: the 打法 files say to read the task (\`show\`), and to write a list when it has none.
      if (!items.length) {
        const boxes = cf('show').split('\\n').filter(line => /^\\s*[-*+]\\s+\\[[ xX]\\]/.test(line)).length;
        if (boxes) items.push(...Array.from({ length: boxes }, (_, at) => at + 1));
        else { cf('criteria', '写好了'); items.push(1); }
      }
      if (prompt.includes('按任务的验收标准核对了你的改动')) writeFileSync(join(cwd, 'state.txt'), 'good\\n');
      else if (verb === 'write') writeFileSync(join(cwd, file), rest.join(' ') + '\\n');
      // A read-only look: hands its report back through cf-task, then ticks.
      if (verb === 'report') { writeFileSync(join(cwd, 'notes.md'), 'notes\\n'); cf('done', '调研完成（只读，未改代码）'); }
      // Read-only and nothing written: \`look\` hands a report back, \`quiet\` only says it in its answer, \`mute\` says nothing at all.
      if (verb === 'look') cf('done', '只读调研：没发现问题');
      if (verb === 'ask' && !prompt.includes('还没有勾上')) cf('ask', '用哪个端口？8080 还是 8765');
      else for (const n of verb === 'stall' && !prompt.includes('还没有勾上') ? items.slice(0, 1) : [...new Set(items)]) cf('check', String(n));
      // The 打法 has it check its own work and say so before handing back; stall and unchecked stop without having checked.
      if (verb !== 'stall' && verb !== 'unchecked' && verb !== 'ask') cf('reviewed', '自查过了：没发现问题');
      if (verb === 'unchecked') writeFileSync(join(cwd, file), rest.join(' ') + '\\n');
      text = verb === 'mute' ? '' : JSON.stringify({ cwd, sandbox, preamble: prompt.includes('独立的工作目录'), held: prompt.includes('只有这一份') }) + '\\n做好了。';
    }
  } else if (reviewing) {
    const state = join(cwd, 'state.txt');
    const bad = existsSync(state) && !readFileSync(state, 'utf8').includes('good');
    text = sandbox + ' ' + (resumed ? 'resumed=' + resumed + ' ' : '') + (bad ? block('- [ ] 写好了 —— state.txt 第 1 行应该是 good') + '\\n结论：要改' : block('- [x] 写好了 —— 看过了') + '\\n结论：通过');
  } else {
    if (verb === 'fail') { send({ type: 'turn.failed', error: { message: 'quota exceeded' } }); process.exit(1); }
    if (verb === 'slow') { process.on('SIGINT', () => process.exit(130)); setInterval(() => undefined, 1000); return; }
    let criteria = '';
    if (prompt.startsWith('我收下') || verb === 'merge') criteria = merge();
    else if (prompt.includes('核对了你的改动')) { writeFileSync(join(cwd, 'state.txt'), 'good\\n'); criteria = block('- [x] 写好了 —— 改成 good 了'); }
    else if (prompt.includes('没有列出')) criteria = block('- [x] 写好了 —— 补上了');
    else if (prompt.includes('还没有做到') || verb === 'stall') criteria = block('- [x] 开了头 —— 有文件了', '- [ ] 没做到');
    else if (verb === 'ask') criteria = block('- [?] 用哪个端口 —— 8080 还是 8765？');
    else if (verb === 'write') { writeFileSync(join(cwd, file), rest.join(' ') + '\\n'); criteria = block('- [x] 写好了 —— ' + file + ' 里是 ' + rest.join(' ')); }
    text = JSON.stringify({ cwd, sandbox, resumed, preamble: prompt.includes('独立的工作目录'), continued: prompt.includes('从现在起'), ...(prompt.includes('已经删除') ? { moved: true } : {}), ...(prompt.includes('不要修改项目里的文件') ? { answer: true } : {}) }) + '\\n' + criteria;
  }
  send({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text } });
  send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
});
`;
