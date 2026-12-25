// Runs one Codex turn inside the project's persistent container through the
// container's `codex app-server` (JSON-RPC over stdio), the protocol Codex's own
// clients use: thread/start or thread/resume, then turn/start; a message sent
// while the turn runs goes into it with turn/steer (插话), and turn/interrupt
// stops it. Codex's own sandbox is off (danger-full-access, no approvals): it
// needs bubblewrap, which cannot create its user namespace in a container, so
// every command would fail; the container is the boundary. Images as localImage
// inputs. Thread items are translated into the shared stream-json events.
//
// 固定规矩 (fixed-rules.ts) hold here as in Claude: Codex runs guard-hook.js before every tool call (a PreToolUse
// hook given as a config override of this app-server and trusted alone), and a call the rules name waits for the
// person (guard.ts).
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { Command } from './control.js';
import { codexGuardOverrides, Holds, startGuard } from './guard.js';
import { AGENT_SERVER, startAgentTools } from './agent-tools.js';
import { attachments, fileDeliveryHint, withPaths, emit, errorMessage, list, MACHINE_CALL_SECONDS, MACHINE_SERVER, object, openMailbox, pumpCommands, runMain, str, system, takeHelper, writeState, type BaseSpec, type Json } from './worker-kit.js';

function text(type: 'text' | 'thinking', value: string, id: string): void {
  if (!value) return;
  emit('stream_event', { event: { type: 'message_start', message: { id } } });
  emit('stream_event', { event: { type: 'content_block_delta', index: 0, delta: { type: type + '_delta', [type]: value } } });
  emit('stream_event', { event: { type: 'message_stop' } });
  emit('assistant', { message: { id, content: [{ type, [type]: value }] } });
}

function toolUse(id: string, name: string, input: Json): void {
  emit('assistant', { message: { content: [{ type: 'tool_use', id, name, input }] } });
}

function toolResult(id: string, content: string, isError: boolean): void {
  emit('user', { message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
}

const started = new Set<string>();

/** A thread item's tool row: its name and input as the shared events show them; `undefined` for an item that is not a tool. */
function tool(item: Json): { name: string; input: Json } | undefined {
  switch (item.type) {
    case 'commandExecution': return { name: 'Shell', input: { command: item.command } };
    case 'fileChange': return { name: 'Edit files', input: { changes: item.changes } };
    case 'webSearch': return { name: 'Web search', input: { query: item.query } };
    case 'mcpToolCall': return { name: [str(item.server), str(item.tool)].filter(Boolean).join(' · ') || 'MCP tool', input: { arguments: item.arguments } };
    case 'dynamicToolCall': return { name: str(item.tool) || 'Tool', input: { arguments: item.arguments } };
    default: return undefined;
  }
}

/** Questions Codex asked in a message (its `request_user_input_async`): the message's own words, and each question with its choices (none: answered in words). */
export interface CodexAsk { readonly id: string; readonly text: string; readonly questions: readonly { readonly title: string; readonly options: readonly string[] }[] }

/**
 * Translates one app-server notification of the running turn (`turnId`; another turn's are ignored). Returns
 * `{ failure }` for an error Codex will not retry, `{ end }` when the turn completed, and `{ ask }` for a message that
 * carries questions: it is not written out here, the card shows them (the caller writes it out if nobody answers).
 */
export function translate(spec: BaseSpec, method: string, params: Json, turnId: string): { failure?: string; end?: Json; ask?: CodexAsk } {
  if (method === 'thread/started') {
    const id = str(object(params.thread).id);
    if (id) system(spec, 'coderfleet_session', { session_id: id });
    return {};
  }
  if (params.turnId !== undefined && params.turnId !== turnId) return {};
  if (method === 'error') return params.willRetry === true ? {} : { failure: str(object(params.error).message) || 'Codex reported an error' };
  if (method === 'turn/completed') {
    const turn = object(params.turn);
    return turn.id === turnId ? { end: turn } : {};
  }
  if (method !== 'item/started' && method !== 'item/completed') return {};
  const item = object(params.item);
  const id = str(item.id);
  const completed = method === 'item/completed';
  if (item.type === 'agentMessage') {
    if (!completed) return {};
    // Answers come back by the question's words, so two questions cannot share them.
    const titles = new Set<string>();
    const questions = list(item.questions).filter(question => str(question.title).trim()).map(question => {
      let title = str(question.title);
      for (let copy = 2; titles.has(title); copy += 1) title = str(question.title) + ' (' + copy + ')';
      titles.add(title);
      return { title, options: Array.isArray(question.options) ? question.options.filter((option): option is string => typeof option === 'string') : [] };
    });
    if (questions.length) return { ask: { id, text: str(item.text), questions } };
    text('text', str(item.text), id);
    return {};
  }
  if (item.type === 'reasoning') {
    const parts = [...(Array.isArray(item.summary) ? item.summary : []), ...(Array.isArray(item.content) ? item.content : [])].filter((part): part is string => typeof part === 'string');
    if (completed) text('thinking', parts.join('\n\n'), id);
    return {};
  }
  const row = tool(item);
  if (!row) return {};
  if (!started.has(id)) { started.add(id); toolUse(id, row.name, row.input); }
  if (completed) {
    const failed = item.status === 'failed' || item.status === 'declined' || (typeof item.exitCode === 'number' && item.exitCode !== 0) || item.success === false;
    const output = item.aggregatedOutput ?? item.result ?? item.error ?? item.contentItems ?? '';
    toolResult(id, typeof output === 'string' ? output : JSON.stringify(output), failed);
  }
  return {};
}

export interface CodexSpec extends BaseSpec { vendor_directory: string }

function codexPath(): string {
  try { return execFileSync('bash', ['-lc', 'command -v codex'], { encoding: 'utf8', timeout: 10_000 }).trim(); }
  catch (error) {
    // A failed fork or a timeout cannot tell us whether the CLI is installed.
    if ((error as {status?:number}).status !== 1 || /Resource temporarily unavailable|EAGAIN/i.test(String(error))) throw error;
    throw new Error('Codex CLI is not installed in this container');
  }
}

const RPC_TIMEOUT = 60_000;
/** How long an interrupted turn may take to settle before the app-server is stopped anyway. */
const INTERRUPT_GRACE = 5_000;

/** `codex app-server` over stdio: requests with their answers, notifications to `notify`, and its last words on stderr. */
class AppServer {
  private sequence = 0;
  private readonly pending = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
  private stderr = '';
  public readonly exited: Promise<void>;
  public failure?: Error;

  public constructor(private readonly child: ChildProcessWithoutNullStreams, notify: (method: string, params: Json) => void) {
    child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-4000); });
    child.stdin.on('error', error => this.fail(error));
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      let message: Json;
      try { message = object(JSON.parse(line)); } catch { return; }
      const method = str(message.method);
      if (method && message.id !== undefined) {
        // Codex asks the client (approvals, questions): with approvals off none should come; whatever does is refused.
        this.write({ id: message.id, error: { code: -32601, message: 'CoderFleet does not answer ' + method } });
        return;
      }
      if (method) { notify(method, object(message.params)); return; }
      const waiter = typeof message.id === 'number' ? this.pending.get(message.id) : undefined;
      if (!waiter) return;
      this.pending.delete(message.id as number);
      if (message.error) waiter.reject(new Error(str(object(message.error).message) || 'Codex refused the request'));
      else waiter.resolve(object(message.result));
    });
    // `close`, not `exit`: the turn's last lines are read before the app-server counts as gone.
    this.exited = new Promise(resolve => child.once('close', code => {
      const said = this.stderr.split('\n').filter(item => item.trim() && !/\bWARN|bubblewrap|refresh available models/i.test(item)).slice(-3).join('\n');
      this.fail(new Error('Codex app-server exited (' + code + ')' + (said ? ': ' + said : '')));
      resolve();
    }));
  }

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    for (const waiter of this.pending.values()) waiter.reject(this.failure);
    this.pending.clear();
  }

  private write(message: Json): void { if (!this.failure) this.child.stdin.write(JSON.stringify(message) + '\n'); }

  public notify(method: string, params: Json = {}): void { this.write({ method, params }); }

  public request(method: string, params: Json, timeout = RPC_TIMEOUT): Promise<Json> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.sequence;
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(method + ' timed out')); }, timeout);
      this.pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      this.write({ id, method, params });
    });
  }

  public async close(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 2_000);
    this.child.kill('SIGTERM');
    await this.exited;
    clearTimeout(timer);
  }
}

/** A message's inputs: images as localImage inputs, other files as paths in the text. */
function inputs(cwd: string, text: string, uploads: readonly string[] | undefined): Json[] {
  const files = attachments(cwd, uploads);
  const images = files.filter(file => file.kind === 'image');
  const prompt = withPaths(text, files.filter(file => file.kind !== 'image'));
  return [...(prompt ? [{ type: 'text', text: prompt }] : []), ...images.map(image => ({ type: 'localImage', path: image.path }))];
}

export async function runCodex(spec: CodexSpec): Promise<number> {
  const helper = takeHelper();
  // CoderFleet's own tools (定时 of the project; close_branch in a branch the user opened): not for a read-only turn.
  const tools = spec.read_only ? undefined : await startAgentTools(spec.task_id, spec.close_branch === true);
  const mailbox = openMailbox(spec);
  writeState(spec);
  let interrupted = false;
  let server: AppServer | undefined;
  let threadId = '';
  let turnId = '';
  let ended = false;
  let sessionSeen = Boolean(spec.session_id);
  let finish: (turn: Json) => void = () => undefined;
  const end = new Promise<Json>(resolve => { finish = resolve; });
  // Held calls waiting for approval: their card takes the place of a question's, whose questions then stay as text.
  let holding = 0;
  const holds = new Holds(spec.permission_timeout, (subtype, fields) => {
    if (subtype === 'coderfleet_permission_pending') { holding += 1; closeAsk('cancelled'); }
    else if (subtype === 'coderfleet_permission_closed') holding -= 1;
    system(spec, subtype, fields);
  });
  // Codex's questions wait as a card. It does not wait on the card itself: it stays in the turn (sleeping) until a
  // message comes into it, so the answers go in as one (turn/steer), and so does anything the person types instead.
  let asked: (CodexAsk & { key: string; timer: NodeJS.Timeout; written?: boolean }) | undefined;
  type Asked = NonNullable<typeof asked>;
  /** Takes the waiting card off, for the one who settles it: the turn may end before a message into it is confirmed, and must not settle it too. */
  const takeAsk = (): Asked | undefined => {
    const ask = asked;
    asked = undefined;
    if (ask) clearTimeout(ask.timer);
    return ask;
  };
  const settleAsk = (ask: Asked | undefined, status: 'answered' | 'timed_out' | 'cancelled'): void => {
    if (!ask) return;
    system(spec, 'coderfleet_question_closed', { tool_call_id: ask.key, status });
    writeAsk(ask);
  };
  /**
   * Once the card is gone the questions stay in the conversation as Codex wrote them: what the answer under them
   * answers, or, unanswered, what can still be answered in words. Written before an answer is sent, so that what
   * Codex says to it comes after.
   */
  const writeAsk = (ask: Asked | undefined): void => {
    if (!ask || ask.written) return;
    ask.written = true;
    text('text', ask.text, ask.id);
  };
  const closeAsk = (status: 'timed_out' | 'cancelled'): void => settleAsk(takeAsk(), status);
  const showAsk = (ask: CodexAsk): void => {
    closeAsk('cancelled');
    // A turn shows one card. While a held call waits for approval, or the turn is stopping, the questions are only written out.
    if (holding || interrupted) { text('text', ask.text, ask.id); return; }
    const key = randomUUID().replaceAll('-', '');
    asked = { ...ask, key, timer: setTimeout(() => closeAsk('timed_out'), spec.permission_timeout * 1000) };
    system(spec, 'coderfleet_question_pending', {
      tool_call_id: key, at: new Date().toISOString(), deadline: new Date(Date.now() + spec.permission_timeout * 1000).toISOString(),
      questions: ask.questions.map(question => ({ question: question.title, header: '', multiSelect: false, options: question.options.map(label => ({ label, description: '' })) })),
    });
  };
  const interrupt = (): void => {
    if (!server || !threadId || !turnId || ended) return;
    server.request('turn/interrupt', { threadId, turnId }).catch(() => undefined);
  };
  const stop = (): void => {
    if (interrupted) return;
    interrupted = true;
    holds.stop();
    closeAsk('cancelled');
    system(spec, 'coderfleet_interrupted');
    interrupt();
    // A turn that does not settle in time ends with its app-server.
    setTimeout(() => finish({ status: 'interrupted' }), INTERRUPT_GRACE).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const steer = async (command: Command): Promise<void> => {
    const payload = command.payload;
    const text = payload.text;
    const images = payload.images ?? [];
    if (!server || !turnId || ended || interrupted) { mailbox.acknowledge(command.id, undefined, 'The turn is finishing; send it as a new message'); return; }
    if (typeof text !== 'string' || !Array.isArray(images) || !images.every(item => typeof item === 'string') || (!text.trim() && !images.length)) {
      mailbox.acknowledge(command.id, undefined, 'A non-empty message is required');
      return;
    }
    // What the person typed is their answer to a card that waits.
    const ask = takeAsk();
    writeAsk(ask);
    try {
      await server.request('turn/steer', { threadId, expectedTurnId: turnId, input: inputs(spec.cwd, text, images as string[]) });
      settleAsk(ask, 'answered');
      system(spec, 'coderfleet_message_accepted', { request_id: command.id, text, images, at: new Date().toISOString() });
      mailbox.acknowledge(command.id, { queued_in_sdk: true });
    } catch (error) {
      // Not delivered: the card still waits (unless the turn ended, or another question came meanwhile).
      if (ask && !asked && !ended && !interrupted) asked = { ...ask, timer: setTimeout(() => closeAsk('timed_out'), spec.permission_timeout * 1000) };
      else settleAsk(ask, 'cancelled');
      mailbox.acknowledge(command.id, undefined, errorMessage(error));
    }
  };
  /** A card's answers, into the turn as the person's message: each question with what was answered. */
  const answer = async (command: Command): Promise<void> => {
    const answers = object(command.payload.answers);
    if (!asked || asked.key !== command.payload.tool_call_id || !server || ended || interrupted) { mailbox.acknowledge(command.id, undefined, 'This question is no longer pending'); return; }
    const said = asked.questions.filter(question => str(answers[question.title]).trim()).map(question => question.title + ' → ' + str(answers[question.title]).trim()).join('\n');
    const ask = takeAsk();
    // An answer cannot be sent twice (its command has one identity): one that answers nothing takes the card with it.
    if (!said) { settleAsk(ask, 'cancelled'); mailbox.acknowledge(command.id, undefined, 'Answer the question first'); return; }
    writeAsk(ask);
    try {
      await server.request('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text: said }] });
      settleAsk(ask, 'answered');
      system(spec, 'coderfleet_message_accepted', { request_id: command.id, text: said, images: [], at: new Date().toISOString() });
      mailbox.acknowledge(command.id);
    } catch (error) {
      // An answer cannot be sent twice (its command has one identity): the card goes, and the questions stay to be answered in words.
      settleAsk(ask, 'cancelled');
      mailbox.acknowledge(command.id, undefined, errorMessage(error));
    }
  };
  const handle = async (command: Command): Promise<void> => {
    if (command.kind === 'ping') mailbox.acknowledge(command.id, { connected: true });
    else if (command.kind === 'interrupt') { stop(); mailbox.acknowledge(command.id, { interrupted: true }); }
    else if (command.kind === 'message') await steer(command);
    else if (command.kind === 'answer') await answer(command);
    else if (command.kind === 'approval') {
      const payload = command.payload;
      const decision = payload.decision;
      if (decision !== 'allow' && decision !== 'deny') mailbox.acknowledge(command.id, undefined, 'Invalid decision');
      else if (holds.answer(str(payload.tool_call_id), decision === 'allow', str(payload.message))) mailbox.acknowledge(command.id);
      else mailbox.acknowledge(command.id, undefined, 'This approval is no longer pending');
    } else mailbox.acknowledge(command.id, undefined, 'Command is unavailable for this Codex turn');
  };
  let pump: ReturnType<typeof pumpCommands> | undefined;
  let failure: string | undefined;
  let guard: Awaited<ReturnType<typeof startGuard>> | undefined;
  try {
    guard = await startGuard(spec.cwd, Boolean(helper), holds.hold);
    const executable = codexPath();
    // Raw `-c` strings: a structured config would split the trust key (a path with dots) at its dots.
    const guarded = await codexGuardOverrides(executable, spec.cwd, guard.socket, spec.permission_timeout);
    const child = spawn(executable, ['app-server', ...guarded.flatMap(override => ['-c', override])], { cwd: spec.cwd, stdio: ['pipe', 'pipe', 'pipe'] }) as unknown as ChildProcessWithoutNullStreams;
    await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    const take = (method: string, params: Json): void => {
      if (method === 'thread/started') sessionSeen = true;
      const step = translate(spec, method, params, turnId);
      if (step.failure) failure = step.failure;
      if (step.ask) showAsk(step.ask);
      if (step.end) { closeAsk('cancelled'); ended = true; finish(step.end); }
    };
    // A turn's notifications can come in the same read as turn/start's answer, before its ID is known: they wait for it.
    const early: [string, Json][] = [];
    const app = new AppServer(child, (method, params) => {
      if (!turnId && (params.turnId !== undefined || params.turn !== undefined)) early.push([method, params]);
      else take(method, params);
    });
    server = app;
    await app.request('initialize', { clientInfo: { name: 'coderfleet', title: 'CoderFleet', version: '1' } });
    app.notify('initialized');
    // The machine helper as an MCP server, in this thread's config: the token reaches neither the environment
    // Codex hands to its commands nor the process list. The guard leaves its tools to the helper's own rules.
    // CoderFleet's own tools likewise, on the container's loopback.
    const servers: Json = {
      ...(helper ? { [MACHINE_SERVER]: { url: helper.url, http_headers: { Authorization: 'Bearer ' + helper.token }, tool_timeout_sec: MACHINE_CALL_SECONDS } } : {}),
      ...(tools ? { [AGENT_SERVER]: { url: tools.url, http_headers: { Authorization: 'Bearer ' + tools.token } } } : {}),
    };
    const machine = Object.keys(servers).length ? { mcp_servers: servers } : undefined;
    // A read-only turn has no sandbox to hold it to that either: its prompt says so.
    const sandboxMode = 'danger-full-access';
    const options: Json = { cwd: spec.cwd, sandbox: sandboxMode, approvalPolicy: 'never', ...(spec.model ? { model: spec.model } : {}), ...(machine ? { config: machine } : {}) };
    const hint = fileDeliveryHint(spec);
    if (hint) {
      // developerInstructions overrides the configured value on both thread/start and thread/resume.
      const { config } = await app.request('config/read', { cwd: spec.cwd, includeLayers: false });
      options.developerInstructions = [str(object(config).developer_instructions), hint].filter(Boolean).join('\n\n');
    }
    const input = inputs(spec.cwd, spec.prompt, spec.images);
    const fork = Boolean(spec.fork_session && spec.session_id);
    const thread = object((await app.request(
      fork ? 'thread/fork' : spec.session_id ? 'thread/resume' : 'thread/start',
      fork
        ? { threadId: spec.session_id, ...(spec.resume_session_at ? { lastTurnId: spec.resume_session_at } : {}), excludeTurns: true, ...options }
        : spec.session_id ? { threadId: spec.session_id, ...options } : options,
    )).thread);
    threadId = str(thread.id) || (fork ? '' : spec.session_id);
    if (!threadId || (fork && threadId === spec.session_id)) throw new Error(fork ? 'Codex returned no new thread ID on fork' : 'Codex returned no thread ID');
    // Announce the thread immediately: a resumed thread keeps its saved ID, and a forked thread
    // records its new ID before turn/start so an early failure or cancel never forks twice.
    if (fork || spec.session_id) {
      sessionSeen = true;
      system(spec, 'coderfleet_session', { session_id: threadId });
    }
    mailbox.publish('accepting');
    system(spec, 'coderfleet_backend', { execution_backend: 'app-server' });
    system(spec, 'coderfleet_control_ready', { capabilities: ['approval', 'answer', 'interrupt', 'message'], permission_mode: sandboxMode });
    pump = pumpCommands(spec, mailbox, handle);
    turnId = str(object((await app.request('turn/start', { threadId, input })).turn).id);
    if (!turnId) throw new Error('Codex returned no turn ID');
    system(spec, 'coderfleet_fork_point', { point: turnId });
    for (const [method, params] of early.splice(0)) take(method, params);
    if (interrupted) interrupt();
    const turn = await Promise.race([end, app.exited.then(() => { throw app.failure; })]);
    // A new thread is announced by thread/started; should Codex not say so, its ID from thread/start is kept.
    if (!sessionSeen) system(spec, 'coderfleet_session', { session_id: threadId });
    if (interrupted || turn.status === 'interrupted') return 143;
    if (turn.status === 'failed') throw new Error(str(object(turn.error).message) || failure || 'Codex turn failed');
    if (failure) throw new Error(failure);
    return 0;
  } catch (error) {
    if (interrupted) return 143;
    emit('error', { message: failure || errorMessage(error) });
    return 1;
  } finally {
    holds.stop();
    closeAsk('cancelled');
    guard?.close();
    pump?.stop();
    await pump?.done.catch(() => undefined);
    await server?.close();
    mailbox.close();
  }
}

await runMain(import.meta.url, runCodex);
