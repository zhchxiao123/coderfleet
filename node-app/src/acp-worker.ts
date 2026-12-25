// Runs one Agent Client Protocol (ACP) turn inside the project's persistent
// container, for every CLI that speaks ACP over stdio: Antigravity (`agy acp`),
// Kimi Code (`kimi acp`), DeepSeek Harness (`dsh --profile acp`), Grok (`grok agent stdio`), Kiro V3 and Hermes ACP.
// Port of coderfleet/data/scripts/coderfleet_antigravity_worker.py: same task
// specification, same stream-json events on stdout, same control mailbox and
// exit codes (0 done, 143 interrupted, 1 failed). Only Node built-ins may be
// imported: the host copies this file into the project's .coderfleet-tasks.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync, watch, type FSWatcher } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Command, ControlMailbox } from './control.js';
import { GUARD_HOOK, GUARD_HOOK_ENV, GUARD_SOCKET_ENV, installAgentHook, startGuard, type GuardCall, type Verdict } from './guard.js';
import { AGENT_SERVER, isAgentTool, startAgentTools, takeToolResult, type AgentTools } from './agent-tools.js';
import { attachments, fileDeliveryHint, emit, errorMessage, isMachineTool, list, MACHINE_SERVER, object, openMailbox, runMain, str, takeHelper, withPaths, writeState, type BaseSpec, type HelperConnection, type Json } from './worker-kit.js';

export const AGY_VERSION = '1.6.4';

/** How each ACP agent is started and configured. */
interface HarnessRoute { id: string; api: string; baseURL: string; model: string; models: string[] }
export interface AcpAgent {
  readonly route?: HarnessRoute;
  readonly label: string;
  readonly command: readonly string[];
  /** Exact CLI version this integration was accepted with, when pinned. */
  readonly version?: { readonly command: readonly string[]; readonly expected: string };
  /** Antigravity must run in its manual-approval mode; others use it when offered. */
  readonly requireDefaultMode: boolean;
  /** Environment-variable authentication: the variable and, if needed, the ACP auth method. */
  readonly envAuth?: { readonly variable: string; readonly method?: string };
  /**
   * The tool an approval request is for, read where this agent itself puts it (never from the
   * model's arguments of another tool): it decides whether the request is a machine-helper call.
   */
  readonly toolName?: (toolCall: Json) => string;
  /**
   * Where the agent reads its hooks (the account's directory in the container), for agents that hold 固定规矩
   * through a PreToolUse hook (guard.ts); without one the rules are not kept, so the agent gets no auto mode
   * nobody asked for (tasks.ts AUTO_KEEPS_FIXED_RULES).
   */
  readonly guardHome?: (env: NodeJS.ProcessEnv) => string;
  /**
   * The agent asks its questions as ACP forms (`elicitation/create`) when the client takes them: they show as a
   * question card. Set only for an agent this was recorded with; the others ask in their text.
   */
  readonly forms?: boolean;
  /**
   * How a message sent while the turn runs goes into it (插话), for an agent this was recorded with; without one it
   * waits and runs as the next turn. `prompt`: another `session/prompt` on the session, which the agent takes into the
   * running turn, answering the earlier prompt `end_turn` at once (Antigravity 1.5.15). `interject`: Grok's
   * `_x.ai/interject`, text only; one that arrives after the turn ended runs as a turn of Grok's own (Grok 2.0.9).
   */
  readonly steer?: 'prompt' | 'interject';
  /**
   * How a forked conversation's first turn branches from its source session:
   * - `acp`: standard ACP `session/fork` (advertised via `sessionCapabilities.fork`; Antigravity 1.6.4+ honors `_meta.jetbrains.air.fork.messageId`).
   * - `grok`: Grok's `_x.ai/session/fork`, followed by `session/resume` on the new session ID (Grok 2.0.21).
   */
  readonly fork?: 'acp' | 'grok';
}

export const ACP_AGENTS: Readonly<Record<string, AcpAgent>> = {
  hermes: { label: 'Hermes ACP', command: ['hermes-acp'], requireDefaultMode: true },
  kiro: { label: 'Kiro V3', command: ['kiro-cli', 'acp', '--agent-engine=v3', '--workspace-trust=untrusted'], requireDefaultMode: false },
  antigravity: {
    label: 'Antigravity', command: ['agy', 'acp'], version: { command: ['agy', '--version'], expected: AGY_VERSION },
    requireDefaultMode: true, envAuth: { variable: 'GEMINI_API_KEY', method: 'gemini-api-key' },
    toolName: toolCall => str(toolCall.name),
    guardHome: env => join(env.HOME || homedir(), '.gemini'),
    forms: true, steer: 'prompt', fork: 'acp',
  },
  dsh: {
    label: 'DeepSeek Harness', command: ['dsh', '--profile', 'acp'], requireDefaultMode: false,
    version: { command: ['dsh', '--version'], expected: '0.3.0-rc.2' },
    envAuth: { variable: 'DEEPSEEK_API_KEY' },
  },
  kimi: { label: 'Kimi Code', command: ['kimi', 'acp'], requireDefaultMode: false },
  grok: {
    label: 'Grok', command: ['grok', '--no-auto-update', 'agent', 'stdio'], requireDefaultMode: false,
    // Grok calls every MCP tool through its own `use_tool`, which names the tool in its input.
    toolName: toolCall => str(toolCall.title) === 'use_tool' ? str(object(toolCall.rawInput).tool_name) : '',
    guardHome: env => env.GROK_HOME || join(env.HOME || homedir(), '.grok'),
    steer: 'interject', fork: 'grok',
  },
};
const RPC_TIMEOUT = 30_000;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

type Id = number | string;
export interface WorkerSpec extends BaseSpec { agent?: string }
/** One question of a form: the property its answer goes back in, and its choices by the label the card shows. */
export interface FormField {
  readonly key: string; readonly question: string; readonly multiple: boolean;
  readonly choices: readonly { readonly value: string; readonly label: string; readonly description: string }[];
  /** The property that takes words of the person's own (the field's own, when it has no choices). */
  readonly other?: string;
}

/** Antigravity's name for a question's free-form answer: the question's own property, with this after it. */
const OTHER = '_other';

/**
 * The questions of an ACP form (`elicitation/create`, mode `form`): every property that offers choices is one, and a
 * plain text property is one answered in words. Antigravity pairs each question with `<key>_other` for a free-form
 * answer. `undefined` when the form holds anything a question card cannot ask (numbers, switches): it is declined.
 */
export function formFields(schema: Json): FormField[] | undefined {
  const properties = object(schema.properties);
  const choicesOf = (source: Json): FormField['choices'] => Array.isArray(source.enum)
    ? source.enum.filter((item): item is string => typeof item === 'string').map(value => ({ value, label: value, description: '' }))
    : [...list(source.oneOf), ...list(source.anyOf)].filter(item => typeof item.const === 'string')
      .map(item => ({ value: item.const as string, label: str(item.title) || item.const as string, description: str(item.description) }));
  const inWords = (key: string): boolean => object(properties[key]).type === 'string' && !choicesOf(object(properties[key])).length;
  const fields: FormField[] = [];
  const asked = new Set<string>();
  for (const key of Object.keys(properties)) {
    const property = object(properties[key]);
    const multiple = property.type === 'array';
    if (!multiple && property.type !== 'string') return undefined;
    const choices = choicesOf(multiple ? object(property.items) : property);
    if (multiple && !choices.length) return undefined;
    // The free-form answer of the question before it.
    if (!choices.length && key.endsWith(OTHER) && key.slice(0, -OTHER.length) in properties && !inWords(key.slice(0, -OTHER.length))) continue;
    // Answers come back by the question's words, so two questions cannot share them.
    let question = str(property.title) || key;
    for (let copy = 2; asked.has(question); copy += 1) question = (str(property.title) || key) + ' (' + copy + ')';
    asked.add(question);
    const other = !choices.length ? key : key + OTHER in properties && inWords(key + OTHER) ? key + OTHER : undefined;
    fields.push({ key, question, multiple, choices, ...(other ? { other } : {}) });
  }
  return fields.length ? fields : undefined;
}

/**
 * The form's content from a card's answers (question → the picked labels and any words of the person's own, joined
 * with `, ` as every question card sends them; the card does not say which part was picked, so words that are a
 * choice's label count as picking it). It takes what fits: an answer cannot be sent twice (its command has one
 * identity), so none is refused. `unsent` is each question's words the form has no place for: they do not reach the agent.
 */
export function formContent(fields: readonly FormField[], answers: Record<string, string>): { content: Json; unsent: Record<string, string> } {
  const content: Json = {};
  const unsent: Record<string, string> = {};
  for (const field of fields) {
    const answer = answers[field.question] ?? '';
    if (!answer.trim()) continue;
    const parts = answer.split(', ');
    const picked: string[] = [];
    const words: string[] = [];
    for (let index = 0; index < parts.length;) {
      // A label may hold the separator itself: the longest run of parts that is one wins.
      let length = parts.length - index;
      let choice: FormField['choices'][number] | undefined;
      for (; length > 0 && !choice; length -= choice ? 0 : 1) {
        const label = parts.slice(index, index + length).join(', ');
        choice = field.choices.find(item => item.label === label);
      }
      if (choice && (field.multiple || !picked.length)) { if (!picked.includes(choice.value)) picked.push(choice.value); index += length; }
      else { words.push(parts[index] as string); index += 1; }
    }
    const said = words.join(', ').trim();
    if (picked.length) content[field.key] = field.multiple ? picked : picked[0];
    if (said && field.other) content[field.other] = said;
    else if (said) unsent[field.question] = said;
  }
  return { content, unsent };
}

/**
 * A card: an ACP permission request (`request`), a call a guard hook holds (`held`), or the agent's questions
 * (`request` with `fields`), which are answered, not approved.
 */
interface Permission {
  request?: Id; held?: (verdict: Verdict) => void; fields?: readonly FormField[];
  /** A held call's own deadline (ms): from when its hook arrived, as the CLI's hook timeout counts. */
  until?: number;
  key: string; toolId: string; title: string; details: Json; choices: Partial<Record<'allow_once' | 'reject_once', string>>;
}

class AcpError extends Error {
  public constructor(message: string, public readonly code?: number) { super(message); }
}

class Connection {
  private sequence = 0;
  private readonly pending = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
  public readonly closed: Promise<void>;
  public failure?: Error;

  public constructor(private readonly child: ChildProcessWithoutNullStreams, dispatch: (message: Json) => void) {
    this.closed = new Promise(resolve => {
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on('line', line => {
        if (this.failure) return;
        try {
          if (Buffer.byteLength(line) > MAX_FRAME_BYTES) throw new AcpError('The agent sent an oversized ACP frame');
          const message = object(JSON.parse(line));
          if (message.jsonrpc !== '2.0') throw new AcpError('The agent returned an invalid JSON-RPC frame');
          if ('method' in message) { dispatch(message); return; }
          const waiter = typeof message.id === 'number' ? this.pending.get(message.id) : undefined;
          if (!waiter) return;
          this.pending.delete(message.id as number);
          if (message.error && typeof message.error === 'object') {
            const error = object(message.error);
            waiter.reject(new AcpError(str(error.message) || 'ACP request failed', typeof error.code === 'number' ? error.code : undefined));
          } else if (message.result && typeof message.result === 'object') waiter.resolve(object(message.result));
          else waiter.reject(new AcpError('The agent returned an invalid ACP response'));
        } catch (error) { this.fail(error instanceof Error ? error : new AcpError(String(error))); }
      });
      lines.on('close', () => { this.fail(new AcpError('The agent closed the ACP stream')); resolve(); });
    });
    child.stdin.on('error', error => this.fail(error));
  }

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    for (const waiter of this.pending.values()) waiter.reject(this.failure);
    this.pending.clear();
  }

  public send(message: Json): void {
    if (this.failure) throw this.failure;
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  public request(method: string, params: Json, timeout: number | null = RPC_TIMEOUT): Promise<Json> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.sequence;
    return new Promise<Json>((resolve, reject) => {
      const timer = timeout === null ? undefined : setTimeout(() => {
        this.pending.delete(id);
        reject(new AcpError(method + ' timed out'));
      }, timeout);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      try { this.send({ id, method, params }); }
      catch (error) { this.pending.delete(id); clearTimeout(timer); reject(error); }
    });
  }
}

export class Turn {
  private sessionId = '';
  private active = false;
  public cancelled = false;
  private readonly inbound: Json[] = [];
  private readonly permissions: Permission[] = [];
  private deadline = 0;
  private cancelDeadline = 0;
  private messageId = '';
  private messageKind = '';
  /** Last step-keyed ACP `messageId` reported on assistant/thought chunks (Antigravity 1.6.4+ per-turn fork point). */
  private lastMessageId = '';
  private readonly chunks: string[] = [];
  private readonly tools = new Map<string, Json>();
  /** What the person answered, by the tool call that asked: the call itself reports nothing back. */
  private readonly answered = new Map<string, string>();
  private wake: () => void = () => undefined;
  /** The agent's connection while a run is on: a held call whose hook went away settles through it. */
  private rpc?: Connection;
  /** The newest `session/prompt`: one sent mid-turn (steer `prompt`) supersedes the one before, which ends at once. */
  private prompt?: Promise<Json>;
  /** Whether the agent takes images as ACP image blocks (else their paths go in the text). */
  private imageBlocks = false;
  /** Grok: interjections not answered yet, the prompt Grok itself says runs (`_x.ai/queue/changed`), and messages it did not take. */
  private interjecting = 0;
  private agentRunning = '';
  private readonly unsent: string[] = [];
  /** Wakes the wait for the turn's end when what it waits on changes. */
  private settleWake: () => void = () => undefined;

  public constructor(private readonly spec: WorkerSpec, private readonly mailbox: ControlMailbox, private readonly agent: AcpAgent,
    /** The machine helper's connection, when the project may use it. */
    private readonly helper?: HelperConnection,
    /** CoderFleet's own tools (定时 of the project); none for a reviewer. */
    private readonly agentTools?: AgentTools) {}

  public system(subtype: string, fields: Json = {}): void {
    emit('system', { subtype, task_id: this.spec.task_id, ...fields });
  }

  private stream(kind: string, fields: Json = {}): void { emit('stream_event', { event: { type: kind, ...fields } }); }

  private flushText(): void {
    if (!this.chunks.length) return;
    this.stream('message_stop');
    emit('assistant', { message: { id: this.messageId, content: [{ type: this.messageKind, [this.messageKind]: this.chunks.join('') }] } });
    this.chunks.length = 0;
  }

  private update(params: Json): void {
    if (!this.active || params.sessionId !== this.sessionId) return;
    const update = object(params.update);
    const kind = update.sessionUpdate;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const msgId = str(update.messageId);
      if (msgId) this.lastMessageId = msgId;
      const text = object(update.content).text;
      if (typeof text !== 'string' || !text) return;
      const block = kind === 'agent_message_chunk' ? 'text' : 'thinking';
      if (!this.chunks.length || block !== this.messageKind) {
        this.flushText();
        this.messageKind = block;
        this.messageId = randomUUID().replaceAll('-', '');
        this.stream('message_start', { message: { id: this.messageId } });
      }
      this.chunks.push(text);
      this.stream('content_block_delta', { index: 0, delta: { type: block + '_delta', [block]: text } });
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.flushText();
      const id = update.toolCallId;
      if (typeof id !== 'string' || !id) return;
      const initial = !this.tools.has(id);
      const tool = this.tools.get(id) ?? {};
      for (const [key, value] of Object.entries(update)) if (value !== null && value !== undefined) tool[key] = value;
      this.tools.set(id, tool);
      if (initial) {
        emit('assistant', { message: { content: [{ type: 'tool_use', id, name: str(tool.title) || 'Tool', input: tool.rawInput ?? {} }] } });
      }
      if ((tool.status === 'completed' || tool.status === 'failed') && !tool._settled) {
        tool._settled = true;
        const output = toolOutput(tool) ?? this.answered.get(id);
        emit('user', { message: { content: [{
          type: 'tool_result', tool_use_id: id, content: output ?? '', is_error: tool.status === 'failed',
          ...(output === undefined ? { output_unreported: true } : {}),
        }] } });
      }
    }
  }

  public dispatch(message: Json): void {
    if (message.method === 'session/update' && !('id' in message)) this.update(object(message.params));
    else if ('id' in message) { this.inbound.push(message); this.wake(); }
    else if (this.agent.steer === 'interject' && object(message.params).sessionId === this.sessionId && this.sessionId) {
      const params = object(message.params);
      if (message.method === '_x.ai/queue/changed') { this.agentRunning = str(params.runningPromptId); this.settleWake(); }
      // An interjection the running turn never took (Grok holds it while a card waits, for one): it runs after the turn.
      else if (message.method === '_x.ai/session/unsent_message' && str(params.text).trim()) { this.unsent.push(str(params.text)); this.settleWake(); }
    }
  }

  /** A prompt's content blocks: images as ACP image blocks when the agent takes them, other files as paths in the text. */
  private content(text: string, images: readonly string[] | undefined): Json[] {
    const files = attachments(this.spec.cwd, images);
    const native = this.imageBlocks ? files.filter(file => file.kind === 'image') : [];
    const listed = withPaths(text, files.filter(file => !native.includes(file)));
    return [...(listed ? [{ type: 'text', text: listed }] : []), ...native.map(file => ({ type: 'image', mimeType: file.mime, data: file.data() }))];
  }

  /**
   * 插话: a message sent while the turn runs goes into it, the way the agent takes one (AcpAgent.steer). Refused, so
   * the host queues it as the next turn, when the agent takes none, the turn is ending, or a card waits for the person.
   */
  private steer(rpc: Connection, command: Command): void {
    const payload = command.payload;
    const refuse = (why: string): void => this.mailbox.acknowledge(command.id, undefined, why);
    const text = payload.text;
    const images = payload.images ?? [];
    if (!this.agent.steer) { refuse('Command is unavailable for this ACP turn'); return; }
    if (!this.active || this.cancelled || !this.prompt) { refuse('The turn is finishing; send it as a new message'); return; }
    if (this.permissions.length) { refuse('The agent is waiting for an answer; the message runs after this turn'); return; }
    if (typeof text !== 'string' || !Array.isArray(images) || !images.every(item => typeof item === 'string') || (!text.trim() && !images.length)) {
      refuse('A non-empty message is required');
      return;
    }
    const accepted = (): void => {
      this.flushText();
      this.system('coderfleet_message_accepted', { request_id: command.id, text, images, at: new Date().toISOString() });
      this.mailbox.acknowledge(command.id, { queued_in_sdk: true });
    };
    if (this.agent.steer === 'interject') {
      if (images.length) { refuse(this.agent.label + ' takes only text while it works'); return; }
      this.interjecting += 1;
      rpc.request('_x.ai/interject', { sessionId: this.sessionId, interjectionId: command.id, text }).then(result => {
        if (result.status !== undefined && result.status !== 'queued') refuse(this.agent.label + ' did not take the message (' + str(result.status) + ')');
        else accepted();
      }, error => refuse(errorMessage(error))).finally(() => { this.interjecting -= 1; this.settleWake(); });
      return;
    }
    let content: Json[];
    try { content = this.content(text, images as string[]); }
    catch (error) { refuse(errorMessage(error)); return; }
    const prompt = rpc.request('session/prompt', { sessionId: this.sessionId, prompt: content }, null);
    prompt.catch(() => undefined);
    this.prompt = prompt;
    this.settleWake();
    accepted();
  }

  /**
   * The turn's end: the newest prompt's answer (an earlier one, superseded by a message sent mid-turn, ends first), once
   * no interjection is on its way and Grok runs no turn of its own; a message Grok did not take is sent then as a prompt.
   */
  private async settle(rpc: Connection): Promise<Json> {
    for (;;) {
      const current = this.prompt as Promise<Json>;
      let result: Json | undefined;
      let failure: unknown;
      try { result = await current; } catch (error) { failure = error; }
      if (current !== this.prompt) continue;
      if (failure !== undefined) throw failure;
      const answer = result as Json;
      if (answer.stopReason === 'cancelled' || this.cancelled || !this.active) return answer;
      // The prompt that just ended is no longer running, whether or not Grok has said so yet.
      if (this.agentRunning && this.agentRunning === str(object(answer._meta).promptId)) this.agentRunning = '';
      if (this.interjecting || this.agentRunning) {
        await new Promise<void>(resolve => { this.settleWake = resolve; });
        this.settleWake = () => undefined;
        if (current === this.prompt) this.prompt = Promise.resolve(answer);
        continue;
      }
      if (this.unsent.length) {
        const text = this.unsent.splice(0).join('\n\n');
        const prompt = rpc.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] }, null);
        prompt.catch(() => undefined);
        this.prompt = prompt;
        continue;
      }
      return answer;
    }
  }

  private showPermission(): void {
    const permission = this.permissions[0];
    if (!permission) return;
    this.deadline = permission.until ?? Date.now() + this.spec.permission_timeout * 1000;
    this.flushText();
    if (permission.fields) {
      this.system('coderfleet_question_pending', {
        tool_call_id: permission.key, tool_use_id: permission.toolId, at: new Date().toISOString(), deadline: new Date(this.deadline).toISOString(),
        questions: permission.fields.map(field => ({
          question: field.question, header: '', multiSelect: field.multiple,
          options: field.choices.map(choice => ({ label: choice.label, description: choice.description })),
        })),
      });
      return;
    }
    this.system('coderfleet_permission_pending', {
      tool_call_id: permission.key, tool_use_id: permission.toolId, tool_name: permission.title, tool_input: permission.details, at: new Date().toISOString(), 
      deadline: new Date(this.deadline).toISOString(), decision_only: true,
      can_allow: Boolean(permission.choices.allow_once),
    });
  }

  private acceptRequest(rpc: Connection, message: Json): void {
    const request = message.id as Id;
    if (message.method === 'elicitation/create' && this.agent.forms) { this.acceptForm(rpc, request, object(message.params)); return; }
    if (message.method !== 'session/request_permission') {
      rpc.send({ id: request, error: { code: -32601, message: 'Unsupported client method' } });
      return;
    }
    const params = object(message.params);
    const tool = object(params.toolCall);
    // Harness sends only a toolCallId. Require the live call from this turn before even considering auto mode.
    const display = this.spec.agent === 'dsh' ? this.tools.get(str(tool.toolCallId)) : tool;
    if (!this.active || params.sessionId !== this.sessionId || this.cancelled || !display ||
        (this.spec.agent === 'dsh' && (display._settled || !str(display.title) || display.rawInput == null))) {
      rpc.send({ id: request, result: { outcome: { outcome: 'cancelled' } } });
      return;
    }
    const choices: Permission['choices'] = {};
    for (const option of list(params.options)) {
      if (typeof option.optionId === 'string' && (option.kind === 'allow_once' || option.kind === 'reject_once')) choices[option.kind] = option.optionId;
    }
    if (!Object.keys(choices).length) {
      rpc.send({ id: request, result: { outcome: { outcome: 'cancelled' } } });
      return;
    }
    // A call of the machine helper's tools: the helper applies its own rules and asks the person itself.
    // CoderFleet's own tools: the backend rules on them, without asking.
    const named = this.agent.toolName?.(tool);
    const machine = (this.helper && named !== undefined && isMachineTool(named)) || (this.agentTools && named !== undefined && isAgentTool(named));
    if ((this.spec.auto || machine) && choices.allow_once) {
      // Auto mode (Python: --always-approve / --yolo): approve without asking.
      rpc.send({ id: request, result: { outcome: { outcome: 'selected', optionId: choices.allow_once } } });
      return;
    }
    const details: Json = {};
    for (const key of ['rawInput', 'content', 'locations']) if (key in display) details[key] = display[key];
    this.permissions.push({ request, key: randomUUID().replaceAll('-', ''), toolId: str(tool.toolCallId), title: str(display.title) || 'Tool', details, choices });
    if (this.permissions.length === 1) this.showPermission();
  }

  /**
   * The agent's questions (Antigravity's `ask_question`), as a form to fill in: queued with the approvals, so one card
   * shows at a time and the same deadline and interrupt apply. A person answers them in every mode, auto included.
   * Anything else an agent may ask this way (a page to open and sign in on) is declined.
   */
  private acceptForm(rpc: Connection, request: Id, params: Json): void {
    if (!this.active || params.sessionId !== this.sessionId || this.cancelled) { rpc.send({ id: request, result: { action: 'cancel' } }); return; }
    const fields = params.mode === 'form' ? formFields(object(params.requestedSchema)) : undefined;
    if (!fields) { rpc.send({ id: request, result: { action: 'decline' } }); return; }
    this.permissions.push({ request, fields, key: randomUUID().replaceAll('-', ''), toolId: str(params.toolCallId), title: str(params.message), details: {}, choices: {} });
    if (this.permissions.length === 1) this.showPermission();
  }

  /**
   * A call the agent's guard hook holds for the person (guard.ts): queued with the agent's own approval requests, so
   * only one card shows at a time and the same deadline and interrupt apply.
   */
  public readonly hold = (call: GuardCall, why: string, signal: AbortSignal): Promise<Verdict> => new Promise(resolve => {
    if (!this.active || this.cancelled || signal.aborted) { resolve({ allow: false, message: 'The turn is not running' }); return; }
    const permission: Permission = {
      held: resolve, until: Date.now() + this.spec.permission_timeout * 1000,
      key: randomUUID().replaceAll('-', ''), toolId: call.id, title: call.name || 'Tool', details: { ...call.input, 固定规矩: why },
      choices: { allow_once: 'allow', reject_once: 'deny' },
    };
    this.permissions.push(permission);
    // The hook went away (the CLI killed it): its card, shown or waiting, goes too.
    signal.addEventListener('abort', () => {
      const index = this.permissions.indexOf(permission);
      if (index === 0 && this.rpc) this.resolvePermission(this.rpc, 'cancelled');
      else if (index > 0) { this.permissions.splice(index, 1); resolve({ allow: false, message: '检查被中断了' }); }
    }, { once: true });
    if (this.permissions.length === 1) this.showPermission();
  });

  private resolvePermission(rpc: Connection, status: string, choice?: string, content?: Json): void {
    const permission = this.permissions.shift();
    if (!permission) return;
    if (permission.fields) {
      // Unanswered (timed out, the turn stopped): the agent goes on without an answer.
      rpc.send({ id: permission.request, result: content ? { action: 'accept', content } : { action: 'cancel' } });
      this.system('coderfleet_question_closed', { tool_call_id: permission.key, status });
      if (!this.cancelled) this.showPermission();
      return;
    }
    if (permission.held) {
      permission.held({ allow: choice === 'allow', message: status === 'timed_out' ? '等确认超时了' : status === 'denied' ? '用户拒绝了' : 'The turn was interrupted' });
    } else rpc.send({ id: permission.request, result: { outcome: choice ? { outcome: 'selected', optionId: choice } : { outcome: 'cancelled' } } });
    this.system('coderfleet_permission_closed', { tool_call_id: permission.key, status });
    if (!this.cancelled) this.showPermission();
  }

  public interrupt(rpc: Connection): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.cancelDeadline = Date.now() + 5_000;
    if (this.sessionId) rpc.send({ method: 'session/cancel', params: { sessionId: this.sessionId } });
    while (this.permissions.length) this.resolvePermission(rpc, 'cancelled');
    this.system('coderfleet_interrupted');
  }

  private command(rpc: Connection, command: Command): void {
    this.mailbox.claim(command.id);
    // The backend's answer to a call of CoderFleet's own tools goes to the call waiting for it.
    if (takeToolResult(this.mailbox, command)) return;
    const payload = command.payload;
    if (command.kind === 'ping') this.mailbox.acknowledge(command.id, { connected: true });
    else if (command.kind === 'interrupt' && !this.cancelled) {
      this.interrupt(rpc);
      this.mailbox.acknowledge(command.id, { interrupted: true });
    } else if (command.kind === 'answer' && this.permissions[0]?.fields && this.permissions[0]?.key === payload.tool_call_id) {
      const answers = object(payload.answers);
      if (!Object.values(answers).every(value => typeof value === 'string')) { this.mailbox.acknowledge(command.id, undefined, 'Answers must be text'); return; }
      const fields = this.permissions[0]?.fields ?? [];
      const { content, unsent } = formContent(fields, answers as Record<string, string>);
      // The call's row says what was answered, and which words the agent's form had no place for.
      const said = fields.filter(field => str(answers[field.question]).trim()).map(field => field.question + ' → ' + str(answers[field.question]).trim()
        + (unsent[field.question] ? '（「' + unsent[field.question] + '」没有带给它：这道题只能从选项里选）' : ''));
      if (this.permissions[0]?.toolId && said.length) this.answered.set(this.permissions[0].toolId, said.join('\n'));
      this.resolvePermission(rpc, 'answered', undefined, content);
      this.mailbox.acknowledge(command.id);
    } else if (command.kind === 'approval' && this.permissions[0]?.key === payload.tool_call_id && !this.permissions[0]?.fields) {
      const decision = payload.decision;
      if ((decision !== 'allow' && decision !== 'deny') || 'updated_input' in payload || payload.message) {
        this.mailbox.acknowledge(command.id, undefined, 'ACP approval accepts only an allow or deny decision');
        return;
      }
      const option = this.permissions[0]?.choices[decision === 'allow' ? 'allow_once' : 'reject_once'];
      if (decision === 'allow' && !option) {
        this.mailbox.acknowledge(command.id, undefined, 'The agent did not offer one-time approval');
        return;
      }
      this.resolvePermission(rpc, decision === 'allow' ? 'approved' : 'denied', option);
      this.mailbox.acknowledge(command.id);
    } else if (command.kind === 'message') this.steer(rpc, command);
    else this.mailbox.acknowledge(command.id, undefined, 'Command is unavailable for this ACP turn');
  }

  // Event-driven control loop: requests from the agent and host commands wake
  // it immediately; a slow tick covers deadlines and missed file events.
  private async control(rpc: Connection, stop: { done: boolean }): Promise<void> {
    let watcher: FSWatcher | undefined;
    try { watcher = watch(join(this.spec.control_directory, 'requests'), () => this.wake()); }
    catch { /* polling alone still delivers commands */ }
    try {
      while (!stop.done) {
        const now = Date.now();
        if (this.cancelled && now >= this.cancelDeadline) throw new AcpError('The agent did not settle after cancellation');
        if (this.permissions.length && now >= this.deadline) this.resolvePermission(rpc, 'timed_out', this.permissions[0]?.choices.reject_once);
        for (const command of this.mailbox.pending()) this.command(rpc, command);
        while (this.inbound.length) this.acceptRequest(rpc, this.inbound.shift() as Json);
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 200);
          this.wake = () => { clearTimeout(timer); resolve(); };
        });
        this.wake = () => undefined;
      }
    } finally { watcher?.close(); }
  }

  /** Selects the manual-approval mode named `default` when the agent offers one. */
  private async configureMode(rpc: Connection, session: Json): Promise<void> {
    const params = { sessionId: this.sessionId };
    for (const option of list(session.configOptions)) {
      if (option.category === 'mode' && option.type === 'select') {
        const values = list(option.options).map(item => item.value);
        if (option.currentValue === 'default') return;
        if (values.length && !values.includes('default') && !this.agent.requireDefaultMode) return;
        await rpc.request('session/set_config_option', { ...params, configId: option.id, value: 'default' });
        return;
      }
    }
    const modes = object(session.modes);
    if (!Object.keys(modes).length || modes.currentModeId === 'default') {
      if (this.agent.requireDefaultMode && !Object.keys(modes).length) throw new AcpError(this.agent.label + ' did not expose the default approval mode');
      return;
    }
    if (!list(modes.availableModes).some(mode => mode.id === 'default')) {
      if (this.agent.requireDefaultMode) throw new AcpError(this.agent.label + ' did not expose the default approval mode');
      return;
    }
    await rpc.request('session/set_mode', { ...params, modeId: 'default' });
  }

  /** Applies the requested model through a config option or the session model selector. */
  private async configureModel(rpc: Connection, session: Json): Promise<void> {
    const route = this.agent.route;
    if (route) {
      // On resume the stored selection wins over the overlay's default. Use the advertised opaque ACP value.
      const option = list(session.configOptions).find(item => item.category === 'model' && item.type === 'select');
      const group = list(option?.options).find(item => item.group === route.id);
      const choices = list(group?.options);
      const selected = choices.find(item => item.name === route.model);
      if (!option || !selected || !str(selected.value) || !choices.some(item => item.value === option.currentValue)) {
        throw new AcpError('Harness 会话与所选提供商或模型不匹配，请新建对话');
      }
      if (option.currentValue !== selected.value) {
        await rpc.request('session/set_config_option', { sessionId: this.sessionId, configId: option.id, value: selected.value });
      }
      return;
    }
    const model = this.spec.model;
    if (!model) return;
    for (const option of list(session.configOptions)) {
      if ((option.category === 'model' || option.id === 'model') && option.type === 'select') {
        if (option.currentValue !== model) await rpc.request('session/set_config_option', { sessionId: this.sessionId, configId: option.id, value: model });
        return;
      }
    }
    const models = object(session.models);
    if (Object.keys(models).length) {
      if (models.currentModelId !== model) await rpc.request('session/set_model', { sessionId: this.sessionId, modelId: model });
      return;
    }
    throw new AcpError(this.agent.label + ' did not expose an ACP model selector');
  }

  public async run(rpc: Connection): Promise<number> {
    this.rpc = rpc;
    this.mailbox.publish('starting');
    const initialized = await rpc.request('initialize', {
      // Forms and pages both: told of forms alone, Antigravity 1.5.15 leaves its question waiting and never sends it.
      protocolVersion: 1, clientCapabilities: this.agent.forms ? { elicitation: { form: {}, url: {} } } : {}, clientInfo: { name: 'coderfleet', version: '1' },
    });
    if (initialized.protocolVersion !== 1) throw new AcpError(this.agent.label + ' negotiated an unsupported ACP version');
    const capabilities = object(object(initialized.agentCapabilities).sessionCapabilities);
    // Images go as ACP image blocks when the agent accepts them, otherwise as paths in the text.
    this.imageBlocks = object(object(initialized.agentCapabilities).promptCapabilities).image === true;
    const content = this.content(this.spec.prompt, this.spec.images);
    // ACP has no shared system prompt field. Keep the user's original blocks and mid-turn messages intact.
    const hint = fileDeliveryHint(this.spec);
    if (hint) content.push({ type: 'text', text: '\n\n' + hint });
    // The machine helper as an MCP server of the session (new or resumed); agents name its tools
    // after it (Grok: `machine__run_command`). The token stays out of the agent's environment.
    // Antigravity 1.5.15 takes an http server although it does not announce mcpCapabilities.http.
    // ACP carries no call timeout: the agent's own applies (Grok's is 6000 s; Antigravity 1.5.15 stops
    // waiting after 3 minutes whatever the server entry says, which ends a held or long command).
    const mcpServers = [
      ...(this.helper ? [{ type: 'http', name: MACHINE_SERVER, url: this.helper.url, headers: [{ name: 'Authorization', value: 'Bearer ' + this.helper.token }] }] : []),
      ...(this.agentTools ? [{ type: 'http', name: AGENT_SERVER, url: this.agentTools.url, headers: [{ name: 'Authorization', value: 'Bearer ' + this.agentTools.token }] }] : []),
    ];
    const params: Json = { cwd: this.spec.cwd, mcpServers };
    const prefix = this.spec.agent === 'hermes' ? 'hermes-acp:' : '';
    if (this.spec.session_id && (!this.spec.session_id.startsWith(prefix) || this.spec.session_id === prefix)) {
      throw new AcpError('无法恢复 Hermes ACP 会话，请使用原来的对话');
    }
    const supplied = this.spec.session_id.slice(prefix.length);
    const load = this.spec.agent === 'kiro' && !('resume' in capabilities) && object(initialized.agentCapabilities).loadSession === true;
    const envAuth = this.agent.envAuth;
    if (this.spec.env_auth && envAuth?.method) {
      if (!list(initialized.authMethods).some(method => method.id === envAuth.method)) throw new AcpError(this.agent.label + ' did not advertise ' + envAuth.method + ' authentication');
      await rpc.request('authenticate', { methodId: envAuth.method });
    }
    let session: Json;
    if (supplied && this.spec.fork_session) {
      if (this.agent.fork === 'grok') {
        const forked = await rpc.request('_x.ai/session/fork', {
          sourceSessionId: supplied, sourceCwd: this.spec.cwd, newCwd: this.spec.cwd,
          ...(this.spec.model ? { newModelId: this.spec.model } : {}),
        });
        const forkedId = str(forked.newSessionId);
        if (!forkedId || forkedId === supplied) throw new AcpError(this.agent.label + ' returned no new session ID on fork');
        this.sessionId = forkedId;
        // Announce immediately before resume/prompt so an early failure never forks twice.
        this.system('coderfleet_acp_session', { session_id: prefix + this.sessionId });
        this.system('coderfleet_session', { session_id: prefix + this.sessionId });
        if (!('resume' in capabilities)) throw new AcpError(this.agent.label + ' cannot resume the forked session');
        session = await rpc.request('session/resume', { cwd: this.spec.cwd, mcpServers, sessionId: forkedId });
      } else if (this.agent.fork === 'acp') {
        if (!('fork' in capabilities)) throw new AcpError(this.agent.label + ' cannot fork the saved session');
        const forkParams: Json = {
          cwd: this.spec.cwd, mcpServers, sessionId: supplied,
          ...(this.spec.resume_session_at ? { _meta: { jetbrains: { air: { fork: { messageId: this.spec.resume_session_at } } } } } : {}),
        };
        session = await rpc.request('session/fork', forkParams);
        const forkedId = str(session.sessionId);
        if (!forkedId || forkedId === supplied) throw new AcpError(this.agent.label + ' returned no new session ID on fork');
        this.sessionId = forkedId;
        this.system('coderfleet_acp_session', { session_id: prefix + this.sessionId });
        this.system('coderfleet_session', { session_id: prefix + this.sessionId });
      } else {
        throw new AcpError(this.agent.label + ' does not support session forking');
      }
    } else {
      if (supplied) {
        if (!load && !('resume' in capabilities)) throw new AcpError(this.agent.label + ' cannot resume the saved session');
        params.sessionId = supplied;
      }
      session = await rpc.request(supplied ? (load ? 'session/load' : 'session/resume') : 'session/new', params);
      if (supplied && session.sessionId !== undefined && session.sessionId !== supplied) throw new AcpError(this.agent.label + ' returned a different session ID on resume');
      this.sessionId = supplied || str(session.sessionId);
      if (!this.sessionId) throw new AcpError(this.agent.label + ' returned no session ID');
      this.system('coderfleet_acp_session', { session_id: prefix + this.sessionId });
      this.system('coderfleet_session', { session_id: prefix + this.sessionId });
    }
    try {
      await this.configureMode(rpc, session);
      await this.configureModel(rpc, session);
      this.active = true;
      this.mailbox.publish('accepting');
      const stop = { done: false };
      const prompt = rpc.request('session/prompt', { sessionId: this.sessionId, prompt: content }, null);
      this.prompt = prompt;
      this.system('coderfleet_control_ready', {
        capabilities: ['approval', ...(this.agent.forms ? ['answer'] : []), 'interrupt', ...(this.agent.steer ? ['message'] : [])],
        permission_mode: this.spec.auto ? 'auto' : 'default',
      });
      const control = this.control(rpc, stop);
      let result: Json;
      try {
        result = await Promise.race([this.settle(rpc), control.then(() => { throw new AcpError('Control loop stopped'); }),
          rpc.closed.then(() => { throw rpc.failure ?? new AcpError('The agent closed the ACP stream'); })]);
      } finally {
        stop.done = true;
        this.wake();
        this.active = false;
        prompt.catch(() => undefined);
        this.settleWake();
        await control.catch(() => undefined);
        this.flushText();
        for (const permission of this.permissions) this.system(permission.fields ? 'coderfleet_question_closed' : 'coderfleet_permission_closed', { tool_call_id: permission.key, status: 'cancelled' });
        this.permissions.length = 0;
      }
      const reason = result.stopReason;
      if (reason === 'cancelled') {
        if (!this.cancelled) this.system('coderfleet_interrupted');
        return 143;
      }
      if (this.cancelled || reason !== 'end_turn') throw new AcpError(this.agent.label + ' stopped with ' + (str(reason) || 'an unknown reason'));
      if (this.lastMessageId) this.system('coderfleet_fork_point', { point: this.lastMessageId });
      return 0;
    } finally {
      if ('close' in capabilities && !rpc.failure) {
        try { await rpc.request('session/close', { sessionId: this.sessionId }, 5_000); }
        catch (error) { if (!(error instanceof AcpError) || error.code !== -32002) throw error; }
      }
    }
  }
}

/**
 * What a settled tool call reported: the text of its content blocks, else its raw output.
 * `undefined` when the agent sent neither (Antigravity's web search and file reads end that
 * way), which is not the same as a tool that ran and printed nothing.
 */
export function toolOutput(tool: Json): string | undefined {
  const blocks = list(tool.content);
  const texts = blocks.map(block => object(block.content).text).filter((item): item is string => typeof item === 'string');
  if (texts.length) return texts.join('\n');
  const raw = tool.rawOutput;
  if (typeof raw === 'string') return raw;
  if (raw !== null && raw !== undefined) return typeof object(raw).output === 'string' ? object(raw).output as string : JSON.stringify(raw);
  return blocks.length ? JSON.stringify(tool.content) : undefined;
}

/** The CLI's version; `undefined` when the command is not in the container at all. */
function cliVersion(command: readonly string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise(resolve => {
    execFile(command[0] as string, command.slice(1), { env, timeout: 10_000 }, (error, stdout) =>
      resolve(error ? ((error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : '') : stdout.trim()));
  });
}

/** What to tell the user when the agent's CLI is not in the project's image. */
export function missingCli(agent: AcpAgent): string {
  return '这个项目的镜像里没装 ' + agent.label + '，换个账号或给镜像装上 ' + agent.command[0];
}

export async function runWorker(spec: WorkerSpec): Promise<number> {
  if (spec.agent === 'kiro' || spec.agent === 'hermes') spec = { ...spec, auto: false };
  const helper = takeHelper();
  const mailbox = openMailbox(spec);
  const original = ACP_AGENTS[spec.agent || 'antigravity'];
  if (!original) { emit('error', { message: 'Unsupported ACP agent ' + spec.agent }); mailbox.close(); return 1; }
  const custom = spec.agent === 'dsh' && process.env.CF_DSH_ROUTE;
  const agent: AcpAgent = custom ? { ...original, route: JSON.parse(custom), envAuth: { variable: 'CF_MODEL_KEY' } } : original;
  let overlayDir: string | undefined;
  // CoderFleet's own tools (定时 of the project; close_branch in a branch the user opened): not for a read-only turn.
  const tools = spec.read_only ? undefined : await startAgentTools(spec.task_id, spec.close_branch === true);
  const turn = new Turn(spec, mailbox, agent, helper, tools);
  let child: ChildProcessWithoutNullStreams | undefined;
  let rpc: Connection | undefined;
  let interrupted = false;
  let guard: Awaited<ReturnType<typeof startGuard>> | undefined;
  const onSignal = (): void => {
    interrupted = true;
    if (rpc) turn.interrupt(rpc);
    else child?.kill('SIGTERM');
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  try {
    const ownershipToken = writeState(spec);
    const env: NodeJS.ProcessEnv = { ...process.env, CODERFLEET_SDK_OWNER_TOKEN: ownershipToken };
    if (spec.agent === 'kiro') delete env.KIRO_API_KEY;
    const args = agent.command.slice(1);
    if (agent.route) {
      delete env.DEEPSEEK_API_KEY;
      delete env.DEEPSEEK_BASE_URL;
      delete env.CF_DSH_ROUTE;
      const { id, api, baseURL, models, model } = agent.route;
      const config = { api, baseURL, apiKeyEnv: 'CF_MODEL_KEY', models: models.map(id => ({ id, name: id })) };
      overlayDir = mkdtempSync(join(tmpdir(), 'cf-dsh-'));
      const path = join(overlayDir, 'route.yml');
      writeFileSync(path, JSON.stringify([
        { id: 'llm-pi-ai', config: { providers: { [id]: config } } },
        { id: 'acp', config: { provider: id, model } },
      ]), { mode: 0o600 });
      args.push('--patch', path);
    } else if (spec.agent === 'dsh') delete env.CF_MODEL_KEY;
    if (agent.envAuth && !spec.env_auth) delete env[agent.envAuth.variable];
    if (agent.envAuth && (spec.env_auth || !agent.envAuth.method) && !env[agent.envAuth.variable]?.trim()) {
      throw new AcpError('Configure ' + agent.envAuth.variable + ' for this ' + agent.label + ' account');
    }
    // Harness gives its managed credentials priority over the inherited key, even after a rotation.
    if (spec.agent === 'dsh' && existsSync(join(env.DSH_HOME || join(homedir(), '.dsh'), '.credentials.yaml'))) {
      throw new AcpError('DeepSeek Harness 的 .credentials.yaml 可能覆盖账号密钥，请先移走该文件再重试');
    }
    if (agent.guardHome) {
      installAgentHook(spec.agent === 'grok' ? 'grok' : 'antigravity', agent.guardHome(env), spec.permission_timeout);
      guard = await startGuard(spec.cwd, Boolean(helper), turn.hold);
      env[GUARD_SOCKET_ENV] = guard.socket;
      env[GUARD_HOOK_ENV] = GUARD_HOOK;
    }
    let actual = '';
    if (agent.version) {
      const found = await cliVersion(agent.version.command, env);
      if (found === undefined) throw new AcpError(missingCli(agent));
      actual = found;
      if (actual !== agent.version.expected) throw new AcpError(agent.label + ' ' + agent.version.expected + ' is required (found ' + (actual || 'unknown') + ')');
    }
    turn.system('coderfleet_backend', { execution_backend: 'acp', agent: spec.agent || 'antigravity', cli_version: actual });
    child = spawn(agent.command[0] as string, args, { cwd: spec.cwd, env, stdio: ['pipe', 'pipe', 'inherit'] }) as unknown as ChildProcessWithoutNullStreams;
    const spawned = child;
    await new Promise<void>((resolve, reject) => { spawned.once('spawn', resolve); spawned.once('error', reject); });
    rpc = new Connection(spawned, message => turn.dispatch(message));
    if (interrupted) turn.interrupt(rpc);
    return await turn.run(rpc);
  } catch (error) {
    if (interrupted || turn.cancelled) {
      if (!turn.cancelled) turn.system('coderfleet_interrupted');
      return 143;
    }
    const text = (error as NodeJS.ErrnoException).code === 'ENOENT' ? missingCli(agent) : errorMessage(error);
    emit('error', { message: /authentication required/i.test(text) ? text + '：这个账号还没有登录，请在「账号」页点登录' : text });
    return 1;
  } finally {
    guard?.close();
    try { mailbox.close(); }
    finally {
      const running = child;
      if (running && running.exitCode === null && running.signalCode === null) {
        running.stdin.end();
        const exited = new Promise<void>(resolve => running.once('exit', () => resolve()));
        const timer = setTimeout(() => running.kill('SIGKILL'), 2_000);
        await exited;
        clearTimeout(timer);
      }
      if (overlayDir) rmSync(overlayDir, { recursive: true, force: true });
    }
  }
}

await runMain(import.meta.url, runWorker);
