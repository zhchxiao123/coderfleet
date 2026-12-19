// Only a user-supplied public GitHub pull request. No credentials, redirects, remote text or arbitrary hosts.
import { createHash, randomUUID } from 'node:crypto';
import { entries, record, text } from './state.js';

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
  signals?: string[];
  events?: WatchEvent[];
  failures?: string[];
  notified?: string;
  repairHeld?: boolean;
  notifiedEvents?: string[];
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

export async function githubPull(url: string, request: typeof fetch = fetch): Promise<PullState> {
  const { base, number } = endpoint(url);
  async function get(path: string) {
    const response = await request(base + path, {
      method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CoderFleet-watch' }, signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('读取公开 PR 失败（HTTP ' + response.status + '）');
    return record(await response.json());
  }
  const pr = await get('/pulls/' + number);
  const head = text(record(pr.head).sha);
  if (!/^[a-f0-9]{40}$/.test(head) || !['open', 'closed'].includes(text(pr.state))) throw new Error('无法确认 PR 版本');
  const state = pr.merged === true ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
  const path = '/commits/' + head;
  const [checks, combined] = await Promise.all([get(path + '/check-runs?per_page=100'), get(path + '/status')]);
  const runs = entries(checks.check_runs);
  const statuses = runs.map(r => r.status === 'completed' ? text(r.conclusion) : 'pending');
  if (Number(combined.total_count) > 0) statuses.push(text(combined.state));
  const ci = statuses.some(v => ['error', 'failure', 'timed_out', 'action_required', 'startup_failure'].includes(v)) ? 'failed'
    : checks.total_count !== runs.length || typeof combined.total_count !== 'number' || !statuses.length ? 'unknown'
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
  const notify = eligible && key!==watch.notified ? events.filter(e=>!shown.has(e.key) && !(failed && e.source==='github' && failures.includes(e.key))) : [];
  const record:Watch = {...watch,events,signals:events.map(e=>e.text),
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
