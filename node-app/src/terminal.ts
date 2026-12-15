// Interactive terminals inside containers, used for account login and for a
// project shell. `script` allocates the pseudo-terminal inside the container,
// so the host needs no native PTY module; the desktop client polls output and
// posts keystrokes. Login runs in the account's running project container, or
// in a temporary container like coderfleet/login_cmd.py.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { accountType } from './accounts.js';
import { imageName } from './compose.js';
import { ensureBindMountDir, loadConfig, readWorkspace, WorkspaceError, workspaceTimeZone, type Account } from './conf.js';
import { accountMounted } from './docker.js';
import { join } from 'node:path';

const run = promisify(execFile);
const MAX_BUFFER = 1024 * 1024;
const IDLE_LIMIT = 30 * 60 * 1000;

function quote(value: string): string { return "'" + value.replaceAll("'", "'\\''") + "'"; }

/** A terminal's size within what a shell can use: 20–400 columns, 5–200 rows. */
export function terminalSize(cols: number, rows: number): [number, number] {
  return [Math.max(20, Math.min(400, Math.round(cols))), Math.max(5, Math.min(200, Math.round(rows)))];
}

/**
 * What a session's command noted about itself inside its container (see Terminals.wrap), a line each: the name of
 * its pseudo-terminal, the process number of the `script` that holds the terminal's other end, and its own (the
 * shell's, which leads the terminal's session).
 */
const ttyFile = (id: string): string => '/tmp/.coderfleet-terminal-' + id;

/** Waits (up to two seconds) for a session that has only just been opened to have written its note. */
const NOTED = 'n=0; while [ ! -s "$1" ] && [ $n -lt 20 ]; do sleep 0.1; n=$((n+1)); done';

/**
 * Run in the container to end a session ($1: its note), as closing a terminal window does: the program in front
 * is hung up, then the shell, which hangs up its own jobs and leaves; the terminal's holder collects it and leaves
 * too. Up to two seconds are given for that, then what is still there is killed.
 */
const HANG_UP = [
  NOTED,
  '{ read tty; read holder; read shell; } < "$1" || exit 1',
  // The process group in front on the terminal: the sixth field after the name in the shell's /proc entry.
  'front=; { read -r line < "/proc/$shell/stat"; } 2>/dev/null && { set -- ${line##*) }; front=$6; }',
  'case "$front" in ""|0|-*|"$shell") front=;; esac',
  '[ -n "$front" ] && { kill -HUP -- "-$front"; kill -CONT -- "-$front"; sleep 0.2; } 2>/dev/null',
  'kill -HUP "$shell" 2>/dev/null; kill -CONT "$shell" 2>/dev/null',
  'n=0; while kill -0 "$holder" 2>/dev/null && [ $n -lt 20 ]; do sleep 0.1; n=$((n+1)); done',
  '[ -n "$front" ] && kill -KILL -- "-$front" 2>/dev/null',
  'kill -KILL "$shell" 2>/dev/null; kill -KILL "$holder" 2>/dev/null',
  'exit 0',
].join('\n');

export interface TerminalChunk { readonly data: string; readonly offset: number; readonly exited: boolean; readonly exitCode: number | null; readonly title: string }

class Session {
  private buffer = Buffer.alloc(0);
  private start = 0;
  public exitCode: number | null = null;
  public exited = false;
  public touched = Date.now();
  private readonly waiters = new Set<() => void>();

  /** `container`: where the pseudo-terminal lives, so its size can be changed from outside (resize). */
  public constructor(public readonly id: string, public readonly title: string, private readonly child: ChildProcessWithoutNullStreams,
    private readonly dockerPath: string, private readonly container: string, private readonly cleanup?: () => void) {
    const append = (chunk: Buffer): void => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      if (this.buffer.length > MAX_BUFFER) {
        const drop = this.buffer.length - MAX_BUFFER;
        this.buffer = this.buffer.subarray(drop);
        this.start += drop;
      }
      this.notify();
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.stdin.on('error', () => undefined);
    child.once('error', error => { append(Buffer.from('\r\n' + error.message + '\r\n')); this.finish(1); });
    child.once('close', code => this.finish(code ?? 1));
  }

  private finish(code: number): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    // The note of where its terminal was; a container that is gone took it along.
    void run(this.dockerPath, ['exec', this.container, 'rm', '-f', ttyFile(this.id)], { timeout: 10_000 }).catch(() => undefined);
    this.cleanup?.();
    this.notify();
  }

  private notify(): void { for (const waiter of this.waiters) waiter(); this.waiters.clear(); }

  public async read(offset: number, wait: number): Promise<TerminalChunk> {
    this.touched = Date.now();
    const end = (): number => this.start + this.buffer.length;
    if (offset >= end() && !this.exited && wait > 0) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, wait);
        this.waiters.add(() => { clearTimeout(timer); resolve(); });
      });
    }
    const from = Math.max(offset, this.start);
    const data = this.buffer.subarray(from - this.start).toString('base64');
    return { data, offset: end(), exited: this.exited, exitCode: this.exitCode, title: this.title };
  }

  public write(data: Buffer): void {
    this.touched = Date.now();
    if (!this.exited) this.child.stdin.write(data);
  }

  /**
   * Ends the session as closing a terminal window does (HANG_UP): a program running in front (vim, a build) and the
   * shell's background jobs stop with it. Typing "end of input" alone would wait for the program in front and leave
   * the jobs behind.
   */
  public close(): void {
    if (this.exited) return;
    const input = (): void => { if (!this.exited) this.child.stdin.end(); };
    void run(this.dockerPath, ['exec', this.container, 'sh', '-c', HANG_UP, 'sh', ttyFile(this.id)], { timeout: 10_000 }).then(() => undefined, input);
    // Past what HANG_UP itself allows (a wait for the note, the hang-up, its own kill): the docker call is given up on.
    setTimeout(() => { input(); if (!this.exited) this.child.kill('SIGKILL'); }, 8_000).unref();
  }

  /**
   * The size of the pseudo-terminal `script` opened in the container, changed while it runs: `stty` on the terminal's
   * own device, from a second exec. The kernel tells the shell and whatever runs in front (vim, a pager) itself.
   */
  public async resize(cols: number, rows: number): Promise<{ cols: number; rows: number }> {
    this.touched = Date.now();
    if (this.exited) throw new WorkspaceError('终端已结束');
    const [width, height] = terminalSize(cols, rows);
    try {
      await run(this.dockerPath, ['exec', this.container, 'sh', '-c',
        NOTED + '; read tty < "$1" && stty -F "$tty" cols "$2" rows "$3"', 'sh', ttyFile(this.id), String(width), String(height)], { timeout: 10_000 });
    } catch { throw new WorkspaceError(this.exited ? '终端已结束' : '改不了终端的尺寸'); }
    return { cols: width, rows: height };
  }
}

export class Terminals {
  private readonly sessions = new Map<string, Session>();

  public constructor(private readonly workspace: string, private readonly dockerPath: string) {
    setInterval(() => {
      for (const [id, session] of this.sessions) {
        if (Date.now() - session.touched > IDLE_LIMIT) { session.close(); this.sessions.delete(id); }
        else if (session.exited && Date.now() - session.touched > 60_000) this.sessions.delete(id);
      }
    }, 60_000).unref();
  }

  /** `args(id)`: the docker call that runs the session's command in `container`. */
  private open(title: string, container: string, args: (id: string) => string[], cleanup?: () => void): string {
    const id = randomUUID();
    const child = spawn(this.dockerPath, args(id), { stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
    this.sessions.set(id, new Session(id, title, child, this.dockerPath, container, cleanup));
    return id;
  }

  public session(id: string): Session {
    const session = this.sessions.get(id);
    if (!session) throw new WorkspaceError('终端已关闭');
    return session;
  }

  public close(id: string): void {
    this.sessions.get(id)?.close();
  }

  /** The backend stops: its terminals end with it, so no shell is left in a container with nobody to read it. */
  public shutdown(): void {
    for (const session of this.sessions.values()) session.close();
    this.sessions.clear();
  }

  /** The command under a pseudo-terminal of that size, which notes its own name for Session.resize. */
  private static wrap(id: string, command: string[], cols: number, rows: number): string[] {
    const [width, height] = terminalSize(cols, rows);
    // `printf` ends each line itself: uutils `tty` (Ubuntu 26.04) prints the name without a newline when its output is a file.
    const size = 'stty cols ' + width + ' rows ' + height + ' 2>/dev/null; printf "%s\\n" "$(tty)" "$PPID" "$$" > ' + ttyFile(id) + ' 2>/dev/null; ';
    return ['env', 'TERM=xterm-256color', 'script', '-qfec', size + 'exec ' + command.map(quote).join(' '), '/dev/null'];
  }

  private async running(container: string): Promise<boolean> {
    try {
      const { stdout } = await run(this.dockerPath, ['inspect', '--format', '{{.State.Running}}', container], { timeout: 10_000 });
      return stdout.trim() === 'true';
    } catch { return false; }
  }

  /** A login shell in a running project container. */
  public async shell(projectName: string, cols: number, rows: number): Promise<string> {
    const project = readWorkspace(this.workspace).projects.find(item => item.name === projectName);
    if (!project) throw new WorkspaceError('项目不存在');
    if (!await this.running(project.container)) throw new WorkspaceError('容器未运行，请先启动项目');
    return this.open(project.name + ' · 终端', project.container,
      id => ['exec', '-i', '--workdir', '/workspace', project.container, ...Terminals.wrap(id, ['bash', '-l'], cols, rows)]);
  }

  /** The account type's login command, in a running project container or a temporary one. */
  public async login(account: Account, cols: number, rows: number): Promise<string> {
    const spec = accountType(account.type);
    if (account.auth === 'env' || !spec.login.length) throw new WorkspaceError('该账号使用环境变量认证，不需要登录');
    const title = account.name + ' · 登录';
    for (const project of readWorkspace(this.workspace).projects) {
      if (!project.accounts.some(item => item.name === account.name) || !await this.running(project.container)) continue;
      const first = project.accounts[0]?.name === account.name;
      // A container created before the project held this account has nowhere to keep its sign-in.
      if (!first && !await accountMounted(this.dockerPath, project.container, account)) continue;
      // The container carries its first account's settings; another account's come with the command.
      const own = first ? [] : Object.entries(spec.envVars).flatMap(([key, value]) => ['-e', key + '=' + value]);
      return this.open(title, project.container, id => ['exec', '-i', ...own, project.container, ...Terminals.wrap(id, [...spec.login], cols, rows)]);
    }
    const config = loadConfig(this.workspace);
    const image = imageName(config);
    try { await run(this.dockerPath, ['image', 'inspect', '--format', '{{.Id}}', image], { timeout: 10_000 }); }
    catch { throw new WorkspaceError('镜像 ' + image + ' 不存在，请先在「通用」里构建镜像'); }
    const proxyUrl = 'http://' + (config.PROXY_HOST || 'host.docker.internal') + ':' + (config.PROXY_HTTP_PORT || '7890');
    const authSource = join(this.workspace, 'accounts', account.name);
    ensureBindMountDir(authSource);
    const name = 'coderfleet-login-' + account.type + '-' + account.name;
    await run(this.dockerPath, ['rm', '-f', name], { timeout: 15_000 }).catch(() => undefined);
    const env = {
      HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, http_proxy: proxyUrl, https_proxy: proxyUrl, ALL_PROXY: proxyUrl, all_proxy: proxyUrl,
      NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1', CODEX_HOME: '/home/byclaw/.codex', CLAUDE_CONFIG_DIR: '/home/byclaw/.claude',
      TZ: workspaceTimeZone(config), CODERFLEET_ACCOUNT_NAME: account.name, CODERFLEET_ACCOUNT_TYPE: account.type,
      CODERFLEET_RELAY_IP: config.PROXY_HOST || 'host.docker.internal', CODERFLEET_RELAY_PORT: config.PROXY_HTTP_PORT || '7890', ...spec.envVars,
    };
    const args = ['run', '--rm', '-i', '--name', name, '--platform', config.BUILD_PLATFORM || 'linux/amd64',
      '--add-host', 'host.docker.internal:host-gateway'];
    for (const [key, value] of Object.entries(env)) args.push('-e', key + '=' + value);
    // The image's entrypoint runs first, as for `coderfleet login`.
    args.push('-v', authSource + ':' + spec.authDir, '-w', '/workspace', image);
    return this.open(title, name, id => [...args, ...Terminals.wrap(id, [...spec.login], cols, rows)], () => { void run(this.dockerPath, ['rm', '-f', name], { timeout: 15_000 }).catch(() => undefined); });
  }
}
