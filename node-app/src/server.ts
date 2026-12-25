import { receive, streamRemote, transfer, type Download } from './host-files.js';
import { lockService } from './fleet-migration.js';
import { SendLedger } from './send-ledger.js';
import { Fleet,hostOf } from './hosts.js';
import { SiteError } from './host-protocol.js';
import { Uncertain } from './execution.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, posix, relative } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { gzip } from 'node:zlib';
import { EXPLICIT_ACCOUNTS, ACCOUNT_TYPES, accountType } from './accounts.js';
import {
  CONTAINER_LOCALES, containerLocale, addAccount, envKeys, migrateSystemModel, modelFor, readModels, removeModel, saveModel, setModelUse, MODEL_USES, SECRET_PLACEHOLDER, type ModelUse, initWorkspace, readDispatch, readSettings, readWorkspace, writeDispatch, loadConfig, workspaceTimeZone, removeAccount, setProjectActive, updateEnv, writeSettings, WorkspaceError, type Account, type WorkspaceProject, projectAs, setProjectAccounts, readProjectEnv, writeProjectEnv, projectHelperAccess, projectMergeBranch, projectMountSpecs, setProjectHelper, setProjectMergeBranch, setProjectMounts, defaultProjectImage, projectImage, readProjectDockerfile, setProjectImage, writeProjectDockerfile,
} from './conf.js';
import { shortZonedTime, systemTimeZone } from './timezone.js';
import { imageName, projectMounts } from './compose.js';
import { catalog, harnessModels, harnessSelection, removeProvider, saveProvider, setDefaultProvider } from './dsh.js';
import { assertContainer, codexModels, containerPath, grokModels, models } from './docker.js';
import { Devices, FailedAuth, type Device, type DeviceAccess } from './devices.js';
import { MessageRefused } from './tasks.js';
import { describeTool } from './tool-display.js';
import { FollowUps, publicFollowUp, type FollowUp } from './follow-ups.js';
import { branchStand, closedNote, deliveryPrompt, delivers, JobError, Jobs, open as jobOpen, preamble, sameBinding, type Binding, type Candidate, type TaskWork, type Job } from './jobs.js';
import { ForkError, forkOf, hasLaterTurns, isTurnForkable, transcript, checkpoint } from './fork.js';
import { HELPER_ANSWERS, HELPER_CARD, HelperHost, type HelperPending } from './helper-host.js';
import { appleProvider } from './apple-provider.js';
import { Apns, type ApplePush } from './apns.js';
import { LeadNotifications, reminders } from './lead-notifications.js';
import { ChangeFeed } from './change-feed.js';
import { Lead, LEAD_UPLOADS, leadUploads, NOWHERE, THINKING_SAID, turnFiles } from './lead.js';
import { LeadError, StaleDelivery, type ScheduleChange } from './lead-types.js';
import { archiveJob, archivedName, archiveRoot } from './lead-archive.js';
import { Workspace, homeFile, leadHome, workspaceProject, workspaceMounts, checkLeadPath, REMOTE_TEXT_LIMIT, type WorkspaceState } from './lead-workspace.js';
import { thinkingOf } from './lead-engine.js';
import { spendCapOf } from './lead-spend.js';
import { BRIEF_SAID, briefTime } from './lead-patrol.js';
import { BoardError } from './lead-board.js';
import { Lifecycle, type Operation } from './lifecycle.js';
import { assertProjectDirectory, checkProjectsRoot, projectRoots, projectDirectories, planProject, type CreateMode, type ProjectPlan } from './project-create.js';
import { projectAliases } from './project-match.js';
import { CHECK_HINT, checkRefused, checkVerdict, ScheduleChecks } from './schedule-check.js';
import { label as ruleLabel, localReading, toolFields, nextAfter, RECENT_RUNS, ruleInput, parseTitle, runOutcome, scheduleName, ScheduleError, Schedules, scopeChanges, summary as scheduleSummary, withPatch, type Run, type Schedule, type SchedulePatch } from './schedules.js';
import { connectLink, ExtraAddresses, interfaceAddresses, listensBeyondLoopback, pairingLink, tailscaleName, type Address } from './mobile.js';
import { fallbackTitle, Titles } from './titles.js';
import { SEARCH_PAGE, SearchError, SearchIndex, searchWords, titleMatches } from './search.js';
import { retireBundledSkills } from './skills.js';
import { PdfFile } from './pdf.js';
import { downloadFile, FileAccessError, FileStream, listFiles, previewFile, rawFile, resolveInside, sentFile, VideoStream, type FileEntry, type Preview } from './files.js';
import { configured, SystemLLMError, systemLLM, TranslationCache, translateText } from './translate.js';
import { findPythonService, stopPythonTask, type PythonService } from './python-service.js';
import { active, atomicJSON, entries, identifier, message, readConfig, record, text, type Conversation, type Turn } from './state.js';
import { offered, SLASH_TYPES, SlashCommands, slashName, slashRefusal } from './slash.js';
import { WorkspaceStore } from './store.js';
import { answered, AUTO_KEEPS_FIXED_RULES, chatSupported, claudeModels, EFFORTS, MODEL_LISTS, takesModel, TaskRunner, type ModelChoice } from './tasks.js';
import { ProjectBrowsers } from './project-browser.js';
import { Terminals } from './terminal.js';
import { NoContainerError, UsageTracker, usageSupported, usageWindows, type AccountUsage } from './usage.js';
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

const inputs=new WeakMap<IncomingMessage,Record<string,unknown>>();
async function body(request: IncomingMessage, limit = 160_000): Promise<Record<string, unknown>> {
  if(inputs.has(request)) return inputs.get(request)!;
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
/** How many 定时 a project may have before a conversation's `schedule` tool stops making new ones (a loop that makes them runs away). */
const AGENT_SCHEDULE_LIMIT = 20;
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

function previewMode(url: URL): boolean | 'video' {
  const mode = url.searchParams.get('preview');
  return mode === 'video' ? mode : mode === '1';
}

function isDownload(url: URL): boolean {
  return url.searchParams.get('download') === '1';
}

/**
 * An uploaded file of `directory`, by its URL-encoded name: the whole file (up to 50 MB as JSON, or streamed uncapped with `?download=1`) with its
 * image type when it is one, or with `?preview=1` what the file panel shows of it (text, image, video, PDF or binary). Any type: a PDF or an
 * HTML file given with a message is opened again from the message, on the desktop and on a phone.
 */
function readUpload(directory: string, encoded: string, url: URL): Preview | VideoStream | FileStream | { name: string; size: number; mime: string; data: string } {
  let file = '';
  try { file = decodeURIComponent(encoded); } catch { throw new HttpError(400, '无效的文件名'); }
  if (!/^[a-f0-9]{16}[-.][\p{L}\p{N}_.-]*$/u.test(file)) throw new HttpError(400, '无效的文件名');
  if (!existsSync(join(directory, file))) throw new HttpError(404, '文件不存在');
  if (isDownload(url)) return fileCall(() => downloadFile(directory, file, file.replace(/^[a-f0-9]{16}-/, '') || file));
  const mode = previewMode(url);
  if (mode) return fileCall(() => previewFile(directory, file, mode === 'video'));
  return { ...fileCall(() => rawFile(directory, file)), mime: UPLOAD_TYPES[file.split('.').pop()?.toLowerCase() as string] ?? '' };
}

/** Validated upload references of a message: at most 20, each matching `pattern` and still a file of `directory`. */
function attached(value: unknown, pattern: RegExp, directory: string, where: string): string[] {
  const list = Array.isArray(value) ? value : [];
  if (list.length > MAX_ATTACHMENTS) throw new HttpError(400, '一次最多 ' + MAX_ATTACHMENTS + ' 个附件');
  if (!list.every(item => typeof item === 'string' && pattern.test(item) && !item.includes('..'))) throw new HttpError(400, '附件必须是' + where + '上传的文件');
  if(directory) for (const item of list as string[]) if (!existsSync(join(directory, item.split('/').pop() as string))) throw new HttpError(400, '附件已不存在，请重新添加');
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
  ['GET', /^sends\/[\w-]+$/], ['GET', /^health$/], ['GET', /^device$/], ['GET', /^time-zone$/], ['GET', /^updates$/], ['GET', /^projects$/], ['GET', /^projects\/[\w.-]+\/(models|commands|job-support)$/],
  ['GET', /^conversations$/], ['GET', /^conversations\/changes$/], ['GET', /^search$/], ['POST', /^conversations$/], ['PUT', /^conversations\/[\w-]+$/],
  ['GET', /^conversations\/[\w-]+\/(turns|changes|follow-ups)$/], ['POST', /^conversations\/[\w-]+\/(turns|fork)$/],
  ['DELETE', /^conversations\/[\w-]+\/follow-ups\/[\w-]+$/],
  // 在独立分支上做: the job of a conversation and what it changed.
  ['GET', /^conversations\/[\w-]+\/job(\/changes)?$/],
  ['POST', /^(projects\/[\w.-]+|lead)\/uploads$/], ['GET', /^(projects\/[\w.-]+|lead)\/uploads\/[^/]+$/], ['GET', /^lead\/files$/], ['GET', /^lead\/archive$/],
  ['GET', /^turns\/[\w-]+\/tools\/.+$/], ['GET', /^turns\/[\w-]+\/files$/], ['POST', /^turns\/[\w-]+\/(permission|cancel)$/],
  ['GET', /^system-llm$/], ['POST', /^translate$/],
  // 领航: its thread, the user's words and answers to it, and who keeps a conversation. Its switch stays on the computer; its model is picked on either.
  ['GET', /^lead$/], ['GET', /^lead\/(changes|earlier)$/], ['POST', /^lead\/(board|messages|stop|dismiss|follow|ui\/live|asks\/[\w-]+|undo\/[\w-]+|remember\/[\w-]+|tools\/revoke)$/], ['DELETE', /^lead\/limits\/[\w.-]+$/], ['PUT', /^conversations\/[\w-]+\/lead$/],
  ['PUT', /^lead\/model$/],
  // Words said while 领航 answers and not read yet: 插话 or 排队, or taken back to edit.
  ['POST', /^lead\/messages\/[\w-]+\/route$/], ['DELETE', /^lead\/messages\/[\w-]+$/],
  // 规矩、记忆、打法: the texts 领航 goes by, read and saved on the phone as on the computer.
  ['GET', /^lead\/knowledge$/], ['POST', /^lead\/recall(\/review)?$/], ['POST', /^lead\/memories\/[a-f0-9-]+\/changes$/], ['PUT', /^lead\/knowledge\/(rules|memory|playbook)$/],
  // 定时: the phone shows, confirms and manages them as the App does (the same checks: what a 定时 does or may do changes only when confirmed).
  ['GET', /^schedules$/], ['GET', /^schedules\/[\w-]+$/], ['POST', /^schedules(\/preview)?$/], ['PUT', /^schedules\/[\w-]+$/], ['DELETE', /^schedules\/[\w-]+$/],
  ['POST', /^schedules\/[\w-]+\/run$/],
];
/** Adding and revoking devices and the addresses they use: on the computer itself only, so a token that got out cannot make itself a successor. */
const OWNER_ROUTES: readonly [string, RegExp][] = [['GET', /^project-roots$/], ['POST',/^hosts\/invites$/],['DELETE',/^hosts\/[\w-]+$/],['PATCH',/^hosts\/[\w-]+$/],['POST', /^devices$/], ['DELETE', /^devices\/[\w-]+$/], ['GET', /^mobile$/], ['PUT', /^mobile$/]];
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
  readonly apns?: ApplePush;
  /** Called after an authenticated POST /v1/shutdown; only the standalone service passes it. */
  readonly onShutdown?: () => void;
  /** How long 领航 gathers a task's events before it puts them to the task's session (lead.ts `EVENT_GATHER_MS` when not given); a test passes 0. */
  readonly leadGatherMs?: number;
  /** How long 领航 holds a card back after a turn the user typed themselves ended (lead.ts `OWN_TURN_MS` when not given); a test passes 0. */
  readonly leadHoldMs?: number;
  /** How often open branches are checked against the facts (`settleJob`; once a minute when not given); a test passes less. */
  readonly branchCheckMs?: number;
}

/** Host-scoped handlers shared by the local site and the outbound agent. No account secrets or Docker handles leave this scope. */
export function siteRoutes(workspace:string, lifecycle:Lifecycle, terminals:Terminals, browsers:ProjectBrowsers,
  usage:UsageTracker, helper:HelperHost, liveTurns:()=>readonly Turn[], defaultAccount:(p:WorkspaceProject)=>Account|undefined,
  removeRoom:()=>void,remote=false):[string, RegExp, Handler][] {
  const chatAccount = (item: Account): boolean => chatSupported(item.type) && item.runtime === 'container';
  const project = (name:string) => {
    const found=readWorkspace(workspace).projects.find(p=>p.name===name);
    if(!found) throw new HttpError(404,'项目不存在');
    return found;
  };
  // A lead preview has stricter boundaries than the owner's file browser.
  const leadRoot = (item: WorkspaceProject, path: string) => {
    if (path) checkLeadPath(path);
    const kept = [workspace, ...readWorkspace(workspace).accounts.flatMap(a => a.envFile ? [a.envFile] : [])];
    assertProjectDirectory(workspace, item.path);
    const { mounts } = workspaceMounts([{ id: item.name, path: item.path }], kept);
    const root = mounts[0]?.path;
    if (!root) throw new HttpError(403, '项目目录不可用或与受保护目录重叠');
    if (path && resolveInside(root, path).target !== join(root, path)) throw new HttpError(403, '领航不读取链接路径');
    return root;
  };
  const hasLogin = (item: Account): boolean => {
    try { return readdirSync(join(workspace, 'accounts', item.name)).length > 0; } catch { return false; }
  };
  const usedMost = (item: Account): number | null => {
    const known = usageSupported(item) ? usage.cached(item.name) : undefined;
    const all = usageWindows(known).map(window => window.used);
    return all.length ? Math.round(Math.max(...all)) : null;
  };
  const account = (name: string) => {
    const found = readWorkspace(workspace).accounts.find(item => item.name === name);
    if (!found) throw new HttpError(404, '账号不存在');
    return found;
  };
  return [
    ['GET', /^settings$/, async () => readSettings(workspace)],
    ['PUT', /^settings$/, async request => {
      const input = await body(request);
      if ('PROJECTS_ROOT' in input && text(input.PROJECTS_ROOT).trim() !== readSettings(workspace).PROJECTS_ROOT)
        checkProjectsRoot(workspace, text(input.PROJECTS_ROOT).trim());
      writeSettings(workspace, Object.fromEntries(Object.entries(input).map(([key, value]) => [key, text(value).trim()])));
      return readSettings(workspace);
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

    ['POST', /^operations\/([\w-]+)\/cancel$/, async (_request, [id]) => {
      if (!lifecycle.operation(id as string)) throw new HttpError(404, '操作不存在');
      return lifecycle.cancel(id as string);
    }],

    // Accounts
    ['GET', /^accounts$/, async () => {
      const { accounts, projects } = readWorkspace(workspace);
      return accounts.map(item => {
        return {
          name: item.name, type: item.type, typeLabel: accountType(item.type).label, auth: item.auth, proxy: item.proxy, runtime: item.runtime,
          projects: projects.filter(entry => entry.accounts.some(held => held.name === item.name)).map(entry => entry.name),
          ...(item.type === 'dsh' ? catalog(item) : {}),
          apiKeyEnv: accountType(item.type).apiKeyEnv, envKeys: envKeys(item), hasLogin: hasLogin(item),
          // null: this kind of account has no subscription windows to show.
          usage: usageSupported(item) ? usage.cached(item.name) ?? {} : null,
        };
      });
    }],
    ['POST', /^accounts$/, async request => {
      const input = await body(request);
      const created = addAccount(workspace, {
        name: text(input.name).trim(), type: text(input.type), auth: input.auth === 'env' ? 'env' : 'login', proxy: input.proxy === 'off' ? 'off' : 'relay',
      }, Object.fromEntries(Object.entries(record(input.env)).map(([key, value]) => [key, text(value)])), input.provider === undefined ? undefined : record(input.provider));
      return { name: created.name };
    }],
    ['DELETE', /^accounts\/([\w-]+)$/, async (_request, [name]) => { removeAccount(workspace, name as string); return { removed: true }; }],
    ['PUT', /^accounts\/([\w-]+)\/env$/, async (request, [name]) => {
      const input = await body(request);
      updateEnv(account(name as string), Object.fromEntries(Object.entries(record(input.values)).map(([key, value]) => [key, text(value)])));
      return { envKeys: envKeys(account(name as string)) };
    }],
    ['POST', /^accounts\/([\w-]+)\/providers$/, async (request, [name]) => {
      const input = await body(request);
      const item = account(name as string);
      saveProvider(item, input);
      return catalog(item);
    }],
    ['PUT', /^accounts\/([\w-]+)\/providers\/([\w-]+)$/, async (request, [name, id]) => {
      const input = await body(request);
      const item = account(name as string);
      if (id === 'default') setDefaultProvider(item, text(input.id));
      else saveProvider(item, input, id);
      return catalog(item);
    }],
    ['DELETE', /^accounts\/([\w-]+)\/providers\/([\w-]+)$/, async (_request, [name, id]) => {
      const item = account(name as string);
      removeProvider(item, id as string);
      return catalog(item);
    }],
    ['POST', /^accounts\/([\w-]+)\/usage$/, async (_request, [name]) => {
      const item = account(name as string);
      if (!usageSupported(item)) throw new HttpError(400, '只有在容器里登录的 Claude Code、Codex、Antigravity 和 Grok Build 账号可以查询套餐额度');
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
    ['GET', /^project-roots$/, async (_request, _params, url) => projectRoots(workspace, url.searchParams.get('path') ?? '')],
    ['GET', /^project-directories$/, async (_request, _params, url) => projectDirectories(workspace, url.searchParams.get('path') ?? '')],
    ['GET', /^projects$/, async () => {
      const { projects } = readWorkspace(workspace);
      let containers = new Map<string, { state: string }>();
      try { containers = await lifecycle.containers(); } catch { /* Docker unavailable: states stay unknown */ }
      // Only what stays the same between polls: Docker's status text ("Up 5 minutes") changes by itself
      // and would make every client redraw its page each time it asks.
      return projects.map(item => ({
        id: item.name, projectUid:item.record.UID, name: item.name, account: item.account.name, type: item.account.type, typeLabel: accountType(item.account.type).label,
        path: item.path, active: item.active, runtime: item.account.runtime, container: item.container,
        state: containers.get(item.container)?.state ?? 'missing', mounts: projectMountSpecs(item), helper: projectHelperAccess(item), image: projectImage(item), mergeBranch: projectMergeBranch(item),
        chat: item.accounts.some(chatAccount),
        // Every account in the container, the first being `account`; `defaultAccount`: the one a new conversation starts with.
        accounts: item.accounts.map(entry => ({ name: entry.name, type: entry.type, typeLabel: accountType(entry.type).label, chat: chatAccount(entry),
          signedIn: entry.type === 'dsh' ? harnessModels(entry).length > 0 : entry.auth === 'env' ? envKeys(entry).length > 0 : hasLogin(entry), used: usedMost(entry) })),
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
      const operation = lifecycle.createProject({...plan,uid:request.headers['x-site-uid'] ? identifier(request.headers['x-site-uid']):undefined});
      return operation ? { name: plan.name, operation } : { name: plan.name };
    }],
    ['DELETE', /^projects\/([\w-]+)$/, async (_request, [name]) => {
      if (liveTurns().some(turn => turn.projectId === name && active(turn))) throw new HttpError(409, '项目里还有正在运行的对话');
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
      // 领航's 工作间 goes with them; it is made again when 领航 next needs it.
      removeRoom();
      if (action === 'stop') return lifecycle.stopAll();
      return lifecycle.restartAll();
    }],
    ['POST', /^projects\/([\w-]+)\/(enable|disable)$/, async (_request, [name, action]) => {
      project(name as string);
      setProjectActive(workspace, name as string, action === 'enable');
      return { active: action === 'enable' };
    }],
    // The project's accounts in selection order. Changes apply when the container is recreated.
    // An account whose conversation is running cannot be taken out.
    ['PUT', /^projects\/([\w-]+)\/accounts$/, async (request, [name]) => {
      const target = project(name as string);
      const input = (await body(request)).accounts;
      const names = (Array.isArray(input) ? input : []).map(item => text(item));
      const busy = liveTurns().find(turn => turn.projectId === target.name && active(turn) && turn.account && !names.includes(turn.account));
      if (busy) throw new HttpError(409, '账号 ' + busy.account + ' 还有正在运行的对话，等它结束再去掉');
      setProjectAccounts(workspace, target.name, names);
      return { accounts: names };
    }],
    // Extra host directories in the project's container (EXTRA_MOUNTS); they apply when it is recreated.
    ['PUT', /^projects\/([\w-]+)\/mounts$/, async (request, [name]) => {
      const target = project(name as string);
      const input = (await body(request)).mounts;
      const specs = (Array.isArray(input) ? input : []).map(item => text(item).trim()).filter(Boolean);
      const mounts=projectMounts(target.name, specs.join(','), target.accounts.map(item => accountType(item.type).authDir));
      if(remote) for(const mount of mounts) assertProjectDirectory(workspace,mount.host);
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
      if (access === 'off') for (const turn of liveTurns()) if (turn.projectId === target.name && active(turn)) await helper.revoke(turn.id);
      return { helper: access };
    }],
    // 统一交付: the project's default integration branch (MERGE_BRANCH), where 领航's branch work goes when no target is named.
    ['PUT', /^projects\/([\w-]+)\/merge-branch$/, async (request, [name]) => {
      const target = project(name as string);
      const branch = text((await body(request)).branch).trim();
      try { setProjectMergeBranch(workspace, target.name, branch); } catch (error) { throw new HttpError(400, message(error)); }
      return { mergeBranch: branch };
    }],
    // The machine helper: main token only (none of these is in DEVICE_ROUTES).
    ['GET', /^helper$/, () => helper.status()],
    ['POST', /^helper\/(install|start|stop|upgrade)$/, async (_request, [action]) => {
      const label = action === 'install' ? '安装并启动' : action === 'start' ? '启动' : action === 'stop' ? '停止' : '升级';
      return lifecycle.manageHelper(label, async () => {
        if (action === 'install') { await helper.install(); await helper.start(); }
        else if (action === 'start') await helper.start();
        else if (action === 'stop') await helper.stop();
        else await helper.upgrade();
        return helper.status();
      });
    }],
    ['POST', /^helper\/restart-relay$/, async () => lifecycle.restartRelay()],
    ['GET', /^helper\/policy$/, () => helper.policy()],
    ['POST', /^helper\/policy$/, async request => helper.changePolicy(await body(request))],
    ['GET', /^helper\/audit$/, (_request, _params, url) => helper.audit(Math.min(Math.max(Number(url.searchParams.get('n')) || 50, 1), 1000))],
    ['POST', /^projects\/([\w-]+)\/browser$/, async (_request, [name]) => browsers.open(project(name as string))],
    ['GET', /^browsers\/([\w-]+)$/, async (_request, [id], url) => browsers.session(id as string).read(Number(url.searchParams.get('offset')))],
    ['POST', /^browsers\/([\w-]+)$/, async (request, [id]) => {
      await browsers.session(id as string).write(text((await body(request)).data));
      return { sent: true };
    }],
    ['DELETE', /^browsers\/([\w-]+)$/, async (_request, [id]) => { browsers.close(id as string); return { closed: true }; }],
    ['POST', /^projects\/([\w-]+)\/terminal$/, async (request, [name]) => {
      const [cols, rows] = size(await body(request));
      return { terminalId: await terminals.shell(project(name as string).name, cols, rows) };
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

    // Project environment variables (applied when the project's container is recreated).
    // Browsing a project's files (the Python Web UI's 文件 panel); not for phones.
    ['GET', /^projects\/([\w.-]+)\/files$/, async (_request, [name], url) =>
      fileCall(() => {
        const item = project(name as string), path = url.searchParams.get('path') ?? '';
        return listFiles(url.searchParams.has('lead') ? leadRoot(item, path) : item.path, path);
      })],
    ['GET', /^projects\/([\w.-]+)\/files\/preview$/, async (_request, [name], url) =>
      fileCall(() => {
        const item = project(name as string), path = url.searchParams.get('path') ?? '';
        if (!url.searchParams.has('lead')) return previewFile(item.path, path, previewMode(url) === 'video');
        const root = leadRoot(item, path);
        const stat = statSync(join(root, path));
        if (stat.nlink !== 1) throw new HttpError(403, '领航不读取链接文件');
        if (!stat.isFile() || stat.size > REMOTE_TEXT_LIMIT) throw new HttpError(400, '文件不适合文本预览');
        return previewFile(root, path);
      })],
    ['GET', /^projects\/([\w.-]+)\/files\/raw$/, async (_request, [name], url) =>
      fileCall(() => (isDownload(url) ? downloadFile : rawFile)(project(name as string).path, url.searchParams.get('path') ?? ''))],
    ['GET', /^projects\/([\w.-]+)\/env$/, async (_request, [name]) => {
      const vars = readProjectEnv(workspace, project(name as string).name);
      return { vars, revision: digest(vars) };
    }],
    ['PUT', /^projects\/([\w.-]+)\/env$/, async (request, [name]) => {
      const target = project(name as string);
      const input = await body(request);
      // Compare and replace synchronously. Older clients omit the revision.
      if (input.revision !== undefined && input.revision !== digest(readProjectEnv(workspace, target.name))) {
        throw new HttpError(409, '其他设备已修改项目环境变量，请重新打开后核对再保存');
      }
      const vars = Object.fromEntries(Object.entries(record(input.vars)).map(([key, value]) => [key.trim(), text(value)]));
      writeProjectEnv(workspace, target.name, vars);
      return { vars: readProjectEnv(workspace, target.name) };
    }],
    // Files for a message, saved in the project like the Python service (.coderfleet-uploads).
    ['POST', /^projects\/([\w.-]+)\/uploads$/, async (request, [name], url) => {
      const { file, ...saved } = await saveUpload(request, url, join(project(name as string).path, '.coderfleet-uploads'));
      return { path: '/workspace/.coderfleet-uploads/' + file, ...saved };
    }],
    // `<16 hex>-<name>.png` (this service) or `<16 hex>.png` (the Python service).
    ['GET', /^projects\/([\w.-]+)\/uploads\/([a-f0-9]{16}(?:[-.%][^/]*)?)$/i, async (_request, [name, encoded], url) =>
      readUpload(join(project(name as string).path, '.coderfleet-uploads'), encoded as string, url)],
  ];
}

export async function serve(configPath: string, options: ServeOptions = {}): Promise<Server> {
  const config = readConfig(configPath);
  const release = lockService(config);
  try {
    const server = await startService(config, options);
    server.once('close',release);
    return server;
  } catch(error) {
    release();
    throw error;
  }
}
async function startService(config: ReturnType<typeof readConfig>, options: ServeOptions): Promise<Server> {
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
  const fleet=new Fleet(workspace,config.stateDirectory,()=>store.liveTurns().filter(active),()=>{invalidate();turnFeed.change();});
  const token = Buffer.from('Bearer ' + config.token);
  const lifecycle = new Lifecycle(workspace, config.dockerPath);
  const browsers = new ProjectBrowsers(config.dockerPath);
  const terminals = new Terminals(workspace, config.dockerPath);
  const usage = new UsageTracker(workspace, config.dockerPath);
  const template = fileURLToPath(new URL('../template/', import.meta.url));
  /** How full the account's fullest subscription window is, in percent; null when it has none or none was read yet. */
  const usedMost = (item: Account): number | null => {
    const known = hostOf(item)!=='local' ? fleet.usage(item.name,hostOf(item)) as AccountUsage|undefined :
      usageSupported(item) ? usage.cached(item.name) : undefined;
    const all = usageWindows(known).map(window => window.used);
    return all.length ? Math.round(Math.max(...all)) : null;
  };
  /** An account that can hold conversations. */
  const chatAccount = (item: Account): boolean => chatSupported(item.type) && item.runtime === 'container';
  /** New conversations start with the account the project's newest conversation uses, as long as the project still holds it; else its first. */
  const defaultAccount = (target: WorkspaceProject): Account | undefined => {
    const usable = target.accounts.filter(chatAccount);
    if (usable.length < 2) return usable[0];
    const last = store.conversations().filter(item => item.projectId === target.name && (item.hostId??'local')===hostOf(target) && (!item.projectUid || item.projectUid===target.record.UID)).sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .flatMap(item => usable.find(entry => entry.name === item.account) ?? [])[0];
    return last ?? usable[0];
  };
  /** The project as one of its accounts runs conversations in it: the named one, or the one new conversations start with. */
  const chatProject = (id: string, accountName?: string): WorkspaceProject | undefined => {
    const found = fleet.workspaceView().projects.find(item => item.name === id);
    const chosen = found && (accountName === undefined ? defaultAccount(found) : found.accounts.find(item => item.name === accountName && chatAccount(item)));
    return found && chosen ? projectAs(found, chosen.name) : undefined;
  };
  /**
   * The account a conversation goes on with: the one it began with, or the project's account of the
   * same type when that one was replaced. Nothing when the project holds neither: the conversation can only be read.
   */
  const conversationAccount = (target: WorkspaceProject, conversation: Pick<Conversation, 'account' | 'type'>): Account | undefined => {
    let own = target.accounts.find(item => item.name === conversation.account);
    // Provider credentials and the new native session stores are bound to the original account.
    if (!own && conversation.type && conversation.type !== 'dsh' && !EXPLICIT_ACCOUNTS.has(conversation.type)) own = target.accounts.find(item => item.type === conversation.type);
    // Records from before conversations carried a type belong to the project's first account.
    if (!conversation.type && !conversation.account) own = target.accounts[0];
    return own && chatAccount(own) && (!conversation.type || own.type === conversation.type) ? own : undefined;
  };
  const requireSite = (target:WorkspaceProject, binding?:Pick<Conversation,'projectUid'|'hostId'>) => {
    const host=target.record.HOST??'local';
    if (binding?.projectUid && binding.projectUid!==target.record.UID || binding?.hostId && binding.hostId!==host)
      throw new HttpError(409,'项目已重建或执行机已变更，只能查看历史');
    if (binding && !binding.hostId && host!=='local') throw new HttpError(409,'缺少原执行机绑定');
    if (!host || target.accounts.some(a=>(a.record.HOST??'local')!==host)) throw new HttpError(409,'项目和账号的执行机不一致');
    fleet.require(target);
    return target;
  };
  const conversationProject = (conversation: Conversation): WorkspaceProject => {
    const found = fleet.workspaceView().projects.find(item => item.name === conversation.projectId);
    if (!found) throw new HttpError(404, 'Project not found');
    if(!conversation.hostId && hostOf(found)!=='local') throw new HttpError(409,'原对话没有绑定到这台执行机');
    requireSite(found,conversation);
    const own = conversationAccount(found, conversation);
    if (!own) throw new HttpError(409, '这个对话用的' + (conversation.account ? '账号 ' + conversation.account : ' ' + (conversation.type ?? '') + ' 账号') + '已经不在项目里，只能查看');
    return projectAs(found, own.name) as WorkspaceProject;
  };
  const runner = new TaskRunner(store, config.dockerPath, (id, accountName) =>
    accountName === undefined ? fleet.workspaceView().projects.find(item => item.name === id) : chatProject(id, accountName));
  const helper = new HelperHost(workspace, config.dockerPath);
  runner.execution=p=>hostOf(p)==='local'?runner.local:fleet.remote;
  const checkContainer=(p:WorkspaceProject)=>hostOf(p)==='local'?assertContainer(config.dockerPath,p):fleet.call<void>(p,'check');
  runner.taskEnv = async (target, turn) => {
    const granted = await helper.grant(target, turn.id);
    if (granted.reason) console.error('Turn ' + turn.id + ' runs without the machine helper: ' + granted.reason);
    return granted.env;
  };
  /** Active turns of projects that may use the machine helper, or that still show one of its cards. */
  const machineTurns = (): Turn[] => {
    const allowed = new Set(fleet.workspaceView().projects.filter(item => projectHelperAccess(item) !== 'off').map(item => item.name));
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
      const remote=new Map<string,HelperPending[]>();
      await Promise.all([...new Set(machineTurns().filter(t=>t.hostId && t.hostId!=='local').map(t=>t.projectId))].map(async name=>{
        try {remote.set(name,await fleet.call(project(name),'helperPending',{},4000));} catch { /* leave existing card visible */ }
      }));
      for (const turn of machineTurns()) {
        const list=turn.hostId && turn.hostId!=='local'?remote.get(turn.projectId):pending;
        if(!list) continue;
        const mine = list.filter(item => item.task === turn.id);
        const shown = turn.permission?.id.startsWith(HELPER_CARD) ? turn.permission.id : '';
        if (shown && !mine.some(item => HELPER_CARD + item.id === shown)) { delete turn.permission; answered(turn, shown); store.saveTurn(turn); }
        // One card at a time: the worker's own approval, when there is one, is answered first.
        if (!turn.permission && mine[0]) {
          const card = helperCard(mine[0]);
          if(turn.hostId && turn.hostId!=='local') Object.assign(card,{title:'在 '+fleet.info(turn.hostId).hostName+' 上运行命令'});
          // The same request shown again (after a restart) keeps the time it was first shown.
          const at = turn.asked?.[card.id] ?? new Date().toISOString();
          turn.asked = { ...turn.asked, [card.id]: at };
          turn.permission = { ...card, askedAt: at };
          store.saveTurn(turn);
        }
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
    if(hostOf(target)!=='local') return fleet.call(target,'models');
    if (type === 'dsh') return harnessModels(target.account);
    if (!MODEL_LISTS.has(type)) return [];
    const load = type === 'claude' ? claudeModels : type === 'codex' ? codexModels : type === 'grok' ? grokModels : models;
    return cachedModels(target.name + '\0' + target.account.name, () => load(config.dockerPath, target));
  };
  const project = (name: string): WorkspaceProject => {
    const found = fleet.workspaceView().projects.find(item => item.name === name);
    if (!found) throw new HttpError(404, '项目不存在');
    return found;
  };
  const turnsOf = (conversationId: string): Turn[] => store.turns(conversationId);
  const sends = new SendLedger(config.stateDirectory);
  const followUps = new FollowUps(config.stateDirectory);
  const slashCommands = new SlashCommands(config.stateDirectory);
  runner.onCommands = (turn, commands) => { if (turn.account) slashCommands.save(turn.account, turn.projectId, commands); };
  const jobs = new Jobs(config.stateDirectory, config.dockerPath);
  jobs.site=(p,action,data)=>{
    const job=data.job as Job|undefined;
    if(job) requireSite(p,job);
    return fleet.call(p,'job',{action,data},90000);
  };
  /** The workspace's one time zone (timezone.ts): 定时's clock, and the zone the Apps and the command line show times in. */
  const timeZone = (): string => workspaceTimeZone(loadConfig(workspace));
  /** What the Apps are told: the zone, the backend machine's own, and whether config.conf names one; `problem` when that name is unknown. */
  const timeZoneView = (): Record<string, string> => {
    const chosen = (loadConfig(workspace).CONTAINER_TIMEZONE ?? '').trim();
    try { return { zone: timeZone(), system: systemTimeZone(), chosen }; }
    catch (error) { return { zone: '', system: systemTimeZone(), chosen, problem: message(error) }; }
  };
  const schedules = new Schedules(config.stateDirectory, timeZone);
  // 定时 an older version let 领航 merge by itself: read before anything saves the files (told of once 领航 is there).
  const oldScheduleMerges = schedules.oldMerges();
  /** The workspace's zone, or the machine's own while config.conf names one nobody knows (that problem is reported elsewhere). */
  const zoneOr = (): string => { try { return timeZone(); } catch { return systemTimeZone(); } };
  /** How a rule reads, on the workspace's clock (a `once` names its day and time). */
  const labelOf = (rule: Schedule['rule']): string => ruleLabel(rule, zoneOr());
  // 一次性续聊 kept by the version before 定时 could go on a conversation (continuations.json): each becomes a 定时 that fires
  // once on its conversation; one already due fires a minute from now. The file goes once they are all in.
  {
    const old = join(config.stateDirectory, 'continuations.json');
    if (existsSync(old)) {
      try {
        const items = entries(record(JSON.parse(readFileSync(old, 'utf8'))).continuations);
        for (const item of items) {
          const conversationId = text(item.conversationId);
          const projectId = text(item.projectId);
          const when = Math.max(Date.parse(text(item.at)) || 0, Date.now() + 61_000);
          if (!conversationId || !projectId) continue;
          schedules.create({ title: '', conversationId, projectId, account: '', prompt: text(item.text).trim() || '到点了，按约定接着做。', check: '',
            rule: { kind: 'once', at: new Date(when).toISOString() }, job: false });
        }
        rmSync(old, { force: true });
      } catch (error) { console.error('Continuations not moved into 定时:', message(error)); }
    }
  }
  /** 先检查: each in a throwaway container of its own, two at a time (schedule-check.ts). */
  const checks = new ScheduleChecks(config.dockerPath, config.stateDirectory);
  const updates = new Updates(VERSION, () => readSettings(workspace).UPDATE_CHECK !== 'off');
  schedules.recover();
  /** The conversation list (desktop and phone change feed). `latest`, when given, receives each conversation's newest turn. */
  const conversationList = (archived = false, latest?: Map<string, { id: string; finishedAt: string }>, own = false) => {
    // Like the Python service (Conversation.touch at a task's start and end): a conversation's time is
    // its latest activity — the newest turn's finish, or its start while it runs. Status is the newest turn's.
    const time = (value: string): number => Date.parse(value) || 0;
    const summaries = new Map<string, { updatedAt: string; latest: string; status: string; turns: number; attention: boolean; turnId: string; finishedAt: string; askedAt: string; askedId: string }>();
    for (const item of store.turnIds()) {
      const conversationId = store.turnConversation(item.id);
      if (!conversationId) continue;
      const current = summaries.get(conversationId) ?? { updatedAt: '', latest: '', status: '', turns: 0, attention: false, turnId: '', finishedAt: '', askedAt: '', askedId: '' };
      const activity = time(item.finishedAt) > time(item.createdAt) ? item.finishedAt : item.createdAt;
      const newest = time(item.createdAt) >= time(current.latest);
      if (newest) latest?.set(conversationId, { id: item.id, finishedAt: item.finishedAt });
      summaries.set(conversationId, {
        updatedAt: time(activity) > time(current.updatedAt) ? activity : current.updatedAt,
        latest: newest ? item.createdAt : current.latest,
        status: newest ? item.status : current.status,
        turns: current.turns + 1,
        attention: current.attention || item.attention,
        turnId: newest ? item.id : current.turnId,
        finishedAt: newest ? item.finishedAt : current.finishedAt,
        // The newest wait of any turn (one waits at a time, as `attention` reads it).
        askedAt: item.attention && item.askedAt > current.askedAt ? item.askedAt : current.askedAt,
        askedId: item.attention && item.askedAt > current.askedAt ? item.askedId : current.askedId,
      });
    }
    const jobStates = jobs.states();
    const handed = lead.handed();
    const handedSince = own ? new Map<string, { at: string; id: string }>() : lead.handedSince();
    const waved = lead.waved();
    const origins = schedules.origins();
    const projects = new Map(fleet.workspaceView().projects.map(item => [item.name, item]));
    const followed = lead.follows();
    const links = own ? undefined : lead.taskLinks();
    const reminders = own ? new Map<string, string>() : lead.reminders();
    return store.conversations({ archived }).map(item => {
      const summary = summaries.get(item.id);
      const current=projects.get(item.projectId);
      const owner=current && (item.hostId??'local')===hostOf(current) && (!item.projectUid || item.projectUid===current.record.UID) ? current : undefined;
      // 轮到谁, one reading for every place that shows a conversation: `you` (the next move is the user's), `ai` (it is
      // working, or 领航 is dealing with what it stopped on), '' (at rest). `says`: what it waits for, in a few words.
      const stopped = summary?.attention ?? false;
      const status = summary?.status ?? '';
      const [turn, says]: ['you' | 'ai' | '', string] = own ? ['', '']
        : handed.has(item.id) ? ['you', handed.get(item.id) as string]
        : stopped && !followed(item.id) ? ['you', '要你批准或回答']
        : stopped ? ['ai', '领航在处理']
        : ['starting', 'running', 'queued'].includes(status) ? ['ai', '在做']
        // A turn that failed is the user's to look at, for a day: older ones are history.
        : status === 'failed' && !waved.has(item.id) && Date.now() - time(summary?.updatedAt ?? '') < 24 * 3600_000 ? ['you', '失败了']
        : ['', ''];
      return { ...fleet.info(item.hostId??'local'),projectUid:item.projectUid,id: item.id, projectId: item.projectId, name: item.name, createdAt: item.createdAt, type: item.type ?? '', turn, says,
        // The account its next turn runs as; '' when the project no longer holds one for it (it can only be read).
        account: (owner && conversationAccount(owner, item)?.name) ?? '',
        forkedFrom: item.fork ? { conversationId: item.fork.source_conversation_id, turnId: item.fork.source_task_id } : null,
        updatedAt: summary?.updatedAt || item.updatedAt || item.createdAt, status: summary?.status ?? '', turns: summary?.turns ?? 0,
        // Waiting for the user. What stops in a conversation 领航 follows waits for 领航, until it hands it over as a card
        // (`own`: 领航's own reading, which sees every stop).
        attention: !own && followed(item.id) ? handed.has(item.id) : summary?.attention ?? false,
        // For the Apps' notifications, on this service's clock (the answer's `now`): the newest turn (`turnId`), when it
        // ended ('' while it runs), and since when the conversation waits for the user ('' when it does not, or unknown)
        // and on what (`waitingId`: the request's id, or 领航's card: the same wait keeps it). Older Apps read none of them.
        turnId: summary?.turnId ?? '',
        endedAt: summary && ['done', 'failed', 'cancelled'].includes(summary.status) ? summary.finishedAt : '',
        waitingSince: !own && followed(item.id) ? handedSince.get(item.id)?.at ?? '' : summary?.attention ? summary.askedAt : '',
        waitingId: !own && followed(item.id) ? handedSince.get(item.id)?.id ?? '' : summary?.attention ? summary.askedId : '',
        // 我知道了: what it waits with only tells the user something (a failed turn, a job done); POST lead/dismiss with it waves it off.
        ...(followed(item.id) && reminders.has(item.id) ? { reminder: reminders.get(item.id) } : {}),
        // 做完为止: the state of the job this conversation works on ('' when it has none).
        job: jobStates.get(item.id) ?? '',
        // 定时: the rule of the schedule that started this conversation ('' when the user did).
        schedule: origins[item.id] ?? '',
        // 领航在跟: what stops here goes to 领航 first, not to the user.
        lead: followed(item.id), ...(item.pinned ? { pinned: true } : {}), ...links?.get(item.id) };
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
  const publicTurns = (sequence: { id: string; inherited: boolean }[]): Record<string, unknown>[] => {
    const byConversation = new Map<string, Turn[]>();
    const ownOf = (conversationId: string): Turn[] => {
      let list = byConversation.get(conversationId);
      if (!list) { list = turnsOf(conversationId); byConversation.set(conversationId, list); }
      return list;
    };
    return sequence.flatMap(item => {
      const turn = store.turn(item.id);
      if (!turn) return [];
      // What 领航 did in the turn (started it, approved a tool, said something) is shown as its own.
      const marks = lead.marks(turn.id);
      const forkable = isTurnForkable(turn, item.inherited ? [] : ownOf(turn.conversationId), item.inherited);
      return [{ ...publicTurn(turn), ...(item.inherited ? { inherited: true } : {}), forkable, ...(marks ? { lead: marks } : {}) }];
    });
  };
  const conversationTurns = (id: string): Record<string, unknown>[] => publicTurns(turnSequence(id));
  const inboxFeed = new ChangeFeed(), leadFeed = new ChangeFeed(), turnFeed = new ChangeFeed();
  /** Polls `check` until it returns a value, `wait` ms pass (at most 30 s), or the client goes away. */
  const waitFor = async <T>(request: IncomingMessage, url: URL, check: () => T | undefined, feed:ChangeFeed): Promise<T | undefined> => {
    const wait = Math.min(Math.max(Number(url.searchParams.get('wait')) || 0, 0), LONG_POLL_MAX);
    const deadline = Date.now() + wait;
    let gone = false;
    let interrupt: (()=>void) | undefined;
    const onClose = (): void => { gone = true; interrupt?.(); };
    const key = url.pathname + '?' + [...url.searchParams].filter(([k])=>k!=='wait').map(pair=>JSON.stringify(pair)).join('&');
    request.socket.once('close', onClose);
    try {
      for (;;) {
        // An explicit refresh reads current files. Pollers with the same cursor share work.
        const value = wait ? feed.read(key,check) : check();
        if (value !== undefined || gone || Date.now() >= deadline) return value;
        await new Promise<void>(resolve => {
          const wake = (): void => { clearTimeout(timer); unsubscribe?.(); resolve(); };
          const timer = setTimeout(wake, Math.min(1600,Math.max(0,deadline-Date.now())));
          const unsubscribe = feed.listen(wake);
          interrupt = wake;
        });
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
   * After each turn of a conversation with an open job, and once a minute for every open one (never while a turn of it runs
   * or a message waits for it): the facts may close it (jobs.ts `settle`: its commits are in its target, or it is gone). A
   * delivery job that landed is its task's result (`lead.delivered`). `settling`: a look under way; a turn waits for it.
   * `ended`: right after a turn: a delivery branch handed back has its candidate read too (the minute's look reads refs only).
   */
  const settling = new Set<string>();
  const settleJob = async (conversationId: string, ended = false): Promise<void> => {
    const job = jobs.get(conversationId);
    if (!job || !jobOpen(job) || settling.has(conversationId)) return;
    if (turnsOf(conversationId).some(turn => active(turn) || turn.status === 'queued') || followUps.list(conversationId).length) return;
    // (Nor while a review reads its worktree: the facts may wait until it ends.)
    if (lead.runningReview(conversationId)) return;
    settling.add(conversationId);
    try {
      const done = await jobs.settle(project(job.projectId), job);
      if (done?.state === 'merged' && delivers(done)) lead.delivered(done);
      // 统一交付: a branch handed back has its candidate read now, before 领航 checks the task on it (the check is bound to it).
      const now = jobs.get(conversationId);
      const last = turnsOf(conversationId).at(-1);
      if (ended && now && jobOpen(now) && delivers(now) && !now.approved && last?.status === 'done' && !last.role) await candidateNow(now, project(now.projectId));
    } catch (error) { console.error('Branch not checked:', conversationId, message(error)); }
    finally { settling.delete(conversationId); }
  };
  /** Waits (up to half a minute) while the facts of the conversation's branch are being read, so no turn starts in a worktree about to go. */
  const settled = async (conversationId: string): Promise<void> => {
    for (let waited = 0; settling.has(conversationId); waited += 100) {
      if (waited > 30_000) throw new HttpError(409, '正在看这个分支合进去没有，过一会儿再发');
      await new Promise(done => setTimeout(done, 100));
    }
  };
  /**
   * Before a delivery job's worktree is removed: what its conversation sent (CF_SEND, its own turns since the job began,
   * not the reviewer's) from inside that worktree is copied into its task's archive, with where and from which version it came.
   */
  jobs.beforeRemove = async (job: Job): Promise<void> => {
    if (!job.owner) return;
    const target = project(job.projectId);
    const sent = turnsOf(job.conversationId).filter(turn => turn.createdAt >= job.createdAt && turn.role !== 'review')
      .flatMap(turn => turnFiles(turn).sent.map(path => ({ path, turn: turn.id, conversation: job.conversationId })));
    if (!sent.length) return;
    const remote=hostOf(target)!=='local';
    const worktree=remote?mkdtempSync(join(config.stateDirectory,'archive-')):join(target.path,relative(containerPath(''),job.directory+'/'));
    try {
      if(remote){
        const prefix='.coderfleet-work/'+identifier(job.id)+'/';
        let remaining=200*1024*1024;
        for(const path of new Set(sent.map(x=>x.path.replace(/^\/workspace\//,'').replace(/^\.\//,'')))) {
          if(!path.startsWith(prefix)) continue;
          const rel=path.slice(prefix.length);
          if(!rel || rel.split(/[\\/]/).some(x=>x==='..'||!x)) throw new SiteError('归档文件路径无效');
          const download=await fleet.call<Download>(target,'evidence',{job:job.id,path:rel});
          await receive(fleet,hostOf(target),download,join(worktree,rel),Math.min(remaining,50*1024*1024));
          remaining-=download.size;
        }
      }
    const result = archiveJob(archiveRoot(join(config.stateDirectory, 'lead')), { taskId: job.owner.taskId, job, worktree, sent,
      head: job.approved?.head ?? job.candidate?.head ?? '', tree: job.candidate?.tree ?? '' });
    if(remote && result.skipped.some(x=>x.source.startsWith('.coderfleet-work/'+job.id+'/'))) throw new SiteError('交付归档未完成');
    lead.archivedFiles(job.owner.taskId, job, result);
    } finally {if(remote) rmSync(worktree,{recursive:true,force:true});}
  };
  /**
   * A delivery job's candidate now, kept on the job when it changed (a decision made on the old one no longer holds:
   * `jobKey` and the task's version move with it). Throws `StaleDelivery` when `binding` is given and does not match.
   */
  const candidateNow = async (job: Job, target: WorkspaceProject, binding?: Binding): Promise<Candidate> => {
    let fresh: Candidate;
    try { fresh = await jobs.candidate(target, job); } catch (error) { throw new LeadError('没能读出这件活现在的改动：' + message(error)); }
    if (fresh.key !== job.candidate?.key || fresh.tree !== job.candidate?.tree) jobs.patch(job.conversationId, ['open'], { candidate: fresh });
    if (binding && !sameBinding(binding, fresh)) {
      const what = binding.target !== fresh.target ? '交付目标变了（' + binding.target + ' → ' + fresh.target + '）'
        : binding.head !== fresh.head ? '候选版本变了（' + binding.head.slice(0, 12) + ' → ' + fresh.head.slice(0, 12) + '）' : '实际合并范围变了';
      throw new StaleDelivery(what + '：这次确认作废，重新核对后再给新的合并决定');
    }
    return fresh;
  };
  runner.onFinish = turn => {
    // The task's token stops working and whatever it started on the machine is killed.
    const owner = readWorkspace(workspace).projects.find(item => item.name === turn.projectId);
    if (owner && projectHelperAccess(owner) !== 'off') void helper.revoke(turn.id);
    titles.observe(turn); void settleJob(turn.conversationId, true);
  };
  const jobOf = (conversationId: string): { job: Job; target: WorkspaceProject } => {
    const job = jobs.get(identifier(conversationId));
    if (!job) throw new HttpError(404, '这个对话没有独立分支');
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
  class ObsoleteInstruction extends LeadError {}
  class HoldInstruction extends LeadError {}

  // Check again after container startup. Queue contents and delegation can both change during an await.
  function instructionFor(c: Conversation, input: Pick<FollowUp, 'instruction'>, job?: Job) {
    const source = input.instruction;
    if (!source || source.source === 'user' || source.source === 'system') return source;
    if (source.source === 'legacy' || source.source === 'schedule') {
      if (lead.assignmentOf(c.id)?.answerOnly) return { ...source, readOnly: true };
      return source;
    }
    const current = store.conversation(c.id);
    const validity = lead.checkRelay(c.id, source);
    if (validity === 'invalid' || !current || current.projectId !== source.project ||
        conversationProject(current).account.name !== source.account || (job?.id ?? '') !== source.checkout)
      throw new ObsoleteInstruction('原任务、账号或执行目录已变，这次转发已停止');
    if (validity === 'hold') throw new HoldInstruction('原任务暂未恢复');
    return { ...source, readOnly: source.readOnly || lead.assignmentOf(c.id)?.answerOnly };
  }

  const startTurn = async (conversation: Conversation, input: Omit<FollowUp, 'id' | 'createdAt'> & { sentAt?: string }, by: { role?: 'accept'; jobStart?: boolean; answer?: boolean; automaticMerge?: string; review?: string } = {}): Promise<Turn> => {
    const system = Boolean(by.role || by.review);
    const target = conversationProject(conversation);
    try { await checkContainer(target); }
    catch (error) { throw new HttpError(409, message(error)); }
    if(hostOf(target)==='local') try { retireBundledSkills(join(workspace, 'accounts', target.account.name), target.account.type); }
    catch (error) { console.error('Could not retire bundled skills:', message(error)); }
    const remote=hostOf(target)!=='local';
    const remoteModel=remote && target.account.type==='dsh'?await fleet.call<string>(target,'selectModel',{
      model:input.model,previous:turnsOf(conversation.id).at(-1)?.requestedModel}):undefined;
    const resumedFork=remote && conversation.fork?.target_session_id && await fleet.call<boolean>(target,'transcript',{session:conversation.fork.target_session_id});
    // A look at whether its branch closed finishes first (`settleJob`).
    await settled(conversation.id);
    // Re-read after the await: the check and the save below run without yielding.
    const turns = turnsOf(conversation.id);
    // A job's turns run in its worktree, without asking for each tool. Once it is closed the
    // worktree is gone and the conversation goes on in the project's directory: the first turn
    // after that tells the agent so.
    const last = jobs.get(conversation.id);
    const job = last && jobOpen(last) ? last : undefined;
    if (by.role === 'accept' && job?.owner && !lead.deliveryCurrent(job, job.approved?.revision))
      throw new StaleDelivery('任务已停止或交付要求已变，原决定作废');
    if (by.automaticMerge && (job?.id !== by.automaticMerge || !lead.mayMerge(conversation.id)))
      throw new LeadError('任务或这个项目的合并规矩已变化');
    if (by.jobStart && job?.owner && lead.taskPaused(job.owner.taskId)) throw new LeadError('任务已暂停');
    // A slash command takes no text before it (slash.ts), so the note waits for the first message that is not one.
    const slash = SLASH_TYPES.has(target.account.type) && Boolean(slashName(input.text));
    const moved = last && !job && !turns.some(turn => turn.createdAt > (last.closedAt ?? '') && !slashName(turn.prompt)) ? closedNote(last) : '';
    if (turns.some(active)) throw new HttpError(409, 'A turn in this conversation is still active');
    if (turns.some(turn => turn.status === 'queued')) throw new HttpError(409, '这个对话还有原服务排队中的任务');
    let resume = authorSession(conversation, turns);
    // A fork's first turn branches from the source session; for Claude, if the pre-chosen target
    // session already exists on disk (the service stopped before recording it), resume it instead.
    const fork = conversation.fork;
    let forkAt: Turn['forkAt'];
    if (fork && !resume) {
      if (fork.target_session_id && (remote ? resumedFork : transcript(workspace, target.account.name, fork.target_session_id))) {
        resume = fork.target_session_id;
      } else {
        // Without a per-turn checkpoint (Grok, or legacy Codex/Antigravity turns), the agent forks from the source's latest state:
        // refuse if the source conversation moved on after the fork was created instead of silently leaking newer turns.
        if (!fork.message_uuid && target.account.type !== 'claude' && hasLaterTurns(turnsOf(fork.source_conversation_id), fork.source_task_id)) {
          throw new HttpError(409, '原对话在分叉后又有了新消息，当前无法按原分叉点继续；请回到原对话重新分叉');
        }
        resume = fork.source_session_id;
        forkAt = {
          ...(fork.target_session_id ? { sessionId: fork.target_session_id } : {}),
          ...(fork.message_uuid ? { messageId: fork.message_uuid } : {}),
        };
      }
    }
    const queueId = input.instruction?.queueId;
    if (queueId && (followUps.list(conversation.id)[0]?.id !== queueId || turns.some(t => t.instruction?.queueId === queueId)))
      throw new ObsoleteInstruction('排队消息已处理或已撤回');
    const instruction = instructionFor(conversation, input, job) ?? { source: 'system' as const };
    const readOnly = instruction.readOnly || by.answer;
    if (readOnly && slash) throw new ObsoleteInstruction('只读分工不能通过斜杠命令执行');
    requireSite(target,conversation);
    const turn: Turn = {
      projectUid:target.record.UID, hostId:target.record.HOST??'local',
      instruction,
      id: randomUUID().replaceAll('-', '').slice(0, 12), origin: 'node', conversationId: conversation.id, projectId: conversation.projectId,
      account: target.account.name, type: target.account.type, prompt: input.text, images: input.images, auto: !EXPLICIT_ACCOUNTS.has(target.account.type) && (input.auto || Boolean(job)),
      requestedModel: target.account.type === 'dsh' ? remoteModel ?? harnessSelection(target.account, input.model, turns.at(-1)?.requestedModel) :
        input.model || (fork && !conversation.nativeSessionId ? fork.model : ''), ...(input.effort ? { requestedEffort: input.effort } : {}), createdAt: new Date().toISOString(), resumeId: resume,
      launchPending:false, status: 'starting', answer: '', tools: [], blocks: [], ...(forkAt ? { forkAt } : {}),
      // A message that waited in the queue keeps when it was sent; the turn's own time is when it started.
      ...(input.sentAt && Number.isFinite(Date.parse(input.sentAt)) ? { sentAt: input.sentAt } : {}), ...(by.role ? { role: by.role } : by.review ? { role: 'review' as const } : {}),
    };
    store.createTurn(turn, target.path);
    sends.record(turn.id,'turn');
    titles.observe(turn);
    if (turns.length === 0 && conversation.name === '新对话') {
      store.saveConversation({ ...conversation, name: fallbackTitle(input.text) });
    }
    if (job) {
      // The user speaking asks for more work: a merge decided on what it was no longer holds.
      jobs.patch(conversation.id, ['open'], { mergeError: undefined, ...(system ? {} : { candidate: undefined, approved: undefined, approvedTip: undefined }) });
    }
    // Only after a message of the user's own does the agent guess their next one (not after the service's own turns: accepting).
    const suggestions = !system;
    // A branch the user opened may be closed by its agent on the user's word (close_branch); 领航's are the task's.
    // A branch's reviewer (复审): a conversation of its own, read-only in that branch's worktree, without CoderFleet's tools.
    await runner.launch(turn, by.review ? { cwd: by.review, readOnly: true } : readOnly ? { ...(job ? { cwd: job.directory } : {}), preamble: ANSWER_NOTE, readOnly:true, suggestions } : job ? { cwd: job.directory, preamble: by.jobStart ? preamble(job, turns.length > 0) : '', suggestions, closeBranch: !job.owner } : slash ? { suggestions } : moved ? { preamble: moved, suggestions } : { suggestions });
    return turn;
  };

  /** Starts the next follow-up of conversations whose turn has ended. */
  const draining = new Set<string>();
  const retryAt = new Map<string, number>();
  const drainFollowUps = async (): Promise<void> => {
    await Promise.all(followUps.conversations().map(async conversationId=>{
      if(draining.has(conversationId)) return;
      draining.add(conversationId);
      try {
        const conversation = store.conversation(conversationId);
        if (!conversation) { for (const item of followUps.list(conversationId)) followUps.remove(conversationId, item.id); return; }
        if (turnsOf(conversationId).some(turn => active(turn) || turn.status === 'queued')) return;
        const next = followUps.list(conversationId)[0];
        if (!next || Date.now() - (retryAt.get(next.id) ?? 0) < 30_000) return;
        const instruction = { ...next.instruction ?? { source: 'legacy' as const }, queueId: next.id };
        try {
          if (!turnsOf(conversationId).some(t => t.instruction?.queueId === next.id)) {
            const job = jobs.get(conversationId);
            instructionFor(conversation, { instruction }, job && jobOpen(job) ? job : undefined);
            await startTurn(conversation, { ...next, instruction, sentAt: next.createdAt });
          }
        } catch (error) {
          if (error instanceof HoldInstruction) return;
          if (!(error instanceof ObsoleteInstruction)) {
            retryAt.set(next.id, Date.now());
            console.error('Follow-up not started:', conversationId, message(error));
            return;
          }
          if (followUps.list(conversationId).some(entry => entry.id === next.id) && !turnsOf(conversationId).some(t => t.instruction?.queueId === next.id)) lead.relayEnded(conversationId, next.id, error.message);
        }
        followUps.remove(conversationId, next.id);
        retryAt.delete(next.id);
        invalidate();
        turnFeed.change();
      } finally { draining.delete(conversationId); }
    }));
  };

  const newConversation = (target: WorkspaceProject, name: string): Conversation => {
    requireSite(target);
    const conversation = { projectUid:target.record.UID, hostId:target.record.HOST??'local', id: randomUUID().replaceAll('-', '').slice(0, 12), projectId: target.name, name: name.trim().slice(0, 100) || '新对话',
      createdAt: new Date().toISOString(), account: target.account.name, type: target.account.type, project: target.path, nativeSessionId: '' };
    store.saveConversation(conversation);
    return conversation;
  };
  /** 做完为止: opens a worktree and branch for the conversation and starts its first turn there. */
  const startJob = async (conversation: Conversation, input: Omit<FollowUp, 'id' | 'createdAt'>, owner?: TaskWork, requested = ''): Promise<Turn> => {
    const target = conversationProject(conversation);
    const support = await jobs.support(target);
    if (!support.supported) throw new HttpError(409, '这个项目不能在独立分支上做：' + support.reason);
    await jobCall(() => jobs.start(target, conversation.id, randomUUID().replaceAll('-', '').slice(0, 8), input.text || '图片', owner, requested));
    try { return await startTurn(conversation, input, { jobStart: true }); }
    catch (error) {
      const job = jobs.get(conversation.id);
      if (job) { await jobs.drop(target, job).catch(() => undefined); jobs.forget(conversation.id); }
      throw error;
    }
  };

  /** Whether a job can be closed now; throws what stands in the way. */
  const closable = (job: Job, verb: string): void => {
    if (!jobOpen(job)) throw new HttpError(409, '这个分支已经关了');
    if (turnsOf(job.conversationId).some(active) || followUps.list(job.conversationId).length) throw new HttpError(409, '它还在做，先停下再' + verb);
    // (A reviewer reads the branch's worktree: merging or closing would remove it under the review.)
    const review = lead.runningReview(job.conversationId);
    if (review) throw new HttpError(409, '这个分支正在复审（对话 ' + review + '），等复审结束再' + verb);
  };
  /**
   * 统一交付: the task's one merge decision, bound to its target, candidate and range (`binding`), is a message to the
   * agent: merge exactly that commit into exactly that target. Once git shows it landed, the job closes (`settleJob`).
   * `binding` left out: once more on the decision it was given, after the look found it not in its target.
   */
  const mergeJob = async (conversationId: string, automatic: boolean, binding?: Binding): Promise<Turn> => {
    const { job, target } = jobOf(conversationId);
    closable(job, '合并');
    const conversation = store.conversation(job.conversationId);
    if (!conversation) throw new HttpError(404, 'Conversation not found');
    if (!delivers(job)) throw new LeadError('只有领航派的独立分支由任务合并');
    const again = !binding && branchStand(job, turnsOf(job.conversationId).at(-1)) === 'not-merged';
    if (!binding && !again) throw new LeadError('这件活要按合并决定（目标、候选版本、入库范围）来合');
    const fresh = again ? undefined : await candidateNow(job, target, binding);
    if (fresh && fresh.pending.length) throw new LeadError('还有改了没提交的文件（' + fresh.pending.slice(0, 5).join('、') + '）：要入库的先提交，成果才算齐');
    if (fresh && !fresh.landing.files.length) throw new LeadError('没有要入库的改动：这件只交成果，不用合并');
    const approved = (again ? job.approved : binding) as Binding;
    const approvedTip = again ? job.approvedTip : await jobs.tip(target, approved.target);
    if (!lead.deliveryCurrent(job, approved.revision)) throw new StaleDelivery('任务已停止或交付要求已变，原决定作废');
    const patched = jobs.patch(job.conversationId, ['open'], { approved, approvedTip, mergeError: undefined });
    // (Closed or started over while the candidate was read: nothing to merge on that decision.)
    if (!patched) throw new HttpError(409, '这件活刚刚变了（已关掉或又开始做）：这次确认作废');
    const model = turnsOf(job.conversationId).findLast(item => item.role !== 'review')?.requestedModel ?? '';
    try { return await startTurn(conversation, { text: deliveryPrompt(patched, approved), images: [], model, auto: true }, { role: 'accept', automaticMerge: automatic ? job.id : undefined }); }
    catch (error) {
      if (!again) jobs.patch(job.conversationId, ['open'], { approved: undefined, approvedTip: undefined });
      throw error;
    }
  };
  /**
   * A message to a conversation: a new turn when nothing runs; into the running turn when its agent
   * takes messages mid-turn (Claude, Codex, Antigravity, Grok); otherwise queued as the next turn.
   */
  const sendMessage = async (conversation: Conversation, input: { prompt: string; model: string; effort?: string; images: string[]; auto: boolean; job: boolean; answer?: boolean; source?: 'lead' | 'card' | 'relay'; owner?: TaskWork; target?: string }):
  Promise<{ delivered: 'turn' | 'message'; turn: Record<string, unknown> } | { delivered: 'queued'; followUp: FollowUp }> => {
    const { prompt, model, images } = input;
    // Writing in an archived conversation brings it back to the list.
    if (conversation.archived && (prompt || images.length)) store.setArchived(conversation.id, false);
    if ((!prompt && !images.length) || prompt.length > 60_000 || model.length > 180) throw new HttpError(400, 'Invalid prompt or model');
    const site = conversationProject(conversation);
    const sender = site.account;
    const previous = turnsOf(conversation.id).at(-1)?.requestedModel;
    const selected = sender.type !== 'dsh' ? model : hostOf(site)==='local' ? harnessSelection(sender,model,previous)
      : await fleet.call<string>(site,'selectModel',{model,previous});
    // 思考强度: one of Claude Code's levels, for an account whose agent takes one. Anything else is refused, never dropped.
    const effort = input.effort ?? '';
    if (effort && !EFFORTS.some(level => level.id === effort)) throw new HttpError(400, 'Invalid effort');
    if (effort && sender.type !== 'claude') throw new HttpError(400, '这个账号不能选思考强度');
    const last = jobs.get(conversation.id);
    const instruction: NonNullable<Turn['instruction']> = input.source
      ? { source: input.source, project: conversation.projectId, account: sender.name,
        checkout: last && jobOpen(last) ? last.id : '', ...lead.relayScope(conversation.id) }
      : { source: input.owner ? 'system' : 'user', task:input.owner?.taskId, readOnly: input.answer };
    const message_ = { text: prompt, images, instruction, auto: input.auto, model: selected, ...(effort ? { effort } : {}) };
    const running = turnsOf(conversation.id).find(active);
    // { job: true }: 做完为止. This message opens a worktree and branch for the conversation,
    // new or already going (its agent session is resumed there), also after an earlier job of
    // it was closed. While a job is open the message just goes to it.
    if (sender.type === 'droid' && input.job) throw new HttpError(400, 'Droid 只支持只读分析和复审');
    const jobStart = input.job && !(last && jobOpen(last));
    // Claude Code's slash commands: refused here, for every sender, when Claude Code would not run it as one.
    const slash = SLASH_TYPES.has(conversationProject(conversation).account.type) && Boolean(slashName(prompt));
    if (slash) {
      const refusal = slashRefusal(prompt, { images: images.length, jobStart });
      if (refusal) throw new HttpError(400, refusal);
    }
    if (jobStart) {
      if (running) throw new HttpError(409, '等这一轮结束，再开始在独立分支上做');
      return { delivered: 'turn', turn: publicTurn(await startJob(conversation, message_, input.owner, input.target)) };
    }
    if (!running) return { delivered: 'turn', turn: publicTurn(await startTurn(conversation, message_, input.answer ? { answer: true } : {})) };
    // A reviewer's turn takes no messages: what the user says waits for the author.
    // A slash command is never put into a running answer: it waits and runs as a turn of its own.
    if ((!instruction.readOnly || running.instruction?.readOnly) && !slash && running.role !== 'review' && running.controlReady && running.capabilities?.includes('message') && !running.cancelRequested) {
      try {
        await runner.message(running, { text: prompt, images },sends.commandId());
        sends.record(running.id,'message');
        titles.observeMessage(running, prompt, randomUUID());
        return { delivered: 'message', turn: publicTurn(running) };
      } catch (error) {
        if (!(error instanceof MessageRefused)) throw error;
      }
    }
    try {
      const followUp = followUps.add(conversation.id, message_);
      sends.record(followUp.id,'queued');
      turnFeed.change();
      return { delivered: 'queued', followUp: publicFollowUp(followUp) };
    }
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
      try {
        const p=requireSite(project(turn.projectId),turn);
        if(hostOf(p)==='local') await helper.decide(key.slice(HELPER_CARD.length),decision);
        else await fleet.call(p,'helperDecide',{key:key.slice(HELPER_CARD.length),task:turn.id,decision});
      }
      catch (error) { throw new HttpError(409, message(error)); }
      if (turn.permission?.id === key) delete turn.permission;
      answered(turn, key);
      store.saveTurn(turn);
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
      if (error instanceof LeadError || error instanceof BoardError) throw new HttpError(409, error.message);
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
  const handOver = async (projectId: string, attachments: readonly string[]): Promise<string[]> => {
    const from = leadUploads(config.stateDirectory);
    const target=requireSite(project(projectId));
    if(hostOf(target)!=='local') {
      const out=[];
      for(const path of attached(attachments,LEAD_UPLOAD_PATH,from,'在领航里')){
        const file=path.slice(LEAD_UPLOADS.length);
        out.push(await transfer(fleet,target,randomBytes(8).toString('hex')+file.slice(16),join(from,file)));
      }
      return out;
    }
    const into = join(target.path, '.coderfleet-uploads');
    return attached(attachments, LEAD_UPLOAD_PATH, from, '在领航里').map(path => {
      const file = path.slice(LEAD_UPLOADS.length);
      mkdirSync(into, { recursive: true });
      if (!existsSync(join(into, file))) copyFileSync(join(from, file), join(into, file));
      return '/workspace/.coderfleet-uploads/' + file;
    });
  };
  const modelsView = (): Record<string, unknown> => ({
    models: readModels(workspace).map(({ apiKey, ...model }) => ({ ...model, apiKey: apiKey ? SECRET_PLACEHOLDER : '' })),
    uses: Object.fromEntries((Object.keys(MODEL_USES) as ModelUse[]).map(use => { const { chosen, missing } = modelFor(workspace, use); return [use, { chosen, missing: Boolean(missing) }]; })),
  });
  const modelInput = (input: Record<string, unknown>) => ({
    name: text(input.name).trim(), provider: text(input.provider).trim().toLowerCase() || 'anthropic', model: text(input.model).trim(),
    apiKey: text(input.apiKey).trim(), baseUrl: text(input.baseUrl).trim().replace(/\/+$/, ''), proxy: text(input.proxy).trim(),
  });
  // 领航's 工作间 (lead-workspace.ts): its own container, made on first use. Every project read-only, no network, and nothing of
  // an account: a project whose directory overlaps the workspace, this backend's state or an account's key file stays out.
  const leadWorkspace = new Workspace(config.dockerPath, {
    home: leadHome(config.stateDirectory), scratch: config.stateDirectory,
    image: () => imageName(loadConfig(workspace)), platform: () => loadConfig(workspace).BUILD_PLATFORM || 'linux/amd64', timeZone,
    locale: () => containerLocale(loadConfig(workspace)),
    projects: () => readWorkspace(workspace).projects.map(item => ({ id: item.name, path: item.path })),
    kept: () => [workspace, config.stateDirectory, ...readWorkspace(workspace).accounts.flatMap(item => item.envFile ? [item.envFile] : [])],
    refused: path => { try { assertProjectDirectory(workspace, path); return ''; } catch (error) { return message(error); } },
  });
  const lead: Lead = new Lead(config.stateDirectory, {
    workspace: {
      async start() {
        const all = fleet.workspaceView().projects;
        const remote = all.filter(p => hostOf(p) !== 'local');
        if (!remote.length) return leadWorkspace.start();
        const local = await leadWorkspace.start().catch(error => {
          const localError = message(error).slice(0, 200);
          return { projects: [], localError, left: all.filter(p => hostOf(p) === 'local')
            .map(p => ({ id: p.name, why: '本机工作间不可用（' + localError + '）' })) };
        });
        const projects = [...local.projects], left = [...local.left];
        const bindings = new Map(all.map(p => [p.name, { hostId: hostOf(p), projectUid: p.record.UID }]));
        const online = new Map<string, WorkspaceProject>();
        for (const p of remote) {
          try {
            fleet.requireProject(p);
            online.set(p.name, p);
            projects.push(p.name);
          } catch (error) {
            left.push({ id: p.name, why: message(error) });
          }
        }
        const query = async (id: string, relative: string, preview = false) => {
          const p = online.get(id);
          if (!p) throw new HttpError(409, '项目未绑定到在线执行机');
          fleet.requireProject(p);
          const route = 'projects/' + id + '/files' + (preview ? '/preview' : '');
          const result = await fleet.site(hostOf(p), 'owner', 'GET', route + '?lead=1&path=' + encodeURIComponent(relative), { projectUid: p.record.UID });
          fleet.requireProject(p);
          return result;
        };
        const files: NonNullable<WorkspaceState['files']> = {
          async list(id, relative) {
            const entries = await query(id, relative);
            if (!Array.isArray(entries)) throw new HttpError(502, '执行机未返回目录');
            return entries as FileEntry[];
          },
          async read(id, relative) {
            // Older agents also expose the canonical parent in the listing and the
            // resolved basename in the preview. Validate both before using content.
            const dir = posix.dirname(relative);
            const name = posix.basename(relative);
            const entry = (await files.list(id, dir === '.' ? '' : dir)).find(item => item.name === name);
            if (!entry) throw new HttpError(404, '项目文件列表中没有这个文件');
            if (entry.path !== relative) throw new HttpError(403, '领航不读取链接目录');
            if (entry.isDir) throw new HttpError(400, '这是目录，请用 ls');
            // Preserve the room's larger file limit and existing image handling.
            if (entry.size === null || entry.size > REMOTE_TEXT_LIMIT || /\.(?:png|gif|jpe?g|webp|bmp)$/i.test(name)) return undefined;
            const preview = record(await query(id, relative, true));
            if (preview.name !== name) throw new HttpError(403, '领航不读取链接文件');
            if (preview.kind !== 'text' || typeof preview.content !== 'string' || preview.content.includes('\0'))
              throw new HttpError(415, '不能按文本读取此文件');
            if (preview.truncated || preview.size !== entry.size || Buffer.byteLength(preview.content) !== entry.size)
              throw new HttpError(409, '文件已变化或文本不完整，请重新读取');
            return Buffer.from(preview.content);
          },
        };
        return { ...local, projects, left, remote: remote.map(p => p.name), files, bindings };
      },
      async exec(command,options={}){
        const source=options.sourcePath||options.cwd||'';
        const name = workspaceProject(source);
        if(!name) return leadWorkspace.exec(command,options);
        const p=requireSite(project(name), options.binding);
        if(hostOf(p)==='local') return leadWorkspace.exec(command,options);
        if(options.signal?.aborted) return {exitCode:null,stopped:'aborted'};
        const reply=await fleet.call<{result:import('./lead-workspace.js').WorkspaceResult;out:string;err:string}>(p,'room',
          {command,cwd:options.cwd,timeoutMs:options.timeoutMs},(options.timeoutMs??60000)+20000);
        if(reply.out) options.onData?.(Buffer.from(reply.out,'base64'));
        if(reply.err) (options.onError??options.onData)?.(Buffer.from(reply.err,'base64'));
        return reply.result;
      },
    },
    // The workspace's time zone: a day of 领航's spending is a day there, and 简报时间 and its alarms go by that clock.
    timeZone: zoneOr,
    // 领航's local MCP servers run in the 领航工具 container (started here on first use), never on this machine.
    leadTools: (command, env) => lifecycle.leadTools(command, env),
    waitingForUser: () => conversationList().filter(item => item.turn === 'you').map(item => ({ id: item.id, name: item.name, projectId: item.projectId, says: item.says })),
    // The App's 新建项目, the same checks and steps; 领航 only proposes, the user's tap on its card creates.
    projectCreation: {
      accounts: () => fleet.workspaceView().accounts.filter(chatAccount).map(item => ({
        name: item.name, type: item.type, proxy: item.proxy,
        remoteHost: hostOf(item) === 'local' ? undefined : fleet.info(hostOf(item)).hostName,
      })),
      plan: input => {
        const all=fleet.workspaceView();
        const host=all.accounts.find(a=>a.name===input.accounts[0])?.record.HOST??'local';
        if(all.projects.some(p=>p.name.toLowerCase()===input.name.trim().toLowerCase())) throw new WorkspaceError('项目 '+input.name+' 已存在');
        return host==='local'?planProject(workspace,input):fleet.plan(host,input).then(plan=>({...plan,hostId:host,hostName:fleet.info(host).hostName}));
      },
      // Starts at once (what refuses to start throws here, before anything is made); the promise is the outcome. A directory
      // already there whose container did not start is listed all the same: that is a warning, not a failure.
      create: (plan: ProjectPlan) => {
        if(plan.hostId && plan.hostId!=='local'){
          const id=plan.hostId;
          return (async()=>{
            const result=record(await fleet.site(id,'owner','POST','projects',{...plan}));
            let op=record(result.operation);
            while(op.status==='running'){
              await new Promise(done=>setTimeout(done,300));
              op=record(await fleet.site(id,'owner','GET','operations/'+identifier(op.id)));
            }
            if(op.status==='failed') throw new SiteError(text(op.error)||'执行机创建项目失败');
            return '';
          })();
        }
        if(fleet.enabled) fleet.reserve('projects',plan.name,'local');
        const operation: Operation | undefined = lifecycle.createProject(plan);
        return (async () => {
          while (operation?.status === 'running') await new Promise(done => setTimeout(done, 300));
          if (operation?.status !== 'failed') return '';
          if (plan.mode === 'existing') return '容器没启动起来（' + (operation.error ?? '') + '），到「项目」页再启动';
          throw new Error(operation.error ?? '没建成');
        })();
      },
    },
    // 定时: the same checks and steps as the Apps' 定时 pages; what 领航 proposes to change is done on the user's 确认 only.
    schedules: {
      list: () => schedules.list().map(scheduleLine),
      plan: change => planSchedule(change),
      apply: change => applySchedule(change),
      run: async id => (await runScheduleNow(id)).conversationId,
    },
    llm: () => systemLLM(workspace, 'lead'),
    models: () => ({ names: readModels(workspace).map(item => item.name), chosen: modelFor(workspace, 'lead').chosen }),
    conversations: () => {
      const latest = new Map<string, { id: string; finishedAt: string }>();
      // A schedule's run may be taken in by 领航 itself only when that schedule (still there) says so.
      const sources = schedules.sources();
      return conversationList(false, latest, true).map(item => ({ id: item.id, projectId: item.projectId, name: item.name, status: item.status, attention: item.attention, job: item.job, account: item.account, last: latest.get(item.id), ...(item.schedule ? { scheduled: true } : {}) }));
    },
    archived: () => new Set(store.conversations({ archived: true }).map(item => item.id)),
    turns: turnsOf,
    liveTurns: () => store.liveTurns(),
    job: id => { const job = jobs.get(id); return job && jobOpen(job) ? { job } : undefined; },
    changes: async id => { const { job, target } = jobOf(id); return jobs.changes(target, job); },
    untouchedBranch: async (id, jobId) => {
      const { job, target } = jobOf(id);
      return job.id === jobId && jobs.untouched(target, job);
    },
    workspaceChanges: async projectId => {
      const target = chatProject(projectId);
      return target ? jobs.workspaceChanges(target) : undefined;
    },
    answer: async (turnId, input) => {
      const turn = store.turn(turnId);
      if (!turn || !active(turn)) throw new LeadError('这一轮已经结束了');
      await answerPermission(turn, input);
    },
    send: async (id, words, attachments = [], source = 'lead') => {
      const conversation = leadConversation(id);
      // As the conversation's own last message was sent: the same model, tools asked for or not.
      const last = turnsOf(id).findLast(turn => !turn.checkRound && !turn.role);
      // (Read as it stands now: an answer-only part the user has since spoken in is no longer read-only, lead.ts `spokenIn`.)
      const part = lead.assignmentOf(id);
      const checkout = jobs.get(id);
      if (part?.environment && (!checkout || !jobOpen(checkout) || checkout.id !== part.environment.id))
        throw new LeadError('任务的独立工作目录已关闭，请重新安排开发');
      const images = await handOver(conversation.projectId, attachments);
      const sent = await sendMessage(conversation, { prompt: words, source, model: last?.requestedModel ?? '', images, auto: last?.auto === true, job: false, answer: part?.answerOnly });
      return sent.delivered === 'queued'
        ? { turnId: '', followUp: { id: sent.followUp.id, createdAt: sent.followUp.createdAt } }
        : { turnId: text(sent.turn.id), ...(sent.delivered === 'message' ? { toolId: 'message' } : {}) };
    },
    accept: async (id, automatic, binding) => (await mergeJob(id, automatic ?? false, binding)).id,
    target: async (projectId, requested, account) => {
      const target = chatProject(projectId, account);
      if (!target) throw new LeadError('项目里没有这个账号，或它不支持对话');
      // (A project that cannot have a branch at all: starting says so, as it always did.)
      if (!(await jobs.support(target)).supported) return undefined;
      try { return await jobs.resolveTarget(target, requested); } catch (error) { throw new LeadError(message(error)); }
    },
    delivery: async id => {
      const { job, target } = jobOf(id);
      if (!delivers(job) || !jobOpen(job)) throw new LeadError('这件活没有交付目标');
      return candidateNow(job, target);
    },
    // 复审: a new conversation in the branch's project, its one turn reading the branch's worktree (the project's directory is
    // mounted in every container of the project, worktrees included).
    review: async (id, account, prompt, model) => {
      const { job } = jobOf(id);
      if (!delivers(job) || !jobOpen(job)) throw new LeadError('这件活没有开着的交付分支');
      const target = chatProject(job.projectId, account);
      if (!target) throw new LeadError('项目里没有这个账号，或它不支持对话');
      const conversation = newConversation(target, '复审：' + job.title);
      try {
        const turn = await startTurn(conversation, { text: prompt, images: [], model: model ?? '', auto: true }, { review: job.directory });
        return { conversationId: conversation.id, turnId: turn.id };
      } catch (error) {
        store.deleteConversation(conversation.id);
        throw error instanceof HttpError ? new LeadError(error.message) : error;
      }
    },
    returnBranch: (taskId, id, candidate) => {
      const job = jobs.get(id);
      if (job?.owner?.taskId === taskId && job.candidate?.key === candidate && !job.approved)
        jobs.patch(id, ['open'], { owner: undefined, candidate: undefined });
    },
    closeDelivered: async (id, binding) => {
      const { job, target } = jobOf(id);
      // (An older 领航 job with nowhere to merge, lead.ts `NOWHERE`: its card only closes it, with what it sent archived.)
      if (!delivers(job) && !(job.owner && binding.key === NOWHERE + job.id)) throw new LeadError('这件活没有交付目标');
      closable(job, '关掉');
      if (delivers(job)) {
        const fresh = await candidateNow(job, target, binding);
        if (fresh.landing.files.length || fresh.pending.length) throw new StaleDelivery('它现在有要入库的改动了：这次确认作废，要重新核对');
      }
      try { await checkContainer(target); }
      catch (error) { throw new LeadError(message(error)); }
      if (!lead.deliveryCurrent(job, binding.revision, 'close')) throw new StaleDelivery('任务已停止或交付要求已变，原决定作废');
      const closed = await jobCall(() => jobs.close(target, job));
      // The task keeps it as delivered (results only), as a merge is (`settleJob`).
      lead.delivered(closed);
    },
    stop: async turnId => {
      const turn = store.turn(turnId);
      if (!turn || !active(turn)) throw new LeadError('这一轮已经结束了');
      if (turn.origin !== 'node') throw new LeadError('这一轮由原 Python 服务运行，请在它的界面里处理');
      await runner.cancel(turn);
    },
    // Behind the gate of the App's file panel and a phone's CF_SEND download: inside the directory, symlinks included. What a
    // 做完为止 turn sent is in its worktree; uploads are the project's own (the worktree links to them).
    file: async (id, path) => {
      const p=conversationProject(leadConversation(id));
      const job = jobs.get(id);
      if(hostOf(p)!=='local') {
        const dir=mkdtempSync(join(config.stateDirectory,'lead-read-'));
        const dispose=()=>rmSync(dir,{recursive:true,force:true});
        try {
          const download=await fleet.call<Download>(p,'namedFile',{path,job:job && jobOpen(job) && !path.startsWith('.coderfleet-uploads/')?job.id:undefined});
          const name=join(dir,'file');
          await receive(fleet,hostOf(p),download,name,50*1024*1024);
          return {path:name,dispose};
        } catch(error){dispose();throw error;}
      }
      const root = p.path;
      const where = job && jobOpen(job) && !path.startsWith('.coderfleet-uploads/') ? join(root, relative(containerPath(''), job.directory)) : root;
      const { target } = resolveInside(where, path);
      if (!statSync(target).isFile()) throw new LeadError('不是文件');
      return target;
    },
    projects: () => fleet.workspaceView().projects.map(item => ({
      execution: fleet.info(hostOf(item)),
      id: item.name, aliases: hostOf(item)==='local'?projectAliases(item.path, item.name, item.record):fleet.aliases(item), defaultAccount: defaultAccount(item)?.name ?? '',
      accounts: item.accounts.filter(chatAccount).map(account => ({ name: account.name, type: account.type, used: usedMost(account), paid: account.auth === 'env' })),
    })).filter(item => item.accounts.length),
    dispatchRules: () => readDispatch(workspace),
    // What a patrol goes by: when a turn's worker last wrote to its log, the messages that wait for a conversation, the workspace's clock.
    activity: turnId => { try { return statSync(store.logPath(turnId)).mtime.toISOString(); } catch { return ''; } },
    queued: id => followUps.list(id).map(item => ({ id: item.id, createdAt: item.createdAt })),
    modelIds: async (projectId, account) => {
      const target = chatProject(projectId, account);
      if (!target) throw new LeadError('项目里没有这个账号，或它不支持对话');
      if (!takesModel(target.account.type)) throw new LeadError(accountType(target.account.type).label + ' 不能指定模型');
      if (!MODEL_LISTS.has(target.account.type)) return null;
      return (await listModels(target)).map(item => item.id).filter(Boolean);
    },
    // 领航 opens a conversation and sends the words: in its own branch (在独立分支上做) when the work leaves changes and the project can have one.
    start: async (projectId, account, words, attachments, mode, model) => {
      const target = chatProject(projectId, account);
      if (!target) throw new LeadError('项目里没有这个账号，或它不支持对话');
      if (target.account.type === 'droid' && (!mode.answer || mode.job || mode.reuse)) throw new LeadError('Droid 只能接手只读分析');
      const support = mode.job ? await jobs.support(target) : { supported: false, reason: '' };
      if (mode.job && !mode.reuse && !support.supported) throw new LeadError('无法隔离开发，未改动项目目录：' + support.reason);
      if (lead.taskPaused(mode.taskId)) throw new LeadError('任务已暂停');
      const job = support.supported;
      const images = await handOver(target.name, attachments);
      // Named as any new conversation is until its title is written, not with the whole work (it is the first message, whole).
      const conversation = newConversation(target, fallbackTitle(words));
      try {
        if (mode.reuse) {
          const {from,id,turn} = mode.reuse;
          if (turnsOf(from).at(-1)?.id !== turn || turnsOf(from).some(active) || followUps.list(from).length)
            throw new LeadError('原对话已变化，无法交接');
          jobs.transfer(from,conversation.id,projectId,mode.taskId,id);
          try {
            const started = await startTurn(conversation,{text:words,model:model ?? '',images,auto:true},{jobStart:true});
            return {conversationId:conversation.id,turnId:started.id,job:true,reason:''};
          } catch (error) {
            jobs.transfer(conversation.id,from,projectId,mode.taskId,id);
            throw error;
          }
        }
        // Auto mode for an account whose auto mode keeps the fixed rules (Claude, Codex, Grok, Antigravity), where only what they
        // name still asks; for the others 领航 answers the conversation's approvals itself.
        const sent = await sendMessage(conversation, { prompt: words, model: model ?? '', images, auto: AUTO_KEEPS_FIXED_RULES.has(target.account.type), job, owner:{taskId:mode.taskId,reviewPolicy:mode.reviewPolicy || 'auto', reviewer:mode.reviewer}, answer: !job && mode.answer, target: mode.target });
        const made = job ? jobs.get(conversation.id) : undefined;
        const delivery = made && delivers(made) ? { branch: made.branch, start: made.baseBranch, base: made.base, checkout: made.checkout ?? '', target: made.target as string, from: made.targetFrom ?? 'user' as const } : undefined;
        return { conversationId: conversation.id, turnId: sent.delivered === 'queued' ? '' : text(sent.turn.id), job, reason: support.reason, ...(delivery ? { delivery } : {}) };
      } catch (error) {
        // Nothing started: the empty conversation is not left behind.
        store.deleteConversation(conversation.id);
        throw error instanceof HttpError ? new LeadError(error.message) : error;
      }
    },
  }, undefined, options.leadGatherMs, options.leadHoldMs);
  const taskAlerts = (all: ReturnType<typeof conversationList>, latest: Map<string, { id: string; finishedAt: string }>) => {
    // A branch review is not a completed task. Keep archived, pending and failed
    // conversations out of the review notifications even when their last turn has ended.
    const completed = new Map(all.filter(c => c.taskTitle && c.status === 'done' && !c.attention &&
      c.job !== 'open' && latest.has(c.id)).map(c => [c.id, latest.get(c.id)!]));
    return lead.taskNotices(completed);
  };
  const failedSchedules = () => schedules.list().flatMap(item => {
    const last = item.runs.at(-1);
    return last?.result === 'failed' && !last.manual ? [{ item, last }] : [];
  });
  function pushDevice(request: IncomingMessage) {
    const device = (request as AuthedRequest).device;
    if (device?.access !== 'full') throw new HttpError(403,'请使用完整管理配对');
    return device.id;
  }
  const notificationSnapshot = () => {
    const latest = new Map<string, { id: string; finishedAt: string }>();
    const all = conversationList(false, latest);
    const items = all.map(c => {
      if (!c.attention || c.lead || !c.waitingId || !c.turnId) return c;
      const permission = store.turn(c.turnId)?.permission;
      return { ...c, approvable: permission?.id === c.waitingId && permission.allow &&
        (!permission.questions || c.waitingId.startsWith(HELPER_CARD)) };
    });
    return reminders(items, taskAlerts(all, latest), lead.notificationCards(),
      failedSchedules().map(({ item, last }) => ({ id: item.id, at: last.at, name: item.title })));
  };
  const apns = new Apns(config.stateDirectory, options.apns ?? appleProvider(config.stateDirectory), notificationSnapshot,
    () => new Set(devices.list().filter(d => d.access === 'full').map(d => d.id)));
  const notifications = new LeadNotifications(config.stateDirectory, notificationSnapshot, apns);
  const invalidate = () => { inboxFeed.change(); leadFeed.change(); notifications.changed(); };
  const reconcile = () => { lead.changed(); invalidate(); };
  lead.onProgress(activity => {
    notifications.changed();
    leadFeed.change();
    if (activity) { inboxFeed.change(); turnFeed.change(); }
  });
  store.onChange = (id,kind) => {
    turnFeed.change();
    if (kind === 'text') return;
    if (kind === 'turn') lead.changed(id);
    invalidate();
  };
  jobs.onChange = reconcile;
  schedules.onChange = invalidate;
  try { lead.noteOldScheduleMerges(oldScheduleMerges); schedules.forgetMerges(); }
  catch (error) { console.error('Older 定时 merges not told of:', message(error)); }
  // 定时
  /** Whether the item's latest run is still going: starting, a turn running or queued, or its job working. */
  const scheduleBusy = (item: Schedule): boolean => {
    // On an existing conversation: busy while its last run is starting, or its message still waits in that conversation's queue.
    if (item.conversationId) {
      const latest = item.runs.at(-1);
      return latest?.result === 'starting' || latest?.result === 'checking' || followUps.list(item.conversationId).some(entry => entry.text === item.prompt);
    }
    const last = item.runs.findLast(run => run.result === 'starting' || run.result === 'checking' || run.conversationId);
    if (!last) return false;
    if (last.result === 'starting' || last.result === 'checking') return true;
    const id = last.conversationId as string;
    return turnsOf(id).some(turn => active(turn) || turn.status === 'queued') || followUps.list(id).length > 0;
  };
  /**
   * A stopped container is started for the run; a run never waits more than three minutes for it, not counting
   * the first download of the relay's image (slow links take longer, and it is progressing, not stuck).
   */
  const containerFor = async (target: WorkspaceProject): Promise<void> => {
    requireSite(target);
    if(hostOf(target)!=='local') return fleet.call(target,'ensure',{},200000);
    try { await checkContainer(target); return; } catch { /* started below */ }
    const operation = lifecycle.startProject(target.name);
    let deadline = Date.now() + 180_000;
    while (operation.status === 'running' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (lifecycle.relayPulling()) deadline += 500;
    }
    if (operation.status !== 'succeeded') throw new Error('容器没有启动起来' + (operation.error ? '：' + operation.error : ''));
    await checkContainer(target);
  };
  /**
   * The project as the schedule's account runs in it. A schedule written before it kept an account runs as the account the project
   * used last (and says so); one whose account is not in the project any more does not run on another.
   */
  const scheduleTarget = (item: Pick<Schedule, 'hostId' | 'projectUid' | 'projectId' | 'account' | 'conversationId'>): WorkspaceProject => {
    if (item.conversationId) {
      const conversation = store.conversation(item.conversationId);
      if (!conversation) throw new Error('它接着的对话已经不在了');
      return conversationProject(conversation);
    }
    const found = fleet.workspaceView().projects.find(entry => entry.name === item.projectId);
    if (!found) throw new Error('项目 ' + item.projectId + ' 不存在了');
    const target = chatProject(item.projectId, item.account || undefined);
    if (!target) throw new Error(item.account ? '账号 ' + item.account + ' 已经不在项目 ' + item.projectId + ' 里（或不能对话），没换别的账号跑；去编辑这个定时选一个账号' : '项目 ' + item.projectId + ' 里没有能对话的账号');
    if (!item.hostId && hostOf(target)!=='local') throw new HttpError(409,'定时没有绑定到这个项目');
    return requireSite(target,item);
  };
  /**
   * Its 先检查, when it has one, for the run claimed as `at`: true when the run goes on (exit 0). Otherwise the run is
   * recorded held (exit 1: not this time, nobody is told) or failed (anything else: told as any run that did not start).
   */
  const checkSchedule = async (item: Schedule, at: string, target: WorkspaceProject): Promise<boolean> => {
    if (!item.check) return true;
    let outcome;
    try {
      outcome = hostOf(target)!=='local'?await fleet.call<Awaited<ReturnType<typeof checks.run>>>(target,'schedule',{id:item.id,command:item.check},200000):await checks.run(item.id, { command: item.check, container: target.container, relay: target.account.proxy !== 'off', projectPath: target.path, platform: loadConfig(workspace).BUILD_PLATFORM || 'linux/amd64' });
    } catch (error) {
      const note = message(error).startsWith('检查出错') ? message(error) : '检查出错：' + message(error);
      schedules.finish(item.id, at, { result: 'failed', note });
      scheduleNotStarted(item, at, note);
      return false;
    }
    const { verdict, note } = checkVerdict(outcome);
    schedules.checked(item.id, at, outcome, verdict, note);
    if (verdict === 'error') scheduleNotStarted(item, at, note);
    return verdict === 'passed';
  };
  /** A run that did not start: by the clock, 领航 (when on) puts it on a card; both Apps notify from the list (`last.at`, `outcome`). By hand, whoever ran it is told there. */
  const scheduleNotStarted = (item: Schedule, at: string, note: string): void => {
    console.error('Schedule not started:', item.id, note);
    if (schedules.get(item.id)?.runs.find(run => run.at === at)?.manual) return;
    lead.scheduleFailed({ id: item.id, label: labelOf(item.rule), name: scheduleName(item), prompt: item.prompt, projectId: item.projectId, note });
  };
  /**
   * Starts a run claimed as `at`: its 先检查 first when it has one, then a new conversation with the prompt as its first
   * message, on the schedule's account, in auto mode (the fixed rules still ask where the account keeps them).
   */
  const runSchedule = async (id: string, at: string): Promise<void> => {
    const item = schedules.get(id);
    if (!item) return;
    if (item.conversationId) { await runOnConversation(item, at); return; }
    let conversation: Conversation | undefined;
    try {
      const target = scheduleTarget(item);
      if (!await checkSchedule(item, at, target)) return;
      await containerFor(target);
      conversation = newConversation(target, '');
      const input = { text: item.prompt, images: [], auto: true, model: '' };
      // 在独立分支上做: the run's work goes to its own branch, as a message with `job` does (startJob refuses a project without one).
      if (item.job) await startJob(conversation, input); else await startTurn(conversation, input);
      schedules.finish(id, at, { result: 'started', conversationId: conversation.id });
    } catch (error) {
      // A turn that exists shows what went wrong in its conversation; before that, nothing is left behind.
      if (conversation && turnsOf(conversation.id).length) { schedules.finish(id, at, { result: 'started', conversationId: conversation.id }); return; }
      if (conversation) store.deleteConversation(conversation.id);
      schedules.finish(id, at, { result: 'failed', note: message(error) });
      console.error('Schedule not started:', id, message(error));
      // 领航 (when on) puts it on a card; both Apps notify from the list (`last.at`, `outcome`).
      lead.scheduleFailed({ id, label: labelOf(item.rule), name: scheduleName(item), prompt: item.prompt, projectId: item.projectId, note: message(error) });
    }
  };
  /**
   * A run of a 定时 that goes on an existing conversation: its 先检查 first when it has one, then its prompt into that conversation
   * (auto mode). Busy or waiting on the user, or a start that fails (container down…): the message waits in the conversation's
   * queue, shown over its composer and cancellable there, and is sent when it can be. Only a conversation that is gone fails it.
   */
  const runOnConversation = async (item: Schedule, at: string): Promise<void> => {
    const message_ = { text: item.prompt, images: [] as string[], auto: true, model: '', instruction: { source: 'schedule' as const } };
    const conversation = store.conversation(item.conversationId);
    try {
      if (!conversation) throw new Error('它接着的对话已经不在了');
      const target = conversationProject(conversation);
      if (!await checkSchedule(item, at, target)) return;
      const turns = turnsOf(conversation.id);
      if (turns.some(turn => active(turn) || turn.status === 'queued') || followUps.list(conversation.id).length) {
        followUps.add(conversation.id, message_);
        schedules.finish(item.id, at, { result: 'started', conversationId: conversation.id, queued: true });
        return;
      }
      try {
        await containerFor(target);
        await startTurn(conversation, message_);
        schedules.finish(item.id, at, { result: 'started', conversationId: conversation.id });
      } catch (error) {
        if (hostOf(target)!=='local' || error instanceof Uncertain) throw error;
        console.error('Schedule queued on its conversation:', item.id, message(error));
        followUps.add(conversation.id, message_);
        schedules.finish(item.id, at, { result: 'started', conversationId: conversation.id, queued: true });
      }
    } catch (error) {
      schedules.finish(item.id, at, { result: 'failed', note: message(error) });
      console.error('Schedule not started:', item.id, message(error));
      lead.scheduleFailed({ id: item.id, label: labelOf(item.rule), name: scheduleName(item), prompt: item.prompt, projectId: item.projectId, note: message(error) });
    }
  };
  const tickSchedules = (): void => {
    for (const due of schedules.claimDue(new Date(), scheduleBusy)) void runSchedule(due.id, due.at);
  };
  /** A run with what became of it: its conversation's name, latest turn and job, and how both Apps say it (`outcome`). */
  const runView = (run: Run, id = ''): Record<string, unknown> => {
    const conversation = run.conversationId ? store.conversation(run.conversationId) : undefined;
    const last = conversation ? turnsOf(conversation.id).at(-1) : undefined;
    let zone = '';
    try { zone = timeZone(); } catch { /* shown without its first time */ }
    const marks = { ...(run.result === 'checking' && id && checks.waiting(id) ? { waiting: true } : {}), ...(run.firstAt && zone ? { since: shortZonedTime(new Date(run.firstAt), zone) } : {}) };
    const view = !run.conversationId ? { ...run, ...marks } : !conversation ? { ...run, gone: true }
      : { ...run, name: conversation.name, status: last?.status ?? '', error: last?.error ?? '', job: jobs.get(conversation.id)?.state ?? '' };
    return { ...view, outcome: runOutcome(view) };
  };
  /** What the user confirms for `item`: one reading for 领航's card, both Apps' sheets and the command line. */
  const summaryOf = (item: Pick<Schedule, 'projectId' | 'account' | 'prompt' | 'rule' | 'job'> & { check?: string; enabled?: boolean; nextAt?: string; conversationId?: string }): string[] => {
    const found = fleet.workspaceView().projects.find(entry => entry.name === item.projectId);
    const account = item.account ? found?.accounts.find(entry => entry.name === item.account && chatAccount(entry)) : undefined;
    // A zone config.conf names that nobody knows: the list still shows (its problem is reported elsewhere), without a next time.
    let zone = '';
    try { zone = timeZone(); } catch { /* shown as such */ }
    let next = '';
    try { next = item.enabled === false || !zone ? '' : shortZonedTime(item.nextAt ? new Date(item.nextAt) : nextAfter(item.rule, new Date(), zone), zone); } catch { /* a 一次 whose time is over */ }
    return scheduleSummary(item, {
      accountType: account ? accountType(account.type).label : '', keepsFixedRules: account ? AUTO_KEEPS_FIXED_RULES.has(account.type) : true,
      fallbackAccount: found && !item.account ? defaultAccount(found)?.name ?? '' : '', next, zone: zone || '时区设置有问题',
      conversation: item.conversationId ? store.conversation(item.conversationId)?.name ?? '' : '',
    });
  };
  const scheduleView = (item: Schedule, all = false): Record<string, unknown> => {
    const { runs, ...rest } = item;
    const last = runs.at(-1);
    // `recent`: the latest runs, oldest first, as the list marks them (what became of each, in the backend's words).
    const recent = runs.slice(-RECENT_RUNS).map(run => ({ at: run.at, result: run.result, ...(run.manual ? { manual: true } : {}), outcome: runView(run, item.id).outcome }));
    // `name`: how it is shown (its title, else a short stand-in: never the whole prompt).
    // On an existing conversation: its name (`conversationGone` once deleted). A `once`: its time as the workspace's clock reads
    // it (`atLocal`), which an edit form shows and sends back.
    const on = item.conversationId ? store.conversation(item.conversationId) : undefined;
    const extra = {
      ...(item.conversationId ? { conversationName: on?.name ?? '', ...(on ? {} : { conversationGone: true }) } : {}),
      ...(item.rule.kind === 'once' ? { atLocal: localReading(new Date(item.rule.at), zoneOr()) } : {}),
    };
    return { ...rest, ...extra, ...fleet.info(item.hostId??'local'), name: scheduleName(item), label: labelOf(item.rule), busy: scheduleBusy(item), last: last ? runView(last, item.id) : null, recent, summary: summaryOf(item),
      ...(all ? { runs: runs.map(run => runView(run, item.id)).reverse() } : {}) };
  };
  const scheduleOf = (id: string | undefined): Schedule => {
    const item = schedules.get(identifier(id));
    if (!item) throw new HttpError(404, '这个定时不存在');
    return item;
  };
  /** The fields of a create or change request that are present, validated (the account against the project, in `checkedScope`). */
  const scheduleInput = (input: Record<string, unknown>): SchedulePatch => {
    const result: { -readonly [key in keyof SchedulePatch]: SchedulePatch[key] } = {};
    if (input.projectId !== undefined) {
      const found = fleet.workspaceView().projects.find(entry => entry.name === text(input.projectId));
      if (!found || !defaultAccount(found)) throw new HttpError(404, '项目不存在或不支持对话');
      result.projectId = found.name;
    }
    if (input.title !== undefined) {
      try { result.title = parseTitle(input.title); }
      catch (error) { throw new HttpError(400, message(error)); }
    }
    if (input.account !== undefined) result.account = text(input.account).trim();
    if (input.prompt !== undefined) {
      const prompt = text(input.prompt).trim();
      if (!prompt || prompt.length > 60_000) throw new HttpError(400, '写上要做的事');
      result.prompt = prompt;
    }
    if (input.check !== undefined) {
      const check = text(input.check).trim();
      const refused = checkRefused(check);
      if (refused) throw new HttpError(400, refused);
      result.check = check;
    }
    if (input.rule !== undefined) {
      try { result.rule = ruleInput(input.rule, zoneOr()); }
      catch (error) { throw new HttpError(400, error instanceof ScheduleError ? error.message : '不认识的时间规则'); }
    }
    for (const key of ['job', 'enabled'] as const) if (typeof input[key] === 'boolean') result[key] = input[key];
    // 接着某个对话: its project and account are the conversation's.
    const on = text(input.conversation ?? input.conversationId);
    if (on) {
      const conversation = store.conversation(on);
      if (!conversation) throw new HttpError(404, '没有这个对话：' + on);
      Object.assign(result, { conversationId: conversation.id, projectId: conversation.projectId, account: conversation.account ?? '', job: false });
    }
    return result;
  };
  /** A schedule as it would be: its account a chat account of its project (named, or the project's usual one for a new schedule). */
  const checkedScope = <T extends Pick<Schedule, 'projectId' | 'account'>>(item: T, fresh: boolean): T => {
    const found = fleet.workspaceView().projects.find(entry => entry.name === item.projectId);
    if (!found) throw new HttpError(404, '项目不存在或不支持对话');
    if (!item.account) {
      // Only a new schedule picks one: an old one without an account keeps running as before until the user names one.
      if (!fresh) return item;
      const usual = defaultAccount(found);
      if (!usual) throw new HttpError(404, '项目不存在或不支持对话');
      return { ...item, account: usual.name };
    }
    if (!found.accounts.some(entry => entry.name === item.account && chatAccount(entry))) {
      throw new HttpError(400, '项目 ' + item.projectId + ' 里没有能对话的账号 ' + item.account + '，可选：' + found.accounts.filter(chatAccount).map(entry => entry.name).join('、'));
    }
    return item;
  };
  const DRAFT: Pick<Schedule, 'title' | 'conversationId' | 'extended' | 'account' | 'prompt' | 'check' | 'job' | 'enabled' | 'nextAt'> = { title: '', conversationId: '', extended: false, account: '', prompt: '', check: '', job: false, enabled: true, nextAt: '' };
  /**
   * What a create, change or delete would be, changing nothing: the schedule as it would stand, what the user confirms (`summary`),
   * which parts of what it does or may do it changes, and whether it needs the user's confirmation (a new one, a delete, any such part).
   */
  const planSchedule = (change: ScheduleChange): { title: string; summary: string[]; changes: string[]; confirm: boolean; next?: Schedule; patch?: SchedulePatch } => {
    if (change.action === 'remove') {
      const item = scheduleOf(change.id);
      return { title: '删除定时：' + scheduleName(item), summary: summaryOf(item), changes: [], confirm: true };
    }
    const patch = scheduleInput(change.input as Record<string, unknown>);
    if (change.action === 'create') {
      if (!patch.projectId || !patch.prompt || !patch.rule) throw new HttpError(400, '要有项目、要做的事和时间');
      const next = checkedScope({ ...DRAFT, id: '', createdAt: '', runs: [], ...patch, projectId: patch.projectId, prompt: patch.prompt, rule: patch.rule } as Schedule, true);
      const fixed = withPatch(next, {});
      return { title: '新建定时：' + scheduleName(fixed), summary: summaryOf(fixed), changes: [], confirm: true, next: fixed, patch };
    }
    const item = scheduleOf(change.id);
    if (patch.conversationId !== undefined) throw new HttpError(400, '接着哪个对话建好后不能改；要换一个对话就新建一个');
    if (item.conversationId && (['projectId', 'account', 'job'] as const).some(key => patch[key] !== undefined && patch[key] !== item[key])) {
      throw new HttpError(400, '这个定时接着对话「' + (store.conversation(item.conversationId)?.name ?? item.conversationId) + '」，项目、账号跟着对话走，也不开独立分支');
    }
    const next = checkedScope(withPatch(item, patch), false);
    // A 一次 turned on again, or given a new time, must still be ahead.
    if (next.rule.kind === 'once' && next.enabled && (patch.rule !== undefined || (patch.enabled === true && !item.enabled))) {
      try { nextAfter(next.rule, new Date(), zoneOr()); } catch (error) { throw new HttpError(400, message(error)); }
    }
    // A new rule, or turning it on again, counts the next time from now (Schedules.change).
    const counted = patch.rule !== undefined || (patch.enabled === true && !item.enabled) ? { ...next, nextAt: '' } : next;
    const changes = scopeChanges(item, patch);
    return { title: '修改定时：' + scheduleName(next), summary: summaryOf(counted), changes, confirm: changes.length > 0, next, patch };
  };
  /** Does what `planSchedule` checked (checking it again); says what was done, in a line. */
  const applySchedule = (change: ScheduleChange): string => {
    const plan = planSchedule(change);
    if (change.action === 'remove') { schedules.remove(change.id); return '删除了定时「' + plan.title.replace(/^删除定时：/, '') + '」，它开过的对话都还在'; }
    const next = plan.next as Schedule;
    if(change.action==='change' && next.hostId==='history' && next.enabled && next.projectId===scheduleOf(change.id).projectId)
      throw new HttpError(409,'迁入的定时需先核对目标项目，原对话定时需重新创建');
    const bind = () => {
      const target=project(next.projectId);
      return {hostId:hostOf(target),projectUid:target.record.UID};
    };
    if (change.action === 'create') {
      const made = schedules.create({ ...bind(), title: next.title, conversationId: next.conversationId, projectId: next.projectId, account: next.account, prompt: next.prompt, check: next.check, rule: next.rule, job: next.job });
      const where = made.conversationId ? '接着对话「' + (store.conversation(made.conversationId)?.name ?? made.conversationId) + '」' : '项目 ' + made.projectId + '，账号 ' + made.account;
      return '建好了定时「' + scheduleName(made) + '」：' + labelOf(made.rule) + (made.rule.kind === 'once' ? '' : '，下次 ' + shortZonedTime(new Date(made.nextAt), timeZone())) + '，' + where;
    }
    const changed = schedules.change(change.id, {...plan.patch, ...(plan.patch?.projectId && plan.patch.projectId!==scheduleOf(change.id).projectId?bind():{})});
    if (!changed) throw new HttpError(404, '这个定时不存在');
    return '改好了定时「' + scheduleName(changed) + '」：' + labelOf(changed.rule) + (changed.enabled ? '，下次 ' + shortZonedTime(new Date(changed.nextAt), timeZone()) : '，已关') + (plan.changes.length ? '（改了' + plan.changes.join('、') + '）' : '');
  };
  /**
   * 立即跑一次: with what the schedule was confirmed for (its project, account and way of working, the fixed rules asking as on
   * any run); refused while its previous run goes on.
   */
  const runScheduleNow = async (id: string): Promise<{ conversationId: string; item: Schedule }> => {
    const item = scheduleOf(id);
    if (scheduleBusy(item)) throw new HttpError(409, '上一次还在做，等它结束再跑');
    const at = schedules.begin(item.id);
    if (!at) throw new HttpError(404, '这个定时不存在');
    await runSchedule(item.id, at);
    const run = schedules.get(item.id)?.runs.find(entry => entry.at === at);
    // Its check said no, or went wrong: whoever ran it is told here, with the end of what the check printed.
    const printed = run?.check?.output.trim() ? '\n' + run.check.output.trim().split('\n').slice(-5).join('\n') : '';
    if (run?.result === 'held') throw new HttpError(409, '没跑：条件没满足（检查退出 1），没开对话' + printed);
    if (run?.result !== 'started' || !run.conversationId) throw new HttpError(409, (run?.check ? '没跑：' : '没有跑起来：') + (run?.note ?? '') + printed);
    return { conversationId: run.conversationId, item: scheduleOf(id) };
  };
  /** A 定时 as one line for a model (领航's and a conversation's `list_schedules`). */
  const scheduleLine = (item: Schedule): string => {
    const last = scheduleView(item).last as { at: string; outcome: { text: string } } | null;
    const on = item.conversationId ? '，接着对话 [' + (store.conversation(item.conversationId)?.name ?? '已删除') + '](conv:' + item.conversationId + ')' : '';
    return '- ' + item.id + '「' + scheduleName(item) + '」【' + item.projectId + ' · ' + (item.account || '账号没指定') + '】' + labelOf(item.rule) + (item.enabled ? (item.rule.kind === 'once' ? '' : '，下次 ' + shortZonedTime(new Date(item.nextAt), timeZone())) : item.rule.kind === 'once' && item.runs.length ? '，已触发' : '，已关') + on
      + (item.job ? '，独立分支（领航不合并）' : '') + (item.check ? '，先检查：' + item.check.slice(0, 200) : '') + '：' + item.prompt.slice(0, 200) + (last ? '（最近一次：' + last.outcome.text + '）' : '（还没跑过）');
  };
  /**
   * A conversation's own `schedule` / `list_schedules` (agent-tools.ts), done without the user's confirmation (the user
   * asked for that, for work that runs by itself): only 定时 of the turn's project; a new one runs on the turn's own account;
   * the project and account of one are not changed here. A reviewer's turn changes nothing.
   * close_branch: only for the conversation's own open branch the user opened (`Jobs.closeBranch` checks what it says).
   */
  const agentToolCall = async (turn: Turn, name: string, input: Record<string, unknown>): Promise<string> => {
    if (name === 'close_branch') return closeBranch(turn, text(input.how));
    const own = (): Schedule[] => schedules.list().filter(item => item.projectId === turn.projectId);
    if (name === 'list_schedules') return own().map(scheduleLine).join('\n') || '（这个项目还没有定时）';
    if (name !== 'schedule') throw new HttpError(400, '没有这个工具：' + name);
    if (turn.role === 'review') throw new HttpError(403, '复审只看不改，不能管定时');
    for (const key of ['project', 'account', 'conversation']) {
      if (input[key] !== undefined) throw new HttpError(400, '对话里不能设 ' + key + '：定时只在这个项目、用这个对话的账号跑，只能接着这个对话（here）');
    }
    const action = text(input.action);
    const fields = toolFields(input);
    // here: the 定时 goes on this conversation instead of opening a new one each time.
    if (action === 'create' && input.here === true) fields.conversation = turn.conversationId;
    if (action === 'create') {
      if (own().length >= AGENT_SCHEDULE_LIMIT) throw new HttpError(409, '这个项目已经有 ' + AGENT_SCHEDULE_LIMIT + ' 个定时，先删掉不要的再建');
      return applySchedule({ action, input: { ...fields, projectId: turn.projectId, account: turn.account ?? '' } });
    }
    if (action !== 'change' && action !== 'remove') throw new HttpError(400, 'action 只能是 create、change 或 remove');
    const item = schedules.get(text(input.id));
    if (!item || item.projectId !== turn.projectId) throw new HttpError(404, '这个项目里没有定时 ' + text(input.id) + '（list_schedules 列出这个项目的）');
    return applySchedule(action === 'remove' ? { action, id: item.id } : { action, id: item.id, input: fields });
  };
  /** close_branch, by the agent of a conversation working in a branch the user opened: merged (checked in git) or dropped. */
  const closeBranch = async (turn: Turn, how: string): Promise<string> => {
    if (turn.role) throw new HttpError(403, '这一轮不能关分支');
    if (how !== 'merged' && how !== 'drop') throw new HttpError(400, 'how 只能是 merged 或 drop');
    const job = jobs.get(turn.conversationId);
    if (!job || !jobOpen(job) || turn.createdAt < job.createdAt) throw new HttpError(409, '这个对话没有开着的独立分支');
    if (job.owner) throw new HttpError(403, '这个分支归领航的任务管：只提交到分支，合不合、关不关由任务定');
    const closed = await jobCall(() => jobs.closeBranch(project(job.projectId), job, how));
    return (closed.state === 'merged' ? '分支已关：改动已经在 ' + closed.mergedInto + ' 里' : '分支已丢掉') + '，工作目录 ' + job.directory + ' 和分支 ' + job.branch
      + ' 已删除。接下来这个对话回到 ' + containerPath('').replace(/\/$/, '') + ' 里做。';
  };
  const receipts=join(config.stateDirectory,'dispatch','tools');
  runner.onToolCall = (turn, call) => {
    if (!call.expiresAt || !/^[a-zA-Z0-9_-]{1,96}$/.test(call.id)) return;
    const expires=call.expiresAt;
    const receipt=join(receipts,identifier(turn.id)+'-'+call.id+'.json');
    mkdirSync(receipts,{recursive:true,mode:0o700});
    if (existsSync(receipt)) return;
    atomicJSON(receipt,{state:'pending',expires},true);
    void (async () => {
      if (!await runner.waiting(turn,call.id) || !active(turn) || Date.now()>=expires) return;
      atomicJSON(receipt,{state:'executing',expires});
      let answer: { text: string; error: boolean };
      try { answer = { text: await agentToolCall(turn, call.name, call.input), error: false }; }
      catch (error) { answer = { text: message(error), error: true }; }
      atomicJSON(receipt,{state:'completed',expires,answer});
      try { await runner.answerTool(turn, call.id, answer); }
      catch (error) { console.error('Tool answer not delivered:', turn.id, message(error)); }
    })().catch(error=>console.error('Tool call unavailable:',message(error)));
  };
  /** A request's create or change: refused unless `confirmed` where the user's confirmation is needed (`planSchedule`). */
  const confirmedChange = (change: ScheduleChange, input: Record<string, unknown>): void => {
    const plan = planSchedule(change);
    if (plan.confirm && input.confirmed !== true) {
      throw new HttpError(409, change.action === 'create' ? '新建定时要先看过它做什么、能做什么，再确认' : '改了' + plan.changes.join('、') + '，要先看过再确认');
    }
  };

  const uploads = async (conversation:Conversation,value:unknown)=>{
    const p=conversationProject(conversation);
    const remote=hostOf(p)!=='local';
    const paths=attached(value,UPLOAD_PATH,remote?'':join(p.path,'.coderfleet-uploads'),'这个项目里');
    if(remote&&paths.length) await fleet.call(p,'attachments',{files:paths.map(x=>x.split('/').pop())});
    return paths;
  };
  const leadAttachments = (value: unknown): string[] => attached(value, LEAD_UPLOAD_PATH, leadUploads(config.stateDirectory), '在领航里');

  const localRoutes=siteRoutes(workspace,lifecycle,terminals,browsers,usage,helper,()=>store.liveTurns(),defaultAccount,()=>{void leadWorkspace.remove();});
  const routes: [string, RegExp, Handler][] = [
    ...localRoutes,
    ['GET',/^sends\/([\w-]+)$/,async(request,[id])=>sends.get((request as AuthedRequest).device?.id??'owner',identifier(id))],
    ['GET',/^hosts\/([\w-]+)\/requests$/,async(request,[id])=>fleet.requests(identifier(id),(request as AuthedRequest).device?.id??'owner')],
    ['GET',/^hosts$/,async()=>Promise.all(fleet.list().map(async h=>h.id==='local'?{...h,docker:await lifecycle.dockerAvailable()}:h))],
    ['POST',/^hosts\/invites$/,async request=>fleet.invite((await body(request)).name)],
    ['PATCH',/^hosts\/([\w-]+)$/,async(request,[id])=>fleet.rename(identifier(id),(await body(request)).name)],
    ['DELETE',/^hosts\/([\w-]+)$/,async(_request,[id],url)=>fleet.revoke(identifier(id),url.searchParams.get('force')==='true')],
    ['GET', /^health$/, async () => ({ service: 'coderfleet-node', version: 1, build: VERSION, buildId: BUILD_ID, pid: process.pid,
      ...(process.env.CODERFLEET_MANAGED==='1' ? {supervised:process.connected} : {}) })],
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
        workspace, initialized, docker, hosts:fleet.list(), image: docker ? await lifecycle.image() : undefined,
        backend: { build: VERSION, buildId: BUILD_ID, pid: process.pid, host: config.host, port: config.port },
        python: python.value ?? null,
        accountTypes: Object.values(ACCOUNT_TYPES).map(({ id, label, envAuth, apiKeyEnv, envHint, chat, machineHelper }) => ({ id, label, envAuth, apiKeyEnv, envHint, chat, machineHelper })),
        operations: [...lifecycle.recent(),...fleet.recent()],
        timeZone: timeZoneView(), containerLocales: CONTAINER_LOCALES,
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
    ['GET', /^lead-notifications$/, async () => notifications.view()],
    ['PUT', /^lead-notifications$/, async request => notifications.save(await body(request))],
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
      const { accounts, projects } = fleet.workspaceView();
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

    // Phones: pairing, devices and the addresses they can use (main token only)
    ['GET', /^device\/apns$/, async request => apns.status(pushDevice(request))],
    ['PUT', /^device\/apns$/, async request => {
      const id = pushDevice(request);
      const input = await body(request);
      if (!devices.list().some(d => d.id === id)) throw new HttpError(403,'配对已撤销');
      return apns.register(id,input);
    }],
    ['DELETE', /^device\/apns$/, async request => apns.remove(pushDevice(request))],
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
      apns.remove(identifier(id));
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
        const taskNotices = query.length ? [] : taskAlerts(all, latest);
        // What 领航 said unasked (a brief, what a patrol or an alarm turned up): both Apps notify each once, as for a task notice.
        const leadNotices = query.length ? [] : lead.notices();
        // 定时 whose latest run by the clock did not start: both Apps notify each once (notifications.ts, notifications.dart).
        const scheduleFailures = failedSchedules().map(({ item, last }) => {
          // `failedAt`: when it failed, on this service's clock (the phone places its notification by it; '' for older runs).
          return { id: item.id, at: last.at, projectId: item.projectId, label: labelOf(item.rule), name: scheduleName(item), prompt: item.prompt, note: last.note ?? '', failedAt: last.failedAt ?? '' };
        });
        if (!limit && !query.length) {
          const etag = digest([found, scheduleFailures, taskNotices, leadNotices]);
          return etag === since ? undefined : { etag, conversations: found, scheduleFailures, taskNotices, leadNotices, now: new Date().toISOString() };
        }
        // 置顶 first, then 轮到谁, as the Apps section the list: pinned, what waits for the user, what is at work, then the rest by time.
        const ordered = [
          ...found.filter(item => item.pinned),
          ...found.filter(item => !item.pinned && item.turn === 'you'),
          ...found.filter(item => !item.pinned && item.turn === 'ai'),
          ...found.filter(item => !item.pinned && !item.turn),
        ];
        const conversations = (limit ? ordered.slice(0, limit) : ordered).map(item => ({ ...item, preview: preview(latest.get(item.id)) }));
        const etag = digest([conversations, found.length, scheduleFailures, taskNotices, leadNotices]);
        // `now`: this service's clock as it answers (not in the etag): what the Apps place `endedAt` / `waitingSince` against.
        return etag === since ? undefined : { etag, conversations, total: found.length, scheduleFailures, taskNotices, leadNotices, now: new Date().toISOString() };
      }, inboxFeed);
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
      if (project !== null && !fleet.workspaceView().projects.some(item => item.name === project)) throw new HttpError(404, '项目不存在');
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
      if (input.projectUid && input.projectUid !== target.record.UID) throw new HttpError(409,'项目已重建，请刷新');
      const created=newConversation(target, text(input.name));
      sends.record(created.id);
      return created;
    }],
    ['PUT', /^conversations\/([\w-]+)$/, async (request, [id]) => {
      const conversation = store.conversation(identifier(id));
      if (!conversation) throw new HttpError(404, 'Conversation not found');
      const input = await body(request);
      // { archived }: archive or restore (Python PATCH status archived/active); { pinned }: pin or unpin; otherwise { name }.
      if (typeof input.archived === 'boolean') {
        store.setArchived(conversation.id, input.archived);
        return store.conversation(conversation.id);
      }
      if (typeof input.pinned === 'boolean') {
        if (input.pinned && conversation.archived) throw new HttpError(409, '已归档的对话不能置顶，请先取消归档');
        store.setPinned(conversation.id, input.pinned);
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
      if (job && jobOpen(job)) throw new HttpError(409, job.owner ? '这个对话的独立分支归领航的任务管，合并或关掉以后再删除' : '这个对话的独立分支还开着：先在对话里让它合并或丢掉分支，再删除');
      jobs.forgetAll(conversation.id);
      for (const item of followUps.list(conversation.id)) followUps.remove(conversation.id, item.id);
      // 定时 that went on it cannot run any more.
      schedules.removeForConversation(conversation.id);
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
        const queued = followUps.list(conversationId).map(publicFollowUp);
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
      }, turnFeed);
      return result ?? { etag: since, unchanged: true };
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
    // Forks a conversation (Claude, Codex, Antigravity, Grok) at a finished turn into a new conversation.
    ['POST', /^conversations\/([\w-]+)\/fork$/, async (request, [id]) => {
      const source = store.conversation(identifier(id));
      if (!source) throw new HttpError(404, 'Conversation not found');
      const input = await body(request);
      const turn = store.turn(identifier(input.turnId));
      if (!turn) throw new HttpError(404, '找不到这轮回答');
      let log = '';
      try { log = readFileSync(store.logPath(turn.id), 'utf8'); } catch { /* checked below */ }
      try {
        const site=conversationProject(source);
        const remote=hostOf(site)!=='local';
        if (remote && source.type === 'claude') await fleet.call(site,'checkTranscript',{session:turn.sessionId,uuid:checkpoint(turn,log)});
        const child = forkOf(workspace, source, turnsOf(source.id), turn, log, randomUUID().replaceAll('-', '').slice(0, 12), text(input.name), remote);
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
      return sendMessage(conversation, { prompt: text(input.prompt).trim(), model: text(input.model).trim(), effort: text(input.effort).trim(), images: await uploads(conversation,input.images), auto: input.auto === true, job: input.job === true });
    }],
    // 在独立分支上做: the job of a conversation and what it changed.
    ['GET', /^jobs$/, async () => jobs.list().map(job => ({ ...job, ...fleet.info(job.hostId??'local'), conversation: store.conversation(job.conversationId)?.name ?? '' }))],
    ['GET', /^projects\/([\w.-]+)\/job-support$/, async (_request, [name], url) => {
      const named = url.searchParams.get('account');
      const target = named === null ? chatProject(name as string) ?? project(name as string) : chatProject(name as string, named);
      if (!target) throw new HttpError(404, '项目里没有这个账号，或它不支持对话');
      if (target.account.type === 'droid') return { supported: false, reason: 'Droid 只支持只读分析和复审' };
      return jobs.support(target);
    }],
    ['GET', /^conversations\/([\w-]+)\/job$/, async (_request, [id]) => {
      const job = jobs.get(identifier(id));
      // (Only where the branch work is and how it closed: a branch of 领航's task is merged by the task's one card.)
      return { job: job ?? null, earlier: jobs.earlier(identifier(id)) };
    }],
    ['GET', /^conversations\/([\w-]+)\/job\/changes$/, async (_request, [id]) => {
      const { job, target } = jobOf(id as string);
      return jobCall(() => jobs.changes(target, job));
    }],
    // 定时: things started by the clock, each run in a new conversation; the App and the phone alike (DEVICE_ROUTES).
    ['GET', /^schedules$/, async () => schedules.list().map(item => scheduleView(item))],
    ['GET', /^schedules\/([\w-]+)$/, async (_request, [id]) => scheduleView(scheduleOf(id), true)],
    // Before saving: how the rule reads and when it next falls (the sheet's 下次 line), and, given the rest (and `id` for a change),
    // what the user confirms: `summary`, the parts of what it does or may do that change, and whether 确认并保存 is needed.
    ['POST', /^schedules\/preview$/, async request => {
      const input = await body(request);
      const { rule } = scheduleInput({ rule: input.rule });
      if (!rule && input.id === undefined) throw new HttpError(400, '不认识的时间规则');
      const base = rule ? { label: labelOf(rule), nextAt: nextAfter(rule, new Date(), timeZone()).toISOString() } : {};
      if (input.id === undefined && input.projectId === undefined && input.conversation === undefined) return base;
      const fields = Object.fromEntries(['title', 'conversation', 'projectId', 'account', 'prompt', 'check', 'rule', 'job', 'enabled'].filter(key => input[key] !== undefined).map(key => [key, input[key]]));
      // A sheet being filled in: what is not written yet reads as such, and is checked when it is saved.
      const unwritten = input.id === undefined && !text(fields.prompt).trim();
      if (unwritten) fields.prompt = '（还没写）';
      const plan = planSchedule(input.id === undefined ? { action: 'create', input: fields } : { action: 'change', id: text(input.id), input: fields });
      // `name`: how it would be shown (the sheet's title field says it when it is left empty).
      return { ...base, ...(plan.next && !unwritten ? { name: scheduleName(plan.next) } : {}), summary: plan.summary, changes: plan.changes, confirm: plan.confirm, checkHint: CHECK_HINT };
    }],
    // Created only with `confirmed` (the user saw the summary); a change of what it does or may do likewise.
    ['POST', /^schedules$/, async request => {
      const input = await body(request);
      const change: ScheduleChange = { action: 'create', input };
      confirmedChange(change, input);
      applySchedule(change);
      return scheduleView(schedules.list().at(-1) as Schedule);
    }],
    ['PUT', /^schedules\/([\w-]+)$/, async (request, [id]) => {
      const input = await body(request);
      const change: ScheduleChange = { action: 'change', id: scheduleOf(id).id, input };
      confirmedChange(change, input);
      applySchedule(change);
      return scheduleView(scheduleOf(id));
    }],
    // Both Apps ask before they delete.
    ['DELETE', /^schedules\/([\w-]+)$/, async (_request, [id]) => { applySchedule({ action: 'remove', id: scheduleOf(id).id }); return { removed: true }; }],
    // 立即跑一次: starts a run now, as confirmed; the next time by the clock stays as it is.
    ['POST', /^schedules\/([\w-]+)\/run$/, async (_request, [id]) => {
      const { conversationId, item } = await runScheduleNow(id as string);
      return { conversationId, schedule: scheduleView(item) };
    }],
    ['GET', /^conversations\/([\w-]+)\/follow-ups$/, async (_request, [id]) => followUps.list(identifier(id)).map(publicFollowUp)],
    ['DELETE', /^conversations\/([\w-]+)\/follow-ups\/([\w-]+)$/, async (_request, [id, item]) => {
      const key = identifier(id), queueId = identifier(item);
      if (turnsOf(key).some(t => t.instruction?.queueId === queueId)) throw new HttpError(409, '这条消息已经开始执行');
      if (!followUps.remove(key, queueId)) throw new HttpError(404, '这条消息已经发出');
      lead.relayEnded(key, queueId, '已撤回');
      turnFeed.change();
      invalidate();
      return { removed: true };
    }],
    ['GET', /^turns\/([\w-]+)\/tools\/(.+)$/, async (_request, [id, toolId]) => {
      const turn = store.turn(identifier(id));
      const tool = turn?.tools.find(item => item.id === decodeURIComponent(toolId as string));
      if (!tool) throw new HttpError(404, '找不到这次工具调用');
      return { id: tool.id, title: tool.title, status: tool.status, input: tool.input ?? {}, output: tool.output ?? '', images: toolImages(turn?.id as string, tool.id) };
    }],
    // A file the answer offered with a CF_SEND marker; a phone reaches no other project file.
    ['GET', /^turns\/([\w-]+)\/files$/, async (_request, [id], url) => {
      const turn = store.turn(identifier(id));
      if (!turn) throw new HttpError(404, '找不到这一轮');
      const answer = [turn.answer, ...(turn.blocks ?? []).map(block => block.kind === 'text' ? block.text : '')].join('\n');
      const p=requireSite(project(turn.projectId),turn);
      const dl = isDownload(url);
      if(hostOf(p)!=='local') return fleet.call(p,'sent',{answer,path:url.searchParams.get('path'),download:dl,preview:dl?false:previewMode(url),page:url.searchParams.get('page')});
      return fileCall(() => sentFile(p.path, answer, url.searchParams.get('path') ?? '', dl ? 'download' : previewMode(url)));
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
    ['POST', /^lead\/board$/, async request => leadCall(async () => {
      const input = await body(request);
      const device=(request as AuthedRequest).device;
      if (input.action==='source.bind' && device && device.access!=='full')
        throw new HttpError(403,'请在电脑上关联外部来源');
      if (['takeover','delegate'].includes(text(input.action)) && !text(input.control))
        throw new HttpError(409,'请刷新后再更换任务接管人');
      // Stopping running turns, checking workspace changes, committing and verifying untouched retry branches require async work.
      const action = text(input.action);
      if (action === 'done') {
        const result = await lead.finishTask(text(input.id), input.checkCommit === true);
        return { id: result.id, ...(result.commitPrompt ? { commitPrompt: result.commitPrompt } : {}), ...lead.view() };
      }
      if (action === 'commit') {
        const id = await lead.commitTask(text(input.id), text(input.conversation), text(input.note));
        return { id, ...lead.view() };
      }
      const id = action.startsWith('source.') ? await lead.sourceAction(input)
        : action === 'stop' ? await lead.stopTask(text(input.id))
        : action === 'recover' ? await lead.recoverAttempts(text(input.id), text(input.version)) : lead.boardAction(input);
      return { id, ...lead.view() };
    })],
    ['GET', /^lead$/, async () => lead.view()],
    // Older lines of the thread than the page shows, a page at a time (`before`: the id of the oldest one it has).
    ['GET', /^lead\/earlier$/, async (_request, _params, url) => leadCall(async () => lead.earlier(url.searchParams.get('before') ?? '', url.searchParams.get('channel') ?? ''))],
    ['GET', /^lead\/changes$/, async (request, _params, url) => {
      const since = url.searchParams.get('since') ?? '';
      const result = await waitFor(request, url, () => {
        const view = lead.view();
        const etag = digest(view);
        return etag === since ? undefined : { etag, ...view };
      }, leadFeed);
      return result ?? { etag: since, unchanged: true };
    }],
    ['POST', /^lead\/messages$/, async request => leadCall(async () => {
      const input = await body(request);
      return { item: lead.say(text(input.text), leadAttachments(input.attachments), { channel: text(input.channel) || undefined }) };
    })],
    // { run }: 停止 for the run the view named; `stopped: false` when that one is already over.
    ['POST', /^lead\/stop$/, async request => leadCall(async () => ({ stopped: lead.stop(text((await body(request)).run)) }))],
    // Words said while 领航 answers and not read yet: { to: 'steer' } puts them into the run going on (插话), { to: 'queue' } has
    // them wait for a run of their own (排队); DELETE takes them back and answers their text, to edit and send again.
    ['POST', /^lead\/messages\/([\w-]+)\/route$/, async (request, [id]) => leadCall(async () => {
      const to = text((await body(request)).to);
      if (to !== 'steer' && to !== 'queue') throw new HttpError(400, 'Invalid route');
      return { item: to === 'steer' ? lead.steerWords(identifier(id)) : await lead.queueWords(identifier(id)) };
    })],
    ['DELETE', /^lead\/messages\/([\w-]+)$/, async (_request, [id]) => leadCall(async () => lead.withdrawWords(identifier(id)))],
    // Files for 领航, which belongs to no project: kept in the backend's state directory until handed to a conversation.
    ['POST', /^lead\/uploads$/, async (request, _params, url) => {
      const { file, ...saved } = await saveUpload(request, url, leadUploads(config.stateDirectory));
      return { path: LEAD_UPLOADS + file, ...saved };
    }],
    ['GET', /^lead\/uploads\/([a-f0-9]{16}(?:[-.%][^/]*)?)$/i, async (_request, [encoded], url) => readUpload(leadUploads(config.stateDirectory), encoded as string, url)],
    // What 领航 wrote in its own directory (its 工作间's /lead): a directory's entries, or a text file. Read only, and nothing outside it.
    // (`preview`, `raw`: a file as the Apps' file views take one, to show an image too or to save a copy: what a task's 成果 opens with.)
    ['GET', /^lead\/files$/, async (_request, _params, url) => fileCall(() => homeFile(leadHome(config.stateDirectory), url.searchParams.get('path') ?? '',
      isDownload(url) ? 'download' : url.searchParams.has('raw') ? 'raw' : url.searchParams.has('preview') ? 'preview' : undefined))],
    // A task's archive (统一交付): the screenshots and verification records a delivery job sent, kept after its worktree is gone.
    // Only files its manifest lists (lead-archive.ts), as the Apps' file views take one (`preview`, else `raw` / `download`).
    ['GET', /^lead\/archive$/, async (_request, _params, url) => {
      const root = archiveRoot(join(config.stateDirectory, 'lead'));
      let name: string;
      try { name = archivedName(root, url.searchParams.get('path') ?? ''); } catch (error) { throw new HttpError(404, message(error)); }
      return fileCall(() => homeFile(root, name, isDownload(url) ? 'download' : url.searchParams.has('raw') ? 'raw' : 'preview'));
    }],
    ['POST', /^lead\/ui\/live$/, async request => leadCall(async () => lead.resolveLiveUi(await body(request)))],
    ['POST', /^lead\/asks\/([\w-]+)$/, async (request, [id]) => leadCall(async () => {
      const input = await body(request);
      const result = await lead.answerAsk(identifier(id), { answer: text(input.answer), answers: Object.fromEntries(Object.entries(record(input.answers)).map(([question, value]) => [question, text(value)])), attachments: leadAttachments(input.attachments), follow: input.follow === true, rule: input.rule === true });
      return { accepted: true, ...(result === 'processed' ? {alreadyProcessed:true} : {}) };
    })],
    // { conversation, reminder }: 我知道了 on a reminder the list showed (its `reminder`); refused when it no longer is the current one.
    ['POST', /^lead\/dismiss$/, async request => leadCall(async () => {
      const input = await body(request);
      lead.dismiss(text(input.conversation), text(input.reminder));
      return { dismissed: true };
    })],
    ['POST', /^lead\/undo\/([\w-]+)$/, async (_request, [id]) => leadCall(async () => { await lead.undo(identifier(id)); return { accepted: true }; })],
    // { ids, rule? }: 这几件都按建议办, the cards whose `advised` is set. Answers which were answered (`done`) and which were left, with why (`left`).
    ['POST', /^lead\/follow$/, async request => leadCall(async () => {
      const input = await body(request);
      const list = (value: unknown): string[] => Array.isArray(value) ? value.map(text).filter(Boolean).slice(0, 100) : [];
      // (`rule`: the cards whose tick is on; each takes it along as its own button would.)
      return lead.followAll(list(input.ids), list(input.rule));
    })],
    // Outside tools (the view's `tools`): connect one (`add`), or `refresh` / `enable` it, from the App only; tiers and taking one back also here.
    ['POST', /^lead\/tools$/, async request => leadCall(async () => {
      const input = await body(request);
      if (input.action === 'add') await lead.addServer(input);
      else await lead.changeServer({ action: text(input.action), id: text(input.id), tool: text(input.tool), tier: input.tier });
      return lead.view();
    })],
    // What the phone may do with outside tools: change a tool's tier, switch a server off, or take it away; never connect or switch one on.
    ['POST', /^lead\/tools\/revoke$/, async request => leadCall(async () => {
      const input = await body(request);
      if (input.action !== 'tier' && input.action !== 'disable' && input.action !== 'remove') throw new LeadError('手机上只能改档位、停用或删除外部工具');
      await lead.changeServer({ action: text(input.action), id: text(input.id), tool: text(input.tool), tier: input.tier });
      return lead.view();
    })],
    // 规矩、记忆、打法: the three texts 领航 goes by (lead-files.ts), whole, each with the `version` a save is checked against.
    ['GET', /^lead\/knowledge$/, async () => lead.knowledge()],
    ['POST', /^lead\/recall$/, async request => leadCall(async () => lead.recollections(await body(request)))],
    ['POST', /^lead\/recall\/review$/, async request => leadCall(async () => {
      lead.reviewRecollection(await body(request));
      return lead.knowledge();
    })],
    ['POST', /^lead\/memories\/([a-f0-9-]+)\/changes$/, async (request,[id]) => leadCall(async () => {
      const input = await body(request);
      if (!id || typeof input.base !== 'string' || typeof input.action !== 'string') throw new HttpError(400,'无效的记忆变更');
      lead.changeMemory(id,{base:input.base,action:input.action,text:text(input.text),until:text(input.until)});
      return lead.knowledge();
    })],
    // { text, base }: the user saves 规矩 or 记忆 whole. `base`: the version they edited; refused (409, in words) when it changed meanwhile.
    ['PUT', /^lead\/knowledge\/(rules|memory)$/, async (request, [kind]) => leadCall(async () => {
      const input = await body(request);
      if (typeof input.text !== 'string' || typeof input.base !== 'string') throw new HttpError(400, 'Invalid text');
      lead.saveKnowledge(kind as 'rules' | 'memory', { text: input.text, base: input.base });
      return lead.knowledge();
    })],
    // { slug, text, base, remove? }: a playbook saved (`slug` '' and `base` '': a new one, named by its first heading) or deleted.
    ['PUT', /^lead\/knowledge\/playbook$/, async request => leadCall(async () => {
      const input = await body(request);
      if (typeof input.text !== 'string' || typeof input.base !== 'string') throw new HttpError(400, 'Invalid text');
      lead.savePlaybook({ slug: text(input.slug), text: input.text, base: input.base, remove: input.remove === true });
      return lead.knowledge();
    })],
    // 记住？ (the view's `remembering`): { action } `save` adds its line to 记忆 or 规矩, `skip` waves it off.
    ['POST', /^lead\/remember\/([\w-]+)$/, async (request, [id]) => leadCall(async () => {
      lead.settleRemember(identifier(id), { action: text((await body(request)).action) });
      return lead.view();
    })],
    // A project's merge limits go back to the default (the view's `limits` lists the raised ones).
    ['DELETE', /^lead\/limits\/([\w.-]+)$/, async (_request, [project]) => leadCall(async () => { lead.resetLimits(project as string); return lead.view(); })],
    // { enabled }: 领航 starts or stops handling things; { follow } on a conversation: 领航在跟 / 我自己来.
    ['PUT', /^lead\/settings$/, async request => leadCall(async () => {
      const input = await body(request);
      if (typeof input.enabled !== 'boolean') throw new HttpError(400, 'Invalid setting');
      lead.setEnabled(input.enabled);
      return lead.view();
    })],
    // { model }: which model 领航 judges with ('' = the first one); { thinking }: how much it thinks before it answers
    // (off, low, medium, high); { spendCap }: the most it may cost in a day, in USD (0 = no cap); { patrol }: whether it looks
    // over the tasks by itself every few minutes; { briefAt }: when its daily brief is written (`HH:MM` in the workspace's zone,
    // '' = never); { busyEnter }: what Enter does while 领航 answers ('steer' 插话 or 'queue' 排队). The App and the phone both
    // set them; a call may set any of them.
    ['PUT', /^lead\/model$/, async request => leadCall(async () => {
      const input = await body(request);
      if (!['model', 'thinking', 'spendCap', 'patrol', 'briefAt', 'busyEnter'].some(key => key in input)) throw new HttpError(400, 'Invalid setting');
      if ('busyEnter' in input && input.busyEnter !== 'steer' && input.busyEnter !== 'queue') throw new HttpError(400, 'Invalid setting');
      // All are looked at before any is kept: a call that names a wrong one changes nothing.
      if ('thinking' in input && !thinkingOf(input.thinking)) throw new HttpError(400, THINKING_SAID);
      if ('spendCap' in input) { try { spendCapOf(input.spendCap); } catch (error) { throw new HttpError(400, message(error)); } }
      if ('patrol' in input && typeof input.patrol !== 'boolean') throw new HttpError(400, 'Invalid setting');
      if ('briefAt' in input && briefTime(input.briefAt) === undefined) throw new HttpError(400, BRIEF_SAID);
      if ('model' in input) setModelUse(workspace, 'lead', text(input.model).trim());
      if ('thinking' in input) lead.setThinking(input.thinking);
      if ('spendCap' in input) lead.setSpendCap(input.spendCap);
      if ('patrol' in input) lead.setPatrol(input.patrol);
      if ('briefAt' in input) lead.setBriefAt(input.briefAt);
      if ('busyEnter' in input) lead.setBusyEnter(input.busyEnter);
      return lead.view();
    })],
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
          if(request.method==='POST' && request.url==='/v1/hosts/join' && header.startsWith('Bearer ')){
            const result=fleet.redeem(header.slice(7));
            if(result){failedAuth.clear(address);reply(request,response,201,result);return;}
          }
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
        const create=method==='POST'&&(path==='accounts'||path==='projects');
        const sending=method==='POST' && /^conversations(?:\/[\w-]+\/turns)?$/.test(path);
        const input=create||sending?await body(request):{};
        if(create||sending) inputs.set(request,input);
        delete request.headers['x-site-uid'];
        const deviceId=device?.id??'owner';
        const host=create && input.hostId!==undefined ? identifier(input.hostId)
          :fleet.find(method,path,deviceId,url.searchParams.get('hostId')??undefined);
        if(create && host==='local' && fleet.enabled) fleet.reserve(path as 'accounts'|'projects',text(input.name).trim(),host);
        if(method==='DELETE' && path.startsWith('projects/') && jobs.list().some(j=>j.projectId===match[1] && jobOpen(j)))
          throw new HttpError(409,'请先处理项目的独立分支');
        let result:unknown;
        if(host==='local') {
          const run=async()=>handler(request,match.slice(1),url);
          result=sending?await sends.send(deviceId,path,input,run,receipt=>{
            const id=identifier(receipt.id);
            if (path==='conversations') return store.conversation(id)??{id,deleted:true};
            if (receipt.delivered==='queued') {
              const queued=followUps.list(identifier(match[1])).find(item=>item.id===id);
              return {delivered:'queued',followUp:queued?publicFollowUp(queued):{id}};
            }
            const turn=store.turn(id);
            return {delivered:receipt.delivered,turn:turn?publicTurn(turn):{id}};
          }):await run();
          if(method==='GET' && path==='operations' && Array.isArray(result)) result=[...result,...await fleet.liveOperations()];
          if(method==='GET' && (path==='accounts'||path==='projects') && Array.isArray(result)){
            const remote=fleet.views(path);
            if(path==='projects') for(const view of remote) {
              const target=project(text(record(view).id));
              Object.assign(view,{defaultAccount:defaultAccount(target)?.name??''});
            }
            result=[...result.map(item=>({...item,...fleet.info('local')})),...remote];
          }
        } else {
          if(path.endsWith('/uploads') && method==='POST'){
            const target=requireSite(project(identifier(match[1])));
            const temp=mkdtempSync(join(config.stateDirectory,'upload-'));
            try {
              const {file,...saved}=await saveUpload(request,url,temp);
              result={...saved,path:await transfer(fleet,target,file,join(temp,file))};
            } finally {rmSync(temp,{recursive:true,force:true});}
          } else result=await fleet.site(host,deviceId,method,path+url.search,method==='GET'?{}:await body(request));
        }
        if (method !== 'GET' && !path.startsWith('browsers/')) {
          invalidate();
          turnFeed.change();
          if (/^lead\/(board|asks|follow|model|limits)(\/|$)/.test(path)) lead.changed();
        }
        if((host!=='local' || path.startsWith('turns/')) && record(result).streamKey){
          const source=path.startsWith('turns/')?hostOf(project(store.turn(identifier(match[1]))!.projectId)):host;
          const download=result as Download;
          if (download.download) {
            await streamRemote(fleet, source, download, response);
            return;
          }
          const dir=mkdtempSync(join(config.stateDirectory,'preview-'));
          response.once('close',()=>rmSync(dir,{recursive:true,force:true}));
          await receive(fleet,source,download,join(dir,'content'),MAX_UPLOAD);
          result=new VideoStream(join(dir,'content'),download.size,download.mime||'application/octet-stream');
        }
        if (result instanceof PdfFile) result = await result.render(url.searchParams.get('page'));
        if (result instanceof VideoStream) { result.send(response, request.headers.range); return; }
        if (result instanceof FileStream) { result.send(response); return; }
        reply(request, response, request.method === 'POST' && /^(accounts|accounts\/[\w-]+\/providers|projects|conversations|schedules)$/.test(path) ? 201 : 200, result);
        return;
      }
      throw new HttpError(404, 'Unknown API endpoint');
    } catch (error) {
      if(error instanceof SiteError) reply(request,response,error.status,{error:error.message,code:error.code});
      else if(error instanceof Uncertain) reply(request,response,409,{error:error.message,code:'UNCERTAIN'});
      else if (error instanceof HttpError) reply(request, response, error.status, { error: error.message });
      else if (error instanceof WorkspaceError) reply(request, response, 400, { error: error.message });
      else if (message(error) === 'Invalid identifier') reply(request, response, 400, { error: 'Invalid identifier' });
      else {
        console.error('Request failed:', message(error));
        reply(request, response, 500, { error: message(error) || 'Backend request failed' });
      }
    }
  });
  fleet.listen(server);
  // Upgraded sockets are not closed by http.Server.closeAllConnections().
  const close=server.close.bind(server);
  server.close=(cb)=>{fleet.close();return close(cb);};
  // Follows every active turn; after a restart this resumes from the saved log offsets.
  let titlesTicked = 0;
  let branchesChecked = 0;
  let schedulesTicked = 0;
  let helperSynced = 0;
  const timer = setInterval(() => {
    for (const turn of store.liveTurns()) if (active(turn)) void runner.tick(turn);
    void drainFollowUps();
    // Open branches, once a minute: merged or gone by the facts (`settleJob`).
    if (Date.now() - branchesChecked > (options.branchCheckMs ?? 60_000)) {
      branchesChecked = Date.now();
      for (const job of jobs.list()) if (jobOpen(job)) void settleJob(job.conversationId);
    }
    if (Date.now() - schedulesTicked > 5_000) {
      schedulesTicked = Date.now();
      try { tickSchedules(); } catch (error) { console.error('Schedules not checked:', message(error)); }
    }
    if (Date.now() - titlesTicked > 1_000) {
      titlesTicked = Date.now(); titles.tick();
    }
    try { lead.tick(); } catch (error) { console.error('Lead scan failed:', message(error)); }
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
  server.once('close', () => { lead.closeRecall(); notifications.close(); inboxFeed.close(); leadFeed.close(); turnFeed.close(); clearInterval(timer); clearInterval(usageTimer); updates.stop(); searchIndex.close(); terminals.shutdown(); browsers.shutdown(); });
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
  const { logInstance:_instance, launchPending:_pending, resumeId: _resume, controlToken: _token, logOffset: _offset, launchedAt: _launched, cancelRequested: _cancel,
    heldMessages, instruction: _instruction, messageStarted: _started, forkAt: _forkAt, forkPoint: _forkPoint, ...visible } = turn;
  const parents = new Set(turn.tools.map(tool => tool.parent).filter((parent): parent is string => Boolean(parent)));
  return {
    ...visible,
    // A message sent mid-turn shows at the end until the agent's next message starts.
    blocks: [...(turn.blocks ?? []), ...(heldMessages ?? [])],
    ...(turn.cancelRequested && active(turn) ? { stopping: true } : {}),
    tools: turn.tools.map(({ input, output, ...tool }) => ({
      ...tool,
      ...describeTool({ ...tool, input }, parents.has(tool.id)),
      hasDetail: Boolean(output) || Object.keys(record(input)).length > 0,
    })),
  };
}
