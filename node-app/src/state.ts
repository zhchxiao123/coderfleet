import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type RecordValue = Record<string, unknown>;
export function record(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
}
export function entries(value: unknown): RecordValue[] {
  return Array.isArray(value) ? value.map(record) : [];
}
export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
export function identifier(value: unknown): string {
  const name = text(value);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(name)) throw new Error('Invalid identifier');
  return name;
}
export function atomicJSON(path: string, value: unknown, exclusive = false): void {
  const temporary = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try {
    if (exclusive) linkSync(temporary, path);
    else renameSync(temporary, path);
  } finally {
    try { unlinkSync(temporary); }
    catch (error) { if (record(error).code !== 'ENOENT') throw error; }
  }
}

export interface Config {
  readonly stateDirectory: string;
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly dockerPath: string;
  /** CoderFleet workspace root holding accounts.conf and projects.conf. */
  readonly workspace: string;
}

export function readConfig(path: string): Config {
  const raw = record(JSON.parse(readFileSync(path, 'utf8')));
  const base = resolve(path, '..');
  const token = process.env.CODERFLEET_NODE_TOKEN || text(raw.token);
  if (token.length < 24) throw new Error('Configure an API token of at least 24 characters');
  const port = Number(raw.port ?? 8877);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  const workspace = text(raw.workspace);
  if (!workspace) throw new Error('Configure the CoderFleet workspace directory');
  return {
    host: text(raw.host) || '127.0.0.1', port, token, dockerPath: text(raw.dockerPath) || 'docker',
    workspace: resolve(base, workspace.replace(/^~(?=$|\/)/, homedir())),
    stateDirectory: resolve(base, text(raw.stateDirectory) || '.coderfleet-node'),
  };
}

/** Where a forked conversation branched off (Python ConversationFork + Codex / Antigravity / Grok). */
export interface ConversationFork {
  readonly source_conversation_id: string;
  readonly source_task_id: string;
  readonly source_session_id: string;
  /**
   * Checkpoint in the source session where the fork branches off:
   * - Claude: last assistant message UUID (`resumeSessionAt`)
   * - Codex: Codex `turnId` from `turn/start` (`lastTurnId`)
   * - Antigravity: last step-keyed `messageId` from `session/update` (`_meta.jetbrains.air.fork.messageId`)
   * - Grok (and legacy Codex/Antigravity turns without a checkpoint): empty (latest turn only)
   */
  readonly message_uuid: string;
  /** Claude only: chosen up front so a fork interrupted before its first reply is resumed, not forked twice. Empty when the agent mints the new session ID. */
  readonly target_session_id: string;
  /** Source turns shown read-only above the fork's own turns. */
  readonly inherited_task_ids: readonly string[];
  readonly model: string;
}

export interface Conversation {
  readonly projectUid?: string;
  readonly hostId?: string;
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
  /** The agent session that later turns resume (Python: native_session_id). */
  readonly nativeSessionId?: string;
  readonly account?: string;
  readonly type?: string;
  readonly project?: string;
  readonly fork?: ConversationFork;
  /** Python ConversationStatus.archived: hidden from the list, kept on disk. */
  readonly archived?: boolean;
  /** Pinned to the top of the conversation list, synced across desktop and mobile. */
  readonly pinned?: boolean;
}

/**
 * running → waiting (approval pending) → running → completed | failed;
 * denied when the user rejected it; interrupted or unknown when the turn
 * ended before the tool reported a result.
 */
export type ToolStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'denied' | 'interrupted' | 'unknown';
export interface Tool {
  readonly id: string;
  readonly title: string;
  readonly status: ToolStatus;
  /** A short line from the tool input: command, path, pattern or query. */
  readonly detail?: string;
  /** Full input and output, served on demand (GET /v1/turns/:id/tools/:toolId), capped in size. */
  readonly input?: unknown;
  readonly output?: string;
  /** The CLI finished this step without passing its result on (not the same as an empty result). */
  readonly outputUnreported?: boolean;
  /** The Agent (Task) call this step ran inside: a sub-agent's own tool calls. */
  readonly parent?: string;
}

/** `user`: a message sent while the turn was running (Claude takes it into the same run); `at` is when it was taken (none in older logs). */
export type Block = { kind: 'text'; text: string } | { kind: 'tool'; id: string } | { kind: 'user'; text: string; images?: string[]; at?: string };

export interface QuestionOption { readonly label: string; readonly description: string }
export interface Question { readonly question: string; readonly header: string; readonly multiSelect: boolean; readonly options: readonly QuestionOption[] }
/** Questions as an agent or a model wrote them (AskUserQuestion's shape). */
export function questionsFrom(value: unknown): Question[] {
  return entries(value).map(item => ({
    question: text(item.question), header: text(item.header), multiSelect: item.multiSelect === true,
    options: entries(item.options).map(option => ({ label: text(option.label), description: text(option.description) })),
  }));
}

/** A pending tool approval, or a native question when `questions` is set. */
export interface Permission {
  /** Always route this request to the person, even in a conversation assigned by 领航. */
  readonly manualOnly?: boolean;
  readonly id: string;
  readonly title: string;
  readonly details: string;
  readonly allow: boolean;
  readonly questions?: readonly Question[];
  /** The tool call this approval belongs to, when the agent reports it. */
  readonly toolId?: string;
  /** When this service took it up (its own clock): since when the turn waits for the user, for the Apps' notifications. */
  readonly askedAt?: string;
}

export type Decision = 'allow' | 'deny';
/** `queued`: a Python task waiting in the Python scheduler; this service does not run it. */
export type Status = 'queued' | 'starting' | 'running' | 'done' | 'failed' | 'cancelled';
/** How a wait of a turn (an approval, a question) ended. */
export type PermissionEnd = 'approved' | 'answered' | 'denied' | 'timed_out' | 'cancelled';
// Written only by the backend. A queued instruction retains the limits of its original sender.
export interface MessageOrigin {
  source: 'user' | 'lead' | 'relay' | 'card' | 'schedule' | 'system' | 'legacy';
  readOnly?: boolean;
  task?: string;
  managed?: boolean;
  project?: string;
  account?: string;
  checkout?: string;
  queueId?: string;
}
export function messageOrigin(value: unknown): MessageOrigin {
  const row = record(value);
  const source = row.source;
  if (source !== 'user' && source !== 'lead' && source !== 'relay' && source !== 'card' &&
      source !== 'schedule' && source !== 'system' && source !== 'legacy') return {source:'legacy',readOnly:true};
  return {source, readOnly: row.readOnly === true, managed: row.managed === true,
    project: text(row.project) || undefined, task: text(row.task) || undefined,
    account: text(row.account) || undefined, checkout: text(row.checkout), queueId: text(row.queueId) || undefined};
}

export interface Turn {
  readonly projectUid?: string;
  readonly hostId?: string;
  launchPending?: boolean;
  logInstance?: string;
  syncIssue?: string;
  readonly instruction?: MessageOrigin;
  readonly id: string;
  /** `node`: launched by this service; `python`: a Python task, shown read-only. */
  origin?: 'node' | 'python';
  readonly account?: string;
  readonly type?: string;
  readonly conversationId: string;
  readonly projectId: string;
  readonly prompt: string;
  /** Project uploads sent with the prompt, as container paths (/workspace/.coderfleet-uploads/…). */
  readonly images?: readonly string[];
  /** Tools run without asking (Python `auto`: bypass permissions / --yolo / always approve). */
  readonly auto?: boolean;
  /** The first turn of a fork: branch from `resumeId` at `messageId` (under `sessionId` when client-chosen). */
  readonly forkAt?: { readonly sessionId?: string; readonly messageId?: string };
  /** Native per-turn fork point reported in the log (Codex `turnId`, Antigravity `messageId`); never returned directly by the API. */
  forkPoint?: string;
  /** Only in turns of older versions: the service sent the job's agent back, its criteria unmet, for the n-th time. Still read, never written. */
  readonly checkRound?: number;
  /**
   * Sent by the service, not the user: `review` is the independent reviewer of the job's changes (read-only, on the conversation's own
   * project and account: Claude in the author's session through a sub-agent, the other engines in a fresh session); `accept` asks the
   * agent to merge. `review-feedback` (an older version's: the reviewer's findings handed back to the author) is still read, never written.
   */
  readonly role?: 'review' | 'review-feedback' | 'accept';
  readonly requestedModel: string;
  /** 思考强度 picked for this turn (tasks.ts EFFORTS); none: the model's own default. */
  readonly requestedEffort?: string;
  /** What the user may want to say next, as the agent guessed after this turn (Claude Code's prompt suggestion). */
  suggestion?: string;
  readonly createdAt: string;
  /** When the user sent its message, set when it waited in the queue (a follow-up) before the turn started; otherwise `createdAt` is that time. */
  readonly sentAt?: string;
  readonly resumeId: string;
  status: Status;
  sessionId?: string;
  model?: string;
  answer: string;
  tools: Tool[];
  /** Text and tool calls in the order they happened; `answer` keeps the full text. */
  blocks?: Block[];
  permission?: Permission;
  /** How each wait of the turn ended, by its request id (the latest ones): approved or answered, refused by somebody, or
   * refused because nobody answered in time (`timed_out`), or dropped with the turn. Read from the log, so a restart keeps it. */
  closed?: Record<string, PermissionEnd>;
  /** When each wait of the turn still open began, by its request id, kept with the turn's record: reading the log again
   * after a restart gives the wait its first time, not the restart's (a log from before `at` was written in the event). */
  asked?: Record<string, string>;
  error?: string;
  interrupted?: boolean;
  finishedAt?: string;
  /** Capability for this run's control mailbox; never returned by the API. */
  controlToken?: string;
  controlReady?: boolean;
  /** What the running worker's control channel accepts (`message`: mid-turn messages). */
  capabilities?: string[];
  /**
   * Rebuilt from the log, never saved: messages sent mid-turn wait here until the agent's
   * next message starts (when the model reads them), and whether the next text starts a block.
   */
  heldMessages?: Block[];
  messageStarted?: boolean;
  /** Bytes of the worker's event log already applied to this record. */
  logOffset?: number;
  launchedAt?: string;
  cancelRequested?: boolean;
}

export function active(turn: Turn): boolean {
  return turn.status === 'starting' || turn.status === 'running';
}

/** Hosts an App-managed local backend may listen on: loopback, or every interface for phones on the LAN. */
export const LOCAL_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '0.0.0.0'];

/** How this computer reaches a local backend: over loopback even when it listens on every interface. */
export function localUrl(config: { host: string; port: number }): string {
  return 'http://' + (config.host === '0.0.0.0' ? '127.0.0.1' : config.host) + ':' + config.port;
}
