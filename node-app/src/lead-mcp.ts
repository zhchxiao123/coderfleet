// MCP servers 领航 may use (lead/state.json `tools`; credentials apart in lead/tool-secrets.json, 0600, never in a view). Two kinds:
//   http   a remote server the backend talks to itself, through the host proxy (`proxyFetch`), with the headers the user gave; the
//          address is kept whole with the credentials (a key may sit in its path or query), the view only shows where it is
//   stdio  a command run inside the 领航工具 container (nothing mounted, out only through its own relay), never on the host; its
//          secret environment variables go in by name (`docker exec -e NAME`), never on a command line
// Each tool has a tier the user sets: off (never offered), read (可查: 领航 calls it by itself, every call is recorded), ask
// (每次问: each call is a card the user approves). What a tool returns is material for that run only, never a fact or a permission.
//
// The client is the least of the protocol it needs: initialize, tools/list, tools/call, over Streamable HTTP (JSON or SSE answers)
// or newline-delimited JSON on a process's stdio. A session lives for one listing or one call.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { entries, record, text } from './state.js';

export type ToolTier = 'off' | 'read' | 'ask';
export const TOOL_TIERS: Record<ToolTier, string> = { off: '关', read: '可查', ask: '每次问' };
export const toolTier = (value: unknown): ToolTier | undefined => value === 'off' || value === 'read' || value === 'ask' ? value : undefined;

export interface McpTool { readonly name: string; readonly description: string; readonly inputSchema: Record<string, unknown>; readonly tier: ToolTier }
export interface McpServer {
  readonly id: string;
  /** What the user calls it; also what the model's tool names start with. */
  readonly name: string;
  readonly transport: 'http' | 'stdio';
  /** http: where it is, as shown (its origin; the whole address is with the credentials). */
  readonly url: string;
  /** stdio: the command and its arguments, run in the 领航工具 container. */
  readonly command: readonly string[];
  readonly enabled: boolean;
  /** Its tools as last listed, each with the user's tier (a new one starts at 每次问). */
  readonly tools: readonly McpTool[];
  /** When it was last listed, and what went wrong then ('' fine). */
  readonly checked: string;
  readonly error: string;
}

export const PROTOCOL_VERSION = '2025-06-18';
export const RESULT_MAX = 12_000;
const TIMEOUT_MS = 60_000;
export const SERVERS_MAX = 20;

export const serverId = (): string => 'mcp-' + randomUUID().slice(0, 8);
/** Names as the model sees them: letters, digits, _ and - only. */
// Within `max` characters, with no `__` (that separates server from tool); a name that does not fit as it is (other characters, too
// long) keeps what fits and a short hash of the whole, so two names differ here when they differ at all (文档搜索 and 网页搜索 too).
export const slug = (value: string, max = 24): string => {
  const plain = value.replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '');
  if (plain === value && plain.length <= max && plain) return plain;
  const hash = createHash('sha256').update(value).digest('hex').slice(0, 6);
  return (plain.slice(0, max - 7).replace(/_+$/, '') + '_' + hash).replace(/^_/, '');
};
export const MCP_PREFIX = 'mcp__';
export const modelName = (server: Pick<McpServer, 'name'>, tool: string): string => MCP_PREFIX + slug(server.name) + '__' + slug(tool, 33);

export function parseServers(raw: unknown): McpServer[] {
  return entries(raw).flatMap(item => {
    const id = text(item.id), name = text(item.name);
    const transport = item.transport === 'stdio' ? 'stdio' : item.transport === 'http' ? 'http' : undefined;
    if (!id || !name || !transport) return [];
    const tools = entries(item.tools).flatMap(tool => text(tool.name) ? [{ name: text(tool.name), description: text(tool.description), inputSchema: record(tool.inputSchema), tier: toolTier(tool.tier) ?? 'ask' }] : []);
    const command = Array.isArray(item.command) ? item.command.map(part => text(part)).filter(Boolean) : [];
    return [{ id, name, transport, url: text(item.url), command, enabled: item.enabled !== false, tools, checked: text(item.checked), error: text(item.error) } satisfies McpServer];
  });
}

/** What is kept apart (tool-secrets.json): http's request headers and whole address; stdio's environment variables. */
export interface Secret { readonly headers: Record<string, string>; readonly env: Record<string, string>; readonly url?: string }
export function parseSecret(raw: unknown): Secret {
  const value = record(raw);
  const strings = (item: unknown) => Object.fromEntries(Object.entries(record(item)).map(([key, entry]) => [key, text(entry)]));
  return { headers: strings(value.headers), env: strings(value.env), ...(text(value.url) ? { url: text(value.url) } : {}) };
}

/** Where a server is as the view shows it: the origin only, `/…` when there is more (a key may be in the path or query). */
export const shownUrl = (url: string): string => {
  const parsed = new URL(url);
  return parsed.origin + (parsed.pathname.length > 1 || parsed.search || parsed.hash ? '/…' : '');
};

const RESERVED_ENV = /^(PATH|HOME|USER|SHELL|TMPDIR|TMP|TEMP|DOCKER_.*|LD_.*|DYLD_.*|NODE_.*|(HTTPS?|ALL|NO)_PROXY)$/i;

/** A command typed as one line: split at spaces, "…" or '…' keeping an argument with spaces whole. */
const words = (line: string): string[] => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(match => match[1] ?? match[2] ?? match[3] ?? '');

/** What the user typed for a server, checked; throws with what is wrong, in their words. */
export function serverInput(input: Record<string, unknown>): Pick<McpServer, 'name' | 'transport' | 'url' | 'command'> & { secret: Secret } {
  const name = text(input.name).trim();
  if (!name || name.length > 40) throw new Error('名字要有，不超过 40 字');
  const transport = input.transport === 'stdio' ? 'stdio' : 'http';
  const pairs = (value: unknown) => Object.fromEntries(Object.entries(record(value)).map(([key, entry]) => [key.trim(), text(entry).trim()]).filter(([key, entry]) => key && entry));
  if (transport === 'http') {
    const headers = pairs(input.headers);
    if (Object.keys(headers).some(key => !/^[A-Za-z0-9-]+$/.test(key))) throw new Error('请求头的名字只能是字母、数字和连字符');
    let url: URL;
    try { url = new URL(text(input.url).trim()); } catch { throw new Error('地址要是 http:// 或 https:// 开头的网址'); }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('地址要是 http:// 或 https:// 开头的网址');
    if (url.username || url.password) throw new Error('地址里不要带用户名密码，放到请求头里');
    return { name, transport, url: shownUrl(url.toString()), command: [], secret: { headers, env: {}, url: url.toString() } };
  }
  const env = pairs(input.env);
  if (Object.keys(env).some(key => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) throw new Error('环境变量的名字只能是字母、数字和下划线，不以数字开头');
  // Also the environment of the `docker exec` on this machine: nothing that would change which docker runs or where it goes.
  const reserved = Object.keys(env).find(key => RESERVED_ENV.test(key));
  if (reserved) throw new Error('环境变量 ' + reserved + ' 不能设（会改到这台电脑上的 docker 命令或领航工具的代理）');
  const command = Array.isArray(input.command) ? input.command.map(part => text(part)).filter(Boolean) : words(text(input.command).trim()).filter(Boolean);
  if (!command.length) throw new Error('要写在领航工具容器里运行的命令，如 npx -y @modelcontextprotocol/server-everything');
  return { name, transport, url: '', command, secret: { headers: {}, env } };
}

/** A tool's answer as the model reads it: its text, what else it holds named, clipped. */
export function resultText(result: unknown): { text: string; error: boolean } {
  const value = record(result);
  const parts = entries(value.content).map(item => item.type === 'text' ? text(item.text) : '[' + text(item.type) + (item.mimeType ? ' ' + text(item.mimeType) : '') + ']');
  const structured = parts.length ? '' : value.structuredContent !== undefined ? JSON.stringify(value.structuredContent) : '';
  const all = (parts.join('\n') || structured).trim();
  return { text: all.length > RESULT_MAX ? all.slice(0, RESULT_MAX) + '\n…（后面还有 ' + (all.length - RESULT_MAX) + ' 字，没给你）' : all, error: value.isError === true };
}

interface Session { request(method: string, params?: Record<string, unknown>): Promise<unknown>; close(): Promise<void> }
export class McpError extends Error {}

/** The message answering `id` in one JSON body (a message or a batch), if it is there. */
function answerIn(raw: string, id: number): Record<string, unknown> | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) if (record(item).id === id) return record(item);
  return undefined;
}

/**
 * The JSON-RPC message answering `id`: the whole body when it is JSON, or, from SSE, the first event whose `data:` carries it —
 * read as it arrives, and the stream let go then (a server may keep it open for more).
 */
async function answerOf(response: Response, id: number): Promise<Record<string, unknown> | undefined> {
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream') || !response.body) return answerIn(await response.text(), id);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const inEvent = (event: string) => {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
    return data ? answerIn(data, id) : undefined;
  };
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return inEvent(buffer);
      buffer += value;
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? '';
      for (const event of events) { const found = inEvent(event); if (found) return found; }
    }
  } finally { await reader.cancel().catch(() => undefined); }
}

function settle(message: Record<string, unknown> | undefined): unknown {
  if (!message) throw new McpError('服务器没有回这一条');
  if (message.error !== undefined) throw new McpError('服务器报错：' + text(record(message.error).message || JSON.stringify(message.error)).slice(0, 300));
  return message.result;
}

async function httpSession(url: string, headers: Record<string, string>, fetcher: typeof fetch): Promise<Session> {
  let session = '';
  let initialized = false;
  let next = 0;
  // After initialize every request says which protocol it speaks (and, when the server gave one, its session).
  const sent = (): Record<string, string> => ({ ...(session ? { 'Mcp-Session-Id': session } : {}), ...(initialized ? { 'MCP-Protocol-Version': PROTOCOL_VERSION } : {}) });
  const post = async (message: Record<string, unknown>): Promise<Response> => {
    const response = await fetcher(url, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), headers: {
      ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...sent() }, body: JSON.stringify({ jsonrpc: '2.0', ...message }) });
    if (response.status === 401 || response.status === 403) throw new McpError('服务器拒绝了（' + response.status + '）：检查请求头里的令牌');
    if (!response.ok && response.status !== 202) throw new McpError('服务器回了 HTTP ' + response.status);
    return response;
  };
  const request = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    const id = ++next;
    const response = await post({ id, method, params });
    session ||= response.headers.get('mcp-session-id') ?? '';
    return settle(await answerOf(response, id));
  };
  await request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'coderfleet-lead', version: '1' } });
  initialized = true;
  await post({ method: 'notifications/initialized' }).then(response => response.body?.cancel());
  return {
    request,
    close: async () => { if (session) await fetcher(url, { method: 'DELETE', headers: { ...headers, ...sent() }, signal: AbortSignal.timeout(5_000) }).catch(() => undefined); },
  };
}

/** A server on a process's stdio (`argv`: the whole command line, e.g. `docker exec -i <container> …`). */
async function stdioSession(argv: readonly string[], env: Record<string, string>): Promise<Session> {
  const child = spawn(argv[0] as string, argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  // A process already gone when written to: its exit says why (an unhandled error here would end the backend).
  child.stdin.on('error', () => undefined);
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  let buffer = '', stderr = '', next = 0;
  let gone: Error | undefined;
  const fail = (error: Error): void => { gone ??= error; for (const resolve of waiting.values()) resolve({ error: { message: error.message } }); waiting.clear(); };
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1);
      let message: Record<string, unknown>;
      try { message = record(JSON.parse(line)); } catch { continue; }
      const resolve = typeof message.id === 'number' ? waiting.get(message.id) : undefined;
      if (resolve) { waiting.delete(message.id as number); resolve(message); }
    }
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
  child.on('error', error => fail(new McpError('起不来：' + error.message)));
  child.on('exit', code => fail(new McpError('进程退出了（' + code + '）' + (stderr.trim() ? '：' + stderr.trim().split('\n').at(-1) : ''))));
  // Its input closed first, so the server (inside the container: killing `docker exec` would not end it) stops by itself; killed
  // if it has not after a few seconds.
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const ended = new Promise(done => child.once('exit', done));
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 3_000);
    await ended;
    clearTimeout(timer);
  };
  const send = (message: Record<string, unknown>): void => { if (!gone) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); };
  const request = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    if (gone) return Promise.reject(gone);
    const id = ++next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(id); reject(new McpError('等了 ' + TIMEOUT_MS / 1000 + ' 秒没回')); }, TIMEOUT_MS);
      waiting.set(id, message => { clearTimeout(timer); try { resolve(settle(message)); } catch (error) { reject(error); } });
      send({ id, method, params });
    });
  };
  try {
    await request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'coderfleet-lead', version: '1' } });
  } catch (error) { await stop(); throw error; }
  send({ method: 'notifications/initialized' });
  return { request, close: stop };
}

/**
 * Where a server is reached: the fetch for http (through the host proxy); for stdio, the command line that runs `command` in the
 * 领航工具 container with the variables named in `env` passed through from that command line's own environment.
 */
export interface Reach { readonly fetch: typeof fetch; readonly stdio?: (command: readonly string[], env: readonly string[]) => Promise<readonly string[]> }
/** A server with what it takes to reach it. */
export type Connection = Pick<McpServer, 'transport' | 'url' | 'command'> & { readonly secret: Secret };

async function open(server: Connection, reach: Reach): Promise<Session> {
  if (server.transport === 'http') return httpSession(server.secret.url ?? server.url, server.secret.headers, reach.fetch);
  if (!reach.stdio) throw new McpError('这台后端还不能跑本地工具（领航工具容器没有准备好）');
  return stdioSession(await reach.stdio(server.command, Object.keys(server.secret.env)), server.secret.env);
}

async function using<T>(server: Connection, reach: Reach, work: (session: Session) => Promise<T>): Promise<T> {
  const session = await open(server, reach);
  try { return await work(session); } finally { await session.close(); }
}

/** The server's tools (every page), each at 每次问; `withTiers` gives them the tiers they have. */
export function listTools(server: Connection, reach: Reach): Promise<McpTool[]> {
  return using(server, reach, async session => {
    const found: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = record(await session.request('tools/list', cursor ? { cursor } : {}));
      for (const item of entries(result.tools)) {
        const name = text(item.name);
        if (!name) continue;
        found.push({ name, description: text(item.description).slice(0, 1000), inputSchema: record(item.inputSchema), tier: 'ask' });
      }
      cursor = text(result.nextCursor) || undefined;
      if (!cursor) break;
    }
    return found;
  });
}

/** Tools as listed, each at the tier it has in `now` (a new one at 每次问). */
export const withTiers = (listed: readonly McpTool[], now: readonly McpTool[]): McpTool[] =>
  listed.map(tool => ({ ...tool, tier: now.find(item => item.name === tool.name)?.tier ?? 'ask' }));

export function callTool(server: Connection, reach: Reach, name: string, args: Record<string, unknown>): Promise<{ text: string; error: boolean }> {
  return using(server, reach, async session => resultText(await session.request('tools/call', { name, arguments: args })));
}
