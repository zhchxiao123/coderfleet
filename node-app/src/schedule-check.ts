// 先检查: a 定时's own shell command, run before its AI run is started, in a throwaway container of its own.
//
// The command is the user's (or a script in the project), saved once and run unattended, so nothing can approve what
// it does while it runs: what it may do is limited by where it runs, not by reading it.
// - the project's image (`--pull never`), the project mounted read-only; only `.coderfleet/check/` (emptied before
//   every check) is writable, for a summary the prompt may tell the AI to read; root file system read-only, /tmp and
//   HOME in memory;
// - no account sign-in, no ~/.ssh, no Docker socket, no extra mounts, none of the project container's environment
//   but its proxy settings and time zone; no capabilities, no new privileges (sudo does nothing);
// - the project's real secret files (fixed-rules.ts secretPath: .env, .npmrc, keys…) covered with an empty file;
// - the network the project container is on (its egress: the relay's internal network, or the bridge of a PROXY=off
//   account), never the host's or another project's;
// - 1 GB of memory, one CPU, 256 processes, 5 minutes; at most two checks at a time, the others wait (5 minutes at most).
// Exit 0: the run starts. Exit 1, and only 1: the condition is not met, no conversation. Anything else is an error.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { secretPath, serious } from './fixed-rules.js';

const run = promisify(execFile);

export const CHECK_TIMEOUT = 5 * 60_000;
export const CHECK_QUEUE_TIMEOUT = 5 * 60_000;
export const CHECK_PARALLEL = 2;
export const CHECK_OUTPUT = 2048;
export const CHECK_MAX_LENGTH = 2000;
/** Where a check may write, inside the project; the AI reads what it left there only when the prompt says so. */
export const CHECK_DIRECTORY = '.coderfleet/check';
/** How the exit code is read, in the words both Apps show under the field. */
export const CHECK_HINT = '退出 0 才开始；退出 1 表示这次不用做；其他都算出错，会通知你';
/** What the confirmation says about where it runs. */
export const CHECK_WHERE = '在只读的临时容器里运行，可以联网（走这个项目的出口），不带账号和凭据，项目里的 .env 等密钥文件看不到';

export interface CheckOutcome {
  readonly command: string;
  /** null when it did not end by itself (timed out) or never ran. */
  readonly exitCode: number | null;
  readonly ms: number;
  readonly timedOut: boolean;
  /** The last CHECK_OUTPUT bytes of its stdout and stderr, token-like strings masked. */
  readonly output: string;
}

/** Why a check command cannot be saved ('' when it can): empty or too long, or something the fixed rules name. */
export function checkRefused(command: string): string {
  if (!command.trim()) return '';
  if (command.length > CHECK_MAX_LENGTH) return '检查命令最长 ' + CHECK_MAX_LENGTH + ' 个字';
  const why = serious(command);
  return why ? '检查命令' + why + '，定时跑的时候没人能批准，不能保存' : '';
}

const TOKENS: readonly RegExp[] = [
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}/g, /\bsk-[A-Za-z0-9_-]{16,}/g, /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g, /(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
];
/** Token-like strings replaced with ***: the common shapes only, not a promise that nothing is left. */
export function masked(value: string): string {
  return TOKENS.reduce((result, pattern) => result.replace(pattern, (...match) => (typeof match[1] === 'string' && /^Bearer/i.test(match[1]) ? match[1] : '') + '***'), value);
}

/** The end of `value`, at most `bytes` UTF-8 bytes, cut at a character. */
export function tail(value: string, bytes = CHECK_OUTPUT): string {
  const buffer = Buffer.from(value, 'utf8');
  if (buffer.length <= bytes) return value;
  return buffer.subarray(buffer.length - bytes).toString('utf8').replace(/^�+/, '');
}

const SKIP = new Set(['.git', 'node_modules', '.coderfleet-uploads', '.venv', 'venv', '__pycache__', '.dart_tool', 'build', 'dist', 'target', '.next', '.cache']);
const MAX_SCAN = 20_000;
/** The project's real secret files, relative (posix): covered in the check's container. */
export function secretFiles(projectPath: string): string[] {
  const found: string[] = [];
  let seen = 0;
  const walk = (directory: string, depth: number): void => {
    if (depth > 8 || seen > MAX_SCAN) return;
    let names: import('node:fs').Dirent[];
    try { names = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of names) {
      seen += 1;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { if (!SKIP.has(entry.name)) walk(path, depth + 1); continue; }
      // A link is not covered: a mount over it would land where it points.
      if (!entry.isFile()) continue;
      const name = relative(projectPath, path).split(sep).join(posix.sep);
      if (secretPath(name) || secretPath('/' + name)) found.push(name);
    }
  };
  walk(projectPath, 0);
  return found;
}

/** What the project's own container says about where it runs: read with `docker inspect` (it need not be running). */
export interface CheckHost {
  readonly image: string;
  readonly networks: readonly string[];
  /** Its proxy settings and time zone, as NAME=value. */
  readonly env: readonly string[];
}
const KEPT_ENV = /^(?:HTTPS?_PROXY|ALL_PROXY|NO_PROXY|https?_proxy|all_proxy|no_proxy|TZ)=/;

/** `relay`: the project's account goes out through the relay, so the network must be an internal one (as docker.ts assertContainer). */
export async function checkHost(dockerPath: string, container: string, relay: boolean): Promise<CheckHost> {
  let stdout: string;
  try {
    ({ stdout } = await run(dockerPath, ['inspect', '--format', '{{json .Config.Image}}\t{{json .Config.Env}}\t{{json .NetworkSettings.Networks}}', container], { timeout: 15_000 }));
  } catch {
    throw new Error('项目容器 ' + container + ' 还没建过，先启动一次这个项目');
  }
  const [image, env, networks] = stdout.trim().split('\t').map(part => JSON.parse(part || 'null') as unknown);
  const names = networks && typeof networks === 'object' ? Object.keys(networks) : [];
  if (typeof image !== 'string' || !image) throw new Error('读不出项目容器 ' + container + ' 用的镜像');
  if (!names.length) throw new Error('项目容器 ' + container + ' 没有网络');
  if (relay) {
    for (const network of names) {
      const { stdout: internal } = await run(dockerPath, ['network', 'inspect', '--format', '{{.Internal}}', network], { timeout: 10_000 });
      if (internal.trim() !== 'true') throw new Error('项目容器 ' + container + ' 连着不走 relay 的网络 ' + network + '，检查不在那里跑');
    }
  }
  return { image, networks: names, env: (Array.isArray(env) ? env : []).filter((line): line is string => typeof line === 'string' && KEPT_ENV.test(line)) };
}

/** The `docker run` arguments of one check (no shell in between: every value is its own argument). */
export function checkArgs(input: { name: string; image: string; platform: string; network: string; env: readonly string[]; projectPath: string; checkPath: string; empty: string; secrets: readonly string[]; command: string }): string[] {
  const args = ['run', '--rm', '--name', input.name, '--pull', 'never', '--platform', input.platform, '--network', input.network,
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '256', '--memory', '1g', '--cpus', '1',
    '--tmpfs', '/tmp:rw,mode=1777,size=256m', '--tmpfs', '/home/byclaw:rw,mode=1777,size=256m', '-e', 'HOME=/home/byclaw'];
  for (const line of input.env) args.push('-e', line);
  args.push('-v', input.projectPath + ':/workspace:ro', '-v', input.checkPath + ':/workspace/' + CHECK_DIRECTORY);
  for (const secret of input.secrets) args.push('-v', input.empty + ':/workspace/' + secret + ':ro');
  args.push('-w', '/workspace', '--entrypoint', 'bash', input.image, '-c', input.command);
  return args;
}

interface Waiting { readonly id: string; readonly start: () => void }

/** Runs checks, at most CHECK_PARALLEL at a time; `waiting(id)` says whether a schedule's check is still in the queue. */
export class ScheduleChecks {
  private running = 0;
  private readonly queue: Waiting[] = [];

  public constructor(private readonly dockerPath: string, private readonly scratch: string, private readonly options: { timeout?: number; queueTimeout?: number; parallel?: number } = {}) {}

  public waiting(id: string): boolean { return this.queue.some(item => item.id === id); }

  private slot(id: string): Promise<boolean> {
    if (this.running < (this.options.parallel ?? CHECK_PARALLEL)) { this.running += 1; return Promise.resolve(true); }
    return new Promise(resolve => {
      const entry: Waiting = { id, start: () => { clearTimeout(timer); this.running += 1; resolve(true); } };
      const timer = setTimeout(() => { this.queue.splice(this.queue.indexOf(entry), 1); resolve(false); }, this.options.queueTimeout ?? CHECK_QUEUE_TIMEOUT);
      timer.unref?.();
      this.queue.push(entry);
    });
  }

  private release(): void {
    this.running -= 1;
    this.queue.shift()?.start();
  }

  /** Runs `command` for schedule `id` on `container`'s project; throws (Error, its message for the run record) when it could not run. */
  public async run(id: string, input: { command: string; container: string; relay: boolean; projectPath: string; platform: string }): Promise<CheckOutcome> {
    if (!await this.slot(id)) throw new Error('检查出错：排队等了 ' + Math.round((this.options.queueTimeout ?? CHECK_QUEUE_TIMEOUT) / 60_000) + ' 分钟还没轮到');
    try {
      const host = await checkHost(this.dockerPath, input.container, input.relay);
      const checkPath = join(input.projectPath, ...CHECK_DIRECTORY.split('/'));
      rmSync(checkPath, { recursive: true, force: true });
      mkdirSync(checkPath, { recursive: true });
      mkdirSync(this.scratch, { recursive: true });
      const empty = join(this.scratch, 'check-empty');
      if (!existsSync(empty)) closeSync(openSync(empty, 'w'));
      const name = 'coderfleet-check-' + randomUUID().slice(0, 8);
      const args = checkArgs({ name, image: host.image, platform: input.platform, network: host.networks[0] as string, env: host.env, projectPath: input.projectPath, checkPath, empty, secrets: secretFiles(input.projectPath), command: input.command });
      const started = Date.now();
      const timeout = this.options.timeout ?? CHECK_TIMEOUT;
      return await new Promise<CheckOutcome>(resolve => {
        let output = '';
        let timedOut = false;
        const child = execFile(this.dockerPath, args, { maxBuffer: 64_000_000 });
        const keep = (chunk: Buffer | string): void => { output = tail(output + String(chunk), CHECK_OUTPUT * 4); };
        child.stdout?.on('data', keep);
        child.stderr?.on('data', keep);
        const timer = setTimeout(() => {
          timedOut = true;
          // The CLI going away does not stop the container: it is removed by name.
          void run(this.dockerPath, ['rm', '-f', name], { timeout: 30_000 }).catch(() => undefined);
          child.kill('SIGKILL');
        }, timeout);
        child.once('close', code => {
          clearTimeout(timer);
          resolve({ command: input.command, exitCode: timedOut ? null : code, ms: Date.now() - started, timedOut, output: masked(tail(output)) });
        });
        child.once('error', error => { output += String(error.message); });
      });
    } finally {
      this.release();
    }
  }
}

/** What became of a check, for the run record: `held` (exit 1), `passed` (exit 0) or the error's note. */
export function checkVerdict(outcome: CheckOutcome): { verdict: 'passed' | 'held' | 'error'; note: string } {
  if (outcome.timedOut) return { verdict: 'error', note: '检查出错：超时（' + Math.round(CHECK_TIMEOUT / 60_000) + ' 分钟）' };
  if (outcome.exitCode === 0) return { verdict: 'passed', note: '' };
  if (outcome.exitCode === 1) return { verdict: 'held', note: '' };
  return { verdict: 'error', note: '检查出错（退出码 ' + (outcome.exitCode ?? '无') + '）' };
}
