import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, relative } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { gzip } from 'node:zlib';
import { ACCOUNT_TYPES, accountType } from './accounts.js';
import {
  addAccount, addProject, envKeys, migrateSystemModel, modelFor, readModels, removeModel, saveModel, setModelUse, MODEL_USES, SECRET_PLACEHOLDER, type ModelUse, initWorkspace, readDispatch, readSettings, readWorkspace, writeDispatch, loadConfig, workspaceTimeZone, removeAccount, setProjectActive, updateEnv, writeSettings, WorkspaceError, type Account, type WorkspaceProject, projectAs, setProjectAccounts, readProjectEnv, writeProjectEnv, projectHelperAccess, projectMountSpecs, setProjectHelper, setProjectMounts, defaultProjectImage, projectImage, readProjectDockerfile, setProjectImage, writeProjectDockerfile,
} from './conf.js';
import { systemTimeZone } from './timezone.js';
import { projectMounts } from './compose.js';
import { assertContainer, codexModels, containerPath, models, shellText } from './docker.js';
import { Devices, FailedAuth, type Device, type DeviceAccess } from './devices.js';
import { FollowUps, type FollowUp } from './follow-ups.js';
import { acceptPrompt, CHECK_ROUNDS, closedNote, criteria, criteriaIn, JobError, Jobs, open as jobOpen, preamble, reviewFeedback, reviewPrompt, reviewVerdict, subagentReview, unmetFeedback, type Criterion, type Job } from './jobs.js';
import { ForkError, forkOf, transcript } from './fork.js';
import { HELPER_ANSWERS, HELPER_CARD, HelperHost, type HelperPending } from './helper-host.js';
import { Lead, LeadError, LEAD_UPLOADS, leadUploads } from './lead.js';
import { Lifecycle, type Operation } from './lifecycle.js';
import { planProject, type CreateMode, type ProjectPlan } from './project-create.js';
import { label as ruleLabel, nextAfter, parseRule, ScheduleError, Schedules, type Run, type Schedule } from './schedules.js';
import { connectLink, ExtraAddresses, interfaceAddresses, listensBeyondLoopback, pairingLink, tailscaleName, type Address } from './mobile.js';
import { fallbackTitle, Titles } from './titles.js';
import { SEARCH_PAGE, SearchError, SearchIndex, searchWords, titleMatches } from './search.js';
import { playbooks, playbookSays, playbookSource } from './playbooks.js';
import { SKILL_DIRECTORIES, syncSkills } from './skills.js';
import { applyLine, briefFor, briefIsGoal, reviewItems, taskReviewFeedback, dispatchOfPrompt, checklist, lineWords, projectSummary, ensureChannel, readBoard, readReports, snapshot, standOf, jobStand, turnOf, WHO_LABEL, copyTaskFiles, handFile, FILE_FIELDS, TASK_UPLOADS, blockersOf, boardOrder, writeBoard, STATUSES, TaskBoard, TaskError, writeChannel, CHANNEL, statusOf, type Dispatch, type Target, type Task, type TaskStatus } from './taskboard.js';
import { FileAccessError, listFiles, previewFile, rawFile, resolveInside, sentFile, type Preview } from './files.js';
import { configured, SystemLLMError, systemLLM, TranslationCache, translateText } from './translate.js';
import { findPythonService, stopPythonTask, type PythonService } from './python-service.js';
import { active, identifier, message, readConfig, record, text, type Conversation, type Turn } from './state.js';
import { offered, SLASH_TYPES, SlashCommands, slashName, slashRefusal } from './slash.js';
import { WorkspaceStore } from './store.js';
import { AUTO_KEEPS_FIXED_RULES, chatSupported, claudeModels, EFFORTS, MODEL_LISTS, takesModel, TaskRunner, type ModelChoice } from './tasks.js';
import { Terminals } from './terminal.js';
import { NoContainerError, UsageTracker, usageSupported } from './usage.js';
import { BUILD_ID, VERSION } from './version.js';
import { Updates } from './updates.js';

class HttpError extends Error {
  public constructor(public readonly status: number, message: string) { super(message); }
}

/** Answers below this size are sent as they are: compressing them saves nothing. */
const GZIP_FROM = 1024;

function reply(request: IncomingMessage, response: ServerResponse, status: number, data: unknown): void {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const content = Buffer.from(JSON.stringify(data) ?? 'null');
  if (content.length < GZIP_FROM || !/\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''))) {
    response.writeHead(status, headers);
    response.end(content);
    return;
  }
  // Conversation lists and turns are repetitive JSON: about a fifth of the size over a phone's network.
  gzip(content, (error, packed) => {
    if (error) { response.writeHead(status, headers); response.end(content); return; }
    response.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    response.end(packed);
  });
}

async function body(request: IncomingMessage, limit = 160_000): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new HttpError(413, 'The request body is too large');
    chunks.push(buffer);
  }
  if (!size) return {};
  try { return record(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
  catch { throw new HttpError(400, 'Expected a JSON request body'); }
}

/** The largest attachment a message can carry. */
const MAX_UPLOAD = 500 * 1024 * 1024;
const TOO_LARGE = '附件不能超过 500 MB';
/** The most attachments one message carries. */
const MAX_ATTACHMENTS = 20;
/** What the first turn of work 领航 opened for an answer only is told before the task. */
const ANSWER_NOTE = '这次只要结论或说明，不要修改项目里的文件。做下去发现必须改文件才能回答，就停下，说清楚要改什么、为什么。\n\n';
// <16 hex>-<name> (or the older <16 hex>.<ext>); only characters the Python service also accepts.
const UPLOAD_NAME = '[a-f0-9]{16}[-.][\\p{L}\\p{N}_.-]{0,120}';
const UPLOAD_PATH = new RegExp('^/workspace/\\.coderfleet-uploads/' + UPLOAD_NAME + '$', 'u');
const LEAD_UPLOAD_PATH = new RegExp('^' + LEAD_UPLOADS + UPLOAD_NAME + '$', 'u');
const UPLOAD_TYPES: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/**
 * Saves the request's file in `directory` under a unique prefix plus the name in characters every
 * tool handles. The file is the request body (application/octet-stream, named by ?name=), written to
 * disk as it arrives; older clients send JSON { name, data: base64 }, which stays limited to 20 MB.
 */
async function saveUpload(request: IncomingMessage, url: URL, directory: string): Promise<{ file: string; name: string; size: number }> {
  const raw = (request.headers['content-type'] ?? '').startsWith('application/octet-stream');
  if (raw && Number(request.headers['content-length']) > MAX_UPLOAD) throw new HttpError(413, TOO_LARGE);
  const input = raw ? { name: url.searchParams.get('name') ?? '' } : await body(request, 28 * 1024 * 1024);
  const data = raw ? undefined : Buffer.from(text(input.data), 'base64');
  if (data && !data.length) throw new HttpError(400, '文件是空的');
  if (data && data.length > 20 * 1024 * 1024) throw new HttpError(400, '附件不能超过 20 MB');
  mkdirSync(directory, { recursive: true });
  const original = text(input.name).split(/[\\/]/).pop() ?? '';
  const dot = original.lastIndexOf('.');
  const extension = dot > 0 ? original.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) : '';
  const stem = (dot > 0 ? original.slice(0, dot) : original).normalize('NFC').replace(/[^\p{L}\p{N}_.-]+/gu, '_').replace(/^[_.]+|[_.]+$/g, '').slice(0, 80) || 'file';
  const file = randomBytes(8).toString('hex') + '-' + stem + (extension ? '.' + extension : '');
  let size = data?.length ?? 0;
  if (data) writeFileSync(join(directory, file), data, { mode: 0o644 });
  else {
    // Under a temporary name until it is complete: a dropped connection leaves nothing behind.
    const partial = join(directory, '.' + file + '.part');
    const counted = new Transform({ transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      done(size > MAX_UPLOAD ? new HttpError(413, TOO_LARGE) : null, chunk);
    } });
    try {
      await pipeline(request, counted, createWriteStream(partial, { mode: 0o644 }));
      if (!size) throw new HttpError(400, '文件是空的');
      renameSync(partial, join(directory, file));
    } catch (error) {
      rmSync(partial, { force: true });
      throw error;
    }
  }
  return { file, name: text(input.name).slice(0, 200), size };
}

/**
 * An uploaded file of `directory`, by its URL-encoded name: the whole file (up to 50 MB, as the file panel's raw read) with its
 * image type when it is one, or with `?preview=1` what the file panel shows of it (text, image or binary). Any type: a PDF or an
 * HTML file given with a message is opened again from the message, on the desktop and on a phone.
 */
function readUpload(directory: string, encoded: string, url: URL): Preview | { name: string; size: number; mime: string; data: string } {
  let file = '';
  try { file = decodeURIComponent(encoded); } catch { throw new HttpError(400, '无效的文件名'); }
  if (!/^[a-f0-9]{16}[-.][\p{L}\p{N}_.-]*$/u.test(file)) throw new HttpError(400, '无效的文件名');
  if (!existsSync(join(directory, file))) throw new HttpError(404, '文件不存在');
  if (url.searchParams.get('preview') === '1') return fileCall(() => previewFile(directory, file));
  return { ...fileCall(() => rawFile(directory, file)), mime: UPLOAD_TYPES[file.split('.').pop()?.toLowerCase() as string] ?? '' };
}

/** Validated upload references of a message: at most 20, each matching `pattern` and still a file of `directory`. */
function attached(value: unknown, pattern: RegExp, directory: string, where: string): string[] {
  const list = Array.isArray(value) ? value : [];
  if (list.length > MAX_ATTACHMENTS) throw new HttpError(400, '一次最多 ' + MAX_ATTACHMENTS + ' 个附件');
  if (!list.every(item => typeof item === 'string' && pattern.test(item) && !item.includes('..'))) throw new HttpError(400, '附件必须是' + where + '上传的文件');
  for (const item of list as string[]) if (!existsSync(join(directory, item.split('/').pop() as string))) throw new HttpError(400, '附件已不存在，请重新添加');
  return list as string[];
}

function size(input: Record<string, unknown>): [number, number] {
  const cols = Number(input.cols); const rows = Number(input.rows);
  return [Number.isFinite(cols) ? cols : 100, Number.isFinite(rows) ? rows : 30];
}

/** How old a project account's model list may get before the agent is asked again (the old list is still served meanwhile). */
const MODELS_TTL = 10 * 60_000;

type Handler = (request: IncomingMessage, params: string[], url: URL) => Promise<unknown>;

/**
 * What a paired phone's device token may call: the chat API only. Everything
 * else (accounts, projects management, terminals, settings, devices) needs the
 * backend's main token, which stays on the computer.
 */
const DEVICE_ROUTES: readonly [string, RegExp][] = [
  ['GET', /^health$/], ['GET', /^device$/], ['GET', /^time-zone$/], ['GET', /^updates$/], ['GET', /^projects$/], ['GET', /^projects\/[\w.-]+\/(models|commands)$/],
  ['GET', /^conversations$/], ['GET', /^conversations\/changes$/], ['GET', /^search$/], ['POST', /^conversations$/], ['PUT', /^conversations\/[\w-]+$/],
  ['GET', /^conversations\/[\w-]+\/(turns|changes|follow-ups)$/], ['POST', /^conversations\/[\w-]+\/(turns|fork)$/],
  ['DELETE', /^conversations\/[\w-]+\/follow-ups\/[\w-]+$/],
  ['POST', /^(projects\/[\w.-]+|lead)\/uploads$/], ['GET', /^(projects\/[\w.-]+|lead)\/uploads\/[^/]+$/],
  ['GET', /^turns\/[\w-]+\/tools\/.+$/], ['GET', /^turns\/[\w-]+\/files$/], ['POST', /^turns\/[\w-]+\/(permission|cancel)$/],
  ['GET', /^system-llm$/], ['POST', /^translate$/],
  // 领航: its thread, the user's words and answers to it, and who keeps a conversation. Its switch stays on the computer; its model is picked on either.
  ['GET', /^lead$/], ['GET', /^lead\/changes$/], ['POST', /^lead\/(messages|stop|dismiss|follow|asks\/[\w-]+|undo\/[\w-]+|amend\/[\w-]+)$/], ['DELETE', /^lead\/limits\/[\w.-]+$/], ['PUT', /^conversations\/[\w-]+\/lead$/],
  ['PUT', /^lead\/model$/],
  // 任务: the whole task board, as on the computer.
  ['POST', /^taskboard\/uploads$/], ['GET', /^taskboard\/uploads\/[^/]+$/],
  ['GET', /^taskboard(\/[a-f0-9]{12}(\/dispatches\/[a-f0-9]{12}\/changes|\/integration\/changes)?)?$/], ['POST', /^taskboard(\/[a-f0-9]{12}\/(check|dispatch|dispatches\/[a-f0-9]{12}\/(recall|accept|discard)|integration\/(accept|discard)))?$/],
  ['PUT', /^taskboard\/[a-f0-9]{12}$/], ['DELETE', /^taskboard\/[a-f0-9]{12}$/],
];
/** Adding and revoking devices and the addresses they use: on the computer itself only, so a token that got out cannot make itself a successor. */
const OWNER_ROUTES: readonly [string, RegExp][] = [['POST', /^devices$/], ['DELETE', /^devices\/[\w-]+$/], ['GET', /^mobile$/], ['PUT', /^mobile$/]];
const matches = (routes: readonly [string, RegExp][], method: string, path: string): boolean => routes.some(([allowed, pattern]) => allowed === method && pattern.test(path));

/** What a device token may call. Another computer's App (`full`): all but OWNER_ROUTES. A phone (`chat`): DEVICE_ROUTES. */
export function deviceAllowed(method: string, path: string, access: DeviceAccess = 'chat'): boolean {
  return access === 'full' ? !matches(OWNER_ROUTES, method, path) : matches(DEVICE_ROUTES, method, path);
}

const digest = (value: unknown): string => createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const LONG_POLL_MAX = 30_000;
/** Turns in one page of earlier history when the phone names no size. */
const EARLIER_PAGE = 10;
/** At most this many turns around a search hit (or after it) in one answer. */
const AROUND_MAX = 50;
/** A page size from the query: a whole number from 1 to 500, or 0 when absent or invalid (no paging). */
const count = (value: string | null): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 500) : 0;
};

type AuthedRequest = IncomingMessage & { device?: Device };

export interface ServeOptions {
  /** Called after an authenticated POST /v1/shutdown; only the standalone service passes it. */
  readonly onShutdown?: () => void;
}

export async function serve(configPath: string, options: ServeOptions = {}): Promise<Server> {
  const config = readConfig(configPath);
  const workspace = config.workspace;
  let projectPaths = { at: 0, map: new Map<string, string>() };
  const projectForPath = (path: string): string | undefined => {
    if (Date.now() - projectPaths.at > 2_000) {
      projectPaths = { at: Date.now(), map: new Map(readWorkspace(workspace).projects.map(item => [item.path.replace(/\/+$/, ''), item.name])) };
    }
    return projectPaths.map.get(path.replace(/\/+$/, ''));
  };
  const store = new WorkspaceStore(workspace, projectForPath);
  // Full-text search: an index derived from the turn records and logs, brought up to date in the background.
  const searchIndex = await SearchIndex.open(join(config.stateDirectory, 'search'), store);
  if (searchIndex.unavailable) console.error('Search:', searchIndex.unavailable);
  store.onTurnFinished = () => searchIndex.notify();
  let python: { checked: number; value: PythonService | undefined } = { checked: 0, value: undefined };
  const token = Buffer.from('Bearer ' + config.token);
  const lifecycle = new Lifecycle(workspace, config.dockerPath);
  const terminals = new Terminals(workspace, config.dockerPath);
  const usage = new UsageTracker(workspace, config.dockerPath);
  const template = fileURLToPath(new URL('../template/', import.meta.url));
  const hasLogin = (item: Account): boolean => {
    try { return readdirSync(join(workspace, 'accounts', item.name)).length > 0; } catch { return false; }
  };
  /** How full the account's fullest subscription window is, in percent; null when it has none or none was read yet. */
  const usedMost = (item: Account): number | null => {
    const known = usageSupported(item) ? usage.cached(item.name) : undefined;
    const all = [known?.fiveHour, known?.sevenDay, ...(known?.pools ?? [])].flatMap(window => window ? [window.used] : []);
    return all.length ? Math.round(Math.max(...all)) : null;
  };
  /** An account that can hold conversations. */
  const chatAccount = (item: Account): boolean => chatSupported(item.type) && item.runtime === 'container';
  /** New conversations start with the account the project's newest conversation uses, as long as the project still holds it; else its first. */
  const defaultAccount = (target: WorkspaceProject): Account | undefined => {
    const usable = target.accounts.filter(chatAccount);
    if (usable.length < 2) return usable[0];
    const last = store.conversations().filter(item => item.projectId === target.name).sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .flatMap(item => usable.find(entry => entry.name === item.account) ?? [])[0];
    return last ?? usable[0];
  };
  /** The project as one of its accounts runs conversations in it: the named one, or the one new conversations start with. */
  const chatProject = (id: string, accountName?: string): WorkspaceProject | undefined => {
    const found = readWorkspace(workspace).projects.find(item => item.name === id);
    const chosen = found && (accountName === undefined ? defaultAccount(found) : found.accounts.find(item => item.name === accountName && chatAccount(item)));
    return found && chosen ? projectAs(found, chosen.name) : undefined;
  };
  /**
   * The account a conversation goes on with: the one it began with, or the project's account of the
   * same type when that one was replaced. Nothing when the project holds neither: the conversation can only be read.
   */
  const conversationAccount = (target: WorkspaceProject, conversation: Pick<Conversation, 'account' | 'type'>): Account | undefined => {
    const own = target.accounts.find(item => item.name === conversation.account) ?? (conversation.type
      ? target.accounts.find(item => item.type === conversation.type)
      // Records from before conversations carried a type belong to the project's first account.
      : conversation.account ? undefined : target.accounts[0]);
    return own && chatAccount(own) && (!conversation.type || own.type === conversation.type) ? own : undefined;
  };
  const conversationProject = (conversation: Conversation): WorkspaceProject => {
    const found = readWorkspace(workspace).projects.find(item => item.name === conversation.projectId);
    if (!found) throw new HttpError(404, 'Project not found');
    const own = conversationAccount(found, conversation);
    if (!own) throw new HttpError(409, '这个对话用的' + (conversation.account ? '账号 ' + conversation.account : ' ' + (conversation.type ?? '') + ' 账号') + '已经不在项目里，只能查看');
    return projectAs(found, own.name) as WorkspaceProject;
  };
  const runner = new TaskRunner(store, config.dockerPath, (id, accountName) =>
    accountName === undefined ? readWorkspace(workspace).projects.find(item => item.name === id) : chatProject(id, accountName));
  const helper = new HelperHost(workspace, config.dockerPath);
  runner.taskEnv = async (target, turn) => {
    const granted = await helper.grant(target, turn.id);
    if (granted.reason) console.error('Turn ' + turn.id + ' runs without the machine helper: ' + granted.reason);
    return granted.env;
  };
  /** Active turns of projects that may use the machine helper, or that still show one of its cards. */
  const machineTurns = (): Turn[] => {
    const allowed = new Set(readWorkspace(workspace).projects.filter(item => projectHelperAccess(item) !== 'off').map(item => item.name));
    return store.liveTurns().filter(turn => active(turn) && turn.origin === 'node' && (allowed.has(turn.projectId) || turn.permission?.id.startsWith(HELPER_CARD)));
  };
  const helperCard = (item: HelperPending): NonNullable<Turn['permission']> => {
    const command = item.argv.map(word => /^[\w@%+=:,./-]+$/.test(word) ? word : JSON.stringify(word)).join(' ');
    return {
      id: HELPER_CARD + item.id, title: '要在这台机器上运行命令', details: JSON.stringify({ command, cwd: item.cwd }), allow: true,
      questions: [{
        question: '要在这台机器上运行：' + command + '（目录 ' + item.cwd + '）', header: '机器操作', multiSelect: false,
        options: HELPER_ANSWERS.map(({ label, description }) => ({ label, description })),
      }],
    };
  };
  let helperSyncing = false;
  /** Shows what the helper wants confirmed as the turn's approval card, and takes the card away once it is settled. */
  const syncHelperCards = async (): Promise<void> => {
    if (helperSyncing || !machineTurns().length) return;
    helperSyncing = true;
    try {
      // A helper that does not answer has nothing waiting: its calls ended with it.
      const pending = await helper.pending() ?? [];
      for (const turn of machineTurns()) {
        const mine = pending.filter(item => item.task === turn.id);
        const shown = turn.permission?.id.startsWith(HELPER_CARD) ? turn.permission.id : '';
        if (shown && !mine.some(item => HELPER_CARD + item.id === shown)) { delete turn.permission; store.saveTurn(turn); }
        // One card at a time: the worker's own approval, when there is one, is answered first.
        if (!turn.permission && mine[0]) { turn.permission = helperCard(mine[0]); store.saveTurn(turn); }
      }
    } finally { helperSyncing = false; }
  };
  // Each project account's model list, as the agent last gave it. Listing runs the agent's CLI in the
  // container (seconds), so a known list is returned at once; once older than MODELS_TTL it is asked
  // for again behind it. Only a project account never listed yet (or whose listing failed) waits.
  const modelLists = new Map<string, { at: number; list?: readonly ModelChoice[]; pending?: Promise<readonly ModelChoice[]> }>();
  const cachedModels = (key: string, load: () => Promise<readonly ModelChoice[]>): readonly ModelChoice[] | Promise<readonly ModelChoice[]> => {
    let entry = modelLists.get(key);
    if (!entry) { entry = { at: 0 }; modelLists.set(key, entry); }
    const own = entry;
    if (!own.pending && (!own.list || Date.now() - own.at >= MODELS_TTL)) {
      // A failure is not remembered: the old list (if any) stays, and the next request asks again.
      own.pending = load().then(list => { own.list = list; own.at = Date.now(); return list; })
        .finally(() => { own.pending = undefined; });
      own.pending.catch(() => undefined);
    }
    return own.list ?? own.pending as Promise<readonly ModelChoice[]>;
  };
  /** The models the project's account lists (the composer's choice, and what 领航 checks a model against); none for an agent without a list. */
  const listModels = async (target: WorkspaceProject): Promise<readonly ModelChoice[]> => {
    const type = target.account.type;
    if (!MODEL_LISTS.has(type)) return [];
    const load = type === 'claude' ? claudeModels : type === 'codex' ? codexModels : models;
    return cachedModels(target.name + '\0' + target.account.name, () => load(config.dockerPath, target));
  };
  const project = (name: string): WorkspaceProject => {
    const found = readWorkspace(workspace).projects.find(item => item.name === name);
    if (!found) throw new HttpError(404, '项目不存在');
    return found;
  };
  const account = (name: string) => {
    const found = readWorkspace(workspace).accounts.find(item => item.name === name);
    if (!found) throw new HttpError(404, '账号不存在');
    return found;
  };
  const turnsOf = (conversationId: string): Turn[] => store.turns(conversationId);
  const followUps = new FollowUps(config.stateDirectory);
  const slashCommands = new SlashCommands(config.stateDirectory);
  runner.onCommands = (turn, commands) => { if (turn.account) slashCommands.save(turn.account, turn.projectId, commands); };
  const jobs = new Jobs(config.stateDirectory, config.dockerPath);
  /** The workspace's one time zone (timezone.ts): 定时's clock, and the zone the Apps and the command line show times in. */
  const timeZone = (): string => workspaceTimeZone(loadConfig(workspace));
  /** What the Apps are told: the zone, the backend machine's own, and whether config.conf names one; `problem` when that name is unknown. */
  const timeZoneView = (): Record<string, string> => {
    const chosen = (loadConfig(workspace).CONTAINER_TIMEZONE ?? '').trim();
    try { return { zone: timeZone(), system: systemTimeZone(), chosen }; }
    catch (error) { return { zone: '', system: systemTimeZone(), chosen, problem: message(error) }; }
  };
  const schedules = new Schedules(config.stateDirectory, timeZone);
  const updates = new Updates(VERSION, () => readSettings(workspace).UPDATE_CHECK !== 'off');
  const taskboard = new TaskBoard(config.stateDirectory);
  schedules.recover();
  /** The conversation list (desktop and phone change feed). `latest`, when given, receives each conversation's newest turn. */
  const conversationList = (archived = false, latest?: Map<string, { id: string; finishedAt: string }>, own = false) => {
    // Like the Python service (Conversation.touch at a task's start and end): a conversation's time is
    // its latest activity — the newest turn's finish, or its start while it runs. Status is the newest turn's.
    const time = (value: string): number => Date.parse(value) || 0;
    const summaries = new Map<string, { updatedAt: string; latest: string; status: string; turns: number; attention: boolean }>();
    for (const item of store.turnIds()) {
      const conversationId = store.turnConversation(item.id);
      if (!conversationId) continue;
      const current = summaries.get(conversationId) ?? { updatedAt: '', latest: '', status: '', turns: 0, attention: false };
      const activity = time(item.finishedAt) > time(item.createdAt) ? item.finishedAt : item.createdAt;
      const newest = time(item.createdAt) >= time(current.latest);
      if (newest) latest?.set(conversationId, { id: item.id, finishedAt: item.finishedAt });
      summaries.set(conversationId, {
        updatedAt: time(activity) > time(current.updatedAt) ? activity : current.updatedAt,
        latest: newest ? item.createdAt : current.latest,
        status: newest ? item.status : current.status,
        turns: current.turns + 1,
        attention: current.attention || item.attention,
      });
    }
    const jobStates = new Map(jobs.list().map(job => [job.conversationId, job.state]));
    const openJobs = new Map(jobs.list().filter(jobOpen).map(job => [job.conversationId, job]));
    const handed = lead.handed();
    const waved = lead.waved();
    const leadOn = lead.on();
    const origins = schedules.origins();
    const projects = new Map(readWorkspace(workspace).projects.map(item => [item.name, item]));
    const followed = lead.follows();
    const reminders = own ? new Map<string, string>() : lead.reminders();
    return store.conversations({ archived }).map(item => {
      const summary = summaries.get(item.id);
      const owner = projects.get(item.projectId);
      // 轮到谁, one reading for every place that shows a conversation: `you` (the next move is the user's), `ai` (it is
      // working, or 领航 is dealing with what it stopped on), '' (at rest). `says`: what it waits for, in a few words.
      const stopped = summary?.attention ?? false;
      const status = summary?.status ?? '';
      const job = openJobs.get(item.id);
      const stand = job ? jobStand({ state: job.state, phase: job.phase, review: job.review?.verdict, reason: job.reason, accepting: job.accepting }, leadOn) : undefined;
      const [turn, says]: ['you' | 'ai' | '', string] = own ? ['', '']
        : handed.has(item.id) ? ['you', handed.get(item.id) as string]
        : stopped && !followed(item.id) ? ['you', '要你批准或回答']
        : stopped ? ['ai', '领航在处理']
        : ['starting', 'running', 'queued'].includes(status) ? ['ai', '在做']
        // Its branch work, said as its task says it (taskboard.ts jobStand).
        : stand ? [stand.who === 'you' ? 'you' : 'ai', stand.says]
        // A turn that failed is the user's to look at, for a day: older ones are history.
        : status === 'failed' && !waved.has(item.id) && Date.now() - time(summary?.updatedAt ?? '') < 24 * 3600_000 ? ['you', '失败了']
        : ['', ''];
      return { id: item.id, projectId: item.projectId, name: item.name, createdAt: item.createdAt, type: item.type ?? '', turn, says,
        // The account its next turn runs as; '' when the project no longer holds one for it (it can only be read).
        account: (owner && conversationAccount(owner, item)?.name) ?? '',
        forkedFrom: item.fork ? { conversationId: item.fork.source_conversation_id, turnId: item.fork.source_task_id } : null,
        updatedAt: summary?.updatedAt || item.updatedAt || item.createdAt, status: summary?.status ?? '', turns: summary?.turns ?? 0,
        // Waiting for the user. What stops in a conversation 领航 follows waits for 领航, until it hands it over as a card
        // (`own`: 领航's own reading, which sees every stop).
        attention: !own && followed(item.id) ? handed.has(item.id) : summary?.attention ?? false,
        // 我知道了: what it waits with only tells the user something (a failed turn, a job done); POST lead/dismiss with it waves it off.
        ...(followed(item.id) && reminders.has(item.id) ? { reminder: reminders.get(item.id) } : {}),
        // 做完为止: the state of the job this conversation works on ('' when it has none).
        job: jobStates.get(item.id) ?? '',
        // 定时: the rule of the schedule that started this conversation ('' when the user did).
        schedule: origins[item.id] ?? '',
        // 领航在跟: what stops here goes to 领航 first, not to the user.
        lead: followed(item.id) };
    }).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  };
  /** What a finished turn ended on, as one plain line for the phone's list ('' while it runs). Kept per turn: a finished turn's log is read once. */
  const previews = new Map<string, { finishedAt: string; text: string }>();
  const preview = (latest?: { id: string; finishedAt: string }): string => {
    if (!latest?.finishedAt) return '';
    const kept = previews.get(latest.id);
    if (kept?.finishedAt === latest.finishedAt) return kept.text;
    const turn = store.turn(latest.id);
    const last = [...(turn?.blocks ?? [])].reverse().find(block => block.kind === 'text');
    const text = previewLine((last && 'text' in last ? last.text : '') || turn?.answer || '');
    previews.set(latest.id, { finishedAt: latest.finishedAt, text });
    if (previews.size > 2000) previews.delete(previews.keys().next().value as string);
    return text;
  };
  /** The turns a conversation shows, oldest first, by id only (no log is read): a fork's inherited ones, then its own. */
  const turnSequence = (id: string): { id: string; inherited: boolean }[] => {
    const conversation = store.conversation(id);
    if (!conversation) throw new HttpError(404, 'Conversation not found');
    // A fork shows the turns it branched from, read-only, before its own.
    return [
      ...(conversation.fork?.inherited_task_ids ?? []).map(turnId => ({ id: turnId, inherited: true })),
      ...store.turnIds(id).map(item => ({ id: item.id, inherited: false })),
    ];
  };
  const publicTurns = (sequence: { id: string; inherited: boolean }[]): Record<string, unknown>[] => sequence.flatMap(item => {
    const turn = store.turn(item.id);
    if (!turn) return [];
    // What 领航 did in the turn (started it, approved a tool, said something) is shown as its own.
    const marks = lead.marks(turn.id);
    const held = taskOfTurn(turn);
    return [{ ...publicTurn(turn), ...(item.inherited ? { inherited: true } : {}), ...(marks ? { lead: marks } : {}), ...(held ? { task: held } : {}) }];
  });
  /**
   * The task a turn's branch work is held to (its criteria are that task's 验收标准): the Apps then show a way to the
   * task where a ```标准 block would have been a second list. Turns of older jobs, and of none, have none.
   */
  const taskOfTurn = (turn: Pick<Turn, 'conversationId' | 'createdAt'>): { id: string; title: string } | undefined => {
    const all = [jobs.get(turn.conversationId), ...jobs.earlier(turn.conversationId)];
    const held = all.find(job => job?.task && turn.createdAt >= job.createdAt.slice(0, 19) && (!job.closedAt || turn.createdAt <= job.closedAt));
    if (!held?.task) return undefined;
    return { id: held.task.id, title: taskboard.get(held.task.id)?.title ?? held.task.title };
  };
  const conversationTurns = (id: string): Record<string, unknown>[] => publicTurns(turnSequence(id));
  /** Polls `check` until it returns a value, `wait` ms pass (at most 30 s), or the client goes away. */
  const waitFor = async <T>(request: IncomingMessage, url: URL, check: () => T | undefined): Promise<T | undefined> => {
    const wait = Math.min(Math.max(Number(url.searchParams.get('wait')) || 0, 0), LONG_POLL_MAX);
    const deadline = Date.now() + wait;
    let gone = false;
    const onClose = (): void => { gone = true; };
    request.socket.once('close', onClose);
    try {
      for (;;) {
        const value = check();
        if (value !== undefined || gone || Date.now() >= deadline) return value;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    } finally { request.socket.removeListener('close', onClose); }
  };
  const devices = new Devices(config.stateDirectory);
  /** Addresses a phone tries in order: LAN and mesh interfaces (when listening beyond loopback), then added ones. */
  const phoneAddresses = async (): Promise<Address[]> => {
    const own = listensBeyondLoopback(config.host) ? interfaceAddresses(config.port) : [];
    const seen = new Set<string>();
    return [...own, ...extraAddresses.list()].filter(item => !seen.has(item.url) && seen.add(item.url));
  };
  const failedAuth = new FailedAuth();
  const extraAddresses = new ExtraAddresses(config.stateDirectory);
  /** Per-turn hashes of snapshots recently sent, so a change feed returns only changed turns. */
  const sentSnapshots = new Map<string, Map<string, string>>();
  // An older workspace's single system model becomes the first of its models.
  migrateSystemModel(workspace);
  const translations = new TranslationCache(join(workspace, 'translations'));
  // Automatic conversation titles with the system LLM, as the Python service names them.
  const titles = new Titles(store, workspace);
  /**
   * A job follows its conversation's turns. The author stopped by itself: its criteria decide —
   * one needs the user → waiting; none listed or some unmet → back to it, CHECK_ROUNDS times
   * at most, then the user is asked; all met → the reviewer. Failed or stopped → waiting.
   * Once the user has accepted, a turn ends with a look at whether the branch is merged instead.
   */
  /** The turns of one job: a conversation can have had others before it, and goes on after it is closed. */
  const jobTurns = (job: Job): Turn[] => turnsOf(job.conversationId).filter(turn => turn.createdAt >= job.createdAt && (!job.closedAt || turn.createdAt <= job.closedAt));
  /** A job's criteria: the task's 验收标准 for task-held work (ticked on the task), else the latest ```标准 block of its turns. */
  const jobCriteria = (job: Job): Criterion[] => {
    if (!job.task) return criteria(jobTurns(job));
    const task = taskboard.get(job.task.id);
    return task ? checklist(task.standard).items.map(item => ({ text: item.text, state: item.done ? 'done' as const : 'open' as const, note: '' })) : [];
  };
  /** The task and dispatch task-held work reports to; undefined once the task is gone or that dispatch has ended (recalled, task ended). */
  const heldBy = (job: Job): { task: Task; dispatch: Dispatch } | undefined => {
    const task = job.task && taskboard.get(job.task.id);
    const dispatch = task && task.dispatches.find(item => item.id === job.task?.dispatch);
    return task && dispatch?.state === 'running' ? { task, dispatch } : undefined;
  };
  /** 随 App 带的 skill, as the setting says now, in the account a turn is about to run on. Never fails the turn. */
  const bundledSkills = (target: WorkspaceProject): void => {
    const directory = SKILL_DIRECTORIES[target.account.type];
    if (!directory) return;
    try { syncSkills(join(template, 'skills'), join(workspace, 'accounts', target.account.name), readSettings(workspace).BUNDLED_SKILLS !== 'off', directory); }
    catch (error) { console.error('Bundled skills not put into account', target.account.name + ':', message(error)); }
  };
  const channelRoot = (): string => containerPath('').replace(/\/$/, '');
  /** What the first turn of task-held branch work is told after the facts of its directory. */
  const TASK_HELD = '做完的标准是任务的验收标准，它在任务面板上维护，只有这一份：不要在回复里另写一份标准。怎么做、怎么交回，照下面交代末尾说的那份规矩。';
  /** Where the 打法 files come from now (the workspace's own, else the App's), and the ones a dispatch can pick. */
  const skillSource = (): string => playbookSource(workspace, template);
  const playbookList = (): Record<string, unknown>[] => playbooks(skillSource()).map(item => ({ ...item, says: playbookSays(item) }));
  /** What the author last said when its turn ended, for work that changed nothing and handed nothing back ('' when it said nothing). */
  const authorReport = (job: Job): string => jobTurns(job).findLast(turn => turn.role !== 'review' && turn.status === 'done')?.answer?.trim() ?? '';
  /**
   * Task-held branch work stopped by itself. No reviewer's turn follows: the check is the one its 打法 has it run in its own
   * conversation, and it reads as passed (自查通过) when the executor reported it (`cf-task … reviewed`) since the work began.
   * Work that changed nothing has nothing to merge: its report goes to the task and its empty branch is removed.
   */
  const settleHeld = async (job: Job, turn: Turn, held: { task: Task; dispatch: Dispatch }): Promise<void> => {
    const id = job.conversationId;
    if (reviewing.has(id)) return;
    const checked = job.task?.review !== false && Boolean(held.dispatch.reviewed && held.dispatch.reviewed >= job.createdAt.slice(0, 19));
    const record: NonNullable<Job['review']> = { account: turn.account ?? '', verdict: checked ? 'pass' : 'unclear', turnId: turn.id, at: new Date().toISOString() };
    reviewing.add(id);
    delivering.add(id);
    try {
      const target = project(job.projectId);
      if (!(await jobs.changes(target, job)).files.length && !turnsOf(id).some(active) && !followUps.list(id).length) {
        const report = (held.dispatch.handedBack && held.dispatch.result) || authorReport(job);
        if (report) await jobs.deliver(target, job, report, record);
        else jobs.patch(id, ['working'], { state: 'waiting', phase: undefined, reason: 'noresult', error: undefined });
        return;
      }
    } catch (error) { console.error('Unchanged work not delivered:', id, message(error)); }
    finally { reviewing.delete(id); delivering.delete(id); }
    jobs.patch(id, ['working'], { state: 'review', phase: undefined, reason: undefined, error: undefined, ...(checked ? { review: record } : {}) });
  };
  const settleJob = (turn: Turn): void => {
    const id = turn.conversationId;
    const job = jobs.get(id);
    // A message the user queued meanwhile runs first; the job is settled after that turn.
    if (!job || job.state !== 'working' || followUps.list(id).length) return;
    // A turn from before the job (stopped just before it started, ending late) is not the job's.
    if (turn.createdAt < job.createdAt) return;
    if (turn.role === 'review') { void settleReview(job, turn); return; }
    if (turn.status === 'failed' || turn.status === 'cancelled') {
      jobs.patch(id, ['working'], { state: 'waiting', reason: turn.status === 'failed' ? 'failed' : 'stopped', error: turn.status === 'failed' ? turn.error : undefined });
      return;
    }
    if (turn.status !== 'done') return;
    if (job.accepting) { void settleAccept(job); return; }
    // Task-held work: what its author ticked or asked through cf-task counts first.
    if (job.task) { try { syncTaskReports(); } catch (error) { console.error('Task reports not read:', message(error)); } }
    const held = job.task ? heldBy(job) : undefined;
    // Its task no longer follows this work: its checklist cannot be ticked any more, so nothing is sent back; the user decides.
    if (job.task && !held) { jobs.patch(id, ['working'], { state: 'waiting', reason: 'unheld', error: undefined }); return; }
    if (held) {
      // Task-held work is not sent back for unticked items: how far to go before stopping is its 打法's to say. It asked → the
      // user; its 打法 wants an independent check → the reviewer; otherwise it is the user's to look at.
      if (held.dispatch.asked && held.dispatch.asked >= turn.createdAt) { jobs.patch(id, ['working'], { state: 'waiting', reason: 'question', error: undefined }); return; }
      void settleHeld(job, turn, held);
      return;
    }
    const items = jobCriteria(job);
    if (items.some(item => item.state === 'ask')) { jobs.patch(id, ['working'], { state: 'waiting', reason: 'question', error: undefined }); return; }
    if (items.length && items.every(item => item.state === 'done')) { void review(job); return; }
    const round = (job.round ?? 0) + 1;
    if (round >= CHECK_ROUNDS) { jobs.patch(id, ['working'], { state: 'waiting', round, reason: 'checks', error: undefined }); return; }
    if (reviewing.has(id)) return;
    reviewing.add(id);
    jobs.patch(id, ['working'], { round });
    void (async () => {
      try {
        const conversation = store.conversation(id);
        const told = unmetFeedback(items, round);
        if (conversation) await startTurn(conversation, { text: told, images: [], model: turn.requestedModel, auto: true }, { checkRound: round });
      } catch (error) {
        jobs.patch(id, ['working'], { state: 'waiting', reason: 'failed', error: message(error) });
      } finally { reviewing.delete(id); }
    })();
  };
  /**
   * The author says every criterion is met. A reviewer now checks each against the changes in
   * a read-only turn of its own shown in the same conversation, always on the conversation's own
   * project and account. Claude takes it in the author's session and hands it to a sub-agent
   * (its Task/Agent tool), which starts without the author's context. The other engines have no
   * such tool, and reviewing in the author's session would be the author checking itself, so
   * theirs is a fresh session that resumes nothing. When it cannot start, the job goes to the user.
   */
  const reviewing = new Set<string>();
  /** Task-held work being handed to its task because it changed nothing: its worktree is about to be removed. */
  const delivering = new Set<string>();
  const review = async (job: Job): Promise<void> => {
    const id = job.conversationId;
    const toUser = (review?: Job['review']): void => {
      jobs.patch(id, ['working'], { state: 'review', phase: undefined, reason: undefined, error: undefined, ...(review ? { review } : {}) });
    };
    if (reviewing.has(id)) return;
    reviewing.add(id);
    const turnId = randomUUID().replaceAll('-', '').slice(0, 12);
    let account = '';
    try {
      const authored = store.conversation(id);
      const target = authored ? conversationProject(authored) : project(job.projectId);
      account = target.account.name;
      await assertContainer(config.dockerPath, target);
      const turns = turnsOf(id);
      // Re-read after the await: a message of the user's may have started a turn meanwhile.
      if (turns.some(active) || followUps.list(id).length || jobs.get(id)?.state !== 'working') return;
      // Only Claude has a sub-agent tool: it reviews in the author's session, every other engine in a fresh one.
      const subagent = target.account.type === 'claude';
      const turn: Turn = {
        id: turnId, origin: 'node', conversationId: id, projectId: target.name, account, type: target.account.type,
        prompt: reviewPrompt(job, turns.find(item => !item.role && !item.checkRound && item.createdAt >= job.createdAt)?.prompt || job.title, jobCriteria(job), subagent, (held => held ? reviewItems(held.task) : '')(heldBy(job))), images: [], auto: true,
        requestedModel: '', createdAt: new Date().toISOString(), resumeId: subagent && authored ? authorSession(authored, turns) : '', status: 'starting', answer: '', tools: [], blocks: [], role: 'review',
      };
      store.createTurn(turn, target.path);
      jobs.patch(id, ['working'], { phase: 'reviewing' });
      await runner.launch(turn, { cwd: job.directory, readOnly: true });
    } catch (error) {
      toUser({ account, verdict: 'failed', turnId, error: message(error), at: new Date().toISOString() });
    } finally { reviewing.delete(id); }
  };
  /** The reviewer's turn ended: passed (or nothing usable) → the user; changes wanted → back to the author, within the same budget of rounds as unmet criteria. */
  const settleReview = async (job: Job, turn: Turn): Promise<void> => {
    const id = job.conversationId;
    const review = (verdict: NonNullable<Job['review']>['verdict']): NonNullable<Job['review']> =>
      ({ account: turn.account ?? '', verdict, turnId: turn.id, ...(verdict === 'failed' && turn.error ? { error: turn.error } : {}), at: new Date().toISOString() });
    if (reviewing.has(id)) return;
    const verdict = turn.status === 'done' ? reviewVerdict(turn.answer) : 'failed';
    // Task-held work: the reviewer's lines go back to the task's own checklist, in order, with its verdict.
    const held = job.task ? heldBy(job) : undefined;
    if (held && verdict !== 'failed') {
      const lines = criteriaIn(turn.answer) ?? [];
      const all = checklist(held.task.standard).all;
      const found = lines.slice(0, all).map((item, index) => ({ index: Number(/第\s*(\d+)\s*条/.exec(item.text)?.[1] ?? index + 1) - 1, done: item.state === 'done', note: item.note }));
      try { taskboard.reviewResult(held.task.id, held.dispatch.id, turn.account ?? '复审', verdict, found); }
      catch (error) { console.error('Review not reported to the task:', held.task.id, message(error)); }
    }
    // Task-held work that passed and changed nothing: no merge to ask for; its report goes to the task, or it waits for one.
    // While it is looked at and removed, a message to it is refused (sendMessage): it would run in a directory about to go.
    if (held && verdict === 'pass') {
      reviewing.add(id);
      delivering.add(id);
      try {
        const target = project(job.projectId);
        if (!(await jobs.changes(target, job)).files.length && !turnsOf(id).some(active) && !followUps.list(id).length) {
          const report = (held.dispatch.handedBack && held.dispatch.result) || authorReport(job);
          if (report) await jobs.deliver(target, job, report, review(verdict));
          else jobs.patch(id, ['working'], { state: 'waiting', phase: undefined, review: review(verdict), reason: 'noresult', error: undefined });
          return;
        }
      } catch (error) { console.error('Unchanged work not delivered:', id, message(error)); }
      finally { reviewing.delete(id); delivering.delete(id); }
    }
    if (verdict !== 'changes') {
      jobs.patch(id, ['working'], { state: 'review', phase: undefined, review: review(verdict), reason: undefined, error: undefined });
      return;
    }
    const failed = (job.round ?? 0) + 1;
    if (failed >= CHECK_ROUNDS) { jobs.patch(id, ['working'], { state: 'waiting', phase: undefined, review: review(verdict), round: failed, reason: 'review', error: undefined }); return; }
    jobs.patch(id, ['working'], { phase: undefined, review: review(verdict), round: failed });
    reviewing.add(id);
    try {
      const conversation = store.conversation(id);
      if (!conversation) return;
      const model = turnsOf(id).findLast(item => item.role !== 'review')?.requestedModel ?? '';
      await startTurn(conversation, { text: held ? taskReviewFeedback(turn.answer, held.dispatch, channelRoot()) : reviewFeedback(turn.answer), images: [], model, auto: true }, { role: 'review-feedback' });
    } catch (error) {
      jobs.patch(id, ['working'], { state: 'waiting', phase: undefined, reason: 'failed', error: message(error) });
    } finally { reviewing.delete(id); }
  };
  /** 丢弃: the branch and its directory are removed; the conversation goes on in the project. */
  const discardJob = async (conversationId: string): Promise<Job> => {
    const { job, target } = jobOf(conversationId);
    closable(job, '丢弃');
    try { await assertContainer(config.dockerPath, target); }
    catch (error) { throw new HttpError(409, message(error)); }
    return jobCall(() => jobs.discard(target, job));
  };
  /** The agent was asked to merge: merged → the job is closed; not yet → the user reads why in the conversation. */
  const settleAccept = async (job: Job): Promise<void> => {
    const id = job.conversationId;
    if (reviewing.has(id)) return;
    reviewing.add(id);
    try { await jobs.finish(project(job.projectId), job); }
    catch (error) { jobs.patch(id, ['working'], { state: 'waiting', reason: 'merge', error: undefined, mergeError: '没能确认有没有合并：' + message(error) }); }
    finally { reviewing.delete(id); }
  };
  runner.onFinish = turn => {
    // The task's token stops working and whatever it started on the machine is killed.
    const owner = readWorkspace(workspace).projects.find(item => item.name === turn.projectId);
    if (owner && projectHelperAccess(owner) !== 'off') void helper.revoke(turn.id);
    titles.observe(turn); settleJob(turn);
  };
  /** After a restart (or a missed finish): a working job whose last turn has ended is settled from that turn. */
  const settleJobs = (): void => {
    for (const job of jobs.list()) {
      if (job.state !== 'working' || followUps.list(job.conversationId).length || reviewing.has(job.conversationId)) continue;
      const turns = turnsOf(job.conversationId);
      const last = turns.at(-1);
      if (last && !turns.some(active)) settleJob(last);
    }
  };
  const jobOf = (conversationId: string): { job: Job; target: WorkspaceProject } => {
    const job = jobs.get(identifier(conversationId));
    if (!job) throw new HttpError(404, '这个对话没有在做的事');
    return { job, target: project(job.projectId) };
  };
  const jobCall = async <T>(run: () => Promise<T>): Promise<T> => {
    try { return await run(); } catch (error) {
      if (error instanceof JobError) throw new HttpError(409, error.message);
      throw error;
    }
  };

  /**
   * Images a tool returned (Claude's Read of a picture, screenshots…), read back from the
   * turn's log instead of being kept in the record: at most 6, each up to ~6 MB.
   */
  const toolImages = (turnId: string, toolId: string): { mime: string; data: string }[] => {
    let log = '';
    try { log = readFileSync(store.logPath(turnId), 'utf8'); } catch { return []; }
    const images: { mime: string; data: string }[] = [];
    for (const line of log.split('\n')) {
      if (images.length >= 6 || !line.includes(toolId) || !line.includes('"image"')) continue;
      let event: Record<string, unknown>;
      try { event = record(JSON.parse(line)); } catch { continue; }
      const blocks = record(event.message).content;
      for (const block of Array.isArray(blocks) ? blocks.map(record) : []) {
        if (block.type !== 'tool_result' || block.tool_use_id !== toolId || !Array.isArray(block.content)) continue;
        for (const item of block.content.map(record)) {
          const source = record(item.source);
          const mime = text(source.media_type);
          if (item.type === 'image' && source.type === 'base64' && /^image\/(png|jpeg|gif|webp)$/.test(mime) && text(source.data).length <= 8_000_000 && images.length < 6) {
            images.push({ mime, data: text(source.data) });
          }
        }
      }
    }
    return images;
  };

  /** The agent session later turns resume (Python: native_session_id): never a fresh-session reviewer's. */
  const authorSession = (conversation: Conversation, turns: readonly Turn[]): string =>
    conversation.nativeSessionId || turns.findLast(turn => turn.sessionId && turn.role !== 'review')?.sessionId || '';
  /** Starts a new turn in a conversation that has none running. */
  const startTurn = async (conversation: Conversation, input: Omit<FollowUp, 'id' | 'createdAt'> & { sentAt?: string }, by: { checkRound?: number; role?: 'review-feedback' | 'accept'; jobStart?: boolean; answer?: boolean } = {}): Promise<Turn> => {
    const system = Boolean(by.checkRound || by.role);
    const target = conversationProject(conversation);
    try { await assertContainer(config.dockerPath, target); }
    catch (error) { throw new HttpError(409, message(error)); }
    bundledSkills(target);
    try { ensureChannel(target.path); } catch (error) { console.error('Task channel not set up in', target.name + ':', message(error)); }
    // Re-read after the await: the check and the save below run without yielding.
    const turns = turnsOf(conversation.id);
    // A job's turns run in its worktree, without asking for each tool. Once it is closed the
    // worktree is gone and the conversation goes on in the project's directory: the first turn
    // after that tells the agent so.
    const last = jobs.get(conversation.id);
    const job = last && jobOpen(last) ? last : undefined;
    // A slash command takes no text before it (slash.ts), so the note waits for the first message that is not one.
    const slash = SLASH_TYPES.has(target.account.type) && Boolean(slashName(input.text));
    const moved = last && !job && !turns.some(turn => turn.createdAt > (last.closedAt ?? '') && !slashName(turn.prompt)) ? closedNote(last) : '';
    if (turns.some(active)) throw new HttpError(409, 'A turn in this conversation is still active');
    if (turns.some(turn => turn.status === 'queued')) throw new HttpError(409, '这个对话还有原服务排队中的任务');
    let resume = authorSession(conversation, turns);
    // A fork's first turn resumes the source at the fork point under the chosen session ID;
    // if that session already exists (the service stopped before recording it), resume it instead.
    const fork = conversation.fork;
    let forkAt: Turn['forkAt'];
    if (fork && !resume) {
      if (transcript(workspace, target.account.name, fork.target_session_id)) resume = fork.target_session_id;
      else { resume = fork.source_session_id; forkAt = { sessionId: fork.target_session_id, messageId: fork.message_uuid }; }
    }
    const turn: Turn = {
      id: randomUUID().replaceAll('-', '').slice(0, 12), origin: 'node', conversationId: conversation.id, projectId: conversation.projectId,
      account: target.account.name, type: target.account.type, prompt: input.text, images: input.images, auto: input.auto || Boolean(job),
      requestedModel: input.model || (fork && !conversation.nativeSessionId ? fork.model : ''), ...(input.effort ? { requestedEffort: input.effort } : {}), createdAt: new Date().toISOString(), resumeId: resume,
      status: 'starting', answer: '', tools: [], blocks: [], ...(forkAt ? { forkAt } : {}),
      // A message that waited in the queue keeps when it was sent; the turn's own time is when it started.
      ...(input.sentAt && Number.isFinite(Date.parse(input.sentAt)) ? { sentAt: input.sentAt } : {}), ...(by.checkRound ? { checkRound: by.checkRound } : {}), ...(by.role ? { role: by.role } : {}),
    };
    store.createTurn(turn, target.path);
    titles.observe(turn);
    if (turns.length === 0 && conversation.name === '新对话') {
      store.saveConversation({ ...conversation, name: fallbackTitle(input.text) });
    }
    if (job) {
      // The user speaking starts the count of rounds again.
      jobs.patch(conversation.id, ['working', 'waiting', 'review'], { state: 'working', phase: undefined, reason: undefined, error: undefined, mergeError: undefined, ...(by.role === 'accept' ? { accepting: true } : {}), ...(system ? {} : { round: 0, review: undefined }) });
    }
    // Only after a message of the user's own does the agent guess their next one (not after the service's check and review rounds).
    const suggestions = !system;
    await runner.launch(turn, job ? { cwd: job.directory, preamble: by.jobStart ? preamble(job, turns.length > 0, job.task ? TASK_HELD : '') : '', suggestions } : slash ? { suggestions } : by.answer ? { preamble: ANSWER_NOTE, suggestions } : moved ? { preamble: moved, suggestions } : { suggestions });
    // A task's brief now runs (also one that waited as a follow-up): its task, if still 待开始, is 进行中.
    dispatchStarted(dispatchOfPrompt(turn.prompt));
    return turn;
  };

  /** The work of dispatch `dispatchId` has started in its conversation: see TaskBoard.started. */
  const dispatchStarted = (dispatchId: string): void => {
    if (!dispatchId) return;
    const task = taskboard.list().find(item => item.dispatches.some(entry => entry.id === dispatchId));
    if (!task) return;
    try { taskboard.started(task.id, dispatchId); }
    catch (error) { console.error('Task not marked started:', task.id, dispatchId, message(error)); }
  };

  /** Starts the next follow-up of conversations whose turn has ended. */
  let draining = false;
  const retryAt = new Map<string, number>();
  const drainFollowUps = async (): Promise<void> => {
    if (draining) return;
    draining = true;
    try {
      for (const conversationId of followUps.conversations()) {
        const conversation = store.conversation(conversationId);
        if (!conversation) { for (const item of followUps.list(conversationId)) followUps.remove(conversationId, item.id); continue; }
        if (turnsOf(conversationId).some(turn => active(turn) || turn.status === 'queued')) continue;
        const next = followUps.list(conversationId)[0];
        if (!next || Date.now() - (retryAt.get(next.id) ?? 0) < 30_000) continue;
        // Removed only once its turn exists, so a stopped container never loses it.
        try { await startTurn(conversation, { ...next, sentAt: next.createdAt }); followUps.remove(conversationId, next.id); retryAt.delete(next.id); }
        catch (error) { retryAt.set(next.id, Date.now()); console.error('Follow-up not started:', conversationId, message(error)); }
      }
    } finally { draining = false; }
  };

  const newConversation = (target: WorkspaceProject, name: string): Conversation => {
    const conversation = { id: randomUUID().replaceAll('-', '').slice(0, 12), projectId: target.name, name: name.trim().slice(0, 100) || '新对话',
      createdAt: new Date().toISOString(), account: target.account.name, type: target.account.type, project: target.path, nativeSessionId: '' };
    store.saveConversation(conversation);
    return conversation;
  };
  /** 做完为止: opens a worktree and branch for the conversation and starts its first turn there. */
  const startJob = async (conversation: Conversation, input: Omit<FollowUp, 'id' | 'createdAt'>, task?: Job['task']): Promise<Turn> => {
    const target = conversationProject(conversation);
    const support = await jobs.support(target);
    if (!support.supported) throw new HttpError(409, '这个项目用不了「做完为止」：' + support.reason);
    await jobCall(() => jobs.start(target, conversation.id, randomUUID().replaceAll('-', '').slice(0, 8), task?.title || input.text || '图片', task));
    try { return await startTurn(conversation, input, { jobStart: true }); }
    catch (error) {
      const job = jobs.get(conversation.id);
      if (job) { await jobs.discard(target, job).catch(() => undefined); jobs.forget(conversation.id); }
      throw error;
    }
  };

  /** Whether a job can be closed now; throws what stands in the way. */
  const closable = (job: Job, verb: string): void => {
    if (!jobOpen(job)) throw new HttpError(409, '这件事已经' + (job.state === 'accepted' ? '收下' : '丢弃') + '了');
    if (turnsOf(job.conversationId).some(active) || followUps.list(job.conversationId).length) throw new HttpError(409, '它还在做，先停下再' + verb);
  };
  /**
   * Accepting is a message to the agent: it merges the branch where it belongs (or asks),
   * and the job is closed once that is seen to be done.
   */
  const acceptJob = async (conversationId: string): Promise<Turn> => {
    const { job } = jobOf(conversationId);
    closable(job, '收下');
    const conversation = store.conversation(job.conversationId);
    if (!conversation) throw new HttpError(404, 'Conversation not found');
    if (job.state === 'working') throw new HttpError(409, '它还在做，先停下再收下');
    const model = turnsOf(job.conversationId).findLast(item => item.role !== 'review')?.requestedModel ?? '';
    return startTurn(conversation, { text: acceptPrompt(job), images: [], model, auto: true }, { role: 'accept' });
  };
  /**
   * A message to a conversation: a new turn when nothing runs; into the running turn when its agent
   * takes messages mid-turn (Claude, Codex, Antigravity, Grok); otherwise queued as the next turn.
   */
  const sendMessage = async (conversation: Conversation, input: { prompt: string; model: string; effort?: string; images: string[]; auto: boolean; job: boolean; answer?: boolean; task?: Job['task'] }):
  Promise<{ delivered: 'turn' | 'message'; turn: Record<string, unknown> } | { delivered: 'queued'; followUp: FollowUp }> => {
    const { prompt, model, images } = input;
    // Writing in an archived conversation brings it back to the list.
    if (conversation.archived && (prompt || images.length)) store.setArchived(conversation.id, false);
    if ((!prompt && !images.length) || prompt.length > 60_000 || model.length > 180) throw new HttpError(400, 'Invalid prompt or model');
    // 思考强度: one of Claude Code's levels, for an account whose agent takes one. Anything else is refused, never dropped.
    const effort = input.effort ?? '';
    if (effort && !EFFORTS.some(level => level.id === effort)) throw new HttpError(400, 'Invalid effort');
    if (effort && conversationProject(conversation).account.type !== 'claude') throw new HttpError(400, '这个账号不能选思考强度');
    const message_ = { text: prompt, images, auto: input.auto, model, ...(effort ? { effort } : {}) };
    const running = turnsOf(conversation.id).find(active);
    // { job: true }: 做完为止. This message opens a worktree and branch for the conversation,
    // new or already going (its agent session is resumed there), also after an earlier job of
    // it was closed. While a job is open the message just goes to it.
    const last = jobs.get(conversation.id);
    if (delivering.has(conversation.id)) throw new HttpError(409, '它没有改动，正在把结论交回任务，几秒后再发');
    const jobStart = input.job && !(last && jobOpen(last));
    // Claude Code's slash commands: refused here, for every sender, when Claude Code would not run it as one.
    const slash = SLASH_TYPES.has(conversationProject(conversation).account.type) && Boolean(slashName(prompt));
    if (slash) {
      const refusal = slashRefusal(prompt, { images: images.length, jobStart });
      if (refusal) throw new HttpError(400, refusal);
    }
    if (jobStart) {
      if (running) throw new HttpError(409, '等这一轮结束，再开「做完为止」');
      return { delivered: 'turn', turn: publicTurn(await startJob(conversation, message_, input.task)) };
    }
    if (!running) return { delivered: 'turn', turn: publicTurn(await startTurn(conversation, message_, input.answer ? { answer: true } : {})) };
    // A reviewer's turn takes no messages: what the user says waits for the author.
    // A slash command is never put into a running answer: it waits and runs as a turn of its own.
    if (!slash && running.role !== 'review' && running.controlReady && running.capabilities?.includes('message') && !running.cancelRequested) {
      try {
        await runner.message(running, { text: prompt, images });
        titles.observeMessage(running, prompt, randomUUID());
        return { delivered: 'message', turn: publicTurn(running) };
      } catch { /* the run is finishing: queue it as the next turn instead */ }
    }
    try { return { delivered: 'queued', followUp: followUps.add(conversation.id, message_) }; }
    catch (error) { throw new HttpError(409, message(error)); }
  };
  /** The answer to what a turn waits for: an approval, the agent's question, or the machine helper's card. */
  const answerPermission = async (turn: Turn, input: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const key = identifier(input.id);
    if (!turn.permission || turn.permission.id !== key) throw new HttpError(409, 'This approval is no longer available');
    if (key.startsWith(HELPER_CARD)) {
      // The machine helper's card: the answer goes to the helper, which holds the call until then.
      const answer = Object.values(record(input.answers)).map(text)[0] || (input.decision === 'allow' ? HELPER_ANSWERS[0]?.label : input.decision === 'deny' ? '拒绝' : '');
      if (!answer) throw new HttpError(400, 'Answer the question first');
      // Anything that is not one of the two ways to allow is a refusal.
      const decision = HELPER_ANSWERS.find(item => item.label === answer)?.decision ?? 'deny';
      try { await helper.decide(key.slice(HELPER_CARD.length), decision); }
      catch (error) { throw new HttpError(409, message(error)); }
      if (turn.permission?.id === key) { delete turn.permission; store.saveTurn(turn); }
      return { accepted: true, decision };
    }
    if (turn.permission.questions) {
      const answers = Object.fromEntries(Object.entries(record(input.answers)).map(([question, value]) => [question, text(value)]));
      if (!Object.keys(answers).length) throw new HttpError(400, 'Answer the question first');
      try { await runner.decide(turn, key, { answers }); }
      catch (error) { throw new HttpError(409, message(error)); }
    } else {
      const decision = input.decision;
      if (decision !== 'allow' && decision !== 'deny') throw new HttpError(400, 'Invalid approval decision');
      if (decision === 'allow' && !turn.permission.allow) throw new HttpError(409, 'This approval is no longer available');
      try { await runner.decide(turn, key, { decision }); }
      catch (error) { throw new HttpError(409, message(error)); }
    }
    return { accepted: true };
  };

  // 领航 acts through the functions the App's and the phone's requests call.
  const leadCall = async <T>(run: () => Promise<T>): Promise<T> => {
    try { return await run(); } catch (error) {
      if (error instanceof LeadError) throw new HttpError(409, error.message);
      throw error;
    }
  };
  const leadConversation = (id: string): Conversation => {
    const conversation = store.conversation(id);
    if (!conversation) throw new LeadError('这个对话已经不在了');
    return conversation;
  };
  /**
   * 领航's attachments for a message to a conversation: copied into its project as uploads (same name), so
   * the conversation gets them as files the user added there, previews and all.
   */
  const handOver = (projectId: string, attachments: readonly string[]): string[] => {
    const from = leadUploads(config.stateDirectory);
    return attached(attachments, LEAD_UPLOAD_PATH, from, '在领航里').map(path => handFile(from, path.slice(LEAD_UPLOADS.length), project(projectId).path));
  };
  const modelsView = (): Record<string, unknown> => ({
    models: readModels(workspace).map(({ apiKey, ...model }) => ({ ...model, apiKey: apiKey ? SECRET_PLACEHOLDER : '' })),
    uses: Object.fromEntries((Object.keys(MODEL_USES) as ModelUse[]).map(use => { const { chosen, missing } = modelFor(workspace, use); return [use, { chosen, missing: Boolean(missing) }]; })),
  });
  const modelInput = (input: Record<string, unknown>) => ({
    name: text(input.name).trim(), provider: text(input.provider).trim().toLowerCase() || 'anthropic', model: text(input.model).trim(),
    apiKey: text(input.apiKey).trim(), baseUrl: text(input.baseUrl).trim().replace(/\/+$/, ''), proxy: text(input.proxy).trim(),
  });
  const lead: Lead = new Lead(config.stateDirectory, {
    tasks: taskboard,
    assign: async (taskId, projectId, account, playbook, brief, conversation, model) => {
      // Given to 领航 to arrange: its own dispatch ends once the work is out. Asked for in its thread: there is none to end.
      const mine = taskOf(taskId).dispatches.find(item => item.target.kind === 'lead' && item.state === 'running');
      try {
        // To a conversation already on it (it goes on there), else to a new one of the account.
        const { dispatch, turnId } = await dispatchTask(taskId, conversation ? { kind: 'conversation', conversationId: conversation } : { kind: 'account', project: projectId, account }, brief, { playbook, by: '领航', ...(model === undefined ? {} : { model }) });
        // Its own part ends here, after the work is out (so the task does not read as ended in between).
        const name = dispatch.playbook?.name ?? playbook;
        if (mine) taskCall(() => taskboard.handBack(taskId, mine.id, '安排给 ' + dispatch.name + '，打法「' + name + '」'));
        return { name: dispatch.name, playbook: name, type: (conversation ? store.conversation(conversation)?.type : chatProject(projectId, account)?.account.type) ?? '', conversationId: dispatch.conversationId ?? '', turnId };
      } catch (error) { throw error instanceof HttpError ? new LeadError(error.message) : error; }
    },
    playbooks: () => playbookList().map(item => ({ id: text(item.id), name: text(item.name), when: text(item.when), says: text(item.says) })),
    waitingForUser: () => conversationList().filter(item => item.turn === 'you').map(item => ({ id: item.id, name: item.name, projectId: item.projectId, says: item.says })),
    taskOfTurn: turnId => { const turn = store.turn(turnId); return turn ? taskOfTurn(turn) : undefined; },
    // The App's 新建项目, the same checks and steps; 领航 only proposes, the user's tap on its card creates.
    projectCreation: {
      accounts: () => readWorkspace(workspace).accounts.filter(chatAccount).map(item => ({ name: item.name, type: item.type, proxy: item.proxy })),
      plan: input => planProject(workspace, input),
      // Starts at once (what refuses to start throws here, before anything is made); the promise is the outcome. A directory
      // already there whose container did not start is listed all the same: that is a warning, not a failure.
      create: (plan: ProjectPlan) => {
        const operation: Operation | undefined = lifecycle.createProject(plan);
        return (async () => {
          while (operation?.status === 'running') await new Promise(done => setTimeout(done, 300));
          if (operation?.status !== 'failed') return '';
          if (plan.mode === 'existing') return '容器没启动起来（' + (operation.error ?? '') + '），到「项目」页再启动';
          throw new Error(operation.error ?? '没建成');
        })();
      },
    },
    llm: () => systemLLM(workspace, 'lead'),
    models: () => ({ names: readModels(workspace).map(item => item.name), chosen: modelFor(workspace, 'lead').chosen }),
    conversations: () => {
      const latest = new Map<string, { id: string; finishedAt: string }>();
      return conversationList(false, latest, true).map(item => ({ id: item.id, projectId: item.projectId, name: item.name, status: item.status, attention: item.attention, job: item.job, account: item.account, last: latest.get(item.id), ...(item.schedule ? { scheduled: true } : {}) }));
    },
    archived: () => new Set(store.conversations({ archived: true }).map(item => item.id)),
    turns: turnsOf,
    liveTurns: () => store.liveTurns(),
    job: id => { const job = jobs.get(id); return job && jobOpen(job) ? { job, criteria: jobCriteria(job) } : undefined; },
    changes: async id => { const { job, target } = jobOf(id); return jobs.changes(target, job); },
    answer: async (turnId, input) => {
      const turn = store.turn(turnId);
      if (!turn || !active(turn)) throw new LeadError('这一轮已经结束了');
      await answerPermission(turn, input);
    },
    send: async (id, words, attachments = []) => {
      const conversation = leadConversation(id);
      // As the conversation's own last message was sent: the same model, tools asked for or not.
      const last = turnsOf(id).findLast(turn => !turn.checkRound && !turn.role);
      const images = handOver(conversation.projectId, attachments);
      const sent = await sendMessage(conversation, { prompt: words, model: last?.requestedModel ?? '', images, auto: last?.auto === true, job: false });
      return sent.delivered === 'queued' ? '' : text(sent.turn.id);
    },
    accept: async id => (await acceptJob(id)).id,
    stop: async turnId => {
      const turn = store.turn(turnId);
      if (!turn || !active(turn)) throw new LeadError('这一轮已经结束了');
      if (turn.origin !== 'node') throw new LeadError('这一轮由原 Python 服务运行，请在它的界面里处理');
      await runner.cancel(turn);
    },
    exec: async (id, command) => {
      const target = conversationProject(leadConversation(id));
      await assertContainer(config.dockerPath, target);
      const job = jobs.get(id);
      return shellText(config.dockerPath, target.container, job && jobOpen(job) ? job.directory : '/workspace', command);
    },
    // Behind the gate of the App's file panel and a phone's CF_SEND download: inside the directory, symlinks included. What a
    // 做完为止 turn sent is in its worktree; uploads are the project's own (the worktree links to them).
    file: (id, path) => {
      const root = project(leadConversation(id).projectId).path;
      const job = jobs.get(id);
      const where = job && jobOpen(job) && !path.startsWith('.coderfleet-uploads/') ? join(root, relative(containerPath(''), job.directory)) : root;
      const { target } = resolveInside(where, path);
      if (!statSync(target).isFile()) throw new LeadError('不是文件');
      return target;
    },
    projects: () => readWorkspace(workspace).projects.map(item => ({
      id: item.name, defaultAccount: defaultAccount(item)?.name ?? '',
      accounts: item.accounts.filter(chatAccount).map(account => ({ name: account.name, type: account.type, used: usedMost(account), paid: account.auth === 'env' })),
    })).filter(item => item.accounts.length),
    dispatchRules: () => readDispatch(workspace),
    modelIds: async (projectId, account) => {
      const target = chatProject(projectId, account);
      if (!target) throw new LeadError('项目里没有这个账号，或它不支持对话');
      if (!takesModel(target.account.type)) throw new LeadError(accountType(target.account.type).label + ' 不能指定模型');
      if (!MODEL_LISTS.has(target.account.type)) return null;
      return (await listModels(target)).map(item => item.id).filter(Boolean);
    },
    // 领航 opens work as a task of its own, handed to the account: in a branch (what 做完为止 was) when the work leaves changes.
    start: async (projectId, account, words, attachments, mode, playbook, model) => {
      const target = chatProject(projectId, account);
      if (!target) throw new LeadError('项目里没有这个账号，或它不支持对话');
      if (mode.insisted && mode.job) {
        const support = await jobs.support(target);
        if (!support.supported) throw new LeadError('你要的独立分支和核对在这个项目用不了：' + support.reason);
      }
      const images = handOver(target.name, attachments);
      const task = taskboard.create({ title: fallbackTitle(words), project: projectId, goal: words, standard: '', by: '领航' });
      try {
        // The mode is dispatchTask's: auto for an account whose auto mode keeps the fixed rules (Claude), where only what they
        // name still asks; for the others 领航 answers the conversation's approvals itself.
        const { dispatch, turnId, branchReason } = await dispatchTask(task.id, { kind: 'account', project: projectId, account }, words, { ...(playbook ? { playbook } : { branch: mode.job }), by: '领航', answer: mode.answer, images, ...(model === undefined ? {} : { model }) });
        return { conversationId: dispatch.conversationId ?? '', turnId, job: dispatch.branch === true, reason: branchReason ?? '', taskId: task.id, task: task.title, type: target.account.type };
      } catch (error) {
        // Nothing started: the task is not left behind either.
        taskCall(() => { taskboard.setStatus(task.id, 'done'); taskboard.remove(task.id); });
        throw error instanceof HttpError ? new LeadError(error.message) : error;
      }
    },
  });
  // A task 领航 or a schedule opened is titled with the start of its goal until the conversation it opened is summarized; then it takes that title.
  titles.onTitled = (conversationId, title) => {
    for (const task of taskboard.list()) {
      if (!task.source || task.dispatches[0]?.conversationId !== conversationId || task.title !== fallbackTitle(task.goal)) continue;
      try { taskboard.retitle(task.id, fallbackTitle(task.goal), title); } catch (error) { console.error('Task not retitled:', task.id, message(error)); }
    }
  };
  // Tasks opened before this rule whose conversation was summarized already: titled once at start.
  for (const task of taskboard.list()) {
    const conversationId = task.dispatches[0]?.conversationId;
    if (!task.source || !conversationId || task.title !== fallbackTitle(task.goal) || store.conversationTitle(conversationId).source !== 'auto') continue;
    const name = store.conversation(conversationId)?.name ?? '';
    try { taskboard.retitle(task.id, task.title, name); } catch (error) { console.error('Task not retitled:', task.id, message(error)); }
  }
  // A dispatch to an account or a conversation came back with its result: 领航's thread says so (领航's own hand-backs are its own words).
  taskboard.onReturned = (task, dispatch) => { if (dispatch.target.kind !== 'lead') lead.delivered(task, dispatch); };

  // 任务: the task board. The App, the phone and 领航 all go through `taskboard`; a status is what the user picks,
  // except that a task still 待开始 turns 进行中 once a dispatch of it has started (dispatchStarted).
  const taskCall = <T>(run: () => T): T => {
    try { return run(); } catch (error) {
      if (error instanceof TaskError) throw new HttpError(409, error.message);
      throw error;
    }
  };
  const taskOf = (id: string | undefined): Task => {
    const task = taskboard.get(text(id));
    if (!task) throw new HttpError(404, '没有这个任务');
    return task;
  };
  /** A task for the App and the phone: the checklist counted, report offsets left out, each brief marked when it only repeats the goal. */
  /** Every task by its id, for what a task's view says of the others (its parent, children and blockers). */
  const taskIndex = (): Map<string, Task> => new Map(taskboard.list().map(item => [item.id, item] as const));
  const taskView = (task: Task, all: ReadonlyMap<string, Task> = taskIndex()): Record<string, unknown> => {
    const leadOn = lead.on();
    // A spec and its tickets, and what stands in a task's way: named here once for both Apps.
    const parent = task.parent ? all.get(task.parent) : undefined;
    const children = [...all.values()].filter(item => item.parent === task.id).sort(boardOrder)
      .map(item => ({ id: item.id, title: item.title, status: item.status, blocked: blockersOf(item, all).length > 0, checked: (({ done, all: total }) => ({ done, all: total }))(checklist(item.standard)) }));
    const links = { ...(parent ? { parentTitle: parent.title } : {}), ...(children.length ? { children } : {}),
      ...(task.blockedBy?.length ? { blockers: task.blockedBy.flatMap(id => { const found = all.get(id); return found ? [{ id, title: found.title, status: found.status }] : []; }), blocked: blockersOf(task, all).length > 0 } : {}) };
    const dispatches = task.dispatches.map(({ read: _read, seen: _seen, stopping: _stopping, ...fields }) => {
      const item = { ...fields, briefIsGoal: briefIsGoal(task.goal, fields.brief) };
      const found = dispatchJob(item as Dispatch);
      const job = found ? { state: found.state, phase: found.phase ?? '', review: found.review?.verdict ?? '', reason: found.reason ?? '', accepting: found.accepting === true, branch: found.branch } : undefined;
      // 轮到谁 for this dispatch, worded here once for both Apps.
      const stand = standOf(item as Dispatch, job, leadOn);
      return { ...item, ...(job ? { job } : {}), ...(stand ? { stand } : {}) };
    });
    // A spec whose tickets have all ended and whose integration branch is not taken in yet: the user's move.
    const landing = Boolean(task.integration) && children.length > 0 && children.every(item => item.status === 'done');
    const turn = landing ? { who: 'you' as const, says: '都做完了，等你收下', label: WHO_LABEL('you', leadOn) }
      : task.status === 'done' ? undefined : turnOf(dispatches.map(item => item.stand), leadOn);
    return { ...task, checked: (({ done, all: total }) => ({ done, all: total }))(checklist(task.standard)), dispatches, ...(turn ? { turn } : {}), ...links, ...(landing ? { landing: true } : {}) };
  };
  /** Whom a task can be handed to: 领航 (when it is on), an account of a project, or a conversation. */
  const dispatchTargets = (): Record<string, unknown> => ({
    lead: lead.on(),
    projects: readWorkspace(workspace).projects.map(item => ({ id: item.name, accounts: item.accounts.filter(chatAccount).map(entry => entry.name) })).filter(item => item.accounts.length),
    conversations: conversationList(false, new Map(), true).slice(0, 50).map(item => ({ id: item.id, name: item.name, projectId: item.projectId })),
  });
  const parseTarget = (value: unknown): Target => {
    const raw = record(value);
    if (raw.kind === 'lead') return { kind: 'lead' };
    if (raw.kind === 'account') return { kind: 'account', project: text(raw.project), account: text(raw.account) };
    if (raw.kind === 'conversation') return { kind: 'conversation', conversationId: identifier(raw.conversationId) };
    throw new HttpError(400, '选一个派给谁');
  };
  /**
   * 派发: recorded first, then started; when it cannot start, the record is taken out again and the reason goes back.
   * `branch` (account or conversation): the work goes to its own git branch and runs until its criteria are met,
   * then another look reviews it, and the user accepts (merge) or discards it — the machinery 做完为止 was.
   * A project that cannot have a branch gets the work in its directory, and the dispatch says why.
   */
  const dispatchTask = async (id: string, target: Target, brief: string, options: { branch?: boolean; playbook?: string; by?: string; answer?: boolean; auto?: boolean; images?: string[]; force?: boolean; model?: string } = {}): Promise<{ task: Task; dispatch: Dispatch; turnId: string; branchReason?: string }> => {
    const task = taskOf(id);
    // A spec is worked through its tickets; a ticket waits for what blocks it unless the user says to go ahead (`force`).
    const index = taskIndex();
    if ([...index.values()].some(item => item.parent === task.id)) throw new HttpError(409, '它下面有子任务：派它下面的任务，不派它自己');
    const waits = blockersOf(task, index);
    if (waits.length && !options.force) throw new HttpError(409, '它还被挡着，要等这些任务结束：' + waits.map(item => '「' + item.title + '」').join('、'));
    // The 打法 decides whether the work gets a branch and an independent check; without one (领航's and 定时's own choice of
    // branch, an older App) the caller says whether it wants a branch, and branch work is checked.
    const source = skillSource();
    const playbook = options.playbook ? playbooks(source).find(item => item.id === options.playbook) : undefined;
    if (options.playbook && !playbook) throw new HttpError(400, '没有这种打法：' + options.playbook);
    const wantsBranch = playbook ? playbook.branch : options.branch === true;
    const by = options.by ?? '你';
    if (target.kind === 'lead') {
      if (!lead.on()) throw new HttpError(409, '领航还没开始，先在领航页打开它');
      const { task: saved, dispatch } = taskCall(() => taskboard.dispatch(task.id, target, '领航', brief, { by }));
      try {
        // 让领航安排: it picks the account and the 打法 and hands the task on (assign_task); it does not do the work.
        await leadCall(async () => lead.say('（任务面板交给你安排的活）任务 ' + saved.id + '「' + saved.title + '」' + (saved.project ? '，项目 ' + saved.project : '') + '\n\n' + dispatch.brief
          + '\n\n这件活你自己不做：用 read_task 看目标和验收标准，挑一种打法（见「打法」一节）和项目里的账号（设了「派活选模型」就只判断难度），用 assign_task 派出去。'
          + '项目拿不准就用 ask_user 问我；确实安排不了，用 hand_back 说明原因。', [], 'board'));
      } catch (error) { taskboard.undispatch(task.id, dispatch.id, message(error)); throw error; }
      // In 领航's thread now: its work has started.
      taskCall(() => taskboard.started(task.id, dispatch.id));
      return { task: taskOf(task.id), dispatch, turnId: '' };
    }
    let conversation: Conversation;
    let fresh = false;
    if (target.kind === 'account') {
      const where = chatProject(target.project, target.account);
      if (!where) throw new HttpError(404, '项目里没有这个账号，或它不支持对话');
      conversation = newConversation(where, fallbackTitle(task.title));
      fresh = true;
    } else {
      const found = store.conversation(target.conversationId);
      if (!found) throw new HttpError(404, '这个对话已经不在了');
      conversation = found;
    }
    let branch = false;
    let branchNote = '';
    let branchReason = '';
    if (wantsBranch) {
      const open = jobs.get(conversation.id);
      if (open && jobOpen(open)) branchNote = '这个对话已经在一个独立分支上做着别的活，直接接着在那里做';
      else if (turnsOf(conversation.id).some(active)) branchNote = '这个对话正在跑，没法开独立分支，直接在项目目录里做';
      else {
        const support = await jobs.support(conversationProject(conversation)).catch(error => ({ supported: false, reason: message(error) }));
        if (support.supported) branch = true;
        else { branchReason = support.reason; branchNote = '这个项目不能开独立分支（' + support.reason + '），直接在项目目录里做'; }
      }
    }
    const name = target.kind === 'account' ? target.account : conversation.name;
    // A ticket of a spec that is worked through by itself (自动往下做) starts from the spec's integration branch and is merged
    // back into it; the branch is made when the first such ticket goes out.
    let from: { branch: string; directory: string } | undefined;
    const spec = task.parent ? index.get(task.parent) : undefined;
    if (branch && spec?.auto) {
      const where = conversationProject(conversation);
      if (spec.integration && spec.integration.project !== where.name) throw new HttpError(409, '这份规格的集成分支在项目 ' + spec.integration.project + ' 里，它下面的任务不能派到别的项目');
      const made = spec.integration ?? { project: where.name, ...(await jobCall(() => jobs.integrate(where, spec.id))) };
      if (!spec.integration) taskCall(() => taskboard.setIntegration(spec.id, made, '开了集成分支 ' + made.branch + '：它下面的任务核对通过后先合到这里，最后由你收一次'));
      from = { branch: made.branch, directory: made.directory };
    }
    const { task: saved, dispatch } = taskCall(() => taskboard.dispatch(task.id, target, name, brief, { project: conversation.projectId, branch, branchNote, by, ...(playbook ? { playbook: { id: playbook.id, name: playbook.name } } : {}) }));
    let turnId = '';
    try {
      // The files of 目标 and 验收标准 go with the brief, as files the user attached in that conversation.
      const files = taskCall(() => writeChannel(project(conversation.projectId).path, saved, dispatch, source, taskboard.uploads));
      const last = turnsOf(conversation.id).findLast(turn => !turn.checkRound && !turn.role);
      // A conversation opened for the dispatch runs in auto mode when its account's auto mode still asks before what
      // the fixed rules name (Claude; the machine helper asks for itself); a conversation handed the work keeps its own last choice.
      const auto = options.auto ?? (fresh ? AUTO_KEEPS_FIXED_RULES.has(conversation.type ?? '') : last?.auto === true);
      const sent = await sendMessage(conversation, { prompt: briefFor(saved, dispatch, containerPath('').replace(/\/$/, '')), model: options.model ?? last?.requestedModel ?? '', images: [...new Set([...(options.images ?? []), ...files])], auto, job: branch, answer: !branch && options.answer === true,
        ...(branch ? { task: { id: saved.id, dispatch: dispatch.id, title: saved.title, ...(playbook && !playbook.review ? { review: false } : {}), ...(from ? { from } : {}) } } : {}) });
      turnId = sent.delivered === 'queued' ? '' : text(sent.turn.id);
      // Taken into the running turn: started now. A new turn was marked by startTurn; a queued one is marked when it starts.
      if (sent.delivered === 'message') dispatchStarted(dispatch.id);
    } catch (error) {
      taskboard.undispatch(task.id, dispatch.id, message(error));
      if (fresh && !turnsOf(conversation.id).length) store.deleteConversation(conversation.id);
      throw error;
    }
    const attached = taskboard.attach(task.id, dispatch.id, conversation.id, conversation.projectId);
    return { task: attached, dispatch: attached.dispatches.find(item => item.id === dispatch.id) ?? dispatch, turnId, branchReason: branchReason || branchNote };
  };
  /** The branch work of a dispatch: its job, if the job is the one this dispatch opened (not an older one of the conversation). */
  const dispatchJob = (dispatch: Dispatch): Job | undefined => {
    if (!dispatch.branch || !dispatch.conversationId) return undefined;
    const job = jobs.get(dispatch.conversationId);
    if (!job || job.createdAt < dispatch.at.slice(0, 19)) return undefined;
    // Work opened for a dispatch names it; one without a task is only an older dispatch's if it was opened before that dispatch ended.
    if (job.task) return job.task.dispatch === dispatch.id ? job : undefined;
    return !dispatch.back || job.createdAt <= dispatch.back ? job : undefined;
  };
  /** How work that changed nothing ends: said after its report on the task. */
  const UNCHANGED = '没有改动，不用合并：分支已删掉';
  const WAIT_REASON: Record<string, string> = {
    question: '停下来要你定一件事，去对话里看看', noresult: '它没有改动，也没交回结果，停下来等你', unheld: '这次派发已经结束，分支里的活停下来等你收下或丢弃', failed: '出错停下了', stopped: '被停下了', checks: '自动接着做了几轮，标准还是没全做到，停下来等你',
    review: '复审几轮都没过，停下来等你', merge: '让它合并，还没能确认合并好了，去对话里看看',
  };
  /** Turns a job's state into a report on its task, once per change; accepted / discarded ends the dispatch. */
  const syncBranchWork = (task: Task, dispatch: Dispatch): void => {
    const job = dispatchJob(dispatch);
    if (!job) return;
    const seen = [job.state, job.phase ?? '', job.round ?? 0, job.review?.at ?? '', job.reason ?? '', job.accepting ? 'a' : ''].join('|');
    if (seen === dispatch.seen) return;
    const author = dispatch.name;
    const reviewer = job.review?.account || author;
    let event: Parameters<TaskBoard['branchEvent']>[2];
    if (job.state === 'accepted' && job.delivered !== undefined) {
      event = { seen, by: author, report: '', end: { state: 'returned', result: (dispatch.handedBack && dispatch.result ? '' : job.delivered + '\n\n') + UNCHANGED } };
    } else if (job.state === 'accepted') event = { seen, by: author, report: '', end: { state: 'returned', result: job.task?.from ? '已收下：核对通过，合进了集成分支 ' + job.task.from.branch : '已收下：改动合并回去了' } };
    else if (job.state === 'discarded') event = { seen, by: author, report: '', end: { state: 'recalled', result: '改动已丢弃，分支删掉了' } };
    else if (job.state === 'review' && job.review?.verdict === 'pass') {
      // Task-held work: the reviewer's ticks and report went to the task when its turn ended (reviewResult).
      event = job.task ? { seen, by: reviewer, report: '' } : { seen, by: reviewer, report: '复审通过：验收标准逐条核对过了。等你收下（合并）或丢弃。',
        ticks: criteria(jobTurns(job)).filter(item => item.state === 'done').map(item => item.text) };
    } else if (job.state === 'review') event = { seen, by: author, report: '做完了，复审' + (job.review?.verdict === 'failed' ? '没能进行' : '没给出结论') + '，等你看过再收下或丢弃。' };
    else if (job.state === 'waiting') event = { seen, by: author, report: (WAIT_REASON[job.reason ?? ''] ?? '停下来等你') + ((why => why ? '：' + why.slice(0, 300) : '')(job.reason === 'merge' ? job.mergeError ?? '' : job.error ?? '')) };
    else if (job.phase === 'reviewing') event = { seen, by: author, report: '说做完了，正在复审。' };
    else if (job.accepting) event = { seen, by: author, report: job.task?.from ? '核对通过，正在合进集成分支 ' + job.task.from.branch + '。' : '你收下了，正在合并。' };
    else if (job.review?.verdict === 'changes' && (job.round ?? 0) > 0) event = { seen, by: reviewer, report: job.task ? '' : '复审：还要改，已经发回去接着改（第 ' + job.round + ' 轮）。' };
    else if ((job.round ?? 0) > 0) event = { seen, by: author, report: '标准还没全做到，自动让它接着做（第 ' + job.round + ' 轮）。' };
    else event = { seen, by: author, report: '' };
    try { taskboard.branchEvent(task.id, dispatch.id, event); }
    catch (error) { console.error('Branch work not reported:', task.id, dispatch.id, message(error)); }
  };
  /** The dispatch of a task whose branch work the user acts on. */
  const branchOf = (taskId: string | undefined, dispatchId: string | undefined): { task: Task; dispatch: Dispatch; job: Job } => {
    const task = taskOf(taskId);
    const dispatch = task.dispatches.find(item => item.id === dispatchId);
    if (!dispatch) throw new HttpError(404, '没有这次派发');
    const job = dispatchJob(dispatch);
    if (!job) throw new HttpError(409, '这次派发没有在独立分支上做');
    return { task, dispatch, job };
  };
  /**
   * Takes a running dispatch back and stops its work: the brief still queued in its conversation is withdrawn, and the turn
   * started for it (since the dispatch; one that ran before is the user's own) is asked to stop. Whether the turn did stop is
   * said later (settleRecall). 领航 is never stopped for it: its one thread carries other work too.
   */
  const recallDispatch = async (task: Task, dispatch: Dispatch): Promise<Task> => {
    let stopping = '';
    if (dispatch.state === 'running' && dispatch.target.kind !== 'lead' && dispatch.conversationId) {
      const id = dispatch.conversationId;
      for (const item of followUps.list(id)) if (dispatchOfPrompt(item.text) === dispatch.id) followUps.remove(id, item.id);
      const turn = turnsOf(id).find(item => active(item) && item.origin === 'node' && item.createdAt >= dispatch.at);
      if (turn) {
        stopping = turn.id;
        // The request is saved before anything can fail; the timer keeps delivering it.
        try { await runner.cancel(turn); } catch (error) { console.error('Recalled turn not stopped yet:', turn.id, message(error)); }
      }
    }
    return taskCall(() => taskboard.recall(task.id, dispatch.id, stopping));
  };
  /** How long a recalled turn is given to stop before the task says it could not be confirmed (interrupt → TERM → KILL takes 40 s). */
  const RECALL_STOP_WAIT = 60_000;
  /** Reports are still read this long after a dispatch ended, to say that they came too late. */
  const LATE_REPORTS = 24 * 3_600_000;
  const settleRecall = (task: Task, dispatch: Dispatch): void => {
    if (!dispatch.stopping) return;
    const turn = store.turn(dispatch.stopping);
    const stopped = !turn || !active(turn);
    if (!stopped && Date.now() - Date.parse(dispatch.back ?? '') < RECALL_STOP_WAIT) return;
    try { taskboard.stopSettled(task.id, dispatch.id, stopped); }
    catch (error) { console.error('Recall not settled:', task.id, dispatch.id, message(error)); }
  };
  /** Reports that were not taken are said on the task, once for a batch, instead of only in the backend's log. */
  const sayUnapplied = (task: Task, dispatch: Dispatch, lines: readonly string[], why: string): void => {
    if (!lines.length) return;
    try { taskboard.unapplied(task.id, dispatch.id, lines.length, lines[0] as string, why); }
    catch (error) { console.error('Task reports not applied:', task.id, dispatch.id, why, message(error)); }
  };
  /** Executors in containers write reports into their project; new complete lines are applied to their dispatch. */
  /**
   * `board create` lines agents wrote in a project's task channel become tasks of that project, each once; what cannot
   * be made (a number taken, a parent that is not there) is logged and skipped. Then the project's tasks are written
   * back where `board list` / `board show` read them.
   */
  const syncBoards = (): void => {
    let index = taskIndex();
    // Projects that share a directory share its channel: its lines are read once (for the first of them, which the tasks
    // made there go to) and the board written back is the tasks of all of them.
    const byPath = new Map<string, WorkspaceProject[]>();
    for (const item of readWorkspace(workspace).projects) byPath.set(item.path, [...(byPath.get(item.path) ?? []), item]);
    for (const [item, ...others] of byPath.values()) {
      if (!item) continue;
      const from = taskboard.boardRead(item.name);
      const { lines, next } = readBoard(item.path, from);
      for (const line of lines) {
        try { taskboard.create({ id: line.id, title: line.title, project: item.name, goal: line.goal, ...(line.standard === undefined ? {} : { standard: line.standard }), by: '对话', ...(line.parent ? { parent: line.parent } : {}), blockedBy: line.blockedBy }); }
        catch (error) { console.error('Task not created from', item.name + ':', line.title, message(error)); }
      }
      if (next !== from) { taskboard.setBoardRead(item.name, next); index = taskIndex(); }
      try { writeBoard(item.path, [item.name, ...others.map(other => other.name)], index); } catch (error) { console.error('Board not written into', item.name + ':', message(error)); }
    }
  };
  /** A spec with an integration branch, and the project it is in. */
  const integrationOf = (id: string | undefined): { task: Task; target: WorkspaceProject } => {
    const task = taskOf(id);
    if (!task.integration) throw new HttpError(409, '这个任务没有集成分支');
    return { task, target: project(task.integration.project) };
  };
  /** How many tickets of one spec are worked on at a time when it goes on by itself. */
  const AUTO_AT_ONCE = 2;
  let advancing = false;
  /**
   * 自动往下做: code decides which ticket is next (待开始, nothing in its way, never handed out), 领航 only picks who does it
   * and how (让领航安排). A ticket whose check passed is merged into the spec's integration branch without the user.
   * A ticket that stopped for the user stays in the way of what waits for it, so nothing runs past it.
   */
  const advanceSpecs = async (): Promise<void> => {
    if (advancing) return;
    advancing = true;
    try {
      const index = taskIndex();
      for (const spec of index.values()) {
        if (!spec.auto || spec.status === 'done') continue;
        const children = [...index.values()].filter(item => item.parent === spec.id).sort(boardOrder);
        if (spec.status === 'todo' && children.some(item => item.dispatches.length)) taskCall(() => taskboard.setStatus(spec.id, 'doing', '任务面板'));
        for (const child of children) for (const dispatch of child.dispatches) {
          const job = dispatch.state === 'running' ? dispatchJob(dispatch) : undefined;
          if (!job?.task?.from || job.state !== 'review' || job.review?.verdict !== 'pass' || job.accepting) continue;
          try { await acceptJob(job.conversationId); }
          catch (error) { console.error('Checked ticket not merged into its spec:', child.id, message(error)); }
        }
        if (!lead.on()) continue;
        let running = children.filter(item => item.dispatches.some(entry => entry.state === 'running')).length;
        for (const child of children) {
          if (running >= AUTO_AT_ONCE) break;
          if (child.status !== 'todo' || child.dispatches.length || blockersOf(child, index).length) continue;
          try { await dispatchTask(child.id, { kind: 'lead' }, '**' + child.title + '**' + (child.goal.trim() ? '\n\n' + child.goal : ''), { by: '任务面板' }); running += 1; }
          catch (error) { console.error('Ticket not handed to 领航:', child.id, message(error)); break; }
        }
      }
    } finally { advancing = false; }
  };
  const syncTaskReports = (): void => {
    syncBoards();
    for (const task of taskboard.list()) {
      // Before tasks ended by themselves: branch work handed back while its branch stayed open is followed again,
      // and a task left 进行中 after its work was handed back ends (unless the user picked its status since).
      for (const dispatch of task.dispatches) {
        const job = dispatch.state === 'returned' && dispatch.branch ? dispatchJob(dispatch) : undefined;
        if (job && jobOpen(job)) taskCall(() => taskboard.resume(task.id, dispatch.id));
      }
      if (task.status === 'doing') taskCall(() => taskboard.settleLeftOver(task.id));
    }
    for (const task of taskboard.list()) for (const dispatch of task.dispatches) {
      if (dispatch.state !== 'running') settleRecall(task, dispatch);
      if (!dispatch.project || !dispatch.conversationId) continue;
      const ended = dispatch.state !== 'running';
      if (ended && !(Date.now() - Date.parse(dispatch.back ?? '') < LATE_REPORTS)) continue;
      if (!ended) syncBranchWork(task, dispatch);
      let path: string;
      try { path = project(dispatch.project).path; } catch { continue; }
      const { lines, next } = readReports(path, dispatch.id, dispatch.read ?? 0);
      // What an executor writes after its dispatch ended (handed back, recalled, accepted) changes nothing.
      const refused = new Map<string, string[]>();
      const refuse = (why: string, line: (typeof lines)[number]): void => { refused.set(why, [...(refused.get(why) ?? []), lineWords(line)]); };
      for (const line of lines) {
        if (ended) { refuse('这次派发已经结束了', line); continue; }
        try { applyLine(taskboard, task.id, taskboard.get(task.id)?.dispatches.find(item => item.id === dispatch.id) ?? dispatch, line); }
        catch (error) { refuse(message(error), line); }
      }
      for (const [why, words] of refused) sayUnapplied(task, dispatch, words, why);
      if (next !== (dispatch.read ?? 0)) taskboard.markRead(task.id, dispatch.id, next);
    }
  };
  // What an executor reads with `show` follows the task as it changes.
  taskboard.onChange = changed => {
    for (const dispatch of changed.dispatches) {
      if (dispatch.state !== 'running' || !dispatch.project) continue;
      // A file added since it was handed out is copied over too, so the paths `show` names are there.
      try {
        copyTaskFiles(project(dispatch.project).path, changed, taskboard.uploads);
        writeFileSync(join(project(dispatch.project).path, CHANNEL, dispatch.id + '.md'), snapshot(changed, dispatch));
      } catch { /* the project is gone */ }
    }
  };

  // 定时
  /** Whether the item's latest run is still going: starting, a turn running or queued, or its job working. */
  const scheduleBusy = (item: Schedule): boolean => {
    const last = item.runs.findLast(run => run.result === 'starting' || run.conversationId);
    if (!last) return false;
    if (last.result === 'starting') return true;
    const id = last.conversationId as string;
    return turnsOf(id).some(turn => active(turn) || turn.status === 'queued') || followUps.list(id).length > 0 || jobs.get(id)?.state === 'working';
  };
  /**
   * A stopped container is started for the run; a run never waits more than three minutes for it, not counting
   * the first download of the relay's image (slow links take longer, and it is progressing, not stuck).
   */
  const containerFor = async (target: WorkspaceProject): Promise<void> => {
    try { await assertContainer(config.dockerPath, target); return; } catch { /* started below */ }
    const operation = lifecycle.startProject(target.name);
    let deadline = Date.now() + 180_000;
    while (operation.status === 'running' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (lifecycle.relayPulling()) deadline += 500;
    }
    if (operation.status !== 'succeeded') throw new Error('容器没有启动起来' + (operation.error ? '：' + operation.error : ''));
    await assertContainer(config.dockerPath, target);
  };
  /** Starts a run claimed as `at`: a new conversation with the prompt as its first message, tools not asked for. */
  const runSchedule = async (id: string, at: string): Promise<void> => {
    const item = schedules.get(id);
    if (!item) return;
    let conversation: Conversation | undefined;
    try {
      const target = chatProject(item.projectId);
      if (!target) throw new Error('项目不存在或不支持对话');
      await containerFor(target);
      // A run asked to work in a branch does not run without one.
      if (item.job) {
        const support = await jobs.support(target);
        if (!support.supported) throw new Error('这个项目开不了独立分支：' + support.reason);
      }
      // Each run is a task of its own (grouped as 定时 on the board), handed to the project's account.
      const task = taskboard.create({ title: fallbackTitle(item.prompt), project: target.name, goal: item.prompt, standard: '', by: '定时', scheduleId: item.id });
      try {
        const { dispatch } = await dispatchTask(task.id, { kind: 'account', project: target.name, account: target.account.name }, item.prompt, { branch: item.job, by: '定时', auto: true });
        conversation = store.conversation(dispatch.conversationId ?? '');
      } catch (error) { taskCall(() => { taskboard.setStatus(task.id, 'done'); taskboard.remove(task.id); }); throw error; }
      if (!conversation) throw new Error('对话没有开起来');
      schedules.finish(id, at, { result: 'started', conversationId: conversation.id });
    } catch (error) {
      // A turn that exists shows what went wrong in its conversation; before that, nothing is left behind.
      if (conversation && turnsOf(conversation.id).length) { schedules.finish(id, at, { result: 'started', conversationId: conversation.id }); return; }
      if (conversation) store.deleteConversation(conversation.id);
      schedules.finish(id, at, { result: 'failed', note: message(error) });
      console.error('Schedule not started:', id, message(error));
    }
  };
  const tickSchedules = (): void => {
    for (const due of schedules.claimDue(new Date(), scheduleBusy)) void runSchedule(due.id, due.at);
  };
  /** A run with what became of it: its conversation's name, latest turn and job. */
  const runView = (run: Run): Record<string, unknown> => {
    if (!run.conversationId) return { ...run };
    const conversation = store.conversation(run.conversationId);
    if (!conversation) return { ...run, gone: true };
    const last = turnsOf(conversation.id).at(-1);
    return { ...run, name: conversation.name, status: last?.status ?? '', error: last?.error ?? '', job: jobs.get(conversation.id)?.state ?? '' };
  };
  const scheduleView = (item: Schedule, all = false): Record<string, unknown> => {
    const { runs, ...rest } = item;
    const last = runs.at(-1);
    return { ...rest, label: ruleLabel(item.rule), busy: scheduleBusy(item), last: last ? runView(last) : null,
      ...(all ? { runs: runs.map(runView).reverse() } : {}) };
  };
  const scheduleOf = (id: string | undefined): Schedule => {
    const item = schedules.get(identifier(id));
    if (!item) throw new HttpError(404, '这个定时不存在');
    return item;
  };
  /** The fields of a create or change request that are present, validated. */
  const scheduleInput = (input: Record<string, unknown>): { projectId?: string; prompt?: string; rule?: Schedule['rule']; job?: boolean; enabled?: boolean } => {
    const result: { projectId?: string; prompt?: string; rule?: Schedule['rule']; job?: boolean; enabled?: boolean } = {};
    if (input.projectId !== undefined) {
      const target = chatProject(text(input.projectId));
      if (!target) throw new HttpError(404, '项目不存在或不支持对话');
      result.projectId = target.name;
    }
    if (input.prompt !== undefined) {
      const prompt = text(input.prompt).trim();
      if (!prompt || prompt.length > 60_000) throw new HttpError(400, '写上要做的事');
      result.prompt = prompt;
    }
    if (input.rule !== undefined) {
      try { result.rule = parseRule(input.rule); }
      catch (error) { throw new HttpError(400, error instanceof ScheduleError ? error.message : '不认识的时间规则'); }
    }
    if (typeof input.job === 'boolean') result.job = input.job;
    if (typeof input.enabled === 'boolean') result.enabled = input.enabled;
    return result;
  };

  const uploads = (projectId: string, value: unknown): string[] => attached(value, UPLOAD_PATH, join(project(projectId).path, '.coderfleet-uploads'), '这个项目里');
  const leadAttachments = (value: unknown): string[] => attached(value, LEAD_UPLOAD_PATH, leadUploads(config.stateDirectory), '在领航里');

  const routes: [string, RegExp, Handler][] = [
    ['GET', /^health$/, async () => ({ service: 'coderfleet-node', version: 1, build: VERSION, buildId: BUILD_ID, pid: process.pid })],
    ['POST', /^shutdown$/, async () => {
      if (!options.onShutdown) throw new HttpError(404, 'Unknown API endpoint');
      setTimeout(options.onShutdown, 100).unref();
      return { stopping: true };
    }],

    // Workspace, image and settings
    ['GET', /^overview$/, async () => {
      const initialized = existsSync(join(workspace, 'config.conf')) && existsSync(join(workspace, 'Dockerfile'));
      const docker = await lifecycle.dockerAvailable();
      if (Date.now() - python.checked > 10_000) python = { checked: Date.now(), value: await findPythonService(workspace) };
      return {
        workspace, initialized, docker, image: docker ? await lifecycle.image() : undefined,
        backend: { build: VERSION, buildId: BUILD_ID, pid: process.pid, host: config.host, port: config.port },
        python: python.value ?? null,
        accountTypes: Object.values(ACCOUNT_TYPES).map(({ id, label, envAuth, envHint, chat, machineHelper }) => ({ id, label, envAuth, envHint, chat, machineHelper })),
        operations: lifecycle.recent(),
        timeZone: timeZoneView(),
      };
    }],
    // The workspace's time zone, for the phone and the command line as for the App (`overview.timeZone`).
    ['GET', /^time-zone$/, async () => timeZoneView()],
    // Translation through the model chosen for it (models.conf), cached like the Python service.
    ['GET', /^system-llm$/, async () => {
      const llm = systemLLM(workspace, 'translate');
      return { configured: configured(llm), provider: llm.provider, model: llm.model, problem: llm.problem };
    }],
    ['POST', /^translate$/, async request => {
      const input = await body(request, 2_000_000);
      const source = text(input.text);
      const target = text(input.target).trim() || '简体中文';
      if (source.length > 400_000 || target.length > 40) throw new HttpError(400, '内容太长');
      if (!source.trim()) return { translated: '', cached: false };
      const cached = translations.get(source, target);
      if (cached !== undefined) return { translated: cached, cached: true };
      const llm = systemLLM(workspace, 'translate');
      if (!configured(llm)) throw new HttpError(503, llm.problem);
      let translated: string;
      try { translated = await translateText(llm, source, target); }
      catch (error) { throw new HttpError(error instanceof SystemLLMError ? 502 : 500, message(error)); }
      if (translated.trim()) translations.put(source, target, translated);
      return { translated, cached: false };
    }],
    ['POST', /^workspace\/init$/, async () => ({ created: initWorkspace(workspace, template) })],
    // 检查新版本: what is known of the latest release, for the App, the phone and the command line; asking again now is the computer's.
    ['GET', /^updates$/, async () => updates.view()],
    ['POST', /^updates\/check$/, async () => { await updates.check(); return updates.view(); }],
    ['GET', /^settings$/, async () => readSettings(workspace)],
    ['PUT', /^settings$/, async request => {
      const input = await body(request);
      writeSettings(workspace, Object.fromEntries(Object.entries(input).map(([key, value]) => [key, text(value).trim()])));
      return readSettings(workspace);
    }],
    // 派活选模型: the order of account types new work goes to, and each type's model per 难度 (conf.ts DispatchRules).
    ['GET', /^dispatch-rules$/, async () => readDispatch(workspace)],
    ['PUT', /^dispatch-rules$/, async request => {
      const input = await body(request);
      const order = Array.isArray(input.order) ? input.order.map(item => text(item)) : [];
      const models = Object.fromEntries(Object.entries(record(input.models)).map(([type, row]) => [type, Array.isArray(row) ? row.map(item => text(item)) : []]));
      const refused = Object.entries(models).find(([type, row]) => row.some(item => item.trim()) && !takesModel(type));
      if (refused) throw new HttpError(400, accountType(refused[0]).label + ' 不能指定模型');
      writeDispatch(workspace, { order, models });
      return readDispatch(workspace);
    }],
    // What 派活选模型 can be set to: each account type the workspace has, whether its agent takes a model, and the models it
    // lists (asked of the first project holding such an account that answers; none: a name is typed, `problem` says why).
    ['GET', /^dispatch-rules\/choices$/, async () => {
      const { accounts, projects } = readWorkspace(workspace);
      return Promise.all([...new Set(accounts.filter(chatAccount).map(item => item.type))].map(async type => {
        const base = { id: type, label: accountType(type).label, takes: takesModel(type) };
        if (!base.takes || !MODEL_LISTS.has(type)) return { ...base, models: null };
        const holders = projects.flatMap(item => item.accounts.filter(entry => entry.type === type && chatAccount(entry)).flatMap(entry => projectAs(item, entry.name) ?? []));
        let problem = '还没有项目用这类账号，列不出模型';
        for (const holder of holders) {
          try { return { ...base, models: (await listModels(holder)).filter(item => item.id).map(({ id, label }) => ({ id, label })) }; }
          catch (error) { problem = '列不出模型（' + holder.name + '）：' + message(error); }
        }
        return { ...base, models: null, problem };
      }));
    }],
    // The models the App calls itself (领航, translation, titles), and which one each use takes. API keys never go back out.
    ['GET', /^models$/, async () => modelsView()],
    ['POST', /^models$/, async request => { saveModel(workspace, '', modelInput(await body(request))); return modelsView(); }],
    ['PUT', /^models\/([\w.-]+)$/, async (request, [name]) => { saveModel(workspace, name as string, modelInput(await body(request))); return modelsView(); }],
    ['DELETE', /^models\/([\w.-]+)$/, async (_request, [name]) => { removeModel(workspace, name as string); return modelsView(); }],
    // { lead?, translate?, titles? }: a model's name, '' for the first one.
    ['PUT', /^model-uses$/, async request => {
      const input = await body(request);
      for (const use of Object.keys(MODEL_USES) as ModelUse[]) if (use in input) setModelUse(workspace, use, text(input[use]).trim());
      return modelsView();
    }],
    ['POST', /^image\/build$/, async () => lifecycle.build()],
    ['POST', /^image\/pull$/, async () => lifecycle.pull()],
    // The relay's (gost's) image on this backend's Docker host: 设置 → 高级 → Relay. Not for a phone (not in DEVICE_ROUTES).
    ['GET', /^relay\/image$/, async () => lifecycle.relayImage()],
    ['POST', /^relay\/image\/pull$/, async () => lifecycle.pullRelay()],
    // Background operations (image builds, container starts…) without their logs, newest first.
    ['GET', /^operations$/, async () => lifecycle.recent()],
    ['GET', /^operations\/([\w-]+)$/, async (_request, [id]) => {
      const operation = lifecycle.operation(id as string);
      if (!operation) throw new HttpError(404, '操作不存在');
      return operation;
    }],

    // Accounts
    ['GET', /^accounts$/, async () => {
      const { accounts, projects } = readWorkspace(workspace);
      return accounts.map(item => {
        return {
          name: item.name, type: item.type, typeLabel: accountType(item.type).label, auth: item.auth, proxy: item.proxy, runtime: item.runtime,
          projects: projects.filter(entry => entry.accounts.some(held => held.name === item.name)).map(entry => entry.name),
          envKeys: envKeys(item), hasLogin: hasLogin(item),
          // null: this kind of account has no subscription windows to show.
          usage: usageSupported(item) ? usage.cached(item.name) ?? {} : null,
        };
      });
    }],
    ['POST', /^accounts$/, async request => {
      const input = await body(request);
      const created = addAccount(workspace, {
        name: text(input.name).trim(), type: text(input.type), auth: input.auth === 'env' ? 'env' : 'login', proxy: input.proxy === 'off' ? 'off' : 'relay',
      });
      const env = record(input.env);
      if (created.auth === 'env' && Object.keys(env).length) updateEnv(created, Object.fromEntries(Object.entries(env).map(([key, value]) => [key, text(value)])));
      return { name: created.name };
    }],
    ['DELETE', /^accounts\/([\w-]+)$/, async (_request, [name]) => { removeAccount(workspace, name as string); return { removed: true }; }],
    ['PUT', /^accounts\/([\w-]+)\/env$/, async (request, [name]) => {
      const input = await body(request);
      updateEnv(account(name as string), Object.fromEntries(Object.entries(record(input.values)).map(([key, value]) => [key, text(value)])));
      return { envKeys: envKeys(account(name as string)) };
    }],
    ['POST', /^accounts\/([\w-]+)\/usage$/, async (_request, [name]) => {
      const item = account(name as string);
      if (!usageSupported(item)) throw new HttpError(400, '只有登录的 Claude Code、Codex 和 Antigravity 账号有套餐额度');
      try { return await usage.refresh(item, readWorkspace(workspace).projects); } catch (error) {
        if (error instanceof NoContainerError) throw new HttpError(409, '先启动这个账号的一个项目，额度要从它的容器里查询');
        throw error;
      }
    }],
    ['POST', /^accounts\/([\w-]+)\/login$/, async (request, [name]) => {
      const [cols, rows] = size(await body(request));
      return { terminalId: await terminals.login(account(name as string), cols, rows) };
    }],

    // Projects and containers
    ['GET', /^projects$/, async () => {
      const { projects } = readWorkspace(workspace);
      let containers = new Map<string, { state: string }>();
      try { containers = await lifecycle.containers(); } catch { /* Docker unavailable: states stay unknown */ }
      // Only what stays the same between polls: Docker's status text ("Up 5 minutes") changes by itself
      // and would make every client redraw its page each time it asks.
      return projects.map(item => ({
        id: item.name, name: item.name, account: item.account.name, type: item.account.type, typeLabel: accountType(item.account.type).label,
        path: item.path, active: item.active, runtime: item.account.runtime, container: item.container,
        state: containers.get(item.container)?.state ?? 'missing', mounts: projectMountSpecs(item), helper: projectHelperAccess(item), image: projectImage(item),
        chat: item.accounts.some(chatAccount),
        // Every account in the container, the first being `account`; `defaultAccount`: the one a new conversation starts with.
        accounts: item.accounts.map(entry => ({ name: entry.name, type: entry.type, typeLabel: accountType(entry.type).label, chat: chatAccount(entry),
          signedIn: entry.auth === 'env' ? envKeys(entry).length > 0 : hasLogin(entry), used: usedMost(entry) })),
        defaultAccount: defaultAccount(item)?.name ?? '',
      }));
    }],
    ['POST', /^projects$/, async request => {
      const input = await body(request);
      // `accounts`: the first names the container. `account` alone is the older form of the same request.
      const accounts = Array.isArray(input.accounts) ? input.accounts.map(item => text(item)) : [text(input.account)];
      // `mode`: existing (default) | clone (`url`) | init (`commit`); project-create.ts checks it all before anything changes.
      const plan = planProject(workspace, { name: text(input.name), accounts, mode: (text(input.mode) || 'existing') as CreateMode, path: text(input.path), url: text(input.url),
        commit: input.commit === true, start: input.start !== false });
      const operation = lifecycle.createProject(plan);
      return operation ? { name: plan.name, operation } : { name: plan.name };
    }],
    ['DELETE', /^projects\/([\w-]+)$/, async (_request, [name]) => {
      if (store.liveTurns().some(turn => turn.projectId === name && active(turn))) throw new HttpError(409, '项目里还有正在运行的对话');
      return lifecycle.removeProject(name as string);
    }],
    ['POST', /^projects\/([\w-]+)\/(start|stop|restart)$/, async (_request, [name, action]) => {
      if (action === 'start') return lifecycle.startProject(name as string);
      if (action === 'stop') return lifecycle.stopProject(name as string);
      return lifecycle.restartProject(name as string);
    }],
    // Every container at once. Main token only (not in DEVICE_ROUTES).
    ['POST', /^containers\/(start|stop|restart)$/, async (_request, [action]) => {
      if (action === 'start') return lifecycle.startAll();
      if (action === 'stop') return lifecycle.stopAll();
      return lifecycle.restartAll();
    }],
    ['POST', /^projects\/([\w-]+)\/(enable|disable)$/, async (_request, [name, action]) => {
      project(name as string);
      setProjectActive(workspace, name as string, action === 'enable');
      return { active: action === 'enable' };
    }],
    // The accounts the project's container holds, the first unchanged; applies when the container is recreated.
    // An account whose conversation is running cannot be taken out.
    ['PUT', /^projects\/([\w-]+)\/accounts$/, async (request, [name]) => {
      const target = project(name as string);
      const input = (await body(request)).accounts;
      const names = (Array.isArray(input) ? input : []).map(item => text(item));
      const busy = store.liveTurns().find(turn => turn.projectId === target.name && active(turn) && turn.account && !names.includes(turn.account));
      if (busy) throw new HttpError(409, '账号 ' + busy.account + ' 还有正在运行的对话，等它结束再去掉');
      setProjectAccounts(workspace, target.name, names);
      return { accounts: names };
    }],
    // Extra host directories in the project's container (EXTRA_MOUNTS); they apply when it is recreated.
    ['PUT', /^projects\/([\w-]+)\/mounts$/, async (request, [name]) => {
      const target = project(name as string);
      const input = (await body(request)).mounts;
      const specs = (Array.isArray(input) ? input : []).map(item => text(item).trim()).filter(Boolean);
      projectMounts(target.name, specs.join(','), target.accounts.map(item => accountType(item.type).authDir));
      setProjectMounts(workspace, target.name, specs);
      return { mounts: specs };
    }],
    // The project's own image (IMAGE) and the Dockerfile it is built from; main token only. `image` is '' on the shared one.
    ['GET', /^projects\/([\w-]+)\/image$/, async (_request, [name]) => {
      const target = project(name as string);
      const image = projectImage(target);
      const shared = (await lifecycle.image()).name;
      return { image, shared, suggested: defaultProjectImage(target.name), exists: await lifecycle.imageExists(image || shared), dockerfile: readProjectDockerfile(workspace, target.name) };
    }],
    // Either field alone changes just that one. A new image applies when the container is recreated.
    ['PUT', /^projects\/([\w-]+)\/image$/, async (request, [name]) => {
      const target = project(name as string);
      const input = await body(request);
      if (typeof input.image === 'string') setProjectImage(workspace, target.name, input.image.trim());
      if (typeof input.dockerfile === 'string') writeProjectDockerfile(workspace, target.name, input.dockerfile);
      return { image: projectImage(project(target.name)), dockerfile: readProjectDockerfile(workspace, target.name) };
    }],
    ['POST', /^projects\/([\w-]+)\/image\/build$/, async (_request, [name]) => lifecycle.buildProject(project(name as string).name)],
    // What the project's tasks may do on this machine through the helper (HELPER_ACCESS); applies to tasks started afterwards.
    ['PUT', /^projects\/([\w-]+)\/helper$/, async (request, [name]) => {
      const target = project(name as string);
      const access = text((await body(request)).access);
      if (access === 'gui') throw new HttpError(400, '图形界面操作还没有做，现在只能选 off 或 command');
      setProjectHelper(workspace, target.name, access);
      // Turned off: running tasks lose their access now, not when they end.
      if (access === 'off') for (const turn of store.liveTurns()) if (turn.projectId === target.name && active(turn)) await helper.revoke(turn.id);
      return { helper: access };
    }],
    // The machine helper: main token only (none of these is in DEVICE_ROUTES).
    ['GET', /^helper$/, () => helper.status()],
    ['POST', /^helper\/(install|start|stop|upgrade)$/, async (_request, [action]) => {
      if (action === 'install') { await helper.install(); await helper.start(); }
      else if (action === 'start') await helper.start();
      else if (action === 'stop') await helper.stop();
      else await helper.upgrade();
      return helper.status();
    }],
    ['POST', /^helper\/restart-relay$/, async () => lifecycle.restartRelay()],
    ['GET', /^helper\/policy$/, () => helper.policy()],
    ['POST', /^helper\/policy$/, async request => helper.changePolicy(await body(request))],
    ['GET', /^helper\/audit$/, (_request, _params, url) => helper.audit(Math.min(Math.max(Number(url.searchParams.get('n')) || 50, 1), 1000))],
    ['POST', /^projects\/([\w-]+)\/terminal$/, async (request, [name]) => {
      const [cols, rows] = size(await body(request));
      return { terminalId: await terminals.shell(project(name as string).name, cols, rows) };
    }],
    // ?account=: the models of that account of the project (default: the one new conversations start with).
    // The slash commands a composer offers for one of the project's accounts (`account` empty: the one
    // new conversations start with): what that account's last turn in the project reported. Empty for
    // agents without slash commands, and before the account's first turn there.
    ['GET', /^projects\/([\w.-]+)\/commands$/, async (_request, [name], url) => {
      const target = chatProject(name as string, url.searchParams.get('account') ?? undefined);
      if (!target) throw new HttpError(404, '项目不支持对话');
      return SLASH_TYPES.has(target.account.type) ? offered(slashCommands.list(target.account.name, target.name)) : [];
    }],
    ['GET', /^projects\/([\w-]+)\/models$/, async (_request, [name], url) => {
      const target = chatProject(name as string, url.searchParams.get('account') ?? undefined);
      if (!target) throw new HttpError(404, '项目不支持对话');
      try { return await listModels(target); }
      catch (error) { throw new HttpError(502, '无法列出模型：' + message(error)); }
    }],

    // Terminals
    ['GET', /^terminals\/([\w-]+)$/, async (_request, [id], url) => {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const wait = Math.min(Number(url.searchParams.get('wait') ?? 0) || 0, 15_000);
      return terminals.session(id as string).read(Number.isFinite(offset) ? offset : 0, wait);
    }],
    ['POST', /^terminals\/([\w-]+)\/input$/, async (request, [id]) => {
      const input = await body(request);
      terminals.session(id as string).write(Buffer.from(text(input.data), 'base64'));
      return { accepted: true };
    }],
    // The panel's size, followed while the shell runs. Like every terminal route: not for a phone (not in DEVICE_ROUTES).
    ['POST', /^terminals\/([\w-]+)\/resize$/, async (request, [id]) => {
      const input = await body(request);
      const cols = Number(input.cols); const rows = Number(input.rows);
      if (!Number.isFinite(cols) || !Number.isFinite(rows)) throw new HttpError(400, '尺寸要给列数和行数');
      return terminals.session(id as string).resize(cols, rows);
    }],
    ['DELETE', /^terminals\/([\w-]+)$/, async (_request, [id]) => { terminals.close(id as string); return { closed: true }; }],

    // Phones: pairing, devices and the addresses they can use (main token only)
    ['GET', /^device$/, async (request) => (request as AuthedRequest).device ?? { id: '', name: '主令牌' }],
    ['GET', /^mobile$/, async () => ({
      listening: { host: config.host, port: config.port, beyondLoopback: listensBeyondLoopback(config.host) },
      addresses: await phoneAddresses(), interfaces: interfaceAddresses(config.port), extra: extraAddresses.list(),
      tailscale: (await tailscaleName()) ?? null, devices: devices.list(), failures: failedAuth.recent(),
    })],
    ['PUT', /^mobile$/, async request => {
      const input = await body(request);
      const list = (Array.isArray(input.addresses) ? input.addresses : []).map(item => ({ url: text(record(item).url), label: text(record(item).label) }));
      try { return { extra: extraAddresses.save(list) }; }
      catch (error) { throw new HttpError(400, message(error)); }
    }],
    ['POST', /^devices$/, async request => {
      const input = await body(request);
      const addresses = await phoneAddresses();
      if (!addresses.length) throw new HttpError(409, '手机还没有可用的地址：打开“允许局域网访问”，或添加组网 / 公网地址');
      const backendName = text(input.backendName).trim().slice(0, 60) || 'CoderFleet';
      // Another computer's App: a link to paste there, good once and for a few minutes; the device appears when it is used.
      if (input.access === 'full') {
        const invite = devices.invite(text(input.name));
        return { deviceId: invite.id, expiresAt: invite.expiresAt, link: connectLink(backendName, invite.code, addresses), addresses };
      }
      if (input.access !== undefined && input.access !== 'chat') throw new HttpError(400, 'Invalid access');
      const { device, token: deviceToken } = devices.create(text(input.name));
      return { device, link: pairingLink(backendName, deviceToken, addresses), addresses };
    }],
    ['DELETE', /^devices\/([\w-]+)$/, async (_request, [id]) => {
      if (!devices.revoke(identifier(id))) throw new HttpError(404, '设备不存在');
      return { revoked: true };
    }],

    // Conversations
    // ?archived=1: the archived ones (Python: include_archived), to restore or delete them.
    ['GET', /^conversations$/, async (_request, _params, url) => conversationList(url.searchParams.get('archived') === '1')],
    // Long poll for phones: answers at once when the list differs from `since`, else waits for a change.
    // ?limit=N: only the N most recent (a phone shows a page and asks for more as it scrolls), with `total`;
    // ?q=: only those whose name or project has every word (as GET search matches names). With either, the ones waiting for the user come
    // first and each carries `preview`, the line its latest answer ended on.
    ['GET', /^conversations\/changes$/, async (request, _params, url) => {
      const since = url.searchParams.get('since') ?? '';
      const limit = count(url.searchParams.get('limit'));
      const query = searchWords(url.searchParams.get('q') ?? '');
      const result = await waitFor(request, url, () => {
        const latest = new Map<string, { id: string; finishedAt: string }>();
        const all = conversationList(false, latest);
        const found = query.length ? all.filter(item => titleMatches(item, query)) : all;
        if (!limit && !query.length) {
          const etag = digest(found);
          return etag === since ? undefined : { etag, conversations: found };
        }
        // 轮到谁 first, as the Apps section the list: what waits for the user, then what is at work, then the rest by time.
        const ordered = [...found.filter(item => item.turn === 'you'), ...found.filter(item => item.turn === 'ai'), ...found.filter(item => !item.turn)];
        const conversations = (limit ? ordered.slice(0, limit) : ordered).map(item => ({ ...item, preview: preview(latest.get(item.id)) }));
        const etag = digest([conversations, found.length]);
        return etag === since ? undefined : { etag, conversations, total: found.length };
      });
      return result ?? { etag: since, unchanged: true };
    }],
    // Search (search.ts): conversations whose name or project has every word of ?q=, or with a message that has
    // them all: first those named exactly the query, then those whose name has every word, then the rest, the latest
    // first within each (search.ts titleRank); the desktop and the phone both list exactly this. ?project= one project;
    // ?archived=0 (default) | 1 | all; ?limit= (default 20, at most 50); ?cursor= the `next` of the page before.
    // Each result names its conversation, with `title` (the words marked in its name) when the name has any and `message`
    // (the latest matching message, the turn to open at) when one does. `indexing` is present while history is
    // still being read, so message matches are incomplete.
    ['GET', /^search$/, async (_request, _params, url) => {
      const q = (url.searchParams.get('q') ?? '').trim();
      if (!q) throw new HttpError(400, '搜索内容不能为空');
      if (searchIndex.unavailable) throw new HttpError(503, '搜索不可用：' + searchIndex.unavailable);
      const project = url.searchParams.get('project');
      if (project !== null && !readWorkspace(workspace).projects.some(item => item.name === project)) throw new HttpError(404, '项目不存在');
      const archived = url.searchParams.get('archived') ?? '0';
      if (!['0', '1', 'all'].includes(archived)) throw new HttpError(400, 'archived must be 0, 1 or all');
      const listed = [
        ...(archived === '1' ? [] : store.conversations()),
        ...(archived === '0' ? [] : store.conversations({ archived: true })),
      ].filter(item => project === null || item.projectId === project);
      const byId = new Map(listed.map(item => [item.id, item]));
      let result;
      try {
        result = searchIndex.search({ q, conversations: listed.map(item => ({ id: item.id, name: item.name, projectId: item.projectId, updatedAt: item.updatedAt ?? item.createdAt })), limit: count(url.searchParams.get('limit')) || SEARCH_PAGE, cursor: url.searchParams.get('cursor') || undefined });
      } catch (error) {
        if (error instanceof SearchError) throw new HttpError(400, error.message);
        throw error;
      }
      return {
        results: result.hits.map(hit => {
          const conversation = byId.get(hit.conversationId) as Conversation;
          return { ...hit, name: conversation.name, projectId: conversation.projectId, ...(conversation.archived ? { archived: true } : {}) };
        }),
        next: result.next,
        ...(result.indexing ? { indexing: result.indexing } : {}),
      };
    }],
    ['POST', /^conversations$/, async request => {
      const input = await body(request);
      // `account`: which of the project's accounts the conversation uses, for good.
      const target = chatProject(text(input.projectId), input.account === undefined ? undefined : text(input.account));
      if (!target) throw new HttpError(404, input.account === undefined ? '项目不存在或不支持对话' : '项目里没有这个账号，或它不支持对话');
      return newConversation(target, text(input.name));
    }],
    ['PUT', /^conversations\/([\w-]+)$/, async (request, [id]) => {
      const conversation = store.conversation(identifier(id));
      if (!conversation) throw new HttpError(404, 'Conversation not found');
      const input = await body(request);
      // { archived }: archive or restore (Python PATCH status archived/active); otherwise { name }.
      if (typeof input.archived === 'boolean') {
        store.setArchived(conversation.id, input.archived);
        return store.conversation(conversation.id);
      }
      const name = text(input.name).trim().slice(0, 100);
      if (!name) throw new HttpError(400, '名称不能为空');
      const renamed = { ...conversation, name };
      store.saveConversation(renamed);
      return renamed;
    }],
    // Deletes the conversation record (as the Python service); never while one of its turns runs.
    ['DELETE', /^conversations\/([\w-]+)$/, async (_request, [id]) => {
      const conversation = store.conversation(identifier(id));
      if (!conversation) throw new HttpError(404, 'Conversation not found');
      if (turnsOf(conversation.id).some(turn => active(turn) || turn.status === 'queued')) throw new HttpError(409, '这个对话还在运行，先停止再删除');
      const job = jobs.get(conversation.id);
      if (job && jobOpen(job)) throw new HttpError(409, '这个对话里的事还没有收下或丢弃，先处理它');
      jobs.forgetAll(conversation.id);
      for (const item of followUps.list(conversation.id)) followUps.remove(conversation.id, item.id);
      store.deleteConversation(conversation.id);
      return { deleted: true };
    }],
    // ?before=<turn id>&limit=N: the N turns just before that one (a phone scrolling up), and how many are earlier still.
    // ?before=<turn id>&around=<turn id>&limit=N: N turns (default 10, at most 50) with `around` among them, before
    // `before` (a phone opening a search hit further back than what it holds), `earlier` the turns before them
    // and `gap` the turns between them and `before`. ?before=&after=<turn id>&limit=N: the N turns (at most 50)
    // just after `after`, filling that gap a page at a time, with the `gap` left.
    ['GET', /^conversations\/([\w-]+)\/turns$/, async (_request, [id], url) => {
      const before = url.searchParams.get('before');
      if (before === null) return conversationTurns(identifier(id));
      const sequence = turnSequence(identifier(id));
      const end = sequence.findIndex(item => item.id === before);
      if (end < 0) throw new HttpError(404, 'Turn not found');
      const around = url.searchParams.get('around'), after = url.searchParams.get('after');
      if (around !== null || after !== null) {
        const at = sequence.findIndex(item => item.id === (around ?? after));
        if (at < 0) throw new HttpError(404, 'Turn not found');
        if (at >= end) throw new HttpError(400, '`' + (around !== null ? 'around' : 'after') + '` must come before `before`');
        const size = Math.min(count(url.searchParams.get('limit')) || EARLIER_PAGE, AROUND_MAX);
        // Around: the hit a few turns from the top, so what led to it is there and what followed fills the screen below.
        const first = around !== null ? Math.max(0, Math.min(at - Math.floor(size / 4), end - size)) : at + 1;
        const last = Math.min(end, first + size);
        return { turns: publicTurns(sequence.slice(first, last)), earlier: first, gap: end - last };
      }
      const start = Math.max(0, end - (count(url.searchParams.get('limit')) || EARLIER_PAGE));
      return { turns: publicTurns(sequence.slice(start, end)), earlier: start };
    }],
    // Long poll for phones: the turns that changed since `since` (all of them when it is unknown),
    // the turn order and queued messages; waits for a change when there is none.
    // ?last=N: only the N latest turns are followed (and read from their logs); `earlier` counts the ones
    // before them, which GET turns?before= returns.
    ['GET', /^conversations\/([\w-]+)\/changes$/, async (request, [id], url) => {
      const conversationId = identifier(id);
      const since = url.searchParams.get('since') ?? '';
      const last = count(url.searchParams.get('last'));
      const result = await waitFor(request, url, () => {
        const sequence = turnSequence(conversationId);
        const earlier = last ? Math.max(0, sequence.length - last) : 0;
        const turns = publicTurns(sequence.slice(earlier));
        const queued = followUps.list(conversationId);
        const hashes = new Map(turns.map(turn => [String(turn.id), digest(turn)]));
        const etag = digest(last ? [[...hashes], queued, earlier] : [[...hashes], queued]);
        if (etag === since) return undefined;
        const known = sentSnapshots.get(since);
        sentSnapshots.set(etag, hashes);
        if (sentSnapshots.size > 500) sentSnapshots.delete(sentSnapshots.keys().next().value as string);
        return {
          etag, full: !known, order: turns.map(turn => turn.id), followUps: queued, ...(last ? { earlier } : {}),
          turns: known ? turns.filter(turn => known.get(String(turn.id)) !== hashes.get(String(turn.id))) : turns,
        };
      });
      return result ?? { etag: since, unchanged: true };
    }],
    // Project environment variables (applied when the project's container is recreated).
    // Browsing a project's files (the Python Web UI's 文件 panel); not for phones.
    ['GET', /^projects\/([\w.-]+)\/files$/, async (_request, [name], url) =>
      fileCall(() => listFiles(project(name as string).path, url.searchParams.get('path') ?? ''))],
    ['GET', /^projects\/([\w.-]+)\/files\/preview$/, async (_request, [name], url) =>
      fileCall(() => previewFile(project(name as string).path, url.searchParams.get('path') ?? ''))],
    ['GET', /^projects\/([\w.-]+)\/files\/raw$/, async (_request, [name], url) =>
      fileCall(() => rawFile(project(name as string).path, url.searchParams.get('path') ?? ''))],
    ['GET', /^projects\/([\w.-]+)\/env$/, async (_request, [name]) => ({ vars: readProjectEnv(workspace, project(name as string).name) })],
    ['PUT', /^projects\/([\w.-]+)\/env$/, async (request, [name]) => {
      const target = project(name as string);
      const vars = Object.fromEntries(Object.entries(record((await body(request)).vars)).map(([key, value]) => [key.trim(), text(value)]));
      writeProjectEnv(workspace, target.name, vars);
      return { vars: readProjectEnv(workspace, target.name) };
    }],
    // Names the conversation again with the system LLM (replaces a manual title).
    ['POST', /^conversations\/([\w-]+)\/title$/, async (_request, [id]) => {
      const conversation = store.conversation(identifier(id));
      if (!conversation) throw new HttpError(404, 'Conversation not found');
      const llm = systemLLM(workspace, 'titles');
      if (!configured(llm)) throw new HttpError(503, llm.problem);
      try { titles.request(conversation.id); } catch (error) { throw new HttpError(409, message(error)); }
      titles.tick();
      return { queued: true };
    }],
    // Forks a Claude conversation at a finished turn into a new conversation.
    ['POST', /^conversations\/([\w-]+)\/fork$/, async (request, [id]) => {
      const source = store.conversation(identifier(id));
      if (!source) throw new HttpError(404, 'Conversation not found');
      const input = await body(request);
      const turn = store.turn(identifier(input.turnId));
      if (!turn) throw new HttpError(404, '找不到这轮回答');
      let log = '';
      try { log = readFileSync(store.logPath(turn.id), 'utf8'); } catch { /* checked below */ }
      try {
        const child = forkOf(workspace, source, turnsOf(source.id), turn, log, randomUUID().replaceAll('-', '').slice(0, 12), text(input.name));
        store.saveConversation(child);
        return child;
      } catch (error) {
        if (error instanceof ForkError) throw new HttpError(409, error.message);
        throw error;
      }
    }],
    // Sends a message: a new turn when nothing runs; into the running turn when its agent
    // takes messages mid-turn (Claude, Codex, Antigravity, Grok); otherwise queued as the next turn.
    ['POST', /^conversations\/([\w-]+)\/turns$/, async (request, [id]) => {
      const conversation = store.conversation(identifier(id));
      if (!conversation) throw new HttpError(404, 'Conversation not found');
      const input = await body(request);
      return sendMessage(conversation, { prompt: text(input.prompt).trim(), model: text(input.model).trim(), effort: text(input.effort).trim(), images: uploads(conversation.projectId, input.images), auto: input.auto === true, job: input.job === true });
    }],
    // 做完为止: the job of a conversation, what it changed, and its two endings (accept: the agent is asked to merge).
    ['GET', /^jobs$/, async () => jobs.list().map(job => ({ ...job, conversation: store.conversation(job.conversationId)?.name ?? '' }))],
    ['GET', /^projects\/([\w.-]+)\/job-support$/, async (_request, [name], url) => {
      const named = url.searchParams.get('account');
      const target = named === null ? chatProject(name as string) ?? project(name as string) : chatProject(name as string, named);
      if (!target) throw new HttpError(404, '项目里没有这个账号，或它不支持对话');
      return jobs.support(target);
    }],
    ['GET', /^conversations\/([\w-]+)\/job$/, async (_request, [id]) => {
      const job = jobs.get(identifier(id));
      return { job: job ? { ...job, criteria: jobCriteria(job), ...(job.task ? { task: { id: job.task.id, title: taskboard.get(job.task.id)?.title ?? job.task.title } } : {}) } : null, earlier: jobs.earlier(identifier(id)) };
    }],
    ['GET', /^conversations\/([\w-]+)\/job\/changes$/, async (_request, [id]) => {
      const { job, target } = jobOf(id as string);
      return jobCall(() => jobs.changes(target, job));
    }],
    ['POST', /^conversations\/([\w-]+)\/job\/(accept|discard)$/, async (_request, [id, action]) => {
      if (action === 'accept') { await acceptJob(id as string); return { job: jobs.get(identifier(id)) }; }
      return { job: await discardJob(id as string) };
    }],
    // 定时: things started by the clock, each run in a new conversation (main token only).
    ['GET', /^schedules$/, async () => schedules.list().map(item => scheduleView(item))],
    ['GET', /^schedules\/([\w-]+)$/, async (_request, [id]) => scheduleView(scheduleOf(id), true)],
    // How a rule reads and when it next falls, before it is saved (the sheet's 下次 line).
    ['POST', /^schedules\/preview$/, async request => {
      const { rule } = scheduleInput({ rule: (await body(request)).rule });
      if (!rule) throw new HttpError(400, '不认识的时间规则');
      return { label: ruleLabel(rule), nextAt: nextAfter(rule, new Date(), timeZone()).toISOString() };
    }],
    ['POST', /^schedules$/, async request => {
      const input = scheduleInput(await body(request));
      if (!input.projectId || !input.prompt || !input.rule) throw new HttpError(400, '要有项目、要做的事和时间');
      return scheduleView(schedules.create({ projectId: input.projectId, prompt: input.prompt, rule: input.rule, job: input.job === true }));
    }],
    ['PUT', /^schedules\/([\w-]+)$/, async (request, [id]) => {
      const changed = schedules.change(scheduleOf(id).id, scheduleInput(await body(request)));
      if (!changed) throw new HttpError(404, '这个定时不存在');
      return scheduleView(changed);
    }],
    ['DELETE', /^schedules\/([\w-]+)$/, async (_request, [id]) => { schedules.remove(scheduleOf(id).id); return { removed: true }; }],
    // 立即跑一次: starts a run now; the next time by the clock stays as it is.
    ['POST', /^schedules\/([\w-]+)\/run$/, async (_request, [id]) => {
      const item = scheduleOf(id);
      if (scheduleBusy(item)) throw new HttpError(409, '上一次还在做，等它结束再跑');
      const at = schedules.begin(item.id);
      if (!at) throw new HttpError(404, '这个定时不存在');
      await runSchedule(item.id, at);
      const run = schedules.get(item.id)?.runs.find(entry => entry.at === at);
      if (run?.result !== 'started') throw new HttpError(409, '没有跑起来：' + (run?.note ?? ''));
      return { conversationId: run.conversationId, schedule: scheduleView(scheduleOf(id)) };
    }],
    ['GET', /^conversations\/([\w-]+)\/follow-ups$/, async (_request, [id]) => followUps.list(identifier(id))],
    ['DELETE', /^conversations\/([\w-]+)\/follow-ups\/([\w-]+)$/, async (_request, [id, item]) => {
      if (!followUps.remove(identifier(id), identifier(item))) throw new HttpError(404, '这条消息已经发出');
      return { removed: true };
    }],
    // Files for a message, saved in the project like the Python service (.coderfleet-uploads).
    ['POST', /^projects\/([\w.-]+)\/uploads$/, async (request, [name], url) => {
      const { file, ...saved } = await saveUpload(request, url, join(project(name as string).path, '.coderfleet-uploads'));
      return { path: '/workspace/.coderfleet-uploads/' + file, ...saved };
    }],
    // `<16 hex>-<name>.png` (this service) or `<16 hex>.png` (the Python service).
    ['GET', /^projects\/([\w.-]+)\/uploads\/([a-f0-9]{16}(?:[-.%][^/]*)?)$/i, async (_request, [name, encoded], url) =>
      readUpload(join(project(name as string).path, '.coderfleet-uploads'), encoded as string, url)],
    ['GET', /^turns\/([\w-]+)\/tools\/(.+)$/, async (_request, [id, toolId]) => {
      const turn = store.turn(identifier(id));
      const tool = turn?.tools.find(item => item.id === decodeURIComponent(toolId as string));
      if (!tool) throw new HttpError(404, '找不到这次工具调用');
      // A sub-agent's review also comes as the report it wrote, without the CLI's frame around it.
      const review = subagentReview(tool);
      return { id: tool.id, title: tool.title, status: tool.status, input: tool.input ?? {}, output: tool.output ?? '', images: toolImages(turn?.id as string, tool.id),
        ...(review ? { review } : {}) };
    }],
    // A file the answer offered with a CF_SEND marker; a phone reaches no other project file.
    ['GET', /^turns\/([\w-]+)\/files$/, async (_request, [id], url) => {
      const turn = store.turn(identifier(id));
      if (!turn) throw new HttpError(404, '找不到这一轮');
      const answer = [turn.answer, ...(turn.blocks ?? []).map(block => block.kind === 'text' ? block.text : '')].join('\n');
      return fileCall(() => sentFile(project(turn.projectId).path, answer, url.searchParams.get('path') ?? '', url.searchParams.get('preview') === '1'));
    }],
    ['POST', /^turns\/([\w-]+)\/(permission|cancel)$/, async (request, [id, action]) => {
      const turn = store.turn(identifier(id));
      if (!turn) throw new HttpError(404, 'Turn not found');
      if (!active(turn)) throw new HttpError(409, 'The turn has already finished');
      // A turn the Python service runs (or took over) is stopped there; this service only shows it.
      if (turn.origin !== 'node') {
        if (action !== 'cancel') throw new HttpError(409, '这一轮由原 Python 服务运行，请在它的界面里处理');
        const service = await findPythonService(workspace);
        if (!service?.url) throw new HttpError(409, '这一轮由原 Python 服务运行，它现在没有运行，无法停止');
        try { await stopPythonTask(workspace, service.url, turn.id); }
        catch (error) { throw new HttpError(409, message(error)); }
        return { accepted: true };
      }
      if (action === 'cancel') { await runner.cancel(turn); return { accepted: true }; }
      return answerPermission(turn, await body(request));
    }],
    // 领航: one thread between the user and every conversation it follows.
    ['GET', /^lead$/, async () => lead.view()],
    ['GET', /^lead\/changes$/, async (request, _params, url) => {
      const since = url.searchParams.get('since') ?? '';
      const result = await waitFor(request, url, () => {
        const view = lead.view();
        const etag = digest(view);
        return etag === since ? undefined : { etag, ...view };
      });
      return result ?? { etag: since, unchanged: true };
    }],
    // 任务
    // `projects` / `noProject`: the project filter, counted and ordered once here for both Apps.
    ['GET', /^taskboard$/, async () => {
      const tasks = taskboard.list();
      const { projects, none } = projectSummary(tasks, readWorkspace(workspace).projects.map(item => item.name));
      const all = new Map(tasks.map(item => [item.id, item] as const));
      return { tasks: tasks.map(item => taskView(item, all)), targets: dispatchTargets(), playbooks: playbookList(), projects, noProject: none };
    }],
    // { title, project?, goal?, standard?, goalFiles?, standardFiles? }
    ['POST', /^taskboard$/, async request => {
      const input = await body(request);
      return taskView(taskCall(() => taskboard.create({ title: text(input.title), project: text(input.project), goal: text(input.goal), ...(typeof input.standard === 'string' ? { standard: input.standard } : {}),
        ...Object.fromEntries(FILE_FIELDS.filter(field => Array.isArray(input[field])).map(field => [field, input[field] as unknown[]])),
        ...(text(input.parent) ? { parent: text(input.parent) } : {}), ...(Array.isArray(input.blockedBy) ? { blockedBy: input.blockedBy.map(text) } : {}) })));
    }],
    // Files for a task's 目标 / 验收标准: kept by the backend (a task may have no project) until a dispatch hands them over.
    ['POST', /^taskboard\/uploads$/, async (request, _params, url) => {
      const { file, ...saved } = await saveUpload(request, url, taskboard.uploads);
      return { path: TASK_UPLOADS + file, ...saved };
    }],
    ['GET', /^taskboard\/uploads\/([a-f0-9]{16}(?:[-.%][^/]*)?)$/i, async (_request, [encoded], url) => readUpload(taskboard.uploads, encoded as string, url)],
    ['GET', /^taskboard\/([a-f0-9]{12})$/, async (_request, [id]) => taskView(taskOf(id))],
    // One of { title } { goal } { standard } { goalFiles } { standardFiles } { project } { status } at a time.
    ['PUT', /^taskboard\/([a-f0-9]{12})$/, async (request, [id]) => {
      const input = await body(request);
      const task = taskOf(id);
      // Ending a task (结束, or an older App's 已放弃 / 已完成) takes back what is still being worked on, and stops it.
      if (statusOf(input.status) === 'done') for (const dispatch of task.dispatches) if (dispatch.state === 'running') await recallDispatch(task, dispatch);
      return taskView(taskCall(() => {
        if (typeof input.title === 'string') return taskboard.setTitle(task.id, input.title);
        if (typeof input.goal === 'string') return taskboard.setText(task.id, 'goal', input.goal);
        if (typeof input.standard === 'string') return taskboard.setText(task.id, 'standard', input.standard);
        // { goalFiles } / { standardFiles }: the part's whole list of files, each uploaded first (POST taskboard/uploads).
        for (const field of FILE_FIELDS) if (Array.isArray(input[field])) return taskboard.setFiles(task.id, field, input[field] as unknown[]);
        if (typeof input.project === 'string') return taskboard.setProject(task.id, input.project);
        // { auto }: 自动往下做, for a task with tasks under it; 领航 arranges each, so it has to be on.
        if (typeof input.auto === 'boolean') {
          if (input.auto && ![...taskIndex().values()].some(item => item.parent === task.id)) throw new HttpError(409, '它下面还没有任务，没有可以往下做的');
          if (input.auto && !lead.on()) throw new HttpError(409, '「自动往下做」要领航来安排每一张，先在领航页打开它');
          return taskboard.setAuto(task.id, input.auto);
        }
        // { parent: id | '' } and / or { blockedBy: ids }: what it is a part of, and what it waits for.
        if (typeof input.parent === 'string' || Array.isArray(input.blockedBy)) return taskboard.setLinks(task.id, { ...(typeof input.parent === 'string' ? { parent: input.parent } : {}), ...(Array.isArray(input.blockedBy) ? { blockedBy: input.blockedBy.map(text) } : {}) });
        // Older Apps may still send 等你决定 / 卡住了 / 已完成 / 已放弃: read as 进行中 / 结束.
        const status = statusOf(input.status);
        if (status) return taskboard.setStatus(task.id, status);
        throw new HttpError(400, '没有要改的');
      }));
    }],
    // { index (0-based), done }: a checklist line of 验收标准.
    ['POST', /^taskboard\/([a-f0-9]{12})\/check$/, async (request, [id]) => {
      const input = await body(request);
      return taskView(taskCall(() => taskboard.check(taskOf(id).id, Number(input.index), input.done !== false)));
    }],
    // The 打法 a dispatch can pick, and what each means for the work (its own branch, an independent check).
    ['GET', /^taskboard\/playbooks$/, async () => ({ playbooks: playbookList() })],
    // { target: { kind: 'lead' } | { kind: 'account', project, account } | { kind: 'conversation', conversationId }, brief, playbook? }
    ['POST', /^taskboard\/([a-f0-9]{12})\/dispatch$/, async (request, [id]) => {
      const input = await body(request);
      return taskView((await dispatchTask(taskOf(id).id, parseTarget(input.target), text(input.brief), { branch: input.branch === true, force: input.force === true, ...(text(input.playbook) ? { playbook: text(input.playbook) } : {}) })).task);
    }],
    ['POST', /^taskboard\/([a-f0-9]{12})\/dispatches\/([a-f0-9]{12})\/recall$/, async (_request, [id, dispatch]) => {
      const task = taskOf(id);
      const item = task.dispatches.find(entry => entry.id === dispatch);
      return taskView(item ? await recallDispatch(task, item) : taskCall(() => taskboard.recall(task.id, dispatch as string)));
    }],
    // The branch work of a dispatch: what it changed, and its two endings (as 做完为止's 收下 / 丢弃 were).
    ['GET', /^taskboard\/([a-f0-9]{12})\/dispatches\/([a-f0-9]{12})\/changes$/, async (_request, [id, dispatch]) => {
      const { job } = branchOf(id, dispatch);
      return jobCall(() => jobs.changes(project(job.projectId), job));
    }],
    ['POST', /^taskboard\/([a-f0-9]{12})\/dispatches\/([a-f0-9]{12})\/(accept|discard)$/, async (_request, [id, dispatch, action]) => {
      const { task, job } = branchOf(id, dispatch);
      if (action === 'accept') await acceptJob(job.conversationId); else await discardJob(job.conversationId);
      syncTaskReports();
      return taskView(taskOf(task.id));
    }],
    // A spec's integration branch: what it holds, and its two endings (收下 merges it where it started from; 丢弃 throws all of it away).
    ['GET', /^taskboard\/([a-f0-9]{12})\/integration\/changes$/, async (_request, [id]) => {
      const { task, target } = integrationOf(id);
      return jobCall(() => jobs.integrationChanges(target, task.integration as NonNullable<Task['integration']>));
    }],
    ['POST', /^taskboard\/([a-f0-9]{12})\/integration\/(accept|discard)$/, async (_request, [id, action]) => {
      const { task, target } = integrationOf(id);
      const integration = task.integration as NonNullable<Task['integration']>;
      const children = [...taskIndex().values()].filter(item => item.parent === task.id);
      if (children.some(item => item.dispatches.some(entry => entry.state === 'running'))) throw new HttpError(409, '它下面还有任务在做，先等它们结束或收回');
      if (action === 'accept') {
        if (children.some(item => item.status !== 'done')) throw new HttpError(409, '它下面还有没结束的任务');
        await jobCall(() => jobs.landIntegration(target, integration, task.title));
        taskCall(() => { taskboard.setIntegration(task.id, undefined, '收下了：集成分支 ' + integration.branch + ' 合并回 ' + (integration.baseBranch || '原来的提交') + ' 了'); taskboard.setStatus(task.id, 'done', '任务面板'); });
      } else {
        await jobCall(() => jobs.dropIntegration(target, integration));
        taskCall(() => taskboard.setIntegration(task.id, undefined, '丢弃了集成分支 ' + integration.branch + '，合进去的改动都没了'));
      }
      return taskView(taskOf(task.id));
    }],
    ['DELETE', /^taskboard\/([a-f0-9]{12})$/, async (_request, [id]) => { taskCall(() => taskboard.remove(taskOf(id).id)); return { deleted: true }; }],
    ['POST', /^lead\/messages$/, async request => leadCall(async () => {
      const input = await body(request);
      return { item: lead.say(text(input.text), leadAttachments(input.attachments)) };
    })],
    // { run }: 停止 for the run the view named; `stopped: false` when that one is already over.
    ['POST', /^lead\/stop$/, async request => leadCall(async () => ({ stopped: lead.stop(text((await body(request)).run)) }))],
    // Files for 领航, which belongs to no project: kept in the backend's state directory until handed to a conversation.
    ['POST', /^lead\/uploads$/, async (request, _params, url) => {
      const { file, ...saved } = await saveUpload(request, url, leadUploads(config.stateDirectory));
      return { path: LEAD_UPLOADS + file, ...saved };
    }],
    ['GET', /^lead\/uploads\/([a-f0-9]{16}(?:[-.%][^/]*)?)$/i, async (_request, [encoded], url) => readUpload(leadUploads(config.stateDirectory), encoded as string, url)],
    ['POST', /^lead\/asks\/([\w-]+)$/, async (request, [id]) => leadCall(async () => {
      const input = await body(request);
      await lead.answerAsk(identifier(id), { answer: text(input.answer), answers: Object.fromEntries(Object.entries(record(input.answers)).map(([question, value]) => [question, text(value)])), attachments: leadAttachments(input.attachments), follow: input.follow === true, rule: input.rule === true });
      return { accepted: true };
    })],
    // { conversation, reminder }: 我知道了 on a reminder the list showed (its `reminder`); refused when it no longer is the current one.
    ['POST', /^lead\/dismiss$/, async request => leadCall(async () => {
      const input = await body(request);
      lead.dismiss(text(input.conversation), text(input.reminder));
      return { dismissed: true };
    })],
    ['POST', /^lead\/undo\/([\w-]+)$/, async (_request, [id]) => leadCall(async () => { await lead.undo(identifier(id)); return { accepted: true }; })],
    // { text }: 改口 on what 领航 said for the user in a conversation (a line's `amend`): it does not count, the user's words go there instead.
    ['POST', /^lead\/amend\/([\w-]+)$/, async (request, [id]) => leadCall(async () => { await lead.amend(identifier(id), text((await body(request)).text)); return { accepted: true }; })],
    // { ids, rule? }: 这几件都按建议办, the cards whose `advised` is set. Answers which were answered (`done`) and which were left, with why (`left`).
    ['POST', /^lead\/follow$/, async request => leadCall(async () => {
      const input = await body(request);
      const list = (value: unknown): string[] => Array.isArray(value) ? value.map(text).filter(Boolean).slice(0, 100) : [];
      // (`rule`: the cards whose tick is on; each takes it along as its own button would.)
      return lead.followAll(list(input.ids), list(input.rule));
    })],
    // A project's merge limits go back to the default (the view's `limits` lists the raised ones).
    ['DELETE', /^lead\/limits\/([\w.-]+)$/, async (_request, [project]) => leadCall(async () => { lead.resetLimits(project as string); return lead.view(); })],
    // How a run of 领航's model went, step by step (a thread item's `run`); the list is the newest first, `before` an ISO time.
    ['GET', /^lead\/runs$/, async (_request, _params, url) => lead.runList(url.searchParams.get('before') ?? '')],
    ['GET', /^lead\/runs\/([\w-]+)$/, async (_request, [id]) => {
      const found = lead.run(identifier(id));
      if (!found) throw new HttpError(404, '过程记录已清理');
      return found;
    }],
    // { enabled }: 领航 starts or stops handling things; { follow } on a conversation: 领航在跟 / 我自己来.
    ['PUT', /^lead\/settings$/, async request => leadCall(async () => {
      const input = await body(request);
      if (typeof input.enabled !== 'boolean') throw new HttpError(400, 'Invalid setting');
      lead.setEnabled(input.enabled);
      return lead.view();
    })],
    // { model }: which model 领航 judges with ('' = the first one); the App and the phone both pick it.
    ['PUT', /^lead\/model$/, async request => {
      const input = await body(request);
      setModelUse(workspace, 'lead', text(input.model).trim());
      return lead.view();
    }],
    ['PUT', /^conversations\/([\w-]+)\/lead$/, async (request, [id]) => {
      const conversation = store.conversation(identifier(id));
      if (!conversation) throw new HttpError(404, 'Conversation not found');
      const input = await body(request);
      if (typeof input.follow !== 'boolean') throw new HttpError(400, 'Invalid setting');
      lead.setFollow(conversation.id, input.follow);
      return { follow: input.follow };
    }],
  ];

  const server = createServer(async (request, response) => {
    try {
      const address = request.socket.remoteAddress ?? '';
      const header = request.headers.authorization ?? '';
      const auth = Buffer.from(header);
      let device: Device | undefined;
      if (token.length !== auth.length || !timingSafeEqual(auth, token)) {
        device = header.startsWith('Bearer ') ? devices.authenticate(header.slice(7), address) : undefined;
        if (!device) {
          const wait = failedAuth.blocked(address);
          if (wait) { response.setHeader('Retry-After', String(wait)); throw new HttpError(429, '认证失败次数过多，请 ' + wait + ' 秒后再试'); }
          // Another computer's App turning the code of its link into its own token: the one call that carries no token yet.
          if (request.method === 'POST' && (request.url ?? '').split('?')[0] === '/v1/pair' && header.startsWith('Bearer ')) {
            const paired = devices.redeem(header.slice(7));
            if (paired) { failedAuth.clear(address); reply(request, response, 201, paired); return; }
            failedAuth.record(address);
            throw new HttpError(401, '连接链接已经用过或过期了，请在那台电脑上重新生成');
          }
          failedAuth.record(address);
          throw new HttpError(401, 'Invalid backend token');
        }
      }
      failedAuth.clear(address);
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (!url.pathname.startsWith('/v1/')) throw new HttpError(404, 'Unknown API endpoint');
      const path = url.pathname.slice('/v1/'.length);
      if (device && !deviceAllowed(request.method ?? '', path, device.access)) throw new HttpError(403, device.access === 'full' ? '设备的添加和吊销只能在那台电脑上操作' : '手机只能使用聊天功能');
      (request as AuthedRequest).device = device;
      for (const [method, pattern, handler] of routes) {
        const match = pattern.exec(path);
        if (!match || method !== request.method) continue;
        const result = await handler(request, match.slice(1), url);
        reply(request, response, request.method === 'POST' && /^(accounts|projects|conversations|schedules|taskboard)$/.test(path) ? 201 : 200, result);
        return;
      }
      throw new HttpError(404, 'Unknown API endpoint');
    } catch (error) {
      if (error instanceof HttpError) reply(request, response, error.status, { error: error.message });
      else if (error instanceof WorkspaceError) reply(request, response, 400, { error: error.message });
      else if (message(error) === 'Invalid identifier') reply(request, response, 400, { error: 'Invalid identifier' });
      else {
        console.error('Request failed:', message(error));
        reply(request, response, 500, { error: message(error) || 'Backend request failed' });
      }
    }
  });
  // Follows every active turn; after a restart this resumes from the saved log offsets.
  let titlesTicked = 0;
  let jobsSettled = 0;
  let schedulesTicked = 0;
  let helperSynced = 0;
  const timer = setInterval(() => {
    for (const turn of store.liveTurns()) if (active(turn)) void runner.tick(turn);
    void drainFollowUps();
    if (Date.now() - jobsSettled > 2_000) {
      jobsSettled = Date.now(); settleJobs();
      try { syncTaskReports(); } catch (error) { console.error('Task reports not read:', message(error)); }
      void advanceSpecs().catch(error => console.error('Specs not advanced:', message(error)));
    }
    if (Date.now() - schedulesTicked > 5_000) {
      schedulesTicked = Date.now();
      try { tickSchedules(); } catch (error) { console.error('Schedules not checked:', message(error)); }
    }
    if (Date.now() - titlesTicked > 1_000) {
      titlesTicked = Date.now(); titles.tick();
      try { lead.scan(); } catch (error) { console.error('Lead scan failed:', message(error)); }
    }
    if (Date.now() - helperSynced > 1_000) {
      helperSynced = Date.now();
      void syncHelperCards().catch(error => console.error('Helper confirmations not read:', message(error)));
    }
  }, 250);
  timer.unref();
  // Subscription usage, asked from the accounts' own containers; see usage.ts for how often.
  const pollUsage = (): void => {
    const { accounts, projects } = readWorkspace(workspace);
    // A turn from before turns named their account ran as its project's first one.
    const busy = new Set(store.liveTurns().filter(active).flatMap(turn => turn.account ?? projects.find(item => item.name === turn.projectId)?.account.name ?? []));
    void usage.poll(accounts, projects, busy).catch(error => console.error('Usage poll failed:', message(error)));
  };
  const usageTimer = setInterval(pollUsage, 30_000);
  usageTimer.unref();
  setTimeout(pollUsage, 2_000).unref();
  updates.start();
  server.once('close', () => { clearInterval(timer); clearInterval(usageTimer); updates.stop(); searchIndex.close(); terminals.shutdown(); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return server;
}

/** A turn for the client: no control fields, and tool input/output only as a flag (fetched per tool). */
function fileCall<T>(run: () => T): T {
  try { return run(); } catch (error) {
    if (error instanceof FileAccessError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

/** Markdown as one short plain line: no code blocks, markers or hidden comments. */
function previewLine(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```|<!--[\s\S]*?-->/g, ' ').replace(/[#*`>|_~]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
}

function publicTurn(turn: Turn): Record<string, unknown> {
  const { resumeId: _resume, controlToken: _token, logOffset: _offset, launchedAt: _launched, cancelRequested: _cancel,
    heldMessages, messageStarted: _started, ...visible } = turn;
  return {
    ...visible,
    // A message sent mid-turn shows at the end until the agent's next message starts.
    blocks: [...(turn.blocks ?? []), ...(heldMessages ?? [])],
    ...(turn.cancelRequested && active(turn) ? { stopping: true } : {}),
    // A sub-agent's review shows its verdict at the call; its report is fetched with the call's detail.
    tools: turn.tools.map(({ input, output, ...tool }) => {
      const review = subagentReview({ ...tool, output });
      return { ...tool, hasDetail: Boolean(output) || Object.keys(record(input)).length > 0, ...(review ? { review: { verdict: review.verdict, summary: previewLine(review.report) } } : {}) };
    }),
  };
}
