import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { acceptor, Channel, PROTOCOL, SiteError } from './host-protocol.js';
import { VERSION } from './version.js';
import { atomicJSON, identifier, message, record, text, type RecordValue, type Turn } from './state.js';
import { readWorkspace, workspaceFromRecords, NAME, type ConfRecord, type WorkspaceProject } from './conf.js';
import { summarize, type Operation } from './lifecycle.js';
import type { Execution } from './execution.js';

import type { Receipt } from './host-receipts.js';
import { Uncertain } from './execution.js';

interface SiteRequest extends Receipt {
  device: string;
  method: string;
  kind: string;
  name: string;
  change?: 'create' | 'remove';
  time: string;
}
const unresolved = (r: Receipt) => r.status === 'unknown' || r.status === 'running';
interface Snapshot {
  receipts?: Receipt[];
  instance: string;
  platform: string;
  arch: string;
  docker: string;
  image?: { name: string; exists: boolean };
  accounts: ConfRecord[];
  projects: ConfRecord[];
  accountViews: RecordValue[];
  projectViews: RecordValue[];
  aliases: Record<string, string[]>;
  active: string[];
  operations: RecordValue[];
}
interface Host {
  id: string;
  name: string;
  digest: string;
  revoked?: boolean;
  lastSeen?: string;
  instance?: string;
  accounts: string[];
  projects: Record<string, string>;
  requests?: SiteRequest[];
  snapshot?: Snapshot;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const label = (value: unknown) => {
  const name = text(value).trim();
  if (!name || name.length > 64 || /[\r\n\0]/.test(name)) throw new SiteError('请填写机器名称');
  return name;
};
export const hostOf = (p: { record: ConfRecord }) => p.record.HOST ?? 'local';

export class Fleet {
  private readonly file: string;
  private readonly hosts: Host[];
  private readonly invites = new Map<string, { name: string; expires: number }>();
  private readonly channels = new Map<string, Channel>();
  private readonly issues = new Map<string, string>();
  private readonly syncing = new Map<string, Promise<void>>();
  private readonly streams = new Map<string, { host: string; device: string }>();
  private readonly operations = new Map<string, string>();
  private readonly timer: NodeJS.Timeout;
  constructor(
    readonly workspace: string,
    state: string,
    private readonly live: () => readonly Turn[],
    private readonly wake: () => void
  ) {
    this.file = join(state, 'hosts.json');
    mkdirSync(state, { recursive: true, mode: 0o700 });
    this.hosts = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : [];
    for (const host of this.hosts) {
      for (const op of host.snapshot?.operations ?? []) this.operations.set(identifier(op.id), host.id);
    }
    this.timer = setInterval(() => {
      for (const id of this.channels.keys()) void this.refresh(id).catch(() => {});
      for (const [key, invite] of this.invites) if (invite.expires <= Date.now()) this.invites.delete(key);
    }, 10000);
    this.timer.unref();
  }
  get enabled() {
    return this.hosts.length > 0;
  }
  private save() {
    atomicJSON(this.file, this.hosts);
  }
  private host(id: string) {
    const h = this.hosts.find((item) => item.id === id);
    if (!h) throw new SiteError('找不到执行机 ' + id);
    return h;
  }
  private channel(id: string) {
    const channel = this.channels.get(id);
    if (!channel || this.issues.has(id)) throw new SiteError(this.info(id).reason);
    return channel;
  }
  info(id: string) {
    const h = this.hosts.find((item) => item.id === id);
    const name = id === 'local' ? '本机' : id === 'history' ? '迁入历史' : h?.name || id;
    const issue =
      id === 'local'
        ? ''
        : id === 'history'
          ? '只读'
          : !h
            ? '未登记'
            : h.revoked
              ? '已撤销'
              : (this.issues.get(id) ?? (!this.channels.has(id) ? '离线' : ''));
    return { hostId: id, hostName: name, availability: issue ? 'offline' : 'online', reason: issue ? name + ' ' + issue : '' };
  }
  list() {
    const all = this.workspaceView();
    return ['local', ...this.hosts.map((h) => h.id)].map((id) => {
      const h = this.hosts.find((x) => x.id === id);
      const info = this.info(id);
      return {
        ...info,
        id,
        name: info.hostName,
        revoked: !!h?.revoked,
        lastSeen: h?.lastSeen,
        platform: h ? h.snapshot?.platform : process.platform,
        arch: h ? h.snapshot?.arch : process.arch,
        docker: h?.snapshot?.docker,
        image: h?.snapshot?.image,
        projectCount: all.projects.filter((x) => hostOf(x) === id).length,
        accountCount: all.accounts.filter((x) => hostOf(x) === id).length,
      };
    });
  }
  invite(name: unknown) {
    if (readWorkspace(this.workspace).projects.some((p) => !p.record.UID))
      throw new SiteError('旧工作区需先停服运行 fleet preflight 和 fleet upgrade，再邀请执行机');
    const code = randomBytes(24).toString('base64url'),
      expires = Date.now() + 600000;
    this.invites.set(hash(code), { expires, name: label(name) });
    return { code, expiresAt: new Date(expires).toISOString() };
  }
  redeem(code: string) {
    const invite = this.invites.get(hash(code));
    this.invites.delete(hash(code));
    if (!invite || invite.expires <= Date.now()) return;
    const token = randomBytes(32).toString('base64url'),
      id = 'h_' + randomBytes(8).toString('hex');
    this.hosts.push({ id, name: invite.name, digest: hash(token), accounts: [], projects: {} });
    this.save();
    return { id, token };
  }
  rename(id: string, name: unknown) {
    this.host(id).name = label(name);
    this.save();
    return this.info(id);
  }
  async revoke(id: string, force: boolean) {
    const h = this.host(id);
    if (!force && this.channels.has(id)) await this.refresh(id, true);
    if (
      !force &&
      (h.requests?.some(unresolved) ||
        h.snapshot?.active?.length ||
        this.live().some((t) => t.hostId === id) ||
        (!this.channels.has(id) && (h.accounts.length || Object.keys(h.projects).length)))
    )
      throw new SiteError('无法确认任务全部结束。紧急撤销后，远端进程可能仍在运行');
    h.revoked = true;
    h.digest = '';
    this.save();
    this.channels.get(id)?.close();
    return this.info(id);
  }
  listen(server: Server) {
    const accept = acceptor();
    server.on('upgrade', (request, socket, head) => {
      const auth = request.headers.authorization || '';
      const h = this.hosts.find((h) => !h.revoked && auth.startsWith('Bearer ') && h.digest === hash(auth.slice(7)));
      if (request.url !== '/v1/hosts/connect' || !h) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
      }
      accept.handleUpgrade(request, socket, head, (ws) => {
        const timeout = setTimeout(() => ws.terminate(), 10000);
        ws.on('error', () => ws.terminate());
        ws.once('close', () => clearTimeout(timeout));
        ws.once('message', (bytes: Buffer) => {
          clearTimeout(timeout);
          try {
            const hello = record(JSON.parse(bytes.toString()));
            if (hello.id !== h.id || h.revoked) return ws.close(4003, 'revoked');
            if (this.channels.has(h.id)) return ws.close(4004, 'already connected');
            if (hello.protocol !== PROTOCOL || hello.version !== VERSION) {
              this.issues.set(h.id, '需升级');
              return ws.close(4003, 'version');
            }
            if (!Number.isFinite(hello.clock) || Math.abs(Number(hello.clock) - Date.now()) > 30000) {
              this.issues.set(h.id, '请校准时钟');
              return ws.close(4003, 'clock');
            }
            const session = randomUUID();
            ws.send(JSON.stringify({ session }));
            const channel = new Channel(ws, session);
            this.channels.set(h.id, channel);
            this.issues.set(h.id, '核对中');
            ws.once('close', () => {
              if (this.channels.get(h.id) !== channel) return;
              this.channels.delete(h.id);
              this.issues.delete(h.id);
              this.syncing.delete(h.id);
              for (const [key, s] of this.streams) if (s.host === h.id) this.streams.delete(key);
              this.wake();
            });
            void this.refresh(h.id).catch(() => {});
          } catch {
            ws.terminate();
          }
        });
      });
    });
    server.once('close', () => this.close());
  }
  close() {
    clearInterval(this.timer);
    for (const c of this.channels.values()) c.close();
  }

  private async refresh(id: string, force = false): Promise<void> {
    const old = this.syncing.get(id);
    if (old) {
      await old;
      if (!force) return;
    }
    const h = this.host(id),
      c = this.channels.get(id);
    if (!c || h.revoked) throw new SiteError(this.info(id).reason);
    const previous = h.snapshot?.operations;
    const pending = c
      .call<Snapshot>('snapshot', { requests: h.requests?.filter(unresolved).map((r) => r.id) })
      .then((s) => {
        if (c !== this.channels.get(id) || h.revoked) return;
        if (!s.instance || (h.instance && h.instance !== s.instance)) throw new SiteError('执行记录目录已变更，请人工核对');
        // A creation/removal is asynchronous. Preserve its reservation until the
        // site reports both its terminal status and the resulting roster.
        for (const op of s.operations ?? []) this.operations.set(identifier(op.id), id);
        for (const receipt of s.receipts ?? []) {
          const r = h.requests?.find((item) => item.id === receipt.id);
          if (!r || !unresolved(r)) continue;
          if (receipt.operation) {
            r.operation = identifier(receipt.operation);
            this.operations.set(r.operation, id);
          }
          const release =
            (r.change === 'remove' && receipt.status === 'succeeded') || (r.change === 'create' && receipt.status === 'failed');
          if (release) {
            if ((r.kind === 'projects' ? s.projects : s.accounts).some((p) => p.NAME === r.name)) continue;
            if (r.kind === 'projects') delete h.projects[r.name];
            else h.accounts = h.accounts.filter((n) => n !== r.name);
          }
          r.status = receipt.status;
        }
        delete s.receipts;
        const own = new Set(h.accounts);
        const accounts = s.accounts.filter((a) => own.has(a.NAME!));
        const projects = s.projects.filter(
          (p) =>
            Object.hasOwn(h.projects, p.NAME!) &&
            h.projects[p.NAME!] === p.UID &&
            own.has(p.ACCOUNT!) &&
            (p.SECONDARY_ACCOUNTS || '').split(',').every((a) => !a || own.has(a))
        );
        const names = new Set(projects.map((p) => p.NAME));
        for (const p of projects) if (!p.PATH || !p.UID) throw new SiteError('项目登记不完整');
        const known = h.snapshot;
        if (
          known?.projects.some((p) => Object.hasOwn(h.projects, p.NAME!) && !names.has(p.NAME)) ||
          known?.accounts.some((a) => own.has(a.NAME!) && !accounts.some((x) => x.NAME === a.NAME))
        )
          throw new SiteError('执行机名册与登记不一致');
        // A task may have started or been cancelled while Docker probes were running.
        if (h.snapshot && previous !== h.snapshot.operations) {
          const newer = h.snapshot.operations;
          s.operations = [...newer, ...s.operations.filter(op => !newer.some(entry => entry.id === op.id))];
        }
        h.instance = s.instance;
        h.snapshot = {
          ...s,
          accounts,
          projects,
          accountViews: s.accountViews.filter((v) => own.has(text(v.name))),
          projectViews: s.projectViews.filter((v) => names.has(text(v.name))),
        };
        h.lastSeen = new Date().toISOString();
        this.issues.delete(id);
        this.save();
        this.wake();
      })
      .catch((error) => {
        if (c === this.channels.get(id)) this.issues.set(id, message(error));
        throw error;
      })
      .finally(() => {
        if (this.syncing.get(id) === pending) this.syncing.delete(id);
      });
    this.syncing.set(id, pending);
    return pending;
  }
  workspaceView() {
    const local = readWorkspace(this.workspace);
    for (const h of this.hosts) {
      if (!h.snapshot) continue;
      const mark = (row: ConfRecord) => ({ ...row, HOST: h.id });
      const { accounts, projects } = workspaceFromRecords('', h.snapshot.accounts.map(mark), h.snapshot.projects.map(mark));
      local.accounts.push(...accounts);
      local.projects.push(...projects);
    }
    return local;
  }
  views(kind: 'accounts' | 'projects') {
    return this.hosts.flatMap((h) =>
      (h.snapshot?.[kind === 'accounts' ? 'accountViews' : 'projectViews'] ?? []).map((view) => ({ ...view, ...this.info(h.id) }))
    );
  }
  recent() {
    return this.hosts.filter(h => !h.revoked).flatMap(h =>
      (h.snapshot?.operations ?? []).map(op => ({ ...op, ...this.info(h.id) })));
  }

  // Refresh just the operations being watched. A Docker inventory can take seconds.
  async liveOperations() {
    await Promise.all(this.hosts.map(async h => {
      const channel = this.channels.get(h.id);
      const previous = h.snapshot?.operations;
      if (!channel || h.revoked || this.issues.has(h.id) || !previous?.some(op => op.status === 'running')) return;
      try {
        const next = await channel.call<RecordValue[]>('site', {
          method: 'GET', path: 'operations', instance: h.instance, body: {}
        }, 2000);
        if (channel !== this.channels.get(h.id) || h.revoked || !h.snapshot || previous !== h.snapshot.operations) return;
        for (const op of next) this.operations.set(identifier(op.id), h.id);
        const rosterChanged = next.some(op => ['create', 'remove'].includes(text(op.kind)) && op.status !== 'running' &&
          previous.some(entry => entry.id === op.id && entry.status === 'running'));
        if (rosterChanged) await this.refresh(h.id, true);
        else h.snapshot.operations = next;
      } catch { /* retain last known progress until the next snapshot */ }
    }));
    return this.recent();
  }
  usage(account: string, id: string) {
    return this.host(id).snapshot?.accountViews.find((v) => v.name === account)?.usage;
  }
  aliases(p: WorkspaceProject) {
    return this.host(hostOf(p)).snapshot?.aliases[p.name] ?? [p.name];
  }
  requireProject(p: WorkspaceProject) {
    const h = hostOf(p);
    if (h === 'local') return;
    this.channel(h);
    if (!p.record.UID || this.host(h).projects[p.name] !== p.record.UID) throw new SiteError('项目身份不一致');
  }
  require(p: WorkspaceProject) {
    this.requireProject(p);
    const h = hostOf(p);
    if (h !== 'local' && !this.host(h).snapshot?.docker) throw new SiteError('执行机 Docker 不可用', 409, 'DOCKER_UNAVAILABLE');
  }
  call<T>(p: WorkspaceProject, op: string, input: RecordValue = {}, timeout?: number) {
    this.require(p);
    const h = this.host(hostOf(p));
    return this.channel(h.id).call<T>(
      op,
      { ...input, instance: h.instance, name: p.name, account: p.account.name, uid: p.record.UID },
      timeout
    );
  }
  async plan(id: string, plan: unknown): Promise<import('./project-create.js').ProjectPlan> {
    return this.channel(id).call('plan', { plan, instance: this.host(id).instance });
  }
  async read(id: string, input: RecordValue): Promise<{ data: string; offset: number; digest: string }> {
    return this.channel(id).call('download', { ...input, instance: this.host(id).instance });
  }
  readonly remote: Execution = {
    start: (p, turn, run) => this.call(p, 'start', { turn, run }, 60000),
    sample: (p, t, offset) => this.call(p, 'sample', { id: t.id, offset }),
    control: (p, t, control) => this.call(p, 'control', { id: t.id, control }),
    stop: (p, t) => this.call(p, 'stop', { id: t.id, ready: t.controlReady }),
  };
  find(method: string, path: string, device: string, selected?: string) {
    const [kind, name, action] = path.split('/');
    if (kind === 'terminals' || kind === 'browsers') {
      const stream = this.streams.get(path.split('/').slice(0, 2).join('/'));
      if (!stream) return 'local';
      if (stream.device !== device) throw new SiteError('会话不属于这台设备', 403);
      return stream.host;
    }
    if (kind === 'operations' && name) {
      const host = this.operations.get(name) ?? 'local';
      if (selected !== undefined && selected !== host) throw new SiteError('操作不属于这台执行机');
      return host;
    }
    if ((kind === 'projects' || kind === 'accounts') && name && !['commands', 'models', 'job-support'].includes(action ?? '')) {
      const item = this.workspaceView()[kind].find((x) => x.name === name);
      if (item) return hostOf(item);
    }
    if (['image', 'relay', 'helper', 'settings', 'containers', 'project-roots', 'project-directories'].includes(kind ?? '')) return selected ?? 'local';
    return 'local';
  }
  reserve(kind: 'projects' | 'accounts', name: string, id: string) {
    if (!NAME.test(name) || Object.hasOwn(Object.prototype, name)) throw new SiteError('名称无效');
    const key = name.toLowerCase();
    if (
      readWorkspace(this.workspace)[kind].some((p) => p.name.toLowerCase() === key) ||
      this.hosts.some((h) => (kind === 'projects' ? Object.keys(h.projects) : h.accounts).some((n) => n.toLowerCase() === key))
    )
      throw new SiteError((kind === 'projects' ? '项目' : '账号') + ' ' + name + ' 已存在');
    if (id === 'local') return;
    this.channel(id);
    const h = this.host(id);
    if (kind === 'projects') h.projects[name] = randomUUID();
    else h.accounts.push(name);
    this.save();
  }
  private remove(id: string, kind: string, name: string) {
    const h = this.host(id);
    if (kind === 'projects') delete h.projects[name];
    else h.accounts = h.accounts.filter((n) => n !== name);
    this.save();
  }
  requests(id: string, device: string) {
    return (this.host(id).requests ?? []).filter((r) => device === 'owner' || r.device === device).map(({ device: _, ...rest }) => rest);
  }
  async site(id: string, device: string, method: string, path: string, input: RecordValue = {}) {
    const h = this.host(id);
    const [kind = '', key, action] = path.split('?')[0]!.split('/');
    const name = key ?? text(input.name).trim();
    const create = method === 'POST' && !key && (kind === 'accounts' || kind === 'projects');
    const track =
      method !== 'GET' && !['terminals', 'browsers'].includes(kind) && !['terminal', 'browser', 'login', 'uploads'].includes(action ?? '');
    const remove = method === 'DELETE' && !action && ['projects', 'accounts'].includes(kind);
    if (track && (h.requests?.filter(unresolved).length ?? 0) >= 128) throw new SiteError('待核对操作过多');
    if (create && input.projectUid !== undefined) throw new SiteError('新项目由控制面分配身份');
    if (create) this.reserve(kind, name, id);
    const uid = kind === 'projects' ? h.projects[name] : undefined;
    if ((kind === 'projects' && !uid) || (kind === 'accounts' && !h.accounts.includes(name))) throw new SiteError('名册未登记');
    if (kind === 'projects' && create) {
      const names = Array.isArray(input.accounts) ? input.accounts : [input.account];
      if (names.some((a) => !h.accounts.includes(text(a)))) {
        this.remove(id, kind, name);
        throw new SiteError('项目与账号必须在同一台执行机');
      }
    }
    if (uid && input.projectUid !== undefined && uid !== input.projectUid) throw new SiteError('项目身份已变更');
    if (kind === 'projects' && this.live().some((t) => t.projectId === name) && ((!action && method === 'DELETE') || action === 'accounts'))
      throw new SiteError('项目仍有活动回合');
    const channel = this.channel(id);
    const request: SiteRequest | undefined = track
      ? {
          id: randomUUID(),
          device,
          method,
          kind,
          name: ['accounts', 'projects'].includes(kind) ? name : '',
          change: create ? 'create' : remove ? 'remove' : undefined,
          status: 'unknown',
          time: new Date().toISOString(),
        }
      : undefined;
    if (request) {
      h.requests = [request, ...(h.requests ?? []).filter((r, i) => i < 99 || unresolved(r))];
      this.save();
    }
    let result: unknown;
    try {
      result = await channel.call('site', { method, path, body: input, uid, instance: h.instance, requestId: request?.id }, 120000);
    } catch (error) {
      if (request && error instanceof Uncertain) throw new Uncertain(error.message + '，请求 ' + request.id);
      if (request && error instanceof SiteError) {
        request.status = 'failed';
        if (create) this.remove(id, kind, name);
        else this.save();
      }
      throw error;
    }
    const value = record(result);
    if (value.terminalId) this.streams.set('terminals/' + text(value.terminalId), { host: id, device });
    if (action === 'browser' && value.id) this.streams.set('browsers/' + text(value.id), { host: id, device });
    const operation = record(value.operation).id ?? (value.status ? value.id : undefined);
    if (operation) {
      this.operations.set(text(operation), id);
      if (request) {
        request.operation = text(operation);
        request.status = 'running';
      }
      const op = value.id === operation ? value : record(value.operation);
      if (h.snapshot && op.kind && typeof op.output === 'string') {
        const summary = summarize(op as unknown as Operation);
        h.snapshot.operations = [{ ...summary }, ...h.snapshot.operations.filter(entry => entry.id !== operation)]
          .filter((entry, index) => index < 30 || entry.status === 'running');
        Object.assign(op, this.info(id));
        if (request) this.save();
      }
    }
    if (
      method !== 'GET' &&
      ['accounts', 'projects'].includes(kind) &&
      !['terminal', 'browser', 'login', 'uploads'].includes(action ?? '')
    ) {
      try {
        await this.refresh(id, true);
      } catch (error) {
        if (request) throw new Uncertain('执行机已接收操作，等待核对名册，请求 ' + request.id);
        throw error;
      }
    } else if (kind === 'operations' && value.status !== 'running' && ['remove', 'create'].includes(text(value.kind))) {
      // A completed removal must release the name before an immediate recreation.
      await this.refresh(id, true);
    }
    return result;
  }
}
