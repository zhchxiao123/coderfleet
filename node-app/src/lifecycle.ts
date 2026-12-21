// Container and image lifecycle, following coderfleet/docker_ops.py: every
// change regenerates docker-compose.yml, then runs `docker compose` against
// the services of the affected project. Long-running Docker commands run as
// operations whose output the desktop client polls.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { generateCompose, imageName, LEAD_TOOLS_CONTAINER, LEAD_TOOLS_PROFILE, LEAD_TOOLS_RELAY, LEAD_TOOLS_SERVICE, relayImage, writeCompose, type ComposeResult } from './compose.js';
import type { ProjectPlan } from './project-create.js';
import { localeExecArgs } from './docker.js';
import { addProject, archiveProjectFiles, containerLocale, defaultProjectImage, loadConfig, projectDockerfilePath, projectImage, readWorkspace, removeProject, setProjectImage, SETTINGS, truthy, WorkspaceError, writeSettings, type WorkspaceProject } from './conf.js';
import { VERSION } from './version.js';

const run = promisify(execFile);
const MAX_OUTPUT = 2 * 1024 * 1024;

export type OperationKind = 'build' | 'pull' | 'relay-pull' | 'create' | 'start' | 'stop' | 'restart' | 'remove' | 'helper';
export type OperationStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';
interface OperationControls {
  cancellable?: boolean;
  cancelRequestedAt?: string;
  updatedAt?: string;
  source?: string;
}
export interface Operation extends OperationControls {
  readonly id: string;
  readonly kind: OperationKind;
  readonly target: string;
  readonly startedAt: string;
  status: OperationStatus;
  output: string;
  finishedAt?: string;
  error?: string;
}

/** Target of the operations on every container at once; never a project name (those are ASCII). */
export const ALL_CONTAINERS = '全部容器';

const LABELS: Readonly<Record<OperationKind, string>> = { helper: '管理助手', build: '构建镜像', pull: '下载镜像', 'relay-pull': '下载 Goost 镜像', create: '创建', start: '启动', stop: '停止', restart: '重启', remove: '删除' };

/** What the App shows for a background operation without its full log. */
export interface OperationSummary extends OperationControls {
  readonly id: string; readonly kind: OperationKind; readonly target: string; readonly status: OperationStatus;
  readonly startedAt: string; readonly finishedAt?: string; readonly error?: string;
  /** Build step from Docker's output (`[ 5/14]`), or the layers of a download that are in place, when it reports them. */
  readonly step?: { readonly current: number; readonly total: number };
  readonly lastLine: string;
}

/** Layers of the running `docker pull` (the last one in the log): how many are in place, of those announced. */
function pullLayers(output: string): OperationSummary['step'] {
  const layers = new Map<string, boolean>();
  for (const line of output.slice(output.lastIndexOf('$ docker pull')).split('\n')) {
    const match = /^([0-9a-f]{6,}): (.+)$/.exec(line.trim());
    if (match) layers.set(match[1] as string, layers.get(match[1] as string) === true || /^(Pull complete|Already exists)/.test(match[2] as string));
  }
  return layers.size ? { current: [...layers.values()].filter(Boolean).length, total: layers.size } : undefined;
}

export function summarize(operation: Operation): OperationSummary {
  const tail = operation.output.slice(-8_000);
  let step: OperationSummary['step'];
  if (operation.kind === 'pull' || operation.kind === 'relay-pull') step = pullLayers(operation.output);
  else for (const match of tail.matchAll(/\[\s*(\d+)\/(\d+)\]/g)) step = { current: Number(match[1]), total: Number(match[2]) };
  const lastLine = tail.split('\n').map(line => line.trim()).filter(Boolean).at(-1)?.slice(0, 200) ?? '';
  const { output: _output, ...rest } = operation;
  return { ...rest, ...(step ? { step } : {}), lastLine };
}

export interface ContainerState { readonly name: string; readonly state: string }

/** The relay's image on the Docker host the backend uses (设置 → 后台任务). */
export interface RelayImageState {
  /** The image docker-compose.yml runs (RELAY_IMAGE, else gogost/gost:3). */
  readonly image: string;
  /** The machine whose Docker holds it: the backend's own. */
  readonly host: string;
  /** Docker's server version; '' when Docker does not answer (then `exists` is unknown and false). */
  readonly docker: string;
  readonly exists: boolean;
  /** What Docker says of the local copy, when there is one. */
  readonly id?: string; readonly digest?: string; readonly created?: string;
  /** The latest download of this image since the backend started, running or not. */
  readonly operation?: OperationSummary;
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export class Lifecycle {
  public onFinished?: (operation: Operation) => void;
  private readonly operations = new Map<string, Operation>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly busy = new Map<string, string>();
  /** The latest relay image download (manual or the one a container start waits for). */
  private relayPullId = '';

  public constructor(private readonly workspace: string, private readonly dockerPath: string) {}

  public operation(id: string): Operation | undefined { return this.operations.get(id); }
  public recent(): OperationSummary[] {
    return [...this.operations.values()].reverse().filter((op, index) => index < 30 || op.status === 'running').map(summarize);
  }

  public cancel(id: string): Operation {
    const operation = this.operations.get(id);
    if (!operation) throw new WorkspaceError('操作不存在');
    if (operation.status !== 'running' || operation.cancelRequestedAt) return operation;
    const control = this.controllers.get(id);
    if (!control || !operation.cancellable) throw new WorkspaceError('此步骤不可取消');
    operation.cancelRequestedAt = new Date().toISOString();
    operation.cancellable = false;
    control.abort();
    return operation;
  }

  /** Helper APIs return the helper state synchronously. Also expose their work in the same activity list. */
  public async manageHelper<T>(label: string, run: () => Promise<T>): Promise<T> {
    let result: Promise<T> | undefined;
    this.start('helper', label, async log => {
      log('正在' + label + '机器助手\n');
      result = run();
      await result;
      log('机器助手操作完成\n');
    });
    if (!result) throw new WorkspaceError('助手操作已在进行中');
    return result;
  }

  /** States of all CoderFleet-related containers, from one `docker ps` call. */
  public async containers(): Promise<Map<string, ContainerState>> {
    const { stdout } = await run(this.dockerPath, ['ps', '-a', '--format', '{{.Names}}\t{{.State}}'], { timeout: 10_000, maxBuffer: 4_000_000 });
    const result = new Map<string, ContainerState>();
    for (const line of stdout.split('\n')) {
      const [name, state] = line.split('\t');
      if (name) result.set(name, { name, state: state ?? '' });
    }
    return result;
  }

  public async image(): Promise<{ name: string; exists: boolean; dockerfile: boolean }> {
    const name = imageName(loadConfig(this.workspace));
    const exists = await this.imageExists(name);
    return { name, exists, dockerfile: existsSync(join(this.workspace, 'Dockerfile')) };
  }

  /** Whether Docker has this image locally. */
  public async imageExists(name: string): Promise<boolean> {
    try { await run(this.dockerPath, ['image', 'inspect', '--format', '{{.Id}}', name], { timeout: 10_000 }); return true; }
    catch { return false; }
  }

  public async dockerAvailable(): Promise<string> {
    try {
      const { stdout } = await run(this.dockerPath, ['version', '--format', '{{.Server.Version}}'], { timeout: 10_000 });
      return stdout.trim();
    } catch { return ''; }
  }

  /** A project of any account, also one that runs without a container. */
  private anyProject(name: string): WorkspaceProject {
    const project = readWorkspace(this.workspace).projects.find(item => item.name === name);
    if (!project) throw new WorkspaceError('项目不存在');
    return project;
  }

  private project(name: string): WorkspaceProject {
    const project = this.anyProject(name);
    if (project.account.runtime !== 'container') throw new WorkspaceError('该项目的账号不使用容器');
    return project;
  }

  private services(project: WorkspaceProject): string[] {
    return truthy(project.record.IDE ?? 'off') ? [project.service, 'ide-project-' + project.name] : [project.service];
  }

  private activeServices(): string[] {
    const services = readWorkspace(this.workspace).projects.filter(item => item.active && item.account.runtime === 'container').flatMap(item => this.services(item));
    if (!services.length) throw new WorkspaceError('没有已启用的容器项目');
    return services;
  }

  private compose(): string[] { return ['compose', '-f', join(this.workspace, 'docker-compose.yml')]; }

  private leadToolsStarting: Promise<void> | undefined;
  /** The 领航工具 relay's configuration as it was when this backend last started it (a proxy changed since: it is started again). */
  private leadRelayConfig: string | undefined;

  /**
   * Makes sure 领航工具 (the container 领航's local MCP servers run in, see generateCompose) is running, starting it (and its
   * relay) when it is not, and its relay again when the proxy it goes out through changed. Returns the command line that runs
   * `command` in it with stdin attached; `env` names variables the caller puts in the environment of that command line
   * (`docker exec -e NAME` takes the value from there, not from the argv).
   */
  public async leadTools(command: readonly string[], env: readonly string[] = []): Promise<string[]> {
    this.leadToolsStarting ??= (async () => {
      const generated = await generateCompose(this.workspace, this.dockerPath);
      if (generated.leadToolsProblem) throw new WorkspaceError('领航工具容器起不来：' + generated.leadToolsProblem);
      const relay = JSON.stringify(generated.leadGost);
      const running = (await this.containers()).get(LEAD_TOOLS_CONTAINER)?.state === 'running';
      if (running && relay === this.leadRelayConfig) return;
      const image = imageName(loadConfig(this.workspace));
      if (!running && !(await this.imageExists(image))) throw new WorkspaceError('领航工具容器要用的镜像 ' + image + ' 还没有，先在设置里下载或构建镜像');
      await this.prepare(() => undefined, [LEAD_TOOLS_SERVICE]);
      await run(this.dockerPath, [...this.compose(), '--profile', LEAD_TOOLS_PROFILE, 'up', '-d',
        ...(running ? ['--force-recreate', '--no-deps', LEAD_TOOLS_RELAY] : [LEAD_TOOLS_SERVICE])], { timeout: 180_000, maxBuffer: 4_000_000 });
      this.leadRelayConfig = relay;
    })().finally(() => { this.leadToolsStarting = undefined; });
    await this.leadToolsStarting;
    const locale = containerLocale(loadConfig(this.workspace));
    return [this.dockerPath, 'exec', '-i', ...localeExecArgs(locale), ...env.flatMap(name => ['-e', name]), LEAD_TOOLS_CONTAINER, ...command];
  }

  private start(kind: OperationKind, target: string, steps: (log: (text: string) => void, exec: (args: string[]) => Promise<void>, output: () => string, signal: AbortSignal) => Promise<void>, source?: string): Operation {
    // The relay's image has a lock of its own: downloading it never waits for, or holds up, the workspace image.
    const key = kind === 'helper' ? 'helper' : kind === 'relay-pull' ? 'relay-image' : kind === 'build' || kind === 'pull' ? 'image' : target === ALL_CONTAINERS ? 'all' : 'project:' + target;
    // One project's operation and one on all containers would run `docker compose` on the same services.
    const clash = key === 'all' ? [...this.busy.keys()].find(item => item.startsWith('project:')) : key === 'image' || key === 'relay-image' || key === 'helper' ? undefined : 'all';
    const current = this.operations.get(this.busy.get(key) ?? '') ?? this.operations.get(this.busy.get(clash ?? '') ?? '');
    if (current) {
      // Asking again for what is already running returns it, so the App can show its progress.
      if (current.kind === kind && current.target === target) return current;
      throw new WorkspaceError('正在' + LABELS[current.kind] + (current.kind === 'build' || current.kind === 'pull' ? '' : ' ' + current.target) + '，等它完成后再试');
    }
    const operation: Operation = { id: randomUUID(), kind, target, startedAt: new Date().toISOString(), status: 'running', output: '' };
    const control = new AbortController();
    if (kind === 'pull' || kind === 'build' || kind === 'relay-pull') {
      operation.cancellable = true;
      this.controllers.set(operation.id, control);
    }
    if (source) operation.source = source;
    this.operations.set(operation.id, operation);
    this.busy.set(key, operation.id);
    const log = (text: string): void => {
      operation.updatedAt = new Date().toISOString();
      operation.output += text;
      if (operation.output.length > MAX_OUTPUT) operation.output = operation.output.slice(-MAX_OUTPUT);
    };
    const exec = (args: string[]): Promise<void> => new Promise((resolve, reject) => {
      control.signal.throwIfAborted();
      // A tag change is a local commit point. Do not interrupt it or any subsequent config update.
      if (args[0] === 'tag') operation.cancellable = false;
      log('$ docker ' + args.join(' ') + '\n');
      // Buildx may run as a CLI plugin. Stop its process group, never the Docker daemon.
      const group = operation.cancellable === true && process.platform !== 'win32';
      const child = spawn(this.dockerPath, args, { cwd: this.workspace, stdio: ['ignore', 'pipe', 'pipe'], detached: group });
      const stop = (signal: NodeJS.Signals) => {
        if (!group || !child.pid) return child.kill(signal);
        try { process.kill(-child.pid, signal); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') log('无法结束 Docker 进程组，请检查执行机权限。\n');
        }
      };
      let force: NodeJS.Timeout | undefined;
      const cancel = () => {
        stop('SIGTERM');
        force = setTimeout(() => stop('SIGKILL'), 3000);
        force.unref();
      };
      control.signal.addEventListener('abort', cancel, { once: true });
      child.stdout.on('data', chunk => log(String(chunk)));
      child.stderr.on('data', chunk => log(String(chunk)));
      let failure: Error | undefined;
      child.once('error', error => { failure = error; });
      child.once('close', code => {
        clearTimeout(force);
        control.signal.removeEventListener('abort', cancel);
        if (control.signal.aborted) reject(control.signal.reason);
        else if (failure) reject(failure);
        else if (code === 0) resolve();
        else reject(new Error('docker ' + args[0] + ' 退出码 ' + code));
      });
    });
    void steps(log, exec, () => operation.output, control.signal).then(
      () => { operation.status = 'succeeded'; },
      error => {
        if (control.signal.aborted) {
          operation.status = 'cancelled';
          log('\n已取消本次操作，保留 Docker 缓存。\n');
        } else {
          operation.status = 'failed';
          operation.error = error instanceof Error ? error.message : String(error);
          log('\n' + operation.error + '\n');
        }
      },
    ).finally(() => {
      if (this.controllers.delete(operation.id)) operation.cancellable = false;
      operation.finishedAt = new Date().toISOString();
      this.busy.delete(key);
      this.onFinished?.(operation);
      // Bound retained log memory without evicting a long-running operation.
      if (this.operations.size > 60) {
        for (const [id, old] of this.operations) {
          if (old.status !== 'running') this.operations.delete(id);
          if (this.operations.size <= 60) break;
        }
      }
    });
    return operation;
  }

  /** Regenerates docker-compose.yml; returns the number of container projects. */
  public async writeCompose(): Promise<number> {
    return (await writeCompose(this.workspace, this.dockerPath)).projects;
  }

  /** Where the relay's image stands on this Docker host. */
  public async relayImage(): Promise<RelayImageState> {
    const image = relayImage(loadConfig(this.workspace));
    const latest = this.operations.get(this.relayPullId);
    const operation = latest && latest.target === image ? summarize(latest) : undefined;
    const base = { image, host: hostname(), ...(operation ? { operation } : {}) };
    const docker = await this.dockerAvailable();
    if (!docker) return { ...base, docker, exists: false };
    try {
      const { stdout } = await run(this.dockerPath, ['image', 'inspect', '--format', '{{.Id}}\t{{json .RepoDigests}}\t{{.Created}}', image], { timeout: 10_000 });
      const [id = '', digests = '', created = ''] = stdout.trim().split('\t');
      let digest = '';
      try { digest = (JSON.parse(digests) as string[])[0]?.split('@')[1] ?? ''; } catch { /* no digest (a local build) */ }
      return { ...base, docker, exists: true, ...(id ? { id } : {}), ...(digest ? { digest } : {}), ...(created ? { created } : {}) };
    } catch { return { ...base, docker, exists: false }; }
  }

  /**
   * Downloads the relay's image, or returns the download already running: the one
   * 设置 → 后台任务 starts and the one a container start waits for are the same.
   */
  public pullRelay(): Operation {
    const image = relayImage(loadConfig(this.workspace));
    const operation = this.start('relay-pull', image, async (_log, exec, output) => {
      // Docker's own network and registry settings: the relay cannot carry the download of its own image.
      try { await exec(['pull', image]); }
      catch (error) {
        // What Docker said last (no such image, a registry not reached…) is the reason shown, not just an exit code.
        const said = output().split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('$ docker')).at(-1) ?? '';
        throw new Error(said || (error instanceof Error ? error.message : String(error)));
      }
    });
    this.relayPullId = operation.id;
    return operation;
  }

  /** Whether the relay's image is being downloaded now (a container start waiting for it is not stuck). */
  public relayPulling(): boolean { return this.operations.get(this.relayPullId)?.status === 'running'; }

  /**
   * Writes docker-compose.yml and, when the services about to come up go through the relay and its image is
   * not here yet, downloads it (or waits for the download already running) first, so `docker compose up` never
   * pulls it on its own, out of sight.
   */
  private async prepare(log: (text: string) => void, services: readonly string[] | 'relay'): Promise<ComposeResult> {
    const result = await writeCompose(this.workspace, this.dockerPath);
    const compose = result.data.services as Record<string, { depends_on?: Record<string, unknown> }>;
    const needed = services === 'relay' ? Boolean(result.gost)
      : services.some(name => (result.gost && compose[name]?.depends_on?.['proxy-relay']) || compose[name]?.depends_on?.[LEAD_TOOLS_RELAY]);
    if (!needed) return result;
    const image = relayImage(loadConfig(this.workspace));
    if (await this.imageExists(image)) return result;
    const download = this.pullRelay();
    log('先下载 Goost 镜像 ' + image + '（设置 → 后台任务 里能看进度）\n');
    while (download.status === 'running') await sleep(300);
    if (download.status === 'cancelled') throw new Error('Goost 镜像下载已取消，未启动容器');
    if (download.status === 'failed') throw new Error('Goost 镜像 ' + image + ' 没有下载成功：' + (download.error ?? ''));
    log('Goost 镜像已下载\n');
    return result;
  }

  public build(): Operation {
    const config = loadConfig(this.workspace);
    const dockerfile = join(this.workspace, 'Dockerfile');
    if (!existsSync(dockerfile)) throw new WorkspaceError('工作区里没有 Dockerfile：' + dockerfile);
    const image = imageName(config);
    return this.start('build', image, async (_log, exec) => {
      // Image builds use Docker's own network, not the relay.
      await exec(['build', '--platform', config.BUILD_PLATFORM || 'linux/amd64', '--tag', image, '--file', dockerfile, this.workspace]);
    });
  }

  /**
   * Builds the project's own image from projects/<name>/Dockerfile (that directory is the
   * build context), under the project's image name or, without one, `coderfleet-<name>:latest`,
   * which then becomes the project's image. The container uses it once it is recreated.
   */
  public buildProject(name: string): Operation {
    const project = this.project(name);
    const config = loadConfig(this.workspace);
    const dockerfile = projectDockerfilePath(this.workspace, name);
    if (!existsSync(dockerfile)) throw new WorkspaceError('项目 ' + name + ' 还没有 Dockerfile');
    const image = projectImage(project) || defaultProjectImage(name);
    return this.start('build', image, async (log, exec) => {
      await exec(['build', '--platform', config.BUILD_PLATFORM || 'linux/amd64', '--tag', image, '--file', dockerfile, join(dockerfile, '..')]);
      if (!projectImage(this.project(name))) {
        setProjectImage(this.workspace, name, image);
        log('项目镜像已设为 ' + image + '。\n');
      }
      log('重启项目后容器使用新镜像。\n');
    });
  }

  /**
   * Downloads the image published with the App instead of building it: the one
   * for this Docker's processor, under the workspace's image name. The image
   * platform setting follows, so containers run it natively.
   */
  public pull(): Operation {
    const config = loadConfig(this.workspace);
    const image = imageName(config);
    const source = config.IMAGE_SOURCE || SETTINGS.IMAGE_SOURCE as string;
    // A mirror can be pinned by tag or digest. A registry port is not a tag.
    const pinned = source.includes('@') || source.lastIndexOf(':') > source.lastIndexOf('/');
    const initial = pinned ? source : source + ':' + VERSION.replace(/[+-].*$/, '');
    const operation = this.start('pull', image, async (log, exec, output, signal) => {
      const arch = (await run(this.dockerPath, ['version', '--format', '{{.Server.Arch}}'], { timeout: 10_000 })).stdout.trim();
      signal.throwIfAborted();
      if (arch !== 'amd64' && arch !== 'arm64') throw new WorkspaceError('没有适用于 ' + (arch || '这台机器') + ' 的现成镜像，请自己构建');
      const platform = 'linux/' + arch;
      // The image of this App version; a build ahead of its release has none yet and takes the newest.
      let reference = initial;
      try { await exec(['pull', '--platform', platform, reference]); }
      catch (error) {
        signal.throwIfAborted();
        const reason = output().split('\n').filter(line => line.trim() && !line.startsWith('$ docker')).at(-1)?.trim();
        const missing = /manifest unknown|manifest for .+ not found/i.test(reason ?? '') || reason?.endsWith(initial + ': not found');
        if (pinned || !missing) {
          throw new Error(reason || (error instanceof Error ? error.message : String(error)));
        }
        reference = source + ':latest';
        operation.source = reference;
        log('没有下载到这个版本的镜像，改为下载最新的。\n');
        await exec(['pull', '--platform', platform, reference]);
      }
      if (reference !== image) await exec(['tag', reference, image]);
      if ((config.BUILD_PLATFORM || SETTINGS.BUILD_PLATFORM) !== platform) {
        writeSettings(this.workspace, { BUILD_PLATFORM: platform });
        log('镜像平台已改为 ' + platform + '；已有的容器重启后使用新镜像。\n');
      }
    }, initial);
    return operation;
  }

  public startProject(name: string): Operation {
    const project = this.project(name);
    if (!project.active) throw new WorkspaceError('项目已停用，请先启用');
    return this.start('start', name, async (log, exec) => {
      await this.prepare(log, this.services(project));
      await exec([...this.compose(), 'up', '-d', ...this.services(project)]);
    });
  }

  /**
   * Carries out a checked plan (project-create.ts): the directory, the line in projects.conf, the container, and git
   * in it. A step that fails takes back what this operation made: the container, the line, a directory it made,
   * and what it put into an empty one. A directory that was there with files in it is never touched.
   */
  public createProject(plan: ProjectPlan): Operation | undefined {
    // A directory already there is added (and started when asked) as 新建项目 always did it: a container that does not start
    // leaves the project listed, to be started again from the Projects page; nothing here is ever taken back.
    if (plan.mode === 'existing') {
      addProject(this.workspace, { uid:plan.uid, name: plan.name, accounts: plan.accounts, path: plan.path });
      if (!plan.start) return undefined;
      // A start refused on the spot (another container operation running) leaves nothing behind: the line comes out again, so
      // the same request (or 领航's card, still open) can simply be tried again later.
      try { return this.startProject(plan.name); }
      catch (error) { removeProject(this.workspace, plan.name); throw error; }
    }
    return this.start('create', plan.name, async (log, exec, output) => {
      let added = false;
      let made = false;
      try {
        if (plan.makeDirectory) {
          mkdirSync(dirname(plan.path), { recursive: true });
          // Never take ownership of a directory another process created after planning.
          mkdirSync(plan.path);
          made = true;
        }
        addProject(this.workspace, { uid:plan.uid, name: plan.name, accounts: plan.accounts, path: plan.path });
        added = true;
        log('已加入项目列表：' + plan.name + ' → ' + plan.path + '\n');
        const project = this.project(plan.name);
        await this.prepare(log, this.services(project));
        await exec([...this.compose(), 'up', '-d', ...this.services(project)]);
        // Linux bind mounts keep numeric owners. When the agent runs as root, give only a
        // newly created directory to the image's runtime user and run Git as that user too.
        let user = process.getuid && process.getgid ? ['--user', process.getuid() + ':' + process.getgid()] : [];
        if (process.platform === 'linux' && process.getuid?.() === 0) {
          const { stdout } = await run(this.dockerPath, ['exec', '--workdir', '/', project.container,
            'sh', '-ec', 'echo "$(id -u):$(id -g)"'], { timeout: 10_000 });
          const owner = stdout.trim();
          if (!/^\d+:\d+$/.test(owner)) throw new WorkspaceError('无法确认项目容器的运行用户');
          if (made && owner !== '0:0') {
            await exec(['exec', '--workdir', '/', '--user', '0:0', project.container, 'chown', '-h', owner, '/workspace']);
          }
          user = ['--user', owner];
        }
        // Ignore the image's Git settings and never prompt for credentials.
        const git = (...args: string[]) => exec(['exec', ...user, '-e', 'HOME=/tmp', '-e', 'GIT_TERMINAL_PROMPT=0', '-e', 'GIT_CONFIG_NOSYSTEM=1', project.container,
          'git', '-c', 'safe.directory=*', ...args]);
        // A transfer that stalls (the relay gone, say) gives up instead of holding the project's operations for good.
        if (plan.mode === 'clone') await git('-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60', 'clone', '--', plan.url, '/workspace');
        if (plan.mode === 'init') {
          await git('init', '-b', 'main', '/workspace');
          if (plan.commit) await git('-C', '/workspace', '-c', 'user.name=CoderFleet', '-c', 'user.email=coderfleet@localhost', 'commit', '--allow-empty', '-m', '初始提交');
        }
        log('\n项目 ' + plan.name + ' 建好了；没有建远程仓库，也没有推送\n');
      } catch (error) {
        // What git (or Docker) said last is the reason the App and 领航 show, not just an exit code.
        const said = output().split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('$ docker')).at(-1) ?? '';
        log('\n没建成，撤回这次做的改动\n');
        if (added) {
          const container = readWorkspace(this.workspace).projects.find(item => item.name === plan.name)?.container;
          try { if (container && (await this.containers()).has(container)) await exec(['rm', '--force', container]); } catch (cleanup) { log('删除容器失败：' + String(cleanup) + '\n'); }
          try { removeProject(this.workspace, plan.name); } catch { /* already gone */ }
          try { if (readWorkspace(this.workspace).projects.some(item => item.active && item.account.runtime === 'container')) await this.writeCompose(); } catch { /* the next start writes it */ }
        }
        // Made here: taken away (only the directory itself: a parent made on the way may hold another one by now). Empty before:
        // emptied again (a clone or init that stopped half way). planProject made sure it is no other project's.
        if (made) rmSync(plan.path, { recursive: true, force: true });
        else if (!plan.makeDirectory && existsSync(plan.path)) for (const entry of readdirSync(plan.path)) rmSync(join(plan.path, entry), { recursive: true, force: true });
        throw new Error((plan.mode === 'clone' ? '克隆没成功' : '建仓库没成功') + (said ? '：' + said : '') + '（' + (error instanceof Error ? error.message : String(error)) + '）');
      }
    });
  }

  /** The project's containers (its own and its IDE's) that Docker has running, restarting or paused. */
  private async upContainers(projects: readonly WorkspaceProject[]): Promise<string[]> {
    const containers = await this.containers();
    return projects.flatMap(project => [project.container, 'coderfleet-ide-' + project.name])
      .filter(name => ['running', 'restarting', 'paused'].includes(containers.get(name)?.state ?? ''));
  }

  /**
   * Stops the project's containers by name, not through docker-compose.yml: a disabled project has no service
   * there once the file is written again, and its container may still be running.
   */
  public stopProject(name: string): Operation {
    const project = this.project(name);
    return this.start('stop', name, async (log, exec) => {
      const up = await this.upContainers([project]);
      if (up.length) await exec(['stop', ...up]);
      else log('容器没有在运行。\n');
    });
  }

  public restartProject(name: string): Operation {
    const project = this.project(name);
    if (!project.active) throw new WorkspaceError('项目已停用，请先启用');
    return this.start('restart', name, async (log, exec) => {
      // Before stopping, so the container is not down while the image downloads.
      await this.prepare(log, this.services(project));
      await exec([...this.compose(), 'stop', ...this.services(project)]);
      await exec([...this.compose(), 'up', '-d', ...this.services(project)]);
    });
  }

  /** Starts the containers of every enabled project (and, through them, the relay). */
  public startAll(): Operation {
    const services = this.activeServices();
    return this.start('start', ALL_CONTAINERS, async (log, exec) => {
      await this.prepare(log, services);
      await exec([...this.compose(), 'up', '-d', ...services]);
    });
  }

  /** Stops every container in docker-compose.yml, the relay included. Containers are kept, so what was installed in them stays. */
  public stopAll(): Operation {
    if (!existsSync(join(this.workspace, 'docker-compose.yml'))) throw new WorkspaceError('还没有启动过容器');
    return this.start('stop', ALL_CONTAINERS, async (_log, exec) => {
      await exec([...this.compose(), '--profile', LEAD_TOOLS_PROFILE, 'stop']);
      // Disabled projects are not in the file, and their containers may still run.
      const left = await this.upContainers(readWorkspace(this.workspace).projects.filter(item => item.account.runtime === 'container'));
      if (left.length) await exec(['stop', ...left]);
    });
  }

  /** Stops everything, then starts the enabled projects from a freshly written docker-compose.yml. */
  public restartAll(): Operation {
    const services = this.activeServices();
    return this.start('restart', ALL_CONTAINERS, async (log, exec) => {
      await this.prepare(log, services);
      await exec([...this.compose(), '--profile', LEAD_TOOLS_PROFILE, 'stop']);
      await exec([...this.compose(), 'up', '-d', ...services]);
    });
  }

  /**
   * Recreates the relay from a freshly written configuration, so a forward added
   * since it started (the machine helper's) takes effect. Running tasks lose
   * their connections for a few seconds.
   */
  public restartRelay(): Operation {
    return this.start('restart', 'proxy-relay', async (log, exec) => {
      if (!(await this.prepare(log, 'relay')).gost) throw new WorkspaceError('没有走 relay 的项目，不需要转发');
      await exec([...this.compose(), 'up', '-d', '--force-recreate', '--no-deps', 'proxy-relay']);
    });
  }

  /**
   * Stops and removes the project's containers, then removes it from projects.conf. Files stay.
   * A project whose account runs without a container has none, so Docker is not asked.
   */
  public removeProject(name: string): Operation {
    const project = this.anyProject(name);
    return this.start('remove', name, async (log, exec) => {
      if (project.account.runtime === 'container') {
        const containers = await this.containers();
        for (const container of [project.container, 'coderfleet-ide-' + project.name]) {
          if (containers.has(container)) await exec(['rm', '--force', container]);
        }
      }
      removeProject(this.workspace, name);
      log('已从 projects.conf 移除；项目目录和账号数据保留。\n');
      // So that a new project of the same name does not get its environment variables, Dockerfile or IDE data.
      const kept = archiveProjectFiles(this.workspace, name);
      if (kept) log('它的环境变量、Dockerfile 和 IDE 数据移到了 ' + kept + '。\n');
      // The removal is done: another project's broken settings must not make it fail.
      try {
        if (readWorkspace(this.workspace).projects.some(item => item.active && item.account.runtime === 'container')) await this.writeCompose();
      } catch (error) { log('docker-compose.yml 这次没有重写（' + (error instanceof Error ? error.message : String(error)) + '），下次启动容器时再写。\n'); }
    });
  }
}
