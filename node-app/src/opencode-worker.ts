// Runs one OpenCode turn inside the project's persistent container with the
// official OpenCode SDK (@opencode-ai/sdk): the worker starts `opencode serve`
// on loopback, sends the prompt through the SDK client and follows the
// server's event stream. Tool approvals (permission.asked / permission.updated)
// go through the control mailbox. Events are translated into the shared
// stream-json events.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Command } from './control.js';
import { attachments, fileDeliveryHint, withPaths, emit, errorMessage, list, object, openMailbox, pumpCommands, runMain, str, system, writeState, type BaseSpec, type Json } from './worker-kit.js';

export interface OpencodeSpec extends BaseSpec { vendor_directory: string; project_id?: string }

interface Result { data?: unknown; error?: unknown; response?: { status: number } }
interface OpencodeClient {
  session: {
    create(options: Json): Promise<Result>;
    get(options: Json): Promise<Result>;
    prompt(options: Json): Promise<Result>;
    abort(options: Json): Promise<Result>;
  };
  event: { subscribe(options?: Json): Promise<{ stream: AsyncIterable<Json> }> };
  postSessionIdPermissionsPermissionId(options: Json): Promise<Result>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

// Bind retrieval to the selected project and the turn's actual worktree. Never let the
// model supply an arbitrary directory. Keep the session JSON out of MCP config and argv.
function configureAugment(spec: OpencodeSpec, env: NodeJS.ProcessEnv): (() => void) | undefined {
  const projects = env.CODERFLEET_AUGMENT_PROJECTS?.split(',').map(name => name.trim());
  const auth = env.AUGMENT_SESSION_AUTH;
  delete env.CODERFLEET_AUGMENT_PROJECTS;
  delete env.AUGMENT_SESSION_AUTH;
  if (!spec.project_id || !projects?.includes(spec.project_id)) return;
  let config: Json;
  try {
    if (!auth || !Object.keys(object(JSON.parse(auth))).length) throw new Error();
  } catch { throw new Error('Augment 需要有效的 AUGMENT_SESSION_AUTH 会话 JSON'); }
  try {
    config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
    if (object(config) !== config || (config.mcp !== undefined && object(config.mcp) !== config.mcp)) throw new Error();
  } catch { throw new Error('请检查 OPENCODE_CONFIG_CONTENT 的 JSON 配置'); }
  const name = 'augment-context-engine';
  const mcp = object(config.mcp);
  if (name in mcp) throw new Error('已有 augment-context-engine 配置，请勿重复开启');
  const directory = mkdtempSync(join(tmpdir(), 'cf-augment-'));
  const cleanup = (): void => rmSync(directory, { recursive: true, force: true });
  try {
    const path = join(directory, 'session.json');
    writeFileSync(path, auth, { mode: 0o600 });
    const command = ['auggie', '--mcp', '--workspace-root', spec.cwd, '--no-discover-workspaces',
      '--augment-session-json', path, '--augment-cache-dir', join(env.XDG_CACHE_HOME || directory, 'augment', spec.project_id)];
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...config, mcp: { ...mcp, [name]: { type: 'local', command, enabled: true } } });
    return cleanup;
  } catch (error) { cleanup(); throw error; }
}

/**
 * Starts `opencode serve` on a free loopback port and resolves to its URL.
 * (`--port=0` falls back to 4096, which concurrent turns in one container would share.)
 */
async function startServer(cwd: string, env: NodeJS.ProcessEnv): Promise<{ url: string; child: ChildProcess }> {
  const port = await freePort();
  return new Promise((resolve, reject) => {
    const child = spawn('opencode', ['serve', '--hostname=127.0.0.1', '--port=' + port], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('OpenCode server did not start: ' + output.slice(-500))); }, 30_000);
    const read = (chunk: Buffer): void => {
      output += String(chunk);
      const match = /opencode server listening on\s+(https?:\/\/\S+)/.exec(output);
      if (match) { clearTimeout(timer); resolve({ url: match[1] as string, child }); }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', chunk => { output += String(chunk); process.stderr.write(chunk); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('OpenCode server exited (' + code + '): ' + output.slice(-500))); });
  });
}

function errorText(value: unknown): string {
  const error = object(value);
  return str(object(error.data).message) || str(error.message) || str(error.name) || (value ? JSON.stringify(value).slice(0, 300) : '');
}

export async function runOpencode(spec: OpencodeSpec): Promise<number> {
  const mailbox = openMailbox(spec);
  writeState(spec);
  let interrupted = false;
  let cleanup: (() => void) | undefined;
  let server: ChildProcess | undefined;
  let client: OpencodeClient | undefined;
  let sessionId = '';
  const pending = new Map<string, true>();
  const stop = (): void => {
    if (interrupted) return;
    interrupted = true;
    system(spec, 'coderfleet_interrupted');
    for (const id of pending.keys()) system(spec, 'coderfleet_permission_closed', { tool_call_id: id, status: 'cancelled' });
    pending.clear();
    if (client && sessionId) void client.session.abort({ path: { id: sessionId } }).catch(() => undefined);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const handle = async (command: Command): Promise<void> => {
    const payload = command.payload;
    if (command.kind === 'ping') mailbox.acknowledge(command.id, { connected: true });
    else if (command.kind === 'interrupt') { stop(); mailbox.acknowledge(command.id, { interrupted: true }); }
    else if (command.kind === 'approval' && client && pending.has(str(payload.tool_call_id))) {
      const id = str(payload.tool_call_id);
      const reply = await client.postSessionIdPermissionsPermissionId({
        path: { id: sessionId, permissionID: id }, body: { response: payload.decision === 'allow' ? 'once' : 'reject' },
      });
      if (reply.error) { mailbox.acknowledge(command.id, undefined, 'OpenCode rejected the reply: ' + errorText(reply.error)); return; }
      pending.delete(id);
      system(spec, 'coderfleet_permission_closed', { tool_call_id: id, status: payload.decision === 'allow' ? 'approved' : 'denied' });
      mailbox.acknowledge(command.id);
    } else mailbox.acknowledge(command.id, undefined, 'Command is unavailable for this OpenCode turn');
  };
  let pump: ReturnType<typeof pumpCommands> | undefined;
  try {
    const sdk = await import(pathToFileURL(join(spec.vendor_directory, 'opencode-sdk', 'client.js')).href) as {
      createOpencodeClient(options: Json): OpencodeClient;
    };
    const env = { ...process.env };
    cleanup = configureAugment(spec, env);
    const started = await startServer(spec.cwd, env);
    server = started.child;
    client = sdk.createOpencodeClient({ baseUrl: started.url, directory: spec.cwd });
    const opencode = client;
    if (spec.session_id) {
      const existing = await opencode.session.get({ path: { id: spec.session_id } });
      if (existing.error || !object(existing.data).id) throw new Error('OpenCode cannot find the saved session ' + spec.session_id);
      sessionId = spec.session_id;
    } else {
      const created = await opencode.session.create({ body: {} });
      sessionId = str(object(created.data).id);
      if (!sessionId) throw new Error('OpenCode did not create a session: ' + errorText(created.error));
    }
    system(spec, 'coderfleet_backend', { execution_backend: 'sdk' });
    system(spec, 'coderfleet_session', { session_id: sessionId });

    // Follow the event stream for this session.
    const assistantMessages = new Set<string>();
    const partKinds = new Map<string, string>();
    const textSoFar = new Map<string, string>();
    const toolsSeen = new Set<string>();
    const events = await opencode.event.subscribe();
    const follow = (async () => {
      for await (const raw of events.stream) {
        const event = object(raw);
        const properties = object(event.properties);
        const type = str(event.type);
        if (type === 'message.updated') {
          const info = object(properties.info);
          if (info.sessionID === sessionId && info.role === 'assistant') assistantMessages.add(str(info.id));
        } else if (type === 'message.part.updated') {
          const part = object(properties.part);
          if (part.sessionID !== sessionId) continue;
          partKinds.set(str(part.id), str(part.type));
          if (part.type === 'tool') {
            const id = str(part.callID) || str(part.id);
            const state = object(part.state);
            // A pending call has no input yet; wait for it so the row can show what it does.
            const ready = state.status !== 'pending' || Object.keys(object(state.input)).length > 0;
            if (ready && !toolsSeen.has(id)) {
              toolsSeen.add(id);
              emit('assistant', { message: { content: [{ type: 'tool_use', id, name: str(part.tool) || 'tool', input: object(state.input) }] } });
            }
            if (state.status === 'completed' || state.status === 'error') {
              emit('user', { message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: state.status === 'error',
                content: str(state.output) || str(state.error) }] } });
            }
          } else if (part.type === 'text' && assistantMessages.has(str(part.messageID)) && typeof part.text === 'string') {
            // A full snapshot: emit only what the deltas have not delivered yet.
            const previous = textSoFar.get(str(part.id)) ?? '';
            if (part.text.startsWith(previous) && part.text.length > previous.length) {
              const delta = part.text.slice(previous.length);
              textSoFar.set(str(part.id), part.text);
              emit('stream_event', { event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } } });
            }
          }
        } else if (type === 'message.part.delta') {
          if (properties.sessionID !== sessionId || properties.field !== 'text') continue;
          if (partKinds.get(str(properties.partID)) !== 'text' || !assistantMessages.has(str(properties.messageID))) continue;
          const delta = str(properties.delta);
          textSoFar.set(str(properties.partID), (textSoFar.get(str(properties.partID)) ?? '') + delta);
          emit('stream_event', { event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } } });
        } else if (type === 'permission.asked' || type === 'permission.updated') {
          if (properties.sessionID !== sessionId || interrupted) continue;
          const id = str(properties.id);
          const tool = object(properties.tool);
          if (spec.auto) {
            // Auto mode (Python: --dangerously-skip-permissions): approve without asking.
            void opencode.postSessionIdPermissionsPermissionId({ path: { id: sessionId, permissionID: id }, body: { response: 'once' } }).catch(() => undefined);
            continue;
          }
          pending.set(id, true);
          system(spec, 'coderfleet_permission_pending', {
            tool_call_id: id, tool_use_id: str(tool.callID) || str(properties.callID),
            tool_name: str(properties.permission) || str(properties.type) || str(properties.title) || 'Tool',
            tool_input: { patterns: properties.patterns ?? properties.pattern, metadata: properties.metadata, title: properties.title },
            can_allow: true, at: new Date().toISOString(), deadline: new Date(Date.now() + spec.permission_timeout * 1000).toISOString(),
          });
        } else if (type === 'permission.replied') {
          const id = str(properties.requestID) || str(properties.permissionID);
          if (pending.delete(id)) system(spec, 'coderfleet_permission_closed', { tool_call_id: id, status: properties.reply === 'reject' || properties.response === 'reject' ? 'denied' : 'approved' });
        }
      }
    })().catch(() => undefined);

    mailbox.publish('accepting');
    system(spec, 'coderfleet_control_ready', { capabilities: ['approval', 'interrupt'], permission_mode: spec.auto ? 'auto' : 'default' });
    pump = pumpCommands(spec, mailbox, handle);
    const files = attachments(spec.cwd, spec.images);
    const [providerID, ...rest] = spec.model.split('/');
    const model = spec.model && rest.length ? { providerID, modelID: rest.join('/') } : undefined;
    const result = await opencode.session.prompt({
      path: { id: sessionId }, body: { system: fileDeliveryHint(spec), ...(model ? { model } : {}), parts: [
        ...(spec.prompt || files.some(file => file.kind === 'file') ? [{ type: 'text', text: withPaths(spec.prompt, files.filter(file => file.kind === 'file')) }] : []),
        ...files.filter(file => file.kind !== 'file').map(file => ({ type: 'file', mime: file.mime, filename: file.path.split('/').pop(), url: 'data:' + file.mime + ';base64,' + file.data() })),
      ] },
    });
    // Let the stream deliver the final part updates before closing.
    await new Promise(resolve => setTimeout(resolve, 300));
    const info = object(object(result.data).info);
    for (const part of list(object(result.data).parts)) {
      if (part.type !== 'text' || typeof part.text !== 'string') continue;
      const previous = textSoFar.get(str(part.id)) ?? '';
      if (part.text.startsWith(previous) && part.text.length > previous.length) {
        emit('stream_event', { event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part.text.slice(previous.length) } } });
      }
    }
    void follow;
    if (interrupted) return 143;
    const failure = result.error ? errorText(result.error) : info.error ? errorText(info.error) : '';
    if (failure) throw new Error(failure);
    return 0;
  } catch (error) {
    if (interrupted) return 143;
    emit('error', { message: errorMessage(error) });
    return 1;
  } finally {
    pump?.stop();
    await pump?.done.catch(() => undefined);
    mailbox.close();
    server?.kill();
    cleanup?.();
  }
}

await runMain(import.meta.url, runOpencode);
