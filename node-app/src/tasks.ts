// Host side of a conversation turn, following the Python scheduler's worker
// protocol: artifacts and a task specification are written to the project's
// .coderfleet-tasks directory, the worker is started detached inside the
// persistent container, and the service reads its event log and exit file from
// the bind-mounted project directory. A restarted service resumes from the
// saved log offset; the prompt is never replayed.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type WorkspaceProject } from './conf.js';
import { CHUNK, Uncertain, type Execution, type RunOptions, type WorkerRef, type WorkerSample, type ControlInput } from './execution.js';
import { ControlMailbox } from './control.js';
import { accountExec, assertContainer, checkWorkerAccess, containerPath, execDetached, execText, quote, signalGroup, workerAlive } from './docker.js';
import { entries, message, questionsFrom, record, text, type PermissionEnd, type RecordValue, type ToolStatus, type Turn } from './state.js';
import type { WorkspaceStore } from './store.js';

export const PERMISSION_TIMEOUT_SECONDS = 600;
const START_GRACE = 60_000;
const PROBE_INTERVAL = 10_000;
const EXIT_GRACE = 1_000;
/** How long a stop request may go unanswered before the next, harder step: interrupt → TERM → KILL. */
const STOP_ESCALATION = 20_000;
const MAX_ANSWER = 4_000_000;
const TASKS = '.coderfleet-tasks';

/** The in-container worker for each account type that supports conversations. */
const WORKERS: Readonly<Record<string, string>> = {
  claude: 'claude-worker.js', codex: 'codex-worker.js', opencode: 'opencode-worker.js', pi: 'pi-worker.js', hermes: 'hermes-worker.js',
  antigravity: 'acp-worker.js', kimi: 'acp-worker.js', kiro: 'acp-worker.js', droid: 'droid-worker.js', copilot: 'copilot-worker.js', dsh: 'acp-worker.js', grok: 'acp-worker.js',
};
/**
 * Account types whose worker, in auto mode, still asks before what the fixed rules name (fixed-rules.ts): only these
 * get auto mode without the user choosing it (a conversation 领航 opens, a scheduled run). Claude: a
 * PreToolUse hook in the SDK; Codex, Grok and Antigravity: their CLI's own PreToolUse hook reaching the worker
 * (guard.ts). The others approve every call in auto mode (Kimi and DeepSeek Harness over ACP, OpenCode, Hermes' --yolo) or never ask (Pi).
 */
export const AUTO_KEEPS_FIXED_RULES: ReadonlySet<string> = new Set(['claude', 'codex', 'grok', 'antigravity']);
const BUNDLE_FILES = ['control.js', 'worker-kit.js', 'agent-tools.js', 'fixed-rules.js', 'guard.js', 'guard-hook.js', 'claude-models.js', ...new Set(Object.values(WORKERS))];

/** Worker files plus the vendored SDKs, copied into each project under a content hash. */
interface Bundle { readonly name: string; readonly files: ReadonlyMap<string, Buffer> }
let bundle: Bundle | undefined;

function addTree(files: Map<string, Buffer>, directory: string, prefix: string): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) addTree(files, path, prefix + entry.name + '/');
    else files.set(prefix + entry.name, readFileSync(path));
  }
}

function workerBundle(): Bundle {
  if (bundle) return bundle;
  const files = new Map<string, Buffer>();
  for (const name of BUNDLE_FILES) files.set(name, readFileSync(fileURLToPath(new URL('./' + name, import.meta.url))));
  addTree(files, fileURLToPath(new URL('./vendor/', import.meta.url)), '');
  // Do not reuse a complete but unreadable bundle copied by a previous agent under umask 077.
  const hash = createHash('sha256').update('shared-bundle-v2\0');
  for (const [name, bytes] of [...files].sort(([left], [right]) => left.localeCompare(right))) hash.update(name).update('\0').update(bytes);
  bundle = { name: 'node-workers-' + hash.digest('hex').slice(0, 16), files };
  return bundle;
}

/** Copies the bundle into the project once; a partially copied directory is never used. */
function installBundle(host: string): string {
  const current = workerBundle();
  const target = join(host, current.name);
  if (existsSync(join(target, '.complete'))) return current.name;
  const staging = target + '.' + randomBytes(6).toString('hex') + '.tmp';
  mkdirSync(staging, { mode: 0o700 });
  try {
    // Set modes after creation: the agent keeps its private umask for credentials and state.
    const directories = new Set([staging]);
    const copy = (name: string, bytes: Buffer | string): void => {
      const path = join(staging, name);
      for (let dir = dirname(path); !directories.has(dir); dir = dirname(dir)) directories.add(dir);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes, { flag: 'wx' });
      chmodSync(path, 0o644);
    };
    for (const [name, bytes] of current.files) copy(name, bytes);
    copy('package.json', '{"type":"module"}\n');
    copy('.complete', '');
    for (const dir of directories) chmodSync(dir, 0o755);
    renameSync(staging, target);
  }
  catch (error) {
    rmSync(staging, { recursive: true, force: true });
    if (!existsSync(join(target, '.complete'))) throw error;
  }
  return current.name;
}

export function chatSupported(type: string): boolean { return type in WORKERS; }

/** Account types whose agent can be told which model to use (Pi and Hermes use their defaults). */
export function takesModel(type: string): boolean { return chatSupported(type) && type !== 'pi' && type !== 'hermes'; }
/** Account types whose models can be listed (`GET projects/<name>/models`); other types with takesModel accept a name. */
export const MODEL_LISTS: ReadonlySet<string> = new Set(['claude', 'codex', 'antigravity', 'grok', 'dsh']);
function writeShared(path: string, bytes: Buffer | string): void {
  const temporary = path + '.' + randomBytes(6).toString('hex') + '.tmp';
  writeFileSync(temporary, bytes, { mode: 0o644 });
  chmodSync(temporary, 0o644);
  renameSync(temporary, path);
}

export function hostTaskDirectory(project: WorkspaceProject): string { return join(project.path, TASKS); }

/** 思考强度 (Claude Code's effort levels), lowest first, with the names every client shows. */
export const EFFORTS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'low', label: '低' }, { id: 'medium', label: '中' }, { id: 'high', label: '高' }, { id: 'xhigh', label: '更高' }, { id: 'max', label: '最高' },
];

/** `efforts`: the 思考强度 levels the model takes (absent: it has none, and the composer offers no choice). */
export interface ModelChoice { readonly id: string; readonly label: string; readonly title?: string; readonly efforts?: readonly { readonly id: string; readonly label: string }[] }

/**
 * The models a Claude project's account may use, as Claude Code lists them
 * (SDK `supportedModels()`, run in the container with that account's sign-in
 * and settings). Its `default` row becomes id '' — no `--model` — labelled
 * with the model it currently resolves to.
 */
export async function claudeModels(dockerPath: string, project: WorkspaceProject): Promise<ModelChoice[]> {
  await assertContainer(dockerPath, project);
  const host = hostTaskDirectory(project);
  mkdirSync(host, { recursive: true });
  chmodSync(host, 0o777);
  const bundleName = installBundle(host);
  const inside = (name: string): string => containerPath(TASKS + '/' + bundleName + '/' + name);
  const stdout = await execText(dockerPath, project.container,
    ['node', inside('claude-models.js'), inside('claude-agent-sdk'), containerPath('').replace(/\/$/, '')], 60_000);
  const rows = entries(JSON.parse(stdout.trim().split('\n').at(-1) || '[]'));
  return rows.flatMap(row => {
    const id = text(row.value);
    if (!id) return [];
    const levels = Array.isArray(row.efforts) ? row.efforts : [];
    const efforts = EFFORTS.filter(level => levels.includes(level.id));
    const extra = efforts.length ? { efforts } : {};
    if (id !== 'default') return [{ id, label: text(row.displayName) || id, title: text(row.description), ...extra }];
    const resolved = text(row.resolvedModel);
    const name = text(rows.find(other => other !== row && text(other.resolvedModel) === resolved)?.displayName) || resolved;
    return [{ id: '', label: name ? '默认（' + name + '）' : '默认模型', title: text(row.description), ...extra }];
  });
}

const DETAIL_KEYS = ['command', 'cmd', 'file_path', 'filePath', 'path', 'notebook_path', 'pattern', 'query', 'url', 'description', 'prompt', 'skill'];

/** One short line describing a tool call's input, for the conversation view. */
export function toolDetail(input: unknown): string {
  const value = record(input);
  for (const key of DETAIL_KEYS) {
    const raw = value[key];
    const line = Array.isArray(raw) ? raw.map(text).join(' ') : text(raw);
    if (line.trim()) return line.replace(/\s+/g, ' ').trim().slice(0, 160);
  }
  const changes = entries(value.changes).map(change => text(change.path)).filter(Boolean);
  if (changes.length) return changes.join(', ').slice(0, 160);
  return '';
}

const MAX_TOOL_OUTPUT = 64 * 1024;
const MAX_TOOL_INPUT = 16 * 1024;

/** A tool result's text: a string, or the text blocks of a content array (images are skipped). */
export function resultText(content: unknown): string {
  const value = typeof content === 'string' ? content
    : Array.isArray(content) ? content.map(block => record(block).type === 'text' || typeof record(block).text === 'string' ? text(record(block).text) : '').filter(Boolean).join('\n')
      : content && typeof content === 'object' ? JSON.stringify(content, null, 2) : '';
  return value.length > MAX_TOOL_OUTPUT ? value.slice(0, MAX_TOOL_OUTPUT) + '\n…（输出过长，已截断）' : value;
}

function capInput(input: unknown): unknown {
  const serialized = JSON.stringify(input ?? {});
  return serialized.length > MAX_TOOL_INPUT ? { truncated: serialized.slice(0, MAX_TOOL_INPUT) + '…' } : input ?? {};
}

function setTool(turn: Turn, id: string, status: ToolStatus): boolean {
  const index = turn.tools.findIndex(tool => tool.id === id);
  const current = turn.tools[index];
  if (!current || current.status === status) return false;
  turn.tools[index] = { ...current, status };
  return true;
}

/** Moves messages sent mid-turn into the turn, where the agent's next message begins (or at its end). */
export function releaseHeld(turn: Turn): void {
  if (!turn.heldMessages?.length) return;
  (turn.blocks ??= []).push(...turn.heldMessages);
  delete turn.heldMessages;
}

/** Adds a paragraph of its own to the turn's answer. */
function say(turn: Turn, paragraph: string): boolean {
  if (turn.answer.length >= MAX_ANSWER) return false;
  turn.answer = (turn.answer + (turn.answer ? '\n\n' : '') + paragraph).slice(0, MAX_ANSWER);
  (turn.blocks ??= []).push({ kind: 'text', text: paragraph });
  turn.messageStarted = true;
  return true;
}

/** Applies one worker event to the turn record. Returns true when the record changed. */
/**
 * When a wait began: the worker's time in the event (the log keeps it), else the time kept with the turn for this same
 * request (a log from before that), else now (first seen). Recorded on the turn, so it is saved with it.
 */
export function askedAt(turn: Turn, event: RecordValue, now = new Date().toISOString()): string {
  const id = text(event.tool_call_id);
  const written = text(event.at);
  // A wait seen before keeps its first time, whichever other waits were read in between.
  const at = turn.asked?.[id] ?? (written && Number.isFinite(Date.parse(written)) ? written : now);
  const kept = Object.entries({ ...turn.asked, [id]: at });
  turn.asked = Object.fromEntries(kept.slice(-ASKED_KEPT));
  return at;
}

/** A wait is over: its time is not kept any more. Only the waits still open are, so reading a long log again (each
 * earlier wait opened and closed again on the way) never pushes out the one still waiting. */
export function answered(turn: Turn, id: string): void {
  if (!turn.asked || !(id in turn.asked)) return;
  const { [id]: _over, ...open } = turn.asked;
  if (Object.keys(open).length) turn.asked = open; else delete turn.asked;
}

/** Open waits of one turn whose times are kept (the latest; more are never open at once). */
const ASKED_KEPT = 50;

const ENDS: ReadonlySet<string> = new Set(['approved', 'answered', 'denied', 'timed_out', 'cancelled']);
/** Keeps how a wait ended (`Turn.closed`): what 领航 says of a card nobody answered goes by it (refused in time, or timed out). */
export function ended(turn: Turn, id: string, status: string): void {
  if (!id || !ENDS.has(status)) return;
  const kept = Object.entries({ ...turn.closed, [id]: status as PermissionEnd }).slice(-ASKED_KEPT);
  turn.closed = Object.fromEntries(kept);
}

export function applyEvent(turn: Turn, event: RecordValue): boolean {
  const type = event.type;
  if (type === 'system') {
    // /compact answers with nothing but this: say it in the answer, so every client shows it.
    // (Claude Code's own event, so it carries no task ID. Compaction it starts by itself stays unsaid, as before.)
    if (event.subtype === 'compact_boundary') {
      const numbers = record(event.compact_metadata);
      if (numbers.trigger !== 'manual') return false;
      const tokens = (value: unknown): string => typeof value === 'number' && value >= 0 ? (value >= 1000 ? (value / 1000).toFixed(1) + 'k' : String(value)) : '';
      const before = tokens(numbers.pre_tokens);
      const after = tokens(numbers.post_tokens);
      return say(turn, '> 已压缩上下文' + (before && after ? '：' + before + ' → ' + after + ' tokens' : '。'));
    }
    // Converted history events (Python logs) carry no task ID.
    if (event.task_id !== turn.id && event.history !== true) return false;
    const manual = turn.type === 'copilot' || turn.type === 'kiro' || turn.type === 'hermes' ? { manualOnly: true } : {};
    switch (event.subtype) {
      case 'coderfleet_session':
      case 'coderfleet_acp_session': turn.sessionId = text(event.session_id) || turn.sessionId; return true;
      case 'coderfleet_fork_point': turn.forkPoint = text(event.point) || turn.forkPoint; return true;
      case 'coderfleet_question_pending': {
        // Claude asks under the tool call's own ID; an ACP agent names the call apart (`tool_use_id`), and its row waits with the card.
        const toolId = text(event.tool_use_id) || text(event.tool_call_id);
        turn.permission = { ...manual, id: text(event.tool_call_id), title: '需要你回答', details: '', allow: true, toolId, questions: questionsFrom(event.questions), askedAt: askedAt(turn, event) };
        if (text(event.tool_use_id)) setTool(turn, toolId, 'waiting');
        return true;
      }
      case 'coderfleet_control_ready':
        turn.controlReady = true;
        turn.capabilities = Array.isArray(event.capabilities) ? event.capabilities.filter((item): item is string => typeof item === 'string') : [];
        if (turn.status === 'starting') turn.status = 'running';
        return true;
      case 'coderfleet_message_accepted': {
        // A message sent while the turn ran; the agent takes it into this run.
        const images = Array.isArray(event.images) ? event.images.filter((item): item is string => typeof item === 'string') : [];
        // The model reads it when its next message starts; until then the current one may still stream.
        // Its time is the worker's, kept in the log, so reading the log again gives the same one; none in older logs.
        const at = text(event.at);
        (turn.heldMessages ??= []).push({ kind: 'user', text: text(event.text), ...(images.length ? { images } : {}), ...(at && Number.isFinite(Date.parse(at)) ? { at } : {}) });
        return true;
      }
      case 'coderfleet_permission_pending': {
        const details = JSON.stringify(event.tool_input ?? {}, null, 2).slice(0, 16_000);
        // Claude reports the tool-use ID as the approval ID; Antigravity sends it separately.
        const toolId = text(event.tool_use_id) || text(event.tool_call_id);
        turn.permission = { ...manual, id: text(event.tool_call_id), title: text(event.tool_name) || 'Tool approval', details, allow: event.can_allow === true, toolId, askedAt: askedAt(turn, event) };
        setTool(turn, toolId, 'waiting');
        return true;
      }
      case 'coderfleet_question_closed':
      case 'coderfleet_permission_closed': {
        answered(turn, text(event.tool_call_id));
        ended(turn, text(event.tool_call_id), text(event.status));
        const permission = turn.permission;
        if (!permission || permission.id !== event.tool_call_id) return false;
        const toolId = permission.toolId;
        if (toolId) {
          const status = event.status === 'approved' || event.status === 'answered' ? 'running'
            : event.status === 'denied' || event.status === 'timed_out' ? 'denied' : 'interrupted';
          if (turn.tools.some(tool => tool.id === toolId)) setTool(turn, toolId, status);
          else if (status !== 'running' && !permission.questions) {
            // The approval came before the call itself; record the outcome so the later
            // error result of a rejected call does not read as a failure.
            let input: unknown;
            try { input = JSON.parse(permission.details); } catch { input = {}; }
            turn.tools.push({ id: toolId, title: permission.title, status, detail: toolDetail(input) });
            (turn.blocks ??= []).push({ kind: 'tool', id: toolId });
          }
        }
        delete turn.permission;
        return true;
      }
      case 'coderfleet_interrupted': turn.interrupted = true; return true;
      case 'coderfleet_background_stopped': {
        // Said in the answer itself, so every client shows it without a field of its own.
        const names = Array.isArray(event.tasks) ? event.tasks.filter((item): item is string => typeof item === 'string' && item !== '') : [];
        return say(turn, '> 这一轮结束时还有后台命令没跑完，已经停掉' + (names.length ? '：' + names.join('、') : '。'));
      }
      default: return false;
    }
  }
  // A sub-agent's messages carry its Agent call's ID: its text is not the answer,
  // and its tool calls are steps of that Agent call.
  const parent = text(event.parent_tool_use_id);
  if (type === 'stream_event') {
    if (parent) return false;
    if (record(event.event).type === 'message_start') {
      releaseHeld(turn);
      turn.messageStarted = true;
      return true;
    }
    const delta = record(record(event.event).delta);
    if (record(event.event).type !== 'content_block_delta' || delta.type !== 'text_delta') return false;
    const chunk = text(delta.text);
    if (turn.answer.length >= MAX_ANSWER) return false;
    const blocks = turn.blocks ??= [];
    const last = blocks.at(-1);
    // A new assistant message is a new paragraph, never glued to the previous one.
    const fresh = turn.messageStarted === true;
    turn.messageStarted = false;
    turn.answer = (turn.answer + (fresh && turn.answer ? '\n\n' : '') + chunk).slice(0, MAX_ANSWER);
    if (last?.kind === 'text' && !fresh) last.text += chunk; else blocks.push({ kind: 'text', text: chunk });
    return true;
  }
  if (type === 'assistant' || type === 'user') {
    let changed = false;
    // What a slash command printed (/context, /usage): Claude Code hands it over as one whole
    // message that was never streamed, so it is the answer text here.
    if (type === 'assistant' && !parent && text(event.local_command_source)) {
      const printed = (Array.isArray(record(event.message).content) ? record(event.message).content as unknown[] : [])
        .map(block => record(block).type === 'text' ? text(record(block).text) : '').filter(Boolean).join('\n\n');
      if (printed) changed = say(turn, printed);
    }
    for (const block of Array.isArray(record(event.message).content) ? record(event.message).content as unknown[] : []) {
      const item = record(block);
      if (item.type === 'tool_use' && text(item.id) && !turn.tools.some(tool => tool.id === item.id)) {
        // The approval can arrive before the tool call itself.
        const status: ToolStatus = turn.permission?.toolId === item.id ? 'waiting' : 'running';
        turn.tools.push({ id: text(item.id), title: text(item.name) || 'Tool', status, detail: toolDetail(item.input), input: capInput(item.input), ...(parent ? { parent } : {}) });
        if (!parent) (turn.blocks ??= []).push({ kind: 'tool', id: text(item.id) });
        changed = true;
      } else if (item.type === 'tool_result') {
        const current = turn.tools.find(tool => tool.id === item.tool_use_id);
        const output = resultText(item.content);
        if (current && (output || item.output_unreported === true)) {
          const index = turn.tools.indexOf(current);
          turn.tools[index] = { ...current, ...(output ? { output } : { outputUnreported: true }) };
          changed = true;
        }
        // A rejected call reports an error result; it stays "denied", not "failed".
        if (current && current.status !== 'denied') changed = setTool(turn, current.id, item.is_error ? 'failed' : 'completed') || changed;
      }
    }
    return changed;
  }
  // Claude Code's guess at the user's next message, after the turn's result (its own event: no task ID).
  if (type === 'prompt_suggestion') {
    const suggestion = text(event.suggestion).trim().slice(0, 300);
    if (!suggestion || suggestion === turn.suggestion) return false;
    turn.suggestion = suggestion;
    return true;
  }
  if (type === 'error') { turn.error = text(event.message) || 'Antigravity failed'; return true; }
  return false;
}

/** A confirmed refusal is the only safe point to fall back to the queue. */
export class MessageRefused extends Error {}


export class LocalExecution implements Execution {
  /** Turns being stopped: the last step taken and when. */
  private readonly signalled = new Map<string, { step: 'interrupt' | 'TERM' | 'KILL'; at: number }>();
  private readonly lastProbe = new Map<string, {at:number; missing?:number}>();

  public taskEnv?: (project: WorkspaceProject, turn: Turn) => Promise<Record<string, string>>;
  constructor(private readonly dockerPath:string) {}
  forget(id:string) { this.signalled.delete(id); this.lastProbe.delete(id); }

  private paths(project: WorkspaceProject, turn: WorkerRef) {
    const host = hostTaskDirectory(project);
    return {
      host, log: join(host, turn.id + '.log'), exit: join(host, turn.id + '.exit'),
      diagnostic: join(host, turn.id + '.sdk-diagnostic.log'), state: join(host, turn.id + '.sdk-state.json'),
      control: join(host, turn.id + '.control'), spec: join(host, turn.id + '.sdk.json'),
    };
  }

  private mailbox(project: WorkspaceProject, turn: WorkerRef): ControlMailbox {
    if (!turn.controlToken) throw new Error('This turn has no control channel');
    return new ControlMailbox(this.paths(project, turn).control, turn.id, turn.controlToken);
  }


  async start(project:WorkspaceProject, turn:Turn, run:RunOptions, beforeLaunch?: () => void):Promise<void> {
      const paths = this.paths(project, turn);
      mkdirSync(paths.host, { recursive: true });
      chmodSync(paths.host, 0o777);
      const workerFile = WORKERS[project.account.type];
      if (!workerFile) throw new Error(project.account.type + ' 账号暂不支持对话');
      const bundleName = installBundle(paths.host);
      const inside = (name: string): string => containerPath(TASKS + '/' + name);
      turn.controlToken ??= randomBytes(32).toString('hex');
      turn.controlReady = false;
      turn.logOffset = 0;
      writeShared(paths.spec, JSON.stringify({
        task_id: turn.id, cwd: run.cwd || containerPath('').replace(/\/$/, ''), prompt: (run.preamble ?? '') + turn.prompt, images: turn.images ?? [], auto: turn.auto === true, session_id: turn.resumeId, ...(run.readOnly ? { read_only: true } : {}),
        ...(turn.forkAt ? {
          fork_session: true,
          ...(turn.forkAt.sessionId ? { fork_session_id: turn.forkAt.sessionId } : {}),
          ...(turn.forkAt.messageId ? { resume_session_at: turn.forkAt.messageId } : {}),
        } : {}),
        model: project.account.type === 'dsh' ? '' : turn.requestedModel, ...(turn.requestedEffort ? { effort: turn.requestedEffort } : {}), ...(run.suggestions ? { suggestions: true } : {}), ...(run.closeBranch && !run.readOnly ? { close_branch: true } : {}), env_auth: project.account.auth === 'env',
        state_path: inside(turn.id + '.sdk-state.json'), control_module: inside(bundleName + '/control.js'),
        control_directory: inside(turn.id + '.control'), control_token: turn.controlToken,
        permission_timeout: PERMISSION_TIMEOUT_SECONDS, sdk_directory: inside(bundleName + '/claude-agent-sdk'),
        vendor_directory: inside(bundleName), project_id: turn.projectId, agent: project.account.type,
      }));
      const log = quote(inside(turn.id + '.log'));
      const exit = quote(inside(turn.id + '.exit'));
      const script = inside(bundleName + '/' + workerFile);
      const spec = inside(turn.id + '.sdk.json');
      await checkWorkerAccess(this.dockerPath, project, containerPath(TASKS), script, spec);
      const body = '( setsid -w node ' + quote(script) + ' --spec ' + quote(spec)
        + ' --task-marker ' + quote('coderfleet-task-' + turn.id) + ' ) >> ' + log + ' 2>> ' + quote(inside(turn.id + '.sdk-diagnostic.log'))
        + '; cf_rc=$?; echo $cf_rc > ' + exit + '.tmp; mv ' + exit + '.tmp ' + exit;
      const extra = await this.taskEnv?.(project, turn) ?? {};
      // A container shared by several accounts carries no account's settings itself (compose.ts): the turn brings its own.
      const own = accountExec(project, turn.requestedModel);
      beforeLaunch?.();
      await execDetached(this.dockerPath, project.container, { ...own.env, ...extra, CODERFLEET_TASK_ID: turn.id }, body, own.envFile);

  }

  async control(project:WorkspaceProject, ref:WorkerRef, input:ControlInput) {
    const box=this.mailbox(project,ref);
    box.submit(input.id,input.kind,input.payload,input.kind==='tool_result'?60:10);
    if (!input.wait) return;
    const limit=Date.now()+10_000;
    do {
      const reply=box.reply(input.id);
      if (reply) return reply;
      await new Promise(resolve=>setTimeout(resolve,50));
    } while (Date.now()<limit);
    throw new Uncertain('The message was delivered but not confirmed yet. It will not be resent.');
  }

  async sample(project:WorkspaceProject, turn:WorkerRef, offset:number):Promise<WorkerSample> {
    const paths=this.paths(project,turn);
    // Read the exit marker first. Only then is the size of the worker log final.
    const exit=existsSync(paths.exit)?Number(readFileSync(paths.exit,'utf8').trim()):undefined;
    const result:WorkerSample={offset,length:0,data:''};
    if (existsSync(paths.log)) {
      const fd=openSync(paths.log,'r');
      try {
        const stat=fstatSync(fd);
        result.length=stat.size;
        result.instance=stat.dev+'-'+stat.ino;
        if (offset<stat.size) {
          const bytes=Buffer.alloc(Math.min(CHUNK,stat.size-offset));
          const size=readSync(fd,bytes,0,bytes.length,offset);
          result.data=bytes.subarray(0,size).toString('base64');
        }
      } finally {closeSync(fd);}
    }
    if (exit!==undefined) {
      result.exit=exit;
      if (exit!==0) result.failure=this.diagnostic(paths.diagnostic);
    } else if (!result.data) result.failure=await this.probe(project,turn,paths.state,paths.exit);
    return result;
  }

  private diagnostic(path: string): string {
    try { return readFileSync(path, 'utf8').trim().split('\n').slice(-5).join('\n').slice(-2_000); }
    catch { return ''; }
  }

  private workerState(path: string): { pid: number; pgid: number } | undefined {
    try {
      const value = record(JSON.parse(readFileSync(path, 'utf8')));
      return Number.isInteger(value.pid) && Number.isInteger(value.pgid) ? { pid: value.pid as number, pgid: value.pgid as number } : undefined;
    } catch { return undefined; }
  }

  private async probe(project: WorkspaceProject, turn: WorkerRef, statePath: string, exitPath: string): Promise<string|undefined> {
    const last = this.lastProbe.get(turn.id);
    const now=Date.now();
    if (last && now-last.at < (last.missing ? EXIT_GRACE : PROBE_INTERVAL)) return;
    this.lastProbe.set(turn.id,{at:now});
    const state = this.workerState(statePath);
    if (!state) {
      if (Date.now() - Date.parse(turn.launchedAt ?? turn.createdAt) > START_GRACE) {
        return this.diagnostic(statePath.replace(/\.sdk-state\.json$/, '.sdk-diagnostic.log')) || 'The worker did not start in the container';
      }
      return;
    }
    // A Docker failure throws here and leaves the turn active.
    if (await workerAlive(this.dockerPath, project.container, state.pid, turn.id)) return;
    if (existsSync(exitPath)) return;
    // The PID belongs to the worker, the atomic .exit rename to its parent
    // shell. A negative probe between the two says nothing about the result.
    // Let ordinary ticks continue draining the log. Confirm the same missing
    // PID after a grace period before declaring failure, without re-dispatch.
    if (last?.missing !== state.pid) {
      this.lastProbe.set(turn.id,{at:Date.now(),missing:state.pid});
      return;
    }
    return 'The worker stopped without a result. The prompt was not replayed.';
  }

  /**
   * Asks the worker to stop, and stops it harder when it has not exited after
   * STOP_ESCALATION: a native interrupt first, then TERM, then KILL of its process group.
   */
  public async stop(project: WorkspaceProject, turn: WorkerRef): Promise<void> {
    const last = this.signalled.get(turn.id);
    if (last && (last.step === 'KILL' || Date.now() - last.at < STOP_ESCALATION)) return;
    if (!last && turn.controlReady) {
      try {
        this.mailbox(project, turn).submit('interrupt', 'interrupt', {});
        this.signalled.set(turn.id, { step: 'interrupt', at: Date.now() });
        return;
      } catch { /* the channel closed; fall back to stopping the process group */ }
    }
    const state = this.workerState(this.paths(project, turn).state);
    if (!state) return; // retried on the next tick once the worker has started
    const step = last?.step === 'TERM' ? 'KILL' : 'TERM';
    await signalGroup(this.dockerPath, project.container, state.pgid, step);
    this.signalled.set(turn.id, { step, at: Date.now() });
  }

}

export class TaskRunner {
  private readonly busy = new Set<string>();
  /** Called once a turn has settled (done, failed or cancelled). */
  public onFinish?: (turn: Turn) => void;
  /** Called with the slash commands a turn's agent reported (slash.ts). */
  public onCommands?: (turn: Turn, commands: unknown) => void;
  /**
   * A call of CoderFleet's own tools from the turn's agent (agent-tools.ts): answered with `answerTool`. Read from the turn's
   * log once, as every other event.
   */
  public onToolCall?: (turn: Turn, call: { id: string; name: string; input: RecordValue; expiresAt?:number }) => void;

  readonly local:LocalExecution;
  public execution:(project:WorkspaceProject)=>Execution;
  public set taskEnv(env:LocalExecution['taskEnv']) { this.local.taskEnv=env; }
  constructor(private readonly store:WorkspaceStore, dockerPath:string,
    private readonly project:(id:string,account?:string)=>WorkspaceProject|undefined) {
    this.local=new LocalExecution(dockerPath);
    this.execution=()=>this.local;
  }

  private target(turn:Turn) {
    const p=this.project(turn.projectId,turn.account);
    if (!p) throw new Error('The project configuration is missing');
    if (turn.projectUid && turn.projectUid!==p.record.UID || turn.hostId && turn.hostId!==(p.record.HOST??'local'))
      throw new Error('原项目的执行机或身份已变更，只能查看历史');
    return p;
  }

  async launch(turn:Turn, run:RunOptions={}):Promise<void> {
    this.busy.add(turn.id);
    try {
      const p=this.target(turn);
      const execution=this.execution(p);
      turn.logOffset=0;
      turn.launchPending=true;
      if (execution===this.local) turn.controlToken=randomBytes(32).toString('hex');
      this.store.saveTurn(turn);
      await execution.start(p,turn,run);
      turn.launchedAt=new Date().toISOString();
      turn.launchPending=false;
      this.store.saveTurn(turn);
    } catch(error) {
      if (error instanceof Uncertain) { turn.syncIssue=error.message; this.store.saveTurn(turn); }
      else this.finish(turn,'failed',message(error));
    } finally { this.busy.delete(turn.id); }
  }

  private finish(turn: Turn, status: 'done' | 'failed' | 'cancelled', error?: string): void {
    turn.status = status;
    releaseHeld(turn);
    // Calls still open when the turn ends never reported a result.
    turn.tools = turn.tools.map(tool => tool.status === 'running' || tool.status === 'waiting'
      ? { ...tool, status: status === 'done' ? 'unknown' : 'interrupted' } : tool);
    if (error && !turn.error) turn.error = error;
    turn.controlReady = false;
    turn.finishedAt = new Date().toISOString();
    // Nothing waits in a turn that is over.
    delete turn.permission;
    delete turn.asked;
    this.store.saveTurn(turn);
    this.local.forget(turn.id);
    this.positions.delete(turn.id); this.tails.delete(turn.id);
    try { this.onFinish?.(turn); } catch (error) { console.error('Turn finish hook failed:', turn.id, message(error)); }
  }


  private async control(turn:Turn,input:ControlInput) {
    const p=this.target(turn);
    return this.execution(p).control(p,turn,input);
  }
  async waiting(turn:Turn,callId:string):Promise<boolean> {
    const reply=await this.control(turn,{id:'waiting-'+randomBytes(8).toString('hex'),kind:'tool_waiting',payload:{call_id:callId},wait:true});
    return reply?.status==='accepted' && reply.result.waiting===true;
  }
  async answerTool(turn:Turn,callId:string,answer:{text:string;error:boolean}) {
    await this.control(turn,{id:'tool-'+callId,kind:'tool_result',payload:{call_id:callId,text:answer.text.slice(0,32000),error:answer.error}});
  }
  async cancel(turn:Turn) {
    if (turn.origin!=='node') throw new Error('This turn is run by another service');
    const p=this.target(turn);
    await this.execution(p).stop(p,turn);
    turn.cancelRequested=true;
    this.store.saveTurn(turn);
    await this.tick(turn);
  }
  async message(turn:Turn,input:{text:string;images:string[]},id=randomBytes(8).toString('hex')) {
    if (!turn.controlReady || !turn.capabilities?.includes('message')) throw new Error('This turn cannot take messages');
    const reply=await this.control(turn,{id:'message-'+id,kind:'message',payload:input,wait:true});
    if (reply?.status==='rejected') throw new MessageRefused(reply.error || 'The worker rejected this message');
    if (!reply) throw new Uncertain('消息未确认');
    await this.tick(turn);
  }
  async decide(turn:Turn,permissionId:string,input:{decision:'allow'|'deny'}|{answers:Record<string,string>}) {
    const kind='answers' in input?'answer':'approval';
    const reply=await this.control(turn,{id:kind+'-'+permissionId,kind,payload:{tool_call_id:permissionId,...input},wait:true});
    if (reply?.status!=='accepted') throw new Error(reply?.error || 'The worker rejected this reply');
    await this.tick(turn);
  }

  private readonly tails=new Map<string,Buffer[]>();
  private readonly positions=new Map<string,number>();

  // After restart, reread from the last committed newline. Compare any suffix
  // already on disk before extending it. UTF-8 is decoded only at a newline.
  private receive(turn:Turn, sample:WorkerSample):void {
    const id=turn.id;
    const offset=this.positions.get(id)??turn.logOffset??0;
    const incoming=Buffer.from(sample.data,'base64');
    if (sample.offset!==offset || sample.length<offset+incoming.length ||
        turn.logInstance && sample.instance && turn.logInstance!==sample.instance)
      throw new Error('回合日志已被替换或截断，已暂停同步');
    if (!incoming.length) return;
    const mirror=this.store.logPath(id);
    const fd=openSync(mirror,'r');
    let overlap=0;
    try {
      const size=fstatSync(fd).size;
      if (size<offset || size>sample.length) throw new Error('回合日志长度不一致');
      overlap=Math.min(size-offset,incoming.length);
      if (overlap) {
        const known=Buffer.alloc(overlap);
        if (readSync(fd,known,0,overlap,offset)!==overlap || !known.equals(incoming.subarray(0,overlap)))
          throw new Error('回合日志内容冲突，保留原始记录');
      }
    } finally { closeSync(fd); }
    if (overlap<incoming.length) this.store.appendLog(id,incoming.subarray(overlap));
    turn.logInstance=sample.instance;
    this.positions.set(id,offset+incoming.length);
    const tail=this.tails.get(id)??[];
    const end=incoming.lastIndexOf(10);
    if (end<0) { tail.push(incoming); this.tails.set(id,tail); return; }
    tail.push(incoming.subarray(0,end+1));
    this.tails.set(id,end+1<incoming.length?[incoming.subarray(end+1)]:[]);
    const session=turn.sessionId;
    for (const line of Buffer.concat(tail).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      let event:RecordValue;
      try {event=record(JSON.parse(line));} catch { continue; }
      applyEvent(turn,event);
      if (event.type!=='system' || event.task_id!==id) continue;
      if (event.subtype==='coderfleet_tool_call' && text(event.call_id)) {
        const expiresAt=typeof event.expiresAt==='number'?event.expiresAt:undefined;
        if (expiresAt && expiresAt>Date.now()) this.onToolCall?.(turn,{
          id:text(event.call_id),name:text(event.name),input:record(event.arguments),expiresAt
        });
      }
      if (event.subtype==='coderfleet_commands') this.onCommands?.(turn,event.commands);
    }
    turn.logOffset=offset+end+1;
    if (turn.sessionId && turn.sessionId!==session && (turn.role!=='review' || !this.store.conversation(turn.conversationId)?.nativeSessionId))
      this.store.setNativeSession(turn.conversationId,turn.sessionId,id);
    this.store.saveTurn(turn);
  }

  async tick(turn:Turn):Promise<void> {
    if (turn.origin!=='node' || this.busy.has(turn.id) || turn.finishedAt) return;
    if (!turn.launchedAt && !turn.launchPending) {
      if (Date.now()-Date.parse(turn.createdAt)>START_GRACE) this.finish(turn,'failed','The turn was not started. The prompt was not sent.');
      return;
    }
    this.busy.add(turn.id);
    try {
      const p=this.target(turn);
      const execution=this.execution(p);
      if (turn.cancelRequested) await execution.stop(p,turn);
      for (let i=0;i<4;i++) {
        const offset=this.positions.get(turn.id)??turn.logOffset??0;
        const sample=await execution.sample(p,turn,offset);
        if (sample.pending) throw new Uncertain('正在确认是否已启动');
        if (turn.launchPending && !sample.data && !sample.failure && sample.exit===undefined) throw new Uncertain('正在确认是否已启动');
        this.receive(turn,sample);
        if (turn.launchPending || turn.syncIssue) {
          turn.launchedAt??=turn.createdAt;
          turn.launchPending=false;
          delete turn.syncIssue;
          this.store.saveTurn(turn);
        }
        if ((this.positions.get(turn.id)??offset)<sample.length) continue;
        if (sample.exit===undefined && !sample.failure) return;
        if (this.tails.get(turn.id)?.length) {
          this.finish(turn,'failed','日志结尾不完整，已保留原始记录');
        } else if (sample.exit===0) this.finish(turn,'done');
        else if (sample.exit===143 || turn.interrupted || turn.cancelRequested) this.finish(turn,'cancelled');
        else this.finish(turn,'failed',sample.failure || 'Worker exited with status '+sample.exit);
        return;
      }
    } catch(error) {
      if (turn.syncIssue!==message(error)) {turn.syncIssue=message(error); this.store.saveTurn(turn);}
    } finally {this.busy.delete(turn.id);}
  }
}
