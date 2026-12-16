// Only a user-supplied public GitHub pull request. No credentials, redirects, remote text or arbitrary hosts.
import { randomUUID } from 'node:crypto';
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
  notified?: string;
  attempted?: string[];
}

const pullUrl = /^https:\/\/github\.com\/([a-z\d][a-z\d-]{0,38})\/([a-z\d_.-]{1,100})\/pull\/([1-9]\d{0,9})\/?$/i;
function endpoint(value: string) {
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
