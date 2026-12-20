// Only a user-supplied public GitHub pull request. No credentials, redirects, remote text or arbitrary hosts.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, entries, record, text, type RecordValue } from './state.js';

export interface PullState {
  head: string;
  state: 'open' | 'closed' | 'merged';
  ci: 'failed' | 'passed' | 'pending' | 'unknown';
}
export interface Watch {
  id: string;
  project: string;
  mode: 'observe' | 'read' | 'repair';
  url: string;
  dependency?: string;
  branch?: { worker: string; job: string; revision?: number };
  pull?: PullState;
  checked?: number;
  problem?: string;
  retryAt?: number;
  signals?: string[];
  events?: WatchEvent[];
  failures?: string[];
  notified?: string;
  repairHeld?: boolean;
  notifiedEvents?: string[];
  notifiedPull?: string;
  attempted?: string[];
}

const pullUrl = /^https:\/\/github\.com\/([a-z\d][a-z\d-]{0,38})\/([a-z\d_.-]{1,100})\/pull\/([1-9]\d{0,9})\/?$/i;
export function endpoint(value: string) {
  const parts = pullUrl.exec(value);
  if (!parts || /^\.{1,2}$/.test(parts[2]!)) throw new Error('请填写公开的 GitHub PR 地址，例如 https://github.com/owner/repo/pull/42');
  return { base: 'https://api.github.com/repos/' + parts[1] + '/' + parts[2], number: parts[3] };
}

export function newWatch(input: Record<string, unknown>, project: string, branch?: Watch['branch']): Watch | undefined {
  const mode = input.mode;
  if (mode === 'off') return;
  if (!project || (mode !== 'observe' && mode !== 'read' && mode !== 'repair')) throw new Error('请选择项目和巡查方式');
  const url = mode === 'observe' ? '' : text(input.url).trim();
  if (mode !== 'observe') endpoint(url);
  if (mode === 'repair' && !branch) throw new Error('自动修复仅限当前任务委托的单个独立分支，交付止于分支');
  return { id: randomUUID(), project, mode, url, dependency: text(input.dependency) || undefined, branch: mode === 'repair' ? branch : undefined };
}

export class GitHubRateLimit extends Error {
  constructor(readonly until: number) { super('GitHub 匿名请求已限流'); }
}

function retryTime(headers: Headers, now: number) {
  const retry = headers.get('retry-after')?.trim() ?? '';
  const after = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000;
  const future = (at: number) => at > now && Number.isFinite(new Date(at).getTime());
  if (future(after) && headers.get('x-ratelimit-remaining') !== '0') return after;
  return Math.max(future(reset) ? reset : 0, future(after) ? after : 0) || now + 60_000;
}

// Shared by patrol and CI waits in one Lead. Keep only the fields needed to
// recompute a result, never PR text, job output or an entire GitHub response.
export class GitHubCache {
  private readonly resources = new Map<string, { etag: string; data: RecordValue }>();
  private until = 0;

  constructor(private readonly directory?: string, private readonly clock = Date.now) {
    if (!directory) return;
    try {
      const saved = record(JSON.parse(readFileSync(join(directory,'github-pulls.json'),'utf8')));
      if (typeof saved.until === 'number') this.until = saved.until;
      for (const [key, value] of Object.entries(record(saved.resources))) {
        const {etag, data} = record(value);
        if (typeof etag === 'string' && etag && data) this.resources.set(key, {etag, data:record(data)});
      }
    } catch { /* First use or unreadable cache: fetch unconditionally. */ }
  }

  private save() {
    if (!this.directory) return;
    mkdirSync(this.directory, {recursive:true});
    atomicJSON(join(this.directory,'github-pulls.json'), {until:this.until, resources:Object.fromEntries(this.resources)});
  }

  lookup(key: string) {
    if (this.until > this.clock()) throw new GitHubRateLimit(this.until);
    return this.resources.get(key);
  }

  limit(headers: Headers): never {
    this.until = Math.max(this.until, retryTime(headers, this.clock()));
    this.save();
    throw new GitHubRateLimit(this.until);
  }

  update(key: string, etag: string | null, data: RecordValue) {
    const existed = this.resources.delete(key);
    if (etag) this.resources.set(key, {etag, data});
    // Bound disk use even when a PR changes head frequently.
    if (this.resources.size > 384) this.resources.delete(this.resources.keys().next().value!);
    if (existed || etag) this.save();
  }
}

type PullSummary = Pick<PullState,'head'|'state'>;
type CheckSummary = {complete:boolean; statuses:string[]};

function isPull(data: RecordValue): data is PullSummary {
  return /^[a-f0-9]{40}$/.test(text(data.head)) && ['open','closed','merged'].includes(text(data.state));
}

function isCheck(data: RecordValue): data is CheckSummary {
  return typeof data.complete === 'boolean' && Array.isArray(data.statuses) && data.statuses.every(s => typeof s === 'string');
}

function status(value: unknown) {
  if (['error','failure','timed_out','action_required','startup_failure'].includes(text(value))) return 'failed';
  return ['success','neutral','skipped','pending'].includes(text(value)) ? text(value) : 'unknown';
}

export async function githubPull(url: string, request: typeof fetch = fetch, cache = new GitHubCache()): Promise<PullState> {
  const { base, number } = endpoint(url);
  const pullPath = '/pulls/' + number;
  async function get<T extends RecordValue>(path: string, valid: (data: RecordValue) => data is T,
      select: (raw: RecordValue) => RecordValue): Promise<T> {
    const key = base.toLowerCase() + pullPath + ':' + path;
    const cached = cache.lookup(key);
    const previous = cached && valid(cached.data) ? {etag:cached.etag, data:cached.data} : undefined;
    const response = await request(base + path, {
      method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CoderFleet-watch',
        ...(previous && { 'If-None-Match': previous.etag }) }, signal: AbortSignal.timeout(10000)
    });
    if (response.status === 304 && previous) return previous.data;
    if (response.status === 429) cache.limit(response.headers);
    if (response.status === 403) {
      const remaining = response.headers.get('x-ratelimit-remaining');
      if (response.headers.has('retry-after') || remaining === '0' ||
          (remaining === null && response.headers.has('x-ratelimit-reset'))) cache.limit(response.headers);
    }
    if (response.status !== 200) throw new Error('读取公开 PR 失败（HTTP ' + response.status + '）');
    const data = select(record(await response.json()));
    if (!valid(data)) throw new Error('无法确认 PR 版本或检查结果');
    cache.update(key, response.headers.get('etag'), data);
    return data;
  }
  const {head, state} = await get(pullPath, isPull, raw => ({
    head: text(record(raw.head).sha),
    state: raw.state === 'open' || raw.state === 'closed' ? (raw.merged === true ? 'merged' : raw.state) : undefined
  }));
  // A 304 for the PR says nothing about CI. Revalidate each resource separately,
  // stopping before the next request if GitHub asks us to wait.
  const path = '/commits/' + head;
  const checks = await get(path + '/check-runs?per_page=100', isCheck, raw => {
    const runs = entries(raw.check_runs);
    return {complete:raw.total_count === runs.length,
      statuses:[...new Set(runs.map(r => r.status === 'completed' ? status(r.conclusion) : 'pending'))]};
  });
  const combined = await get(path + '/status', isCheck, raw => ({
    complete:typeof raw.total_count === 'number', statuses:Number(raw.total_count) > 0 ? [status(raw.state)] : []
  }));
  const statuses = [...checks.statuses, ...combined.statuses];
  const ci = statuses.includes('failed') ? 'failed'
    : !checks.complete || !combined.complete || !statuses.length ? 'unknown'
      : statuses.includes('pending') ? 'pending'
        : statuses.includes('success') && statuses.every(v => ['success', 'neutral', 'skipped'].includes(v)) ? 'passed' : 'unknown';
  return { head, state, ci };
}

export function pullLine(p: PullState) {
  return 'PR ' + ({ open: '打开', closed: '已关闭', merged: '已合并' })[p.state] + ' · ' + p.head.slice(0, 10) + ' · CI ' + ({ failed: '失败', passed: '通过', pending: '运行中', unknown: '未确认' })[p.ci];
}

export interface LocalWork {
  id: string; title: string; project: string; state: string; files: string[]; updated?: string;
  next?: string; watch?: Watch; ready: boolean; needsDecision: boolean; running: number;
}
export function localSignals(t: LocalWork, all: LocalWork[], now: number) {
  const signals: string[] = [];
  if (t.watch?.dependency) {
    const dep = all.find(other => other.id === t.watch?.dependency);
    signals.push(!dep ? '前置任务已移除' : ('前置任务' + (dep.state === 'done' ? '已完成' : '尚未完成') + ' · ' + dep.title.slice(0, 80)));
  }
  const own = new Set(t.files);
  for (const other of all) {
    if (other.id === t.id || other.project !== t.project || other.state !== 'active') continue;
    const overlap = other.files.filter(f => own.has(f));
    if (overlap.length) signals.push('与「' + other.title.slice(0, 70) + '」同时修改 ' + overlap.slice(0, 3).join('、').slice(0, 160));
  }
  if (t.next && !t.running && !t.ready && !t.needsDecision && now - Date.parse(t.updated ?? '') >= 3600000)
    signals.push('超过一小时未推进 · ' + t.next.slice(0, 150));
  return signals.slice(0, 10);
}

interface WatchEvent {
  key: string;
  source: 'local' | 'github';
  project: string;
  taskId: string;
  action: 'record' | 'notify' | 'check-repair';
  text: string;
  preview: string;
}

/** Produce a task's report and possible follow-up together. A repair event is
 * only a request to recheck the existing job, never a grant to change it. */
export function watchReport(taskId:string, revision:number|undefined, watch:Watch, local:string[], hour:number) {
  const {pull,mode,branch,project} = watch;
  const events:WatchEvent[] = [];
  const add = (source:WatchEvent['source'], text:string, identity:unknown, repair=false) => {
    const key=createHash('sha256').update(JSON.stringify([project,taskId,source,identity])).digest('hex');
    const action=mode==='observe' ? 'record' : repair ? 'check-repair' : 'notify';
    const preview = action==='record' ? '仅记录 · 开启提醒后会在此任务报告'
      : action==='notify' ? '变化时提醒' : '复核授权和版本后交回原分支';
    events.push({key,source,project,taskId,action,text,preview});
  };
  for (const text of local) add('local',text,text);
  const revoked = !!branch && branch.revision!==revision;
  if (revoked) add('local','交付要求已变化，请重新授权修复',revision);
  const failed = pull?.state==='open' && pull.ci==='failed' && !watch.problem;
  if (watch.repairHeld) add('local','自动修复已暂停，请确认只读范围或重新授权', 'repair-held');
  const repair = failed && !watch.repairHeld && mode==='repair' && branch && !revoked && !watch.attempted?.includes(pull.head);
  if (watch.problem) add('github',watch.problem,[watch.url,watch.problem]);
  else if (pull) add('github',pullLine(pull),[watch.url,pull.head,pull.state,pull.ci],!!repair);
  const key=createHash('sha256').update(JSON.stringify(events.map(e=>e.key))).digest('hex');
  const failures=watch.failures ?? [];
  const eligible = mode!=='observe' && hour>=8 && hour<22;
  // Compare with what was actually reported, not a silent overnight observation.
  const shown = new Set(watch.notifiedEvents);
  // A temporary read error must not make the same PR result news again.
  if (watch.notifiedPull) shown.add(watch.notifiedPull);
  const notify = eligible && key!==watch.notified ? events.filter(e=>!shown.has(e.key) && !(failed && e.source==='github' && failures.includes(e.key))) : [];
  const record:Watch = {...watch,events,signals:events.map(e=>e.text),
    notifiedPull:eligible && pull && !watch.problem ? events.find(e=>e.source==='github')?.key : watch.notifiedPull,
    failures:[...failures,...notify.filter(e=>failed && e.source==='github').map(e=>e.key)],
    notifiedEvents:eligible || !events.length ? events.map(e=>e.key) : watch.notifiedEvents,
    notified:eligible || !events.length ? key : watch.notified};
  return {record,notify:notify.map(e=>e.text),repair:repair ? branch : undefined};
}

/** One user request, bound to a single public head. Never an authorization to repair. */
export interface CIWait {
  id: string;
  project: string;
  channel: string;
  url: string;
  head: string;
  deadline: number;
  zone: string;
  checked: number;
  retryAt?: number;
  label: string;
  status: 'waiting' | 'pending-report' | 'reported' | 'cancelled';
  problem?: string;
  result?: string;
  passed?: boolean;
}

export const samePull = (a: string, b: string) => a.replace(/\/$/, '').toLowerCase() === b.replace(/\/$/, '').toLowerCase();
export const outstanding = (w?: CIWait) => w?.status === 'waiting' || w?.status === 'pending-report';

export function conclusion(p: PullState, head: string) {
  if (p.head !== head) return '已换版，当前提交 ' + p.head.slice(0,10) + '，原版本未确认';
  if (p.state !== 'open') return p.state === 'merged' ? '已合并，未据此判定测试通过' : '已关闭';
  return p.ci === 'passed' ? 'CI 通过' : p.ci === 'failed' ? 'CI 失败' : '';
}
