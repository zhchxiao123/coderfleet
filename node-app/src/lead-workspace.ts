// 领航's 工作间: one long-lived container of 领航's own, where it looks at every project's code, changes and git history with
// ordinary commands and writes files of its own (summaries, comparisons, reports). What it cannot do there is the container's
// doing, not a reading of its commands:
//   - every project's directory is mounted read-only, at /projects/<project id>: nothing of a project can be changed there;
//   - no network at all (`--network none`): what is read there cannot be sent anywhere;
//   - no account: nothing of the workspace (accounts/, the conf files with their keys), of the backend's state or of an
//     account's key file is mounted, no CLI sign-in, no proxy settings, no Docker socket. A project whose directory holds one
//     of those, or lies in one, is left out (`workspaceMounts`);
//   - of 领航's home (<stateDirectory>/lead/home, /lead inside) it can write two directories only, /lead/deliverables (what
//     it hands over) and /lead/work (its own notes and scratch): the home itself is mounted read-only with those two mounted
//     over it, so the texts the user decides (lead-files.ts: rules.md, memory.md, playbooks/) are read there and never
//     changed there, whether they exist yet or not. Those are written by the backend alone, on the user's say;
//   - the root file system is read-only, /tmp is in memory; no capabilities, no new privileges; it runs as the backend's
//     own user, so what it writes is the owner's.
// On top of that, the projects' real secret files (fixed-rules.ts `secretPath`: .env, keys, credentials…) are covered with an
// empty file when the container is made, and the tools refuse a path or a command that names one (`secretRefusal`,
// `commandRefusal`): what a conversation's turn would have to ask the user for is not done here at all.
//
// It is run with `docker run`, not from docker-compose.yml: that file is generated from the conf files for the projects'
// containers and their relay, and nothing of it (an account, a network, a relay) is this container's. The image is the
// workspace's own (the one projects run on by default, and 领航工具): it has git, ripgrep and the usual shell tools, and is on
// the machine already whenever a project has run. It is made on first use and made again when the set of projects changes.
//
// `LeadWorkspace` is the seam 领航 reaches it through (lead.ts `LeadHost.workspace`): the backend gives `Workspace`, tests a
// stand-in that runs on a directory of their own.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, realpathSync, statSync } from 'node:fs';
import { join, posix, sep } from 'node:path';
import { promisify } from 'node:util';
import { localeExecArgs, quote } from './docker.js';
import { downloadFile, FileAccessError, FileStream, listFiles, previewFile, rawFile, resolveInside, type FileEntry, type Preview } from './files.js';
import { secretPath, serious } from './fixed-rules.js';
import { secretFiles } from './schedule-check.js';

const run = promisify(execFile);

export const WORKSPACE_CONTAINER = 'coderfleet-lead-workspace';
/** 领航's home and the projects, as paths inside the 工作间. */
export const WORKSPACE_HOME = '/lead';
export const WORKSPACE_PROJECTS = '/projects';
/**
 * The directories of its home the 工作间 can write (`workspaceArgs` mounts nothing else writable): what it hands over (a
 * task's under deliverables/<task id>/), and its own notes and scratch.
 */
export const WORKSPACE_WRITABLE = ['deliverables', 'work'] as const;
const writable = (): string => WORKSPACE_WRITABLE.map(name => WORKSPACE_HOME + '/' + name + '/').join(' 和 ');
/** The container's label: what it was made from (`signature`); another one, and it is made again. */
export const WORKSPACE_LABEL = 'coderfleet.lead-workspace';
/** The tools the model gets on it (lead-engine.ts `workspaceTools`). */
export const WORKSPACE_TOOLS = ['read', 'ls', 'grep', 'find', 'bash', 'write'] as const;
/** How long a command may run when its caller names no time, and the most it may name. */
const EXEC_TIMEOUT = 120_000;
const EXEC_TIMEOUT_MOST = 600_000;
/** How long a check that the container runs is trusted. */
const READY_TTL = 5_000;
/** How long a project's secret files, once looked for, are taken as they are (a walk of a big project takes seconds). */
const SECRETS_TTL = 60_000;
/** Counted up when `workspaceArgs` changes what a container is made as: one made before is then made again. */
const MADE_AS = 2;

/** 领航's home on this machine: its own files (rules, memory, playbooks, deliverables), /lead in the 工作间. */
export const leadHome = (stateDirectory: string): string => join(stateDirectory, 'lead', 'home');
/** Where a project is in the 工作间. */
export const projectPath = (projectId: string): string => WORKSPACE_PROJECTS + '/' + projectId;

/** A stand-alone project lookup is a read, never a command or a change to a task's requirements.
 * Leave compound requests (e.g. "看目录并分析代码") to the normal session with its tools. */
export interface ProjectLookup { tool: 'ls' | 'read'; relative: string; absolute?: boolean }
export function projectLookup(words: string): ProjectLookup | undefined {
  const raw = words.trim();
  const command = /^\/(ls|read)(?:\s+([\s\S]*))?$/.exec(raw) ?? /^(ls)\s+(\/projects\/[^\s;&|]+)$/.exec(raw);
  if (command) {
    const tool = command[1] === 'read' ? 'read' : 'ls';
    const path = (command[2] ?? '').replace(/^\/projects\//, '');
    return { tool, absolute: command[2]?.startsWith('/'), relative: tool === 'ls' ? path.replace(/\/$/, '') : path };
  }
  const project = /^(?:请|帮我|请帮我)?(?:列出|查看|看看|列一下)\s*([\w-]+)\s*项目(?:的)?(?:当前|现在)?(?:磁盘上)?(?:的)?(?:根)?目录(?:结构|列表)?[。？！?!]?$/.exec(raw);
  if (project?.[1]) return { tool: 'ls', relative: project[1] };
  const file = /^(?:请|帮我|请帮我)?(?:读取|读一下|查看文件)\s+(?:\/projects\/)?([\w.-]+\/[\w.\-/]+)[。]?$/.exec(raw);
  return file?.[1] ? { tool: 'read', absolute: raw.includes('/projects/'), relative: file[1] } : undefined;
}

export const workspaceProject = (path: string): string | undefined => /^\/projects\/([\w.-]+)(?:\/|$)/.exec(path)?.[1];

interface ProjectBinding { readonly hostId: string; readonly projectUid?: string }
export interface WorkspaceExec {
  readonly binding?: ProjectBinding;
  readonly sourcePath?:string;
  /** A directory inside the 工作间; its home when not given. */
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** What the command printed (stdout). */
  onData?(chunk: Buffer): void;
  /** What it printed on stderr; not given, that goes to `onData` too, in the order it came. */
  onError?(chunk: Buffer): void;
  /** Written to its stdin. */
  readonly stdin?: string;
}
/** `stopped`: it did not end by itself (`exitCode` is then null). */
export interface WorkspaceResult { readonly exitCode: number | null; readonly stopped?: 'timeout' | 'aborted' }
/** What is in the 工作间: the projects mounted, and those left out with the reason. */
export interface WorkspaceState {
  readonly projects: readonly string[];
  readonly left: readonly { readonly id: string; readonly why: string }[];
  /** Remote mounts are checked lazily on their host, never on the control plane. */
  readonly remote?: readonly string[];
  readonly localError?: string;
  /** Bound once for this run. A same-named replacement is never a substitute. */
  readonly files?: {
    list(project: string, relative: string): Promise<readonly FileEntry[]>;
    read(project: string, relative: string): Promise<Buffer | undefined>;
  };
  /** A fresh, read-only project analysis cannot access home, other projects or shell. */
  readonly inspection?: string;
  readonly allowed?: readonly string[];
  readonly bindings?: ReadonlyMap<string, ProjectBinding>;
}
export interface WorkspaceRun {
  readonly box: LeadWorkspace;
  readonly cwd: string;
  /** Base for relative project lookups and commands. Writes still resolve from cwd. */
  readonly fileBase?: string;
  readonly state?: WorkspaceState;
}
export interface LeadWorkspace {
  /** Makes sure it runs (made, or made again, when it has to be). Throws a `WorkspaceDown` when it cannot. */
  start(): Promise<WorkspaceState>;
  /** Runs a bash command in it. */
  exec(command: string, options?: WorkspaceExec): Promise<WorkspaceResult>;
}
/** The 工作间 cannot be used; the message says why in the user's words. */
export class WorkspaceDown extends Error {}

export interface ProjectDirectory { readonly id: string; readonly path: string }

const real = (path: string): string | undefined => { try { return realpathSync(path); } catch { return undefined; } };
const within = (inner: string, outer: string): boolean => inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);

/**
 * The projects that go into the 工作间, by their real directories. Left out: one whose directory is not there, one that
 * holds, or lies in, something that must never be mounted (`kept`: the workspace with its accounts, the backend's state,
 * an account's key file), and one `refused` has something against (the check a new project's directory is held to).
 */
export function workspaceMounts(projects: readonly ProjectDirectory[], kept: readonly string[], refused: (path: string) => string = () => ''): { mounts: ProjectDirectory[]; left: { id: string; why: string }[] } {
  const guarded = kept.flatMap(path => real(path) ?? []);
  const mounts: ProjectDirectory[] = [];
  const left: { id: string; why: string }[] = [];
  for (const project of [...projects].sort((a, b) => a.id.localeCompare(b.id))) {
    const path = real(project.path);
    let directory = false;
    try { directory = path !== undefined && statSync(path).isDirectory(); } catch { /* gone meanwhile */ }
    // (`:` separates the parts of a mount: a directory with one in its name cannot be mounted this way.)
    if (!path || !directory || !/^[\w.-]+$/.test(project.id) || path.includes(':')) left.push({ id: project.id, why: '目录不在或挂不了' });
    else if (guarded.some(secret => within(secret, path) || within(path, secret)) || refused(path)) left.push({ id: project.id, why: '它的目录和账号、密钥所在的目录重叠' });
    else mounts.push({ id: project.id, path });
  }
  return { mounts, left };
}

/** The `docker run` arguments that make the 工作间 (no shell in between: every value is its own argument). */
export function workspaceArgs(input: {
  image: string; platform: string; home: string; mounts: readonly ProjectDirectory[]; signature: string;
  /** `<uid>:<gid>` it runs as; '' where the machine has no such thing (the image's own user then). */
  user: string; timeZone: string;
  /** An empty file, and each project's secret files (relative) it covers. */
  empty: string; secrets: Readonly<Record<string, readonly string[]>>;
}): string[] {
  const args = ['run', '-d', '--name', WORKSPACE_CONTAINER, '--label', WORKSPACE_LABEL + '=' + input.signature, '--pull', 'never', '--platform', input.platform,
    '--init', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '2g', '--cpus', '2',
    '--tmpfs', '/tmp:rw,mode=1777,size=512m', ...(input.user ? ['--user', input.user] : []),
    // Its home is not $HOME: what tools drop there (caches, histories) stays out of 领航's own files.
    '-e', 'HOME=/tmp', '-e', 'TZ=' + input.timeZone, '-e', 'LANG=C.UTF-8',
    // git: every project is another user's directory, nothing is locked or asked for, and no pager waits.
    '-e', 'GIT_CONFIG_COUNT=1', '-e', 'GIT_CONFIG_KEY_0=safe.directory', '-e', 'GIT_CONFIG_VALUE_0=*', '-e', 'GIT_OPTIONAL_LOCKS=0', '-e', 'GIT_TERMINAL_PROMPT=0', '-e', 'GIT_PAGER=cat',
    // Its home read-only, and over it the two directories it writes: nothing else of the home can be changed in there.
    '-v', input.home + ':' + WORKSPACE_HOME + ':ro',
    ...WORKSPACE_WRITABLE.flatMap(name => ['-v', join(input.home, name) + ':' + WORKSPACE_HOME + '/' + name])];
  for (const mount of input.mounts) {
    args.push('-v', mount.path + ':' + projectPath(mount.id) + ':ro');
    for (const secret of input.secrets[mount.id] ?? []) args.push('-v', input.empty + ':' + projectPath(mount.id) + '/' + secret + ':ro');
  }
  args.push('-w', WORKSPACE_HOME, '--entrypoint', 'sleep', input.image, 'infinity');
  return args;
}

/**
 * The `docker exec` arguments of one command. Nothing of this process's environment goes in. The time limit is kept inside
 * the container (`timeout`): a `docker exec` that is killed leaves its command running there.
 */
export function workspaceExecArgs(command: string, options: { cwd?: string; seconds: number; stdin?: boolean; locale?: string }): string[] {
  return ['exec', ...(options.stdin ? ['-i'] : []), ...localeExecArgs(options.locale), '-w', options.cwd || WORKSPACE_HOME, WORKSPACE_CONTAINER, 'timeout', '-k', '5', String(options.seconds), 'bash', '-c', command];
}

export interface WorkspaceOptions {
  /** 领航's home on this machine (`leadHome`). */
  readonly home: string;
  /** Where the empty file that covers secret files is kept. */
  readonly scratch: string;
  image(): string;
  platform(): string;
  timeZone(): string;
  locale?(): string;
  projects(): readonly ProjectDirectory[];
  /** What must never be mounted, whole or in part (`workspaceMounts`). */
  kept(): readonly string[];
  /** Why a directory may not be a project's at all ('' when it may): such a project is left out. */
  refused?(path: string): string;
}

const said = (error: unknown): string => {
  const failed = error as { stderr?: unknown; message?: unknown };
  const stderr = typeof failed.stderr === 'string' ? failed.stderr.trim() : '';
  return stderr || (typeof failed.message === 'string' ? failed.message : String(error)).slice(0, 300);
};
const missing = (error: unknown): boolean => (error as { code?: unknown }).code === 'ENOENT';

/** The 工作间 on this machine's Docker. */
export class Workspace implements LeadWorkspace {
  private starting: Promise<WorkspaceState> | undefined;
  private ready: { made: string; at: number } | undefined;
  /** Each project's secret files as last found, and when (`SECRETS_TTL`). */
  private readonly secrets = new Map<string, { files: string[]; at: number }>();

  private async secretsOf(path: string): Promise<string[]> {
    const known = this.secrets.get(path);
    if (known && Date.now() - known.at < SECRETS_TTL) return known.files;
    const files = await secretFiles(path);
    this.secrets.set(path, { files, at: Date.now() });
    return files;
  }

  public constructor(private readonly dockerPath: string, private readonly options: WorkspaceOptions) {}

  public start(): Promise<WorkspaceState> {
    this.starting ??= this.ensure().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  /** Read the failed container before removal. Docker may have failed before creating it at all. */
  private async logStartFailure(action: 'start' | 'run', error: unknown, signature: string): Promise<string> {
    const detail = said(error);
    const format = '{{index .Config.Labels "' + WORKSPACE_LABEL + '"}}\t{{.State.Error}}';
    const { stdout } = await run(this.dockerPath, ['inspect', '--type', 'container', '--format', format, WORKSPACE_CONTAINER], { timeout: 10_000 })
      .catch(() => ({ stdout: '' }));
    // A name conflict can leave a different container there.
    const stateError = stdout.startsWith(signature + '\t') ? stdout.slice(signature.length + 1).trim() : '';
    console.error('docker ' + action + ' failed for ' + WORKSPACE_CONTAINER + ':\n' + detail + (stateError ? '\nState.Error: ' + stateError : ''));
    return detail;
  }

  private async ensure(): Promise<WorkspaceState> {
    const { mounts, left } = workspaceMounts(this.options.projects(), this.options.kept(), path => this.options.refused?.(path) ?? '');
    const image = this.options.image();
    const platform = this.options.platform();
    const user = process.getuid && process.getgid ? process.getuid() + ':' + process.getgid() : '';
    const made = createHash('sha1').update(JSON.stringify([MADE_AS, image, platform, user, this.options.home, mounts])).digest('hex');
    const state = { projects: mounts.map(mount => mount.id), left };
    if (this.ready?.made === made && Date.now() - this.ready.at < READY_TTL) return state;
    this.ready = undefined;
    // The secret files it covers are part of what it is made as: one that appeared since (a new .env) is covered from the next use on.
    const secrets = Object.fromEntries(await Promise.all(mounts.map(async mount => [mount.id, await this.secretsOf(mount.path)] as const)));
    const signature = createHash('sha1').update(made + JSON.stringify(secrets)).digest('hex').slice(0, 16);
    // What is there now: running or not, and what it was made from.
    let found: { running: boolean; signature: string } | undefined;
    try {
      const { stdout } = await run(this.dockerPath, ['inspect', '--format', '{{.State.Running}}\t{{index .Config.Labels "' + WORKSPACE_LABEL + '"}}', WORKSPACE_CONTAINER], { timeout: 10_000 });
      const [running = '', label = ''] = stdout.trim().split('\t');
      found = { running: running === 'true', signature: label };
    } catch (error) {
      if (missing(error)) throw new WorkspaceDown('这台机器上没找到 Docker');
      if (!/no such[^\n]*$/i.test(said(error))) throw new WorkspaceDown('Docker 没有响应');
    }
    if (found?.signature === signature && !found.running) {
      try { await run(this.dockerPath, ['start', WORKSPACE_CONTAINER], { timeout: 60_000 }); found = { ...found, running: true }; }
      catch (error) { await this.logStartFailure('start', error, signature); } // Made again below.
    }
    if (found?.signature !== signature || !found.running) {
      await run(this.dockerPath, ['rm', '-f', WORKSPACE_CONTAINER], { timeout: 60_000 }).catch(() => undefined);
      try { await run(this.dockerPath, ['image', 'inspect', '--format', '{{.Id}}', image], { timeout: 10_000 }); }
      catch { throw new WorkspaceDown('要用的镜像 ' + image + ' 还没有，先在设置里下载或构建镜像'); }
      mkdirSync(this.options.home, { recursive: true, mode: 0o700 });
      chmodSync(this.options.home, 0o700);
      // (What is mounted over the read-only home has to be there first.)
      for (const name of WORKSPACE_WRITABLE) mkdirSync(join(this.options.home, name), { recursive: true, mode: 0o700 });
      mkdirSync(this.options.scratch, { recursive: true });
      const empty = join(this.options.scratch, 'check-empty');
      if (!existsSync(empty)) closeSync(openSync(empty, 'w'));
      try {
        await run(this.dockerPath, workspaceArgs({ image, platform, home: this.options.home, mounts, signature, user, timeZone: this.options.timeZone(), empty, secrets }), { timeout: 120_000, maxBuffer: 4_000_000 });
      } catch (error) {
        const detail = await this.logStartFailure('run', error, signature);
        await run(this.dockerPath, ['rm', '-f', WORKSPACE_CONTAINER], { timeout: 60_000 }).catch(() => undefined);
        throw new WorkspaceDown('容器没起来（' + detail + '）');
      }
    }
    this.ready = { made, at: Date.now() };
    return state;
  }

  public async exec(command: string, options: WorkspaceExec = {}): Promise<WorkspaceResult> {
    await this.start();
    if (options.signal?.aborted) return { exitCode: null, stopped: 'aborted' };
    const limit = Math.min(EXEC_TIMEOUT_MOST, Math.max(1000, options.timeoutMs ?? EXEC_TIMEOUT));
    const seconds = Math.ceil(limit / 1000);
    return new Promise<WorkspaceResult>((resolve, reject) => {
      const child = spawn(this.dockerPath, workspaceExecArgs(command, { ...(options.cwd ? { cwd: options.cwd } : {}), seconds, locale: this.options.locale?.(), stdin: options.stdin !== undefined }),
        { stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      let stopped: WorkspaceResult['stopped'];
      let errors = '';
      const stop = (why: NonNullable<WorkspaceResult['stopped']>): void => { stopped ??= why; child.kill('SIGKILL'); };
      // (The container's own `timeout` ends the command; this only ends a `docker exec` that does not come back.)
      const timer = setTimeout(() => stop('timeout'), limit + 15_000);
      const abort = (): void => stop('aborted');
      options.signal?.addEventListener('abort', abort, { once: true });
      child.stdout?.on('data', (chunk: Buffer) => options.onData?.(chunk));
      child.stderr?.on('data', (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-2000); (options.onError ?? options.onData)?.(chunk); });
      child.once('error', error => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); reject(missing(error) ? new WorkspaceDown('这台机器上没找到 Docker') : error); });
      child.once('close', code => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        // Gone since it was last looked at: the next call makes it again.
        if (code !== 0 && /No such container|is not running/i.test(errors)) this.ready = undefined;
        // (124: what `timeout` exits with when the time is up.)
        if (!stopped && code === 124) stopped = 'timeout';
        resolve(stopped ? { exitCode: null, stopped } : { exitCode: code });
      });
      child.stdin?.on('error', () => { /* the command ended without reading it */ });
      if (options.stdin !== undefined) child.stdin?.end(options.stdin);
    });
  }

  /** Stops and removes it (全部容器 → 停止); the next use makes it again. */
  public async remove(): Promise<void> {
    this.ready = undefined;
    await run(this.dockerPath, ['rm', '-f', WORKSPACE_CONTAINER], { timeout: 60_000 }).catch(() => undefined);
  }
}

// ── What the tools do there (lead-engine.ts puts pi's own tool definitions on these) ───────

/** Why a file is not read or written: it is a key or a sign-in (the check a conversation's turn is held to); '' when it may be. */
export function secretRefusal(path: string): string {
  return secretPath(path) ? '没读：' + path + ' 是密钥或登录信息的文件，按固定规矩不看。真需要里面的内容，问用户。' : '';
}
/** Why a command is not run in the 工作间: what a conversation would have to ask the user for is not done here at all; '' when it may run. */
export function commandRefusal(command: string, cwd = WORKSPACE_HOME): string {
  const why = commandBlocked(command, cwd);
  return why ? '没跑：这条命令' + why + '，工作间里不做这类事。要做就交给项目对话，或让用户定。' : '';
}
/** The reason alone, in the fixed rules' words (`serious`: deleting a whole tree, a push that cannot be undone, a secret file…). */
export function commandBlocked(command: string, cwd = WORKSPACE_HOME): string {
  return serious(command, cwd, 0, WORKSPACE_HOME);
}
/**
 * Why a path cannot be written: only the two directories of 领航's home that the container lets it write can (`WORKSPACE_WRITABLE`);
 * '' when it is in one (as written: links are looked at where it is written).
 */
export function writeRefusal(path: string): string {
  const normal = posix.normalize(path);
  if (!path.startsWith('/') || path.includes('\0') || !WORKSPACE_WRITABLE.some(name => normal.startsWith(WORKSPACE_HOME + '/' + name + '/'))) {
    return '没写：只能写在 ' + writable() + ' 下面，' + path + ' 不在里面。'
      + (normal.startsWith(WORKSPACE_HOME + '/') ? '规矩、记忆、打法在工作间里只能看，改不了。' : '');
  }
  return secretPath(normal) ? '没写：' + path + ' 是密钥或登录信息的文件名，不写这类文件。' : '';
}

/** The most of a command's output that is kept for the model, its end: under what pi's bash would cut itself (and keep whole in a file on this machine). */
const OUTPUT_KEPT = 40_000;
const LINES_KEPT = 1800;
/** The most a file read, or a search's raw output, may be. */
export const REMOTE_TEXT_LIMIT = 512 * 1024;
/** Treat file-service input as project-relative, on both sides of the connection. */
export function checkLeadPath(relative: string): void {
  const parts = relative.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[\x00-\x1f\\]/.test(p)))
    throw new Error('无效的项目路径');
  if (parts.some(p => secretPath(p) || /^(?:\.ssh|\.aws|\.git|\.coderfleet-tasks|\.gnupg)$/i.test(p)) || secretPath('/' + relative))
    throw new Error('不读取密钥、登录信息和内部目录');
}
const READ_MOST = 32 * 1024 * 1024;
const SEARCH_MOST = 4 * 1024 * 1024;
const LINE_MOST = 500;

export interface GrepInput { pattern: string; path: string; glob?: string; ignoreCase?: boolean; literal?: boolean; context?: number; limit?: number }

/** An image's type by its first bytes (the ones a model is shown); undefined for anything else. */
function imageType(head: Buffer, path: string): string | undefined {
  const ascii = (at: number, word: string): boolean => head.subarray(at, at + word.length).toString('latin1') === word;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (ascii(1, 'PNG') && head[0] === 0x89) return 'image/png';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(0, 'BM') && /\.bmp$/i.test(path)) return 'image/bmp';
  return undefined;
}

const homeLookup = (command: string): boolean => {
  const [program, ...args] = command.trim().split(/\s+/);
  if (!program || !['ls', 'cat', 'head', 'tail', 'stat', 'wc'].includes(program)) return false;
  const paths = args.filter(arg => !/^--?[\w-]*$/.test(arg));
  return paths.length > 0 && paths.every(path => /^\/lead(?:\/[\p{L}\p{N}_./-]*)?$/u.test(path) && !path.split('/').includes('..'));
};

/**
 * pi sees one virtual project tree. Remote listings and ordinary text use the site's
 * file service. Commands, searches and local files stay in the isolated 工作间.
 */
export function workspaceBackends(box: LeadWorkspace, signal?: AbortSignal, state?: WorkspaceState, projectBase?: string) {
  const fleet = state?.remote?.length || state?.allowed ? state : undefined;
  const root = (path: string) => !!fleet && posix.resolve(path) === WORKSPACE_PROJECTS;
  const separate = '请逐个项目查询，给出明确的 /projects/<项目名> 路径。';
  const listing = (view: WorkspaceState) => {
    if (!view.projects.length && view.left.length) throw new Error(view.left.map(p => p.id + '：' + p.why).join('，'));
    return [...view.projects];
  };
  const binding = (path: string) => state?.bindings?.get(workspaceProject(path) ?? '');
  const check = (path: string) => {
    if (!fleet) return;
    if (root(path)) throw new Error(separate);
    const name = workspaceProject(path);
    if (fleet.inspection && (name !== fleet.inspection || posix.resolve(path) !== path)) throw new Error('只能查看当前项目');
    if (name && fleet.allowed && !fleet.allowed.includes(name)) throw new Error('当前范围没有这个项目');
    const excluded = name && fleet.left.find(item => item.id === name);
    if (excluded) throw new Error(name + ' 无法查看：' + excluded.why);
    if (name && fleet.bindings && !fleet.bindings.has(name)) throw new Error('未知项目：' + name);
    if (fleet.localError && !(name && fleet.remote?.includes(name))) {
      throw new Error('本机工作间不可用（' + fleet.localError + '）。' + separate);
    }
  };
  /** A short command whose output is wanted whole: what it printed, apart from what it complained of. */
  const sh = async (script: string, options: { sourcePath?:string; cwd?: string; stdin?: string; most?: number; timeoutMs?: number } = {}): Promise<{ code: number | null; out: Buffer; err: string; over: boolean }> => {
    const path = options.sourcePath || options.cwd || WORKSPACE_HOME;
    check(path);
    if (fleet?.inspection) {
      // A link below a local mount could otherwise resolve into a different project or /lead.
      const target = quote(path);
      script = '[ "$(realpath -e -- ' + target + ')" = ' + target + ' ] || exit 3; ' + script;
    }
    const chunks: Buffer[] = [];
    let size = 0, err = '', over = false;
    if (signal?.aborted) throw new Error('Operation aborted');
    const enough = new AbortController();
    const stop = (): void => enough.abort();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const result = await box.exec(script, {
        binding: binding(options.sourcePath || options.cwd || ''),
        sourcePath:options.sourcePath, ...(options.cwd ? { cwd: options.cwd } : {}), ...(options.stdin !== undefined ? { stdin: options.stdin } : {}), signal: enough.signal, timeoutMs: options.timeoutMs ?? 60_000,
        onData: chunk => { size += chunk.length; if (size > (options.most ?? READ_MOST)) { over = true; enough.abort(); } else chunks.push(chunk); },
        onError: chunk => { err = (err + chunk.toString()).slice(0, 2000); },
      });
      if (signal?.aborted) throw new Error('Operation aborted');
      if (result.stopped === 'timeout') throw new Error('太久了，停下了');
      return { code: result.exitCode, out: Buffer.concat(chunks), err: err.trim(), over };
    } finally { signal?.removeEventListener('abort', stop); }
  };
  const test = async (flag: string, path: string): Promise<boolean> => (await sh('test ' + flag + ' ' + quote(path),{sourcePath:path})).code === 0;
  // pi calls access then readFile for each read. Never cache a prior turn's bytes.
  let remoteText: { path: string; bytes: Buffer } | undefined;
  const heads = new Map<string, string | undefined>();
  const kinds = new Map<string, boolean>();
  // pi asks exists → stat → readdir → stat per child. For a remote directory the
  // project files API checks existence and type and returns all metadata in one call.
  const remoteDirectory = (path: string) => {
    const id = workspaceProject(path);
    return fleet?.files && id && fleet.remote?.includes(id) ? id : undefined;
  };

  return {
    read: {
      access: async (path: string): Promise<void> => {
        const no = secretRefusal(path);
        if (no) throw new Error(no);
        remoteText = undefined;
        check(path);
        const id = workspaceProject(path);
        if (fleet?.files && id && fleet.remote?.includes(id)) {
          const relative = path.slice(projectPath(id).length + 1);
          checkLeadPath(relative);
          signal?.throwIfAborted();
          const bytes = await fleet.files.read(id, relative);
          signal?.throwIfAborted();
          if (bytes) {
            remoteText = { path, bytes };
            return;
          }
        }
        const seen = await sh('p=' + quote(path) + '; [ -e "$p" ] || exit 3; [ -d "$p" ] && exit 4; [ -r "$p" ] || exit 5; head -c 16 -- "$p" | od -An -tx1',{sourcePath:path});
        if (seen.code === 3) throw new Error('没有这个文件：' + path);
        if (seen.code === 4) throw new Error(path + ' 是目录，用 ls 看');
        if (seen.code !== 0) throw new Error('读不了：' + path + (seen.err ? '（' + seen.err + '）' : ''));
        heads.set(path, imageType(Buffer.from(seen.out.toString().replace(/\s+/g, ''), 'hex'), path));
      },
      detectImageMimeType: async (path: string): Promise<string | undefined> => { const type = heads.get(path); heads.delete(path); return type; },
      readFile: async (path: string): Promise<Buffer> => {
        const no = secretRefusal(path);
        if (no) throw new Error(no);
        if (remoteText?.path === path) {
          const { bytes } = remoteText;
          remoteText = undefined;
          signal?.throwIfAborted();
          return bytes;
        }
        const file = await sh('cat -- ' + quote(path),{sourcePath:path});
        if (file.over) throw new Error('文件太大（超过 ' + READ_MOST / 1024 / 1024 + ' MB），用 bash 的 head、sed -n 看其中一段');
        if (file.code !== 0) throw new Error('读不了：' + path + (file.err ? '（' + file.err + '）' : ''));
        return file.out;
      },
    },
    ls: {
      exists: async (path: string): Promise<boolean> => root(path) || !!remoteDirectory(path) || test('-e', path),
      stat: async (path: string): Promise<{ isDirectory: () => boolean }> => {
        if (root(path)) return { isDirectory: () => true };
        const known = kinds.get(path);
        if (known !== undefined) { kinds.delete(path); return { isDirectory: () => known }; }
        if (remoteDirectory(path)) return { isDirectory: () => true }; // validated by readdir
        if (!await test('-e', path)) throw new Error('没有这个路径：' + path);
        const directory = await test('-d', path);
        return { isDirectory: () => directory };
      },
      readdir: async (path: string): Promise<string[]> => {
        if (fleet && root(path)) {
          const names = listing(fleet);
          for (const id of names) kinds.set(projectPath(id), true);
          return names;
        }
        const id = remoteDirectory(path);
        if (id && fleet?.files) {
          check(path);
          const rel = path.slice(projectPath(id).length).replace(/^\//, '');
          if (rel) checkLeadPath(rel);
          signal?.throwIfAborted();
          const entries = await fleet.files.list(id, rel);
          signal?.throwIfAborted();
          return entries.flatMap(entry => {
            const name = entry.name;
            if (!name || name === '.' || name === '..' || /[\x00-\x1f/]/.test(name) || secretPath(posix.join(path, name))) return [];
            kinds.set(posix.join(path, name), entry.isDir);
            return [name];
          });
        }
        // `-p` marks the directories, so each entry need not be asked about.
        const listed = await sh('ls -1Ap -- ' + quote(path), { sourcePath:path, most: SEARCH_MOST });
        if (listed.code !== 0) throw new Error(listed.err || '列不出来');
        return listed.out.toString().split('\n').filter(Boolean).map(entry => {
          const name = entry.replace(/\/$/, '');
          kinds.set(posix.join(path, name), entry.endsWith('/'));
          return name;
        });
      },
    },
    find: {
      exists: (path: string): Promise<boolean> => test('-e', path),
      // Files by a glob, .gitignore respected where ripgrep is there; else `find`, without the usual heavy directories.
      glob: async (pattern: string, cwd: string, options: { limit: number }): Promise<string[]> => {
        const glob = pattern.replace(/^(?:\.\/)+/, '');
        // find -path requires at least one directory for **/ and lets * cross slashes.
        // Mark the fallback with an empty record and match directory segments on the host.
        const found = await sh('if command -v rg >/dev/null 2>&1; then rg --no-config --files --hidden --null --glob \'!.git\' --glob \'!node_modules\' --glob ' + quote(glob) + ' .; '
          + "else printf '\\0'; find . \\( -name .git -o -name node_modules \\) -prune -o -type f -name " + quote(posix.basename(glob)) + ' -print0; fi', { cwd, most: SEARCH_MOST });
        if (found.code !== 0 && found.code !== 1 && !found.over) throw new Error(found.err || '找不了');
        const matchPath = found.out[0] === 0 && glob.includes('/');
        return found.out.toString().split('\0').filter(Boolean).map(path => path.replace(/^\.\//, ''))
          .filter(path => !matchPath || posix.matchesGlob(path, glob)).sort().slice(0, options.limit);
      },
    },
    bash: {
      /** Hands over the end of what the command printed, once it is over. */
      exec: async (command: string, cwd: string, options: { onData: (data: Buffer) => void; signal?: AbortSignal; timeout?: number }): Promise<{ exitCode: number | null }> => {
        // Relative commands share the project tools' base. Absolute project paths
        // retain the usual explicit routing, including the virtual /projects list.
        const absoluteProject = /\/projects(?:\/|\b)/.test(command);
        if (projectBase && !absoluteProject) cwd = projectBase;
        if (fleet) {
          if (/^ls\s+\/projects\/?$/.test(command.trim())) {
            options.onData(Buffer.from(listing(fleet).sort().join('\n') + '\n'));
            return { exitCode: 0 };
          }
          // Only a literal, unambiguous project path can change the execution site. This is
          // routing, not a shell sandbox. Commands still run inside the read-only workspace.
          const names = new Set(Array.from(command.matchAll(/\/projects\/([\w.-]+)(?=\/|[\s'"|;&)]|$)/g), m => m[1]!));
          const home = /(?:^|[\s'"=<>|(])\/lead(?:\/|[\s'"|;&)]|$)/.test(command);
          const own = workspaceProject(cwd);
          if (own) names.add(own);
          if (names.size > 1 || absoluteProject && !names.size) throw new Error(separate);
          const [name] = names;
          if (name && !fleet.projects.includes(name) && !fleet.left.some(item => item.id === name)) throw new Error('未知项目：' + name);
          if (name && fleet.remote?.includes(name) && home) {
            // Only an explicit lookup entirely under /lead may change the target.
            // In particular "cat main.py > /lead/work/x" must not read a local main.py.
            if (absoluteProject || !homeLookup(command)) throw new Error('请分开查看项目和 /lead。使用 read 读取笔记，write 写入交付物。');
            cwd = WORKSPACE_HOME;
            check(cwd);
          } else {
            if (name && !own && (fleet.remote?.includes(name) || projectBase === projectPath(name))) cwd = projectPath(name);
            check(name ? projectPath(name) : cwd);
          }
        }
        const no = commandRefusal(command, cwd);
        if (no) { options.onData(Buffer.from(no)); return { exitCode: 1 }; }
        let kept = Buffer.alloc(0);
        let dropped = 0;
        const stopping = options.signal ?? signal;
        const result = await box.exec(command, {
          binding: binding(cwd),
          cwd, ...(stopping ? { signal: stopping } : {}), ...(options.timeout ? { timeoutMs: options.timeout * 1000 } : {}),
          onData: chunk => {
            kept = Buffer.concat([kept, chunk]);
            if (kept.length > OUTPUT_KEPT * 2) { dropped += kept.length - OUTPUT_KEPT; kept = kept.subarray(kept.length - OUTPUT_KEPT); }
          },
        });
        if (kept.length > OUTPUT_KEPT) { dropped += kept.length - OUTPUT_KEPT; kept = kept.subarray(kept.length - OUTPUT_KEPT); }
        // Its last lines only, when there are very many.
        let lines = 0;
        for (let at = kept.length - 1; at >= 0; at -= 1) {
          if (kept[at] !== 0x0a || (lines += 1) <= LINES_KEPT) continue;
          dropped += at + 1; kept = kept.subarray(at + 1);
          break;
        }
        if (dropped) {
          // Cut at a line, so no character is cut in half.
          const line = kept.indexOf(0x0a);
          if (line >= 0 && line < kept.length - 1) { dropped += line + 1; kept = kept.subarray(line + 1); }
          options.onData(Buffer.from('[输出太长，前面 ' + dropped + ' 字节没留；要看前面的，用 head、grep 或 sed -n 只取一段]\n'));
        }
        options.onData(kept);
        if (result.stopped === 'aborted') throw new Error('aborted');
        if (result.stopped === 'timeout') throw new Error('timeout:' + (options.timeout ?? EXEC_TIMEOUT / 1000));
        return { exitCode: result.exitCode };
      },
    },
    write: {
      mkdir: async (directory: string): Promise<void> => {
        const no = writeRefusal(directory + '/x');
        if (no) throw new Error(no);
      },
      /** Into what it may write of its home only: by the path as written, and by where it really is (no link on the way leads out). */
      writeFile: async (path: string, content: string): Promise<void> => {
        const no = writeRefusal(path);
        if (no) throw new Error(no);
        const done = await sh('p=' + quote(posix.normalize(path)) + '; d=$(dirname -- "$p"); a=$d; while [ ! -e "$a" ]; do a=$(dirname -- "$a"); done; '
          + 'r=$(cd -- "$a" 2>/dev/null && pwd -P) || exit 9; case "$r/" in ' + WORKSPACE_WRITABLE.map(name => WORKSPACE_HOME + '/' + name + '/*').join(' | ') + ') ;; *) exit 9;; esac; [ -L "$p" ] && exit 9; mkdir -p -- "$d" && cat > "$p"', { stdin: content });
        if (done.code === 9) throw new Error('没写：' + path + ' 经过一个链接，实际不在 ' + writable() + ' 下面。');
        if (done.code !== 0) throw new Error('没写成：' + (done.err || '退出码 ' + done.code));
      },
    },
    /**
     * Matching lines under a directory or in a file, as pi's grep prints them (`file:line: text`, context `file-line- text`):
     * ripgrep where it is there, else grep. Lines of a secret file are left out.
     */
    grep: async (input: GrepInput): Promise<string> => {
      const context = input.context && input.context > 0 ? Math.floor(input.context) : 0;
      const limit = Math.max(1, Math.floor(input.limit ?? 100));
      const glob = input.glob?.replace(/^(!?)(?:\.\/)+/, '$1');
      const rg = ['rg', '--no-config', '--null', '--line-number', '--with-filename', '--no-heading', '--color=never', '--hidden', '--glob', quote('!.git'),
        ...(input.ignoreCase ? ['--ignore-case'] : []), ...(input.literal ? ['--fixed-strings'] : []), ...(glob ? ['--glob', quote(glob)] : []), ...(context ? ['--context', String(context)] : [])];
      const grep = ['grep', '-rnHI', '--null', '--exclude-dir=.git', '--exclude-dir=node_modules', input.literal ? '-F' : '-E',
        ...(input.ignoreCase ? ['-i'] : []), ...(glob ? ['--include=' + quote(glob)] : []), ...(context ? ['-C', String(context)] : [])];
      const found = await sh('p=' + quote(input.path) + '; if [ -d "$p" ]; then cd -- "$p" && t=.; elif [ -e "$p" ]; then t=$p; else exit 3; fi; '
        + 'if command -v rg >/dev/null 2>&1; then ' + rg.join(' ') + ' -- ' + quote(input.pattern) + ' "$t"; else ' + grep.join(' ') + ' -- ' + quote(input.pattern) + ' "$t"; fi', { sourcePath: input.path, most: SEARCH_MOST });
      if (found.code === 3) throw new Error('没有这个路径：' + input.path);
      if (found.code !== 0 && found.code !== 1 && !found.over) throw new Error(found.err || '搜不了');
      const lines: string[] = [];
      let matches = 0, more = false, hidden = 0, cut = false, size = 0;
      for (const record of found.out.toString().split('\n')) {
        const at = record.indexOf('\0');
        const parts = at < 0 ? null : /^(\d+)([:-])(.*)$/s.exec(record.slice(at + 1));
        if (!parts) continue;
        const file = record.slice(0, at).replace(/^\.\//, '');
        const match = parts[2] === ':';
        if (secretPath(file) || secretPath(posix.join(input.path, file))) { if (match) hidden += 1; continue; }
        if (match && matches >= limit) { more = true; break; }
        if (match) matches += 1;
        const words = parts[3] as string;
        if (words.length > LINE_MOST) cut = true;
        const line = (file === input.path ? posix.basename(file) : file) + parts[2] + parts[1] + parts[2] + ' ' + words.slice(0, LINE_MOST);
        size += Buffer.byteLength(line) + 1;
        if (size > OUTPUT_KEPT) { more = true; break; }
        lines.push(line);
      }
      const notes = [
        ...(more || found.over ? ['只列了前 ' + matches + ' 处，还有更多：把 pattern 或 path 收窄，或调大 limit'] : []),
        ...(cut ? ['太长的行只留了前 ' + LINE_MOST + ' 字，用 read 看全'] : []),
        ...(hidden ? [hidden + ' 处在密钥或登录信息的文件里，按固定规矩不看'] : []),
      ];
      return (lines.length ? lines.join('\n') : 'No matches found') + (notes.length ? '\n\n[' + notes.join('。') + ']' : '');
    },
  };
}

// ── 领航's home, as the Apps read it ───────

/** A directory of 领航's home (its entries) or one of its files, as text; nothing outside it, links included. */
export type HomeFile = { readonly path: string; readonly entries: FileEntry[] }
  | { readonly path: string; readonly name: string; readonly size: number; readonly content: string; readonly truncated: boolean };

/**
 * What `GET lead/files?path=` answers with. Throws a FileAccessError for what is not there, not inside, or not text.
 * `mode`: a file as the Apps' file views take one: `preview` (text, an image, or only named when neither), `raw` (base64 JSON up to 50 MB), or `download` (binary stream, uncapped).
 */
export function homeFile(home: string, path: string, mode?: 'preview' | 'raw' | 'download'): HomeFile | Preview | FileStream | ReturnType<typeof rawFile> {
  const relative = path.replace(/^\/+/, '');
  if (mode === 'download') return downloadFile(home, relative);
  if (mode === 'raw') return rawFile(home, relative);
  if (mode === 'preview') { const preview = previewFile(home, relative); if ('kind' in preview) return preview; throw new FileAccessError(415, '这个文件不能在这里看'); }
  // Nothing written yet: an empty home, not an error.
  if (!relative && !existsSync(home)) return { path: '', entries: [] };
  if (statSync(resolveInside(home, relative).target).isDirectory()) return { path: relative, entries: listFiles(home, relative) };
  const preview = previewFile(home, relative);
  if (!('kind' in preview) || preview.kind !== 'text') throw new FileAccessError(415, '只能看文本文件');
  return { path: relative, name: preview.name, size: preview.size, content: preview.content, truncated: preview.truncated };
}
