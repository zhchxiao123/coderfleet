// CoderFleet's own tools for the agent of a conversation: 定时 of its project (list, create, change, delete), done by the
// backend without asking the user. An MCP server inside the worker, on the container's loopback, holding a token of its
// own that only the agent's CLI is given. A call goes out as a line of the turn's log (`coderfleet_tool_call`) and its
// answer comes back through the control mailbox (`tool_result`): no port of the backend is reachable from the container.
// This file may import only Node built-ins and sibling files: the host copies it next to the worker inside the project.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Command, ControlMailbox } from './control.js';
import { emit, isServerTool } from './worker-kit.js';

/** The MCP server name the agent sees: Claude shows its tools as `mcp__coderfleet__…`. */
export const AGENT_SERVER = 'coderfleet';
/** How long a call waits for the backend's answer. */
const ANSWER_SECONDS = 90;
const MCP_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 256 * 1024;

const str = { type: 'string' };
const RULE = {
  type: 'object', description: '时间规则，按工作区时区。每天 {kind:"daily",time:"12:00"}；每周 {kind:"weekly",days:[1,3],time:"09:00"}（0 是周日，1 是周一…6 是周六）；每隔几小时 {kind:"every",hours:6}。create 必填',
  properties: { kind: { type: 'string', enum: ['daily', 'weekly', 'every'] }, time: str, days: { type: 'array', items: { type: 'integer' } }, hours: { type: 'integer' } },
};

/** The tools, as `tools/list` gives them. */
export const AGENT_TOOLS = [
  {
    name: 'list_schedules',
    description: '列出这个项目的所有定时（到点自己开新对话去做一件事）：ID、标题、账号、时间规则、下次时间、开没开、先检查、要做的事、最近一次的结果。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'schedule',
    description: '在这个项目里新建、修改或删除一个定时：到点用这个对话的账号开一个新对话，把「要做的事」作为第一条消息发出去，自动放行工具，反复触发直到关掉或删除。'
      + '直接生效，不等用户确认；用户能在 CoderFleet 的「定时」页看到和修改。只能管这个项目的定时。',
    inputSchema: {
      type: 'object', required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'change', 'remove'] },
        id: { ...str, description: 'change、remove 必填：定时 ID（list_schedules 里的）' },
        title: { ...str, description: '标题：一句短话说它是什么（越短越好，最多 60 个字），列表里用它来认这个定时；只是名字，不会发给 AI。create 时写上；change 时填空字符串表示去掉' },
        text: { ...str, description: '要做的事，写完整：每次运行它就是新对话的第一条消息，新对话看不到现在这个对话。create 必填' },
        check: { ...str, description: '先检查（可选）：每次开对话前先跑的一条 shell 命令，在只读、不带账号的临时容器里跑。退出 0 才开对话；退出 1 表示这次条件没满足，不开对话也不通知；别的退出码或超时算出错。change 时填空字符串表示去掉' },
        rule: RULE,
        job: { type: 'boolean', description: '每次在独立分支上做、做完独立复审、等用户收下；会改代码的事填 true' },
        enabled: { type: 'boolean', description: 'change 时用：false 关掉（不删），true 再打开' },
      },
    },
  },
  {
    name: 'list_continuations',
    description: '列出这个对话自己的待续聊（一次性：到点往本对话再发一条消息，不是开新对话）。通常没有或只有一条。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'schedule_continuation',
    description: '给这个对话设或取消一次待续聊：到点往本对话再发一条消息并开跑，触发一次就删掉。直接生效；同一对话再设会替换原先那条。'
      + '用户说「过一会儿接着做」「N 小时后再回来」时用它，不要用 schedule（那是开新对话、反复触发的）。',
    inputSchema: {
      type: 'object', required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'remove'] },
        text: { ...str, description: '到点发给本对话的话；不写就用默认「到点了，按约定接着做。」' },
        inMinutes: { type: 'integer', description: '多少分钟后续；与 inHours、at 三选一' },
        inHours: { type: 'integer', description: '多少小时后续；与 inMinutes、at 三选一' },
        at: { ...str, description: '绝对时间（ISO）；与 inMinutes、inHours 三选一' },
      },
    },
  },
] as const;

export const AGENT_TOOL_NAMES: readonly string[] = AGENT_TOOLS.map(tool => tool.name);

/**
 * Whether a tool an agent wants to call is one of these, as Claude (`mcp__coderfleet__schedule`), Grok
 * (`coderfleet__schedule`) and Antigravity (`mcp_coderfleet_schedule`) spell it. They are not asked about:
 * the backend decides what they may do.
 */
export function isAgentTool(name: string): boolean { return isServerTool(AGENT_SERVER, AGENT_TOOL_NAMES, name); }

export interface AgentTools { readonly url: string; readonly token: string; close(): void }

type Waiter = (answer: { text: string; error: boolean }) => void;
const waiting = new Map<string, Waiter>();

/**
 * Takes a `tool_result` command off the mailbox (the backend's answer to a call); returns false for any other command,
 * for the worker's own handling.
 */
export function takeToolResult(mailbox: ControlMailbox, command: Command): boolean {
  if (command.kind !== 'tool_result') return false;
  const id = typeof command.payload.call_id === 'string' ? command.payload.call_id : '';
  const waiter = waiting.get(id);
  if (!waiter) { mailbox.acknowledge(command.id, undefined, 'No such call is waiting'); return true; }
  waiting.delete(id);
  waiter({ text: typeof command.payload.text === 'string' ? command.payload.text : '', error: command.payload.error === true });
  mailbox.acknowledge(command.id, { delivered: true });
  return true;
}

/** Starts the server for one turn: a call is a line of the turn's log; its answer arrives through `takeToolResult`. */
export async function startAgentTools(taskId: string): Promise<AgentTools> {
  const token = randomBytes(32).toString('hex');
  const call = (name: string, input: Record<string, unknown>): Promise<{ text: string; error: boolean }> => new Promise(resolve => {
    const id = randomUUID().replaceAll('-', '');
    const timer = setTimeout(() => { waiting.delete(id); resolve({ text: 'CoderFleet 后端 ' + ANSWER_SECONDS + ' 秒内没有回答（可能没在运行），这次没办成', error: true }); }, ANSWER_SECONDS * 1000);
    timer.unref();
    waiting.set(id, answer => { clearTimeout(timer); resolve(answer); });
    emit('system', { subtype: 'coderfleet_tool_call', task_id: taskId, call_id: id, name, arguments: input });
  });
  const send = (response: ServerResponse, status: number, value: unknown): void => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  };
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const given = Buffer.from(String(request.headers.authorization ?? '').replace(/^Bearer /, ''));
    const expected = Buffer.from(token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) { send(response, 401, { error: 'unauthorized' }); return; }
    if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }).end(); return; }
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) { send(response, 413, { error: 'too large' }); return; }
      chunks.push(chunk as Buffer);
    }
    let message: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown> };
    try { message = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { send(response, 400, { error: 'not JSON' }); return; }
    const reply = (result: unknown): void => send(response, 200, { jsonrpc: '2.0', id: message.id, result });
    const fault = (code: number, text: string): void => send(response, 200, { jsonrpc: '2.0', id: message.id ?? null, error: { code, message: text } });
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') { fault(-32600, 'Not a JSON-RPC 2.0 request'); return; }
    if (message.id === undefined || message.id === null) { response.writeHead(202).end(); return; }
    if (message.method === 'initialize') {
      const asked = message.params?.protocolVersion;
      reply({
        protocolVersion: typeof asked === 'string' && MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0],
        capabilities: { tools: {} }, serverInfo: { name: AGENT_SERVER, title: 'CoderFleet', version: '1' },
        instructions: '管理这个项目的定时（到点开新对话反复做）和本对话的一次性续聊（到点往本对话再发一条）。用户要「每天/每周…」用 schedule；要「过一会儿接着这轮」用 schedule_continuation。',
      });
      return;
    }
    if (message.method === 'ping') { reply({}); return; }
    if (message.method === 'tools/list') { reply({ tools: AGENT_TOOLS }); return; }
    if (message.method !== 'tools/call') { fault(-32601, 'Unknown method ' + message.method); return; }
    const name = message.params?.name;
    const input = message.params?.arguments ?? {};
    if (typeof name !== 'string' || !AGENT_TOOL_NAMES.includes(name)) { fault(-32602, 'There is no tool called ' + String(name)); return; }
    if (typeof input !== 'object' || Array.isArray(input)) { fault(-32602, 'arguments must be an object'); return; }
    const answer = await call(name, input as Record<string, unknown>);
    reply({ content: [{ type: 'text', text: answer.text }], isError: answer.error });
  };
  const server = createServer((request, response) => {
    handle(request, response).catch(error => { if (!response.headersSent) send(response, 500, { error: String(error) }); });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.unref();
  const { port } = server.address() as AddressInfo;
  return { url: 'http://127.0.0.1:' + port + '/mcp', token, close: () => { server.close(); for (const waiter of waiting.values()) waiter({ text: '这一轮已经结束', error: true }); waiting.clear(); } };
}
