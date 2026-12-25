// No HTTP listener, scheduler, search database or agent history on the site.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { initWorkspace, readWorkspace, projectAs, loadConfig, type WorkspaceProject } from './conf.js';
import { ManagementReceipts } from './host-receipts.js';
import { Transfers, isUpload } from './host-files.js';
import { siteRoutes } from './server.js';
import { imageName } from './compose.js';
import { Workspace } from './lead-workspace.js';
import { assertProjectDirectory, planProject, type CreateProjectInput } from './project-create.js';
import { resolveInside, sentFile } from './files.js';
import { Jobs } from './jobs.js';
import { LocalExecution, claudeModels } from './tasks.js';
import { assertContainer, models, codexModels, grokModels } from './docker.js';
import { checkTranscript, transcript } from './fork.js';
import { harnessModels, harnessSelection } from './dsh.js';
import { Lifecycle } from './lifecycle.js';
import { Terminals } from './terminal.js';
import { ProjectBrowsers } from './project-browser.js';
import { UsageTracker } from './usage.js';
import { HelperHost } from './helper-host.js';
import { atomicJSON, record, text, identifier, message, type RecordValue, type Turn } from './state.js';
import { Channel, connect, endpoint, PROTOCOL, SiteError, type Socket } from './host-protocol.js';
import { Uncertain, type ControlInput, type WorkerRef } from './execution.js';
import { VERSION } from './version.js';
import { retireBundledSkills } from './skills.js';
import { projectAliases } from './project-match.js';
import { PdfFile } from './pdf.js';
import { ScheduleChecks } from './schedule-check.js';

export interface SiteConfig {
  address: string;
  id: string;
  token: string;
  dockerPath?: string;
}
interface Started {
  id: string;
  projectId: string;
  projectUid: string;
  account: string;
  createdAt: string;
  token: string;
  hash: string;
  phase: 'prepared' | 'launching' | 'running' | 'finished' | 'failed';
  error?: string;
  stopped?: boolean;
}
export function siteConfig(root: string): SiteConfig {
  return JSON.parse(readFileSync(join(root, 'host.json'), 'utf8'));
}
export async function joinSite(root: string, address: string, code: string, dockerPath?: string) {
  const url = endpoint(address);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (existsSync(join(root, 'host.json'))) throw new Error('这台机器已经加入过，请先核对原来的登记');
  const response = await fetch(new URL('join', url), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + code.trim() },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('加入码无效或已过期');
  const { id, token } = record(await response.json());
  if (!text(token)) throw new Error('加入失败');
  atomicJSON(join(root, 'host.json'), { address, id: identifier(id), token, dockerPath }, true);
  return id;
}

export class HostAgent {
  private readonly files = new Transfers();
  private readonly lifecycle: Lifecycle;
  private readonly terminals: Terminals;
  private readonly browsers: ProjectBrowsers;
  private readonly usage: UsageTracker;
  private readonly helper: HelperHost;
  private readonly jobs: Jobs;
  private readonly room: Workspace;
  private readonly worker: LocalExecution;
  private readonly routes: ReturnType<typeof siteRoutes>;
  private readonly config: SiteConfig;
  private readonly docker: string;
  private readonly operations: string;
  private readonly receipts: ManagementReceipts;
  private readonly running = new Map<string, Started>();
  private readonly instance: string;
  private socket?: Socket;
  private connected = false;
  private stopped = false;
  private readonly abort = new AbortController();
  private readonly sweep: NodeJS.Timeout;
  private readonly checks: ScheduleChecks;
  constructor(private readonly root: string) {
    this.config = siteConfig(root);
    this.docker = this.config.dockerPath || 'docker';
    this.operations = join(root, 'operations');
    mkdirSync(this.operations, { recursive: true, mode: 0o700 });
    const instance = join(this.operations, 'instance');
    if (!existsSync(instance)) writeFileSync(instance, randomUUID(), { flag: 'wx', mode: 0o600 });
    this.instance = readFileSync(instance, 'utf8');
    if (!existsSync(join(root, 'config.conf'))) initWorkspace(root, fileURLToPath(new URL('../template/', import.meta.url)));
    this.lifecycle = new Lifecycle(root, this.docker);
    this.receipts = new ManagementReceipts(this.operations, this.lifecycle);
    this.terminals = new Terminals(root, this.docker);
    this.browsers = new ProjectBrowsers(this.docker);
    this.usage = new UsageTracker(root, this.docker);
    this.helper = new HelperHost(root, this.docker);
    this.jobs = new Jobs(root, this.docker);
    this.room = new Workspace(this.docker, {
      home: join(root, 'read-only-room'),
      scratch: root,
      image: () => imageName(loadConfig(root)),
      platform: () => loadConfig(root).BUILD_PLATFORM || 'linux/amd64',
      timeZone: () => loadConfig(root).CONTAINER_TIMEZONE || 'UTC',
      projects: () => readWorkspace(root).projects.map((p) => ({ id: p.name, path: p.path })),
      kept: () => [root, ...readWorkspace(root).accounts.flatMap((a) => (a.envFile ? [a.envFile] : []))],
      refused: (path) => {
        try {
          assertProjectDirectory(root, path);
          return '';
        } catch (e) {
          return message(e);
        }
      },
    });
    this.worker = new LocalExecution(this.docker);
    this.checks = new ScheduleChecks(this.docker, this.root);
    this.worker.taskEnv = async (p, t) => (await this.helper.grant(p, t.id)).env;
    for (const name of readdirSync(this.operations))
      if (/^start-[\w-]+\.json$/.test(name)) {
        const row: Started = JSON.parse(readFileSync(join(this.operations, name), 'utf8'));
        if (row.phase === 'prepared') {
          row.phase = 'failed';
          row.error = '启动前进程已退出';
          row.token = '';
          atomicJSON(this.path(row.id), row);
        }
        if (row.phase === 'running' || row.phase === 'launching') this.running.set(row.id, row);
      }
    this.routes = siteRoutes(
      root,
      this.lifecycle,
      this.terminals,
      this.browsers,
      this.usage,
      this.helper,
      () => [...this.running.values()].map((row) => ({ ...row, status: 'running' }) as unknown as Turn),
      (p) => p.account,
      () => {
        void this.room.remove();
      },
      true
    );
    this.sweep = setInterval(() => this.reap(), 1000);
    this.sweep.unref();
  }
  private reap() {
    if (!this.running.size) return;
    for (const row of this.running.values()) {
      const p = readWorkspace(this.root).projects.find((x) => x.record.UID === row.projectUid);
      if (!p) continue;
      if (existsSync(join(p.path, '.coderfleet-tasks', row.id + '.exit'))) {
        this.finished(row);
      } else if (row.stopped) void this.worker.stop(p, { ...row, controlToken: row.token, controlReady: true }).catch(() => {});
    }
  }
  private finished(row: Started) {
    row.phase = 'finished';
    row.token = '';
    atomicJSON(this.path(row.id), row);
    this.running.delete(row.id);
    this.worker.forget(row.id);
    void this.helper.revoke(row.id).catch(() => {});
  }
  private path(id: string) {
    return join(this.operations, 'start-' + identifier(id) + '.json');
  }
  private async start(p: WorkspaceProject, turn: Turn, run: RecordValue) {
    const path = this.path(turn.id);
    const hash = createHash('sha256')
      .update(JSON.stringify([turn, run]))
      .digest('hex');
    if (existsSync(path)) {
      const old: Started = JSON.parse(readFileSync(path, 'utf8'));
      if (old.hash !== hash) throw new SiteError('同一回合内容不一致');
      if (old.phase === 'failed') throw new SiteError(old.error || '启动失败');
      if (old.phase === 'prepared' || old.phase === 'launching') throw new Uncertain('正在核对原回合');
      return;
    }
    const row: Started = {
      id: turn.id,
      projectId: p.name,
      projectUid: identifier(p.record.UID),
      account: p.account.name,
      createdAt: turn.createdAt,
      token: randomBytes(32).toString('hex'),
      hash,
      phase: 'prepared',
    };
    atomicJSON(path, row, true);
    try {
      await assertContainer(this.docker, p);
      retireBundledSkills(join(this.root, 'accounts', p.account.name), p.account.type);
      // Preparation failures are definitive. Only a lost Docker launch reply is uncertain.
      await this.worker.start(p, { ...turn, controlToken: row.token }, run, () => {
        row.phase = 'launching';
        atomicJSON(path, row);
        this.running.set(row.id, row);
      });
      if (row.phase === 'launching') {
        row.phase = 'running';
        atomicJSON(path, row);
      }
    } catch (error) {
      if (row.phase === 'launching') throw new Uncertain('启动结果待核对');
      row.phase = 'failed';
      row.error = message(error);
      row.token = '';
      atomicJSON(path, row);
      await this.helper.revoke(row.id).catch(() => {});
      throw error;
    }
  }
  private async site(method: string, path: string, input: unknown, uid?: string) {
    const url = new URL('/' + path, 'http://site');
    for (const [verb, pattern, handler] of this.routes) {
      const match = pattern.exec(url.pathname.slice(1));
      if (!match || method !== verb) continue;
      const req = Readable.from([Buffer.from(JSON.stringify(input ?? {}))]) as IncomingMessage;
      req.headers = uid ? { 'x-site-uid': uid } : {};
      const result = await handler(req, match.slice(1), url);
      return result instanceof PdfFile ? result.render(url.searchParams.get('page')) : result;
    }
    throw new SiteError('不支持这项执行机操作', 404);
  }
  private async snapshot(ids: unknown) {
    // The roster and operation status must describe the same instant. Docker probes may finish after a removal.
    const receipts = this.receipts.lookup(ids);
    const operations = this.lifecycle.recent();
    const { accounts, projects } = readWorkspace(this.root);
    void this.usage.poll(accounts, projects, new Set([...this.running.values()].map((item) => item.account))).catch(() => {});
    const [accountViews, projectViews, docker, image] = await Promise.all([
      this.site('GET', 'accounts', {}), this.site('GET', 'projects', {}),
      this.lifecycle.dockerAvailable(), this.lifecycle.image(),
    ]);
    return {
      instance: this.instance,
      platform: process.platform,
      arch: process.arch,
      docker, image,
      accounts: accounts.map((a) => ({ NAME: a.name, TYPE: a.type, AUTH: a.auth, PROXY: a.proxy, RUNTIME: a.runtime })),
      projects: projects.map((p) =>
        Object.fromEntries(
          Object.entries(p.record).filter(([key]) =>
            [
              'UID',
              'NAME',
              'PATH',
              'ACCOUNT',
              'SECONDARY_ACCOUNTS',
              'ACTIVE',
              'CONTAINER_PREFIX',
              'HELPER_ACCESS',
              'MERGE_BRANCH',
            ].includes(key)
          )
        )
      ),
      aliases: Object.fromEntries(projects.map((p) => [p.name, projectAliases(p.path, p.name, p.record)])),
      operations,
      receipts,
      accountViews,
      projectViews,
      active: [...this.running.keys()],
    };
  }
  private async handle(op: string, input: RecordValue): Promise<unknown> {
    if (op === 'snapshot') return this.snapshot(input.requests);
    if (input.instance !== this.instance) throw new SiteError('执行记录目录已变更');
    if (op === 'plan') return planProject(this.root, input.plan as CreateProjectInput);
    if (op === 'download') return this.files.read(input);
    if (op === 'site') {
      if (input.method !== 'GET' && existsSync(join(this.root, '.installing'))) throw new SiteError('执行机升级中');
      const match = /^projects\/([\w-]+)(?:\/|\?|$)/.exec(text(input.path));
      if (match && !readWorkspace(this.root).projects.some((p) => p.name === match[1] && p.record.UID === input.uid))
        throw new SiteError('项目身份不匹配');
      const run = () => this.site(text(input.method), text(input.path), input.body, text(input.uid));
      return this.files.result(input.requestId ? await this.receipts.run(identifier(input.requestId), run) : await run());
    }
    const { projects } = readWorkspace(this.root);
    const base = projects.find((p) => p.name === input.name && p.record.UID === input.uid);
    const p = base && projectAs(base, text(input.account) || base.account.name);
    if (!p) throw new SiteError('项目或账号已变更');
    if (op === 'upload') return this.files.upload(p, input);
    if (op === 'evidence') return this.files.evidence(p, input);
    if (op === 'attachments') {
      for (const file of Array.isArray(input.files) ? input.files : []) {
        if (!isUpload(file) || !existsSync(join(p.path, '.coderfleet-uploads', file))) throw new SiteError('附件已不存在');
      }
      return;
    }
    if (op === 'namedFile') {
      const root = input.job ? resolveInside(p.path, '.coderfleet-work/' + identifier(input.job)).target : p.path;
      return this.files.offer(resolveInside(root, text(input.path)).target);
    }
    if (op === 'room') {
      const mounted = await this.room.start();
      if (!mounted.projects.includes(p.name)) throw new SiteError('项目未挂载到工作间');
      const stdout: Buffer[] = [],
        stderr: Buffer[] = [];
      let bytes = 0;
      const abort = new AbortController();
      const collect = (parts: Buffer[]) => (b: Buffer) => {
        bytes += b.length;
        if (bytes > 16 * 1024 * 1024) abort.abort();
        else parts.push(b);
      };
      const result = await this.room.exec(text(input.command), {
        cwd: text(input.cwd) || '/projects/' + p.name,
        timeoutMs: Number(input.timeoutMs) || 60000,
        signal: abort.signal,
        onData: collect(stdout),
        onError: collect(stderr),
      });
      return { result, out: Buffer.concat(stdout).toString('base64'), err: Buffer.concat(stderr).toString('base64') };
    }
    if (op === 'helperPending') {
      const ids = new Set([...this.running.values()].filter((row) => row.projectUid === input.uid).map((row) => row.id));
      return ((await this.helper.pending()) ?? []).filter((item) => ids.has(item.task));
    }
    if (op === 'helperDecide') {
      const waiting = ((await this.helper.pending()) ?? []).find((item) => item.id === input.key && item.task === input.task);
      if (!waiting || this.running.get(waiting.task)?.projectUid !== p.record.UID) throw new SiteError('原申请已过期');
      return this.helper.decide(waiting.id, input.decision === 'allow' ? 'allow' : input.decision === 'allow-task' ? 'allow-task' : 'deny');
    }
    if (op === 'job') {
      await assertContainer(this.docker, p);
      return this.jobs.onSite(p, text(input.action), record(input.data));
    }
    if (op === 'check') return assertContainer(this.docker, p);
    if (op === 'ensure') {
      try {
        await assertContainer(this.docker, p);
        return;
      } catch {
        /* start */
      }
      const job = this.lifecycle.startProject(p.name);
      while (job.status === 'running') await sleep(250);
      if (job.status !== 'succeeded') throw new SiteError(job.error || '容器启动失败');
      return assertContainer(this.docker, p);
    }
    if (op === 'checkTranscript') return checkTranscript(this.root, p.account.name, text(input.session), text(input.uuid));
    if (op === 'transcript') return Boolean(transcript(this.root, p.account.name, text(input.session)));
    if (op === 'selectModel')
      return harnessSelection(p.account, text(input.model), typeof input.previous === 'string' ? input.previous : undefined);
    if (op === 'models') {
      const type = p.account.type;
      if (type === 'dsh') return harnessModels(p.account);
      return (type === 'claude' ? claudeModels : type === 'codex' ? codexModels : type === 'grok' ? grokModels : models)(this.docker, p);
    }
    if (op === 'schedule')
      return this.checks.run(identifier(input.id), {
        command: text(input.command),
        container: p.container,
        relay: p.account.proxy !== 'off',
        projectPath: p.path,
        platform: loadConfig(this.root).BUILD_PLATFORM || 'linux/amd64',
      });
    if (op === 'sent') {
      const mode = input.download === true ? 'download' : input.preview === 'video' ? 'video' : input.preview === true;
      const result = sentFile(p.path, text(input.answer), text(input.path), mode);
      return result instanceof PdfFile ? result.render(typeof input.page === 'string' ? input.page : null) : this.files.result(result);
    }
    if (op === 'start') {
      if (existsSync(join(this.root, '.installing'))) throw new SiteError('执行机升级中');
      const turn = input.turn as Turn;
      if (
        turn.projectId !== p.name ||
        turn.projectUid !== p.record.UID ||
        turn.account !== p.account.name ||
        turn.hostId !== this.config.id
      )
        throw new SiteError('派发绑定不匹配');
      return this.start(p, turn, record(input.run));
    }
    const id = identifier(input.id);
    if (!existsSync(this.path(id))) throw new Uncertain('找不到原执行记录');
    const row: Started = this.running.get(id) ?? JSON.parse(readFileSync(this.path(id), 'utf8'));
    if (row.projectUid !== p.record.UID || row.account !== p.account.name) throw new SiteError('回合绑定不匹配');
    const ref: WorkerRef = { ...row, controlToken: row.token, controlReady: input.ready === true, launchedAt: row.createdAt };
    if (op === 'sample') {
      if (row.phase === 'failed') return { offset: 0, length: 0, data: '', failure: row.error || '启动失败' };
      const result = await this.worker.sample(p, ref, Number(input.offset));
      if (result.exit !== undefined || (result.failure && row.phase === 'running')) this.finished(row);
      if (row.phase === 'launching' && !result.length && result.exit === undefined) result.pending = true;
      return result;
    }
    if (op === 'control' && row.phase === 'finished') throw new SiteError('回合已结束');
    if (op === 'control') return this.worker.control(p, ref, input.control as ControlInput);
    if (op === 'stop') {
      if (row.phase === 'finished') return;
      row.stopped = true;
      atomicJSON(this.path(id), row);
      return this.worker.stop(p, ref);
    }
    throw new SiteError('不支持这项操作');
  }

  async serve() {
    let delay = 1000;
    while (!this.stopped) {
      const url = new URL('connect', endpoint(this.config.address));
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = (this.socket = connect(url.href, this.config.token));
      const code = await new Promise<number>((resolve) => {
        socket.on('error', () => socket.terminate());
        // ws only times out the HTTP upgrade. Channel heartbeats start after the session reply.
        let sessionTimeout: NodeJS.Timeout | undefined;
        socket.once('open', () => {
          sessionTimeout = setTimeout(() => socket.terminate(), 10_000);
          socket.send(JSON.stringify({ id: this.config.id, protocol: PROTOCOL, version: VERSION, clock: Date.now() }));
        });
        socket.once('message', (bytes: Buffer) => {
          clearTimeout(sessionTimeout);
          try {
            const session = identifier(record(JSON.parse(bytes.toString())).session);
            new Channel(socket, session, (op, input) => this.handle(op, input));
            delay = 1000;
            this.connected = true;
          } catch {
            socket.terminate();
          }
        });
        socket.once('close', (code: number) => {
          clearTimeout(sessionTimeout);
          resolve(code);
        });
      });
      this.files.close();
      this.connected = false;
      this.terminals.shutdown();
      this.browsers.shutdown();
      if (code === 4003 || code === 4004 || this.stopped) break;
      await sleep(delay + Math.random() * 250, undefined, { signal: this.abort.signal }).catch(() => {});
      delay = Math.min(delay * 2, 30000);
    }
  }
  online() {
    return this.connected;
  }
  close() {
    this.stopped = true;
    this.abort.abort();
    clearInterval(this.sweep);
    this.socket?.terminate();
    this.terminals.shutdown();
    this.browsers.shutdown();
  }
}
