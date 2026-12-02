// 任务: the user's own list of things to get done, independent of any conversation.
// A task is 主题 + 状态 + 项目 and four free-form parts: 目标 and 验收标准 (Markdown, whatever
// the user writes; `- [ ]` lines of 验收标准 are its checklist), 派发 (handing it to 领航, an
// account or a conversation) and 进展 (what an executor reports while it works). 记录 is kept
// by itself. The status changes when someone picks it, with one exception: a task still 待开始 turns
// 进行中 once work handed out for it has actually started in a conversation (started()). A report or
// a hand-back never sets it. Design: docs/plans/task-module-design.md.
//
// One file per task in the backend's own state directory (taskboard/<id>.json), never in the
// workspace's tasks/ (the conversation turns of the Python format live there).
//
// Executors in a project container report through files instead of a network tool: the brief
// tells them to run `node .coderfleet-tasks/taskboard/cf-task.mjs <dispatch> progress "…"`, which
// appends a line to `.coderfleet-tasks/taskboard/<dispatch>.jsonl`; the backend reads new lines
// (readReports) and applies them here. 领航 calls the same functions directly.
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, entries, record, text } from './state.js';

export class TaskError extends Error {}

export type TaskStatus = 'todo' | 'doing' | 'decide' | 'stuck' | 'done' | 'dropped';
export const STATUSES: readonly TaskStatus[] = ['decide', 'stuck', 'doing', 'todo', 'done', 'dropped'];
export const STATUS_LABEL: Record<TaskStatus, string> = { todo: '待开始', doing: '进行中', decide: '等你决定', stuck: '卡住了', done: '已完成', dropped: '已放弃' };

/** Who a task is handed to. */
export type Target =
  | { readonly kind: 'lead' }
  | { readonly kind: 'account'; readonly project: string; readonly account: string }
  | { readonly kind: 'conversation'; readonly conversationId: string };

export type DispatchState = 'running' | 'returned' | 'recalled';
export interface Dispatch {
  readonly id: string;
  readonly target: Target;
  /** How the executor is shown: 领航, the account's name, or the conversation's name. */
  readonly name: string;
  readonly brief: string;
  readonly state: DispatchState;
  readonly at: string;
  /** The conversation doing it (an account's new one, or the one it was sent to). */
  readonly conversationId?: string;
  readonly project?: string;
  readonly back?: string;
  readonly result?: string;
  /** Bytes of the report file already applied. */
  readonly read?: number;
  /** Worked in its own git branch: no change until reviewed and accepted (what 做完为止 was). */
  readonly branch?: boolean;
  /** Why a branch was wanted but not opened. */
  readonly branchNote?: string;
  /** The branch work as last turned into a report (server's signature), so each change is reported once. */
  readonly seen?: string;
  /** Recalled while this turn was still running: it was asked to stop, and whether it did is not known yet. */
  readonly stopping?: string;
}
export interface Report { readonly at: string; readonly by: string; readonly text: string }
export interface LogEntry { readonly at: string; readonly by: string; readonly what: string }
export interface Task {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly status: TaskStatus;
  readonly goal: string;
  readonly standard: string;
  readonly dispatches: readonly Dispatch[];
  readonly progress: readonly Report[];
  /** 'lead': 领航 created it (the user asked there); 'schedule': a run of a 定时 item created it. */
  readonly source?: 'lead' | 'schedule';
  /** The 定时 item whose run created it. */
  readonly scheduleId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly log: readonly LogEntry[];
}

/** What a new task's 验收标准 starts with: plain text, edited or deleted freely. */
export const DEFAULT_STANDARD = '- [ ] 相关测试都跑过\n- [ ] 桌面端、手机端都看过';
const MAX_TEXT = 60_000;
const MAX_TITLE = 200;
const MAX_LOG = 500;
const MAX_PROGRESS = 300;
const MAX_REPORT = 4_000;
/** The most of a report file read in one pass. */
const MAX_READ = 256 * 1024;
const BOX = /^(\s*[-*+]\s+)\[( |x|X)\]/;

const short = (value: string): string => { const one = value.replace(/\s+/g, ' ').trim(); return one.length > 30 ? one.slice(0, 30) + '…' : one; };
const newId = (): string => randomBytes(6).toString('hex');

/**
 * Whether a dispatch's brief only says the task's goal again: the goal itself (as 领航 hands work over), or what
 * the Apps fill in to start with, the title in bold and then the goal. Both Apps then show one line instead of
 * the goal twice. Compared with runs of whitespace as one space; an empty goal is never repeated.
 */
export function briefIsGoal(goal: string, brief: string): boolean {
  const flat = (value: string): string => value.replace(/\s+/g, ' ').trim();
  const wanted = flat(goal);
  if (!wanted) return false;
  if (flat(brief) === wanted) return true;
  const titled = /^\*\*[^\n]*\*\*[ \t]*\r?\n([\s\S]*)$/.exec(brief.trim());
  return Boolean(titled) && flat(titled?.[1] ?? '') === wanted;
}

/** 验收标准's checklist: how many `- [x]` of all `- [ ]` / `- [x]` lines. */
export function checklist(standard: string): { done: number; all: number; items: { text: string; done: boolean }[] } {
  const items = standard.split('\n').filter(line => BOX.test(line)).map(line => ({ text: line.replace(BOX, '').trim(), done: /\[[xX]\]/.test((line.match(BOX) as RegExpMatchArray)[0]) }));
  return { done: items.filter(item => item.done).length, all: items.length, items };
}

/** The standard with checklist item `index` (0-based, in order) set to `done`, or undefined when there is no such item. */
export function setBox(standard: string, index: number, done: boolean): string | undefined {
  const lines = standard.split('\n');
  let seen = -1;
  for (let at = 0; at < lines.length; at++) {
    if (!BOX.test(lines[at] as string) || ++seen !== index) continue;
    lines[at] = (lines[at] as string).replace(BOX, (_, head: string) => head + (done ? '[x]' : '[ ]'));
    return lines.join('\n');
  }
  return undefined;
}

const plainText = (value: string): string => value.replace(/[`*_~]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** The standard with every open checklist item whose text is one of `texts` ticked (compared without Markdown marks and spacing). */
export function tickMatching(standard: string, texts: readonly string[]): string {
  const wanted = new Set(texts.map(plainText));
  return standard.split('\n').map(line => {
    const match = BOX.exec(line);
    if (!match || /\[[xX]\]/.test(match[0])) return line;
    return wanted.has(plainText(line.replace(BOX, ''))) ? line.replace(BOX, (_, head: string) => head + '[x]') : line;
  }).join('\n');
}

function parseTarget(value: unknown): Target | undefined {
  const raw = record(value);
  if (raw.kind === 'lead') return { kind: 'lead' };
  if (raw.kind === 'account' && text(raw.project) && text(raw.account)) return { kind: 'account', project: text(raw.project), account: text(raw.account) };
  if (raw.kind === 'conversation' && text(raw.conversationId)) return { kind: 'conversation', conversationId: text(raw.conversationId) };
  return undefined;
}

function parseTask(raw: Record<string, unknown>): Task | undefined {
  const status = text(raw.status) as TaskStatus;
  if (!text(raw.id) || !STATUSES.includes(status)) return undefined;
  return {
    id: text(raw.id), title: text(raw.title), project: text(raw.project), status, goal: text(raw.goal), standard: text(raw.standard),
    dispatches: entries(raw.dispatches).flatMap((item): Dispatch[] => {
      const target = parseTarget(item.target);
      const state = text(item.state) as DispatchState;
      if (!target || !['running', 'returned', 'recalled'].includes(state)) return [];
      return [{ id: text(item.id), target, name: text(item.name), brief: text(item.brief), state, at: text(item.at),
        ...(text(item.conversationId) ? { conversationId: text(item.conversationId) } : {}), ...(text(item.project) ? { project: text(item.project) } : {}),
        ...(text(item.back) ? { back: text(item.back) } : {}), ...(text(item.result) ? { result: text(item.result) } : {}),
        ...(Number.isInteger(item.read) ? { read: item.read as number } : {}), ...(item.branch === true ? { branch: true } : {}),
        ...(text(item.branchNote) ? { branchNote: text(item.branchNote) } : {}), ...(text(item.seen) ? { seen: text(item.seen) } : {}),
        ...(text(item.stopping) ? { stopping: text(item.stopping) } : {}) }];
    }),
    progress: entries(raw.progress).map(item => ({ at: text(item.at), by: text(item.by), text: text(item.text) })),
    ...(raw.source === 'lead' || raw.source === 'schedule' ? { source: raw.source } : {}), ...(text(raw.scheduleId) ? { scheduleId: text(raw.scheduleId) } : {}),
    createdAt: text(raw.createdAt), updatedAt: text(raw.updatedAt),
    log: entries(raw.log).map(item => ({ at: text(item.at), by: text(item.by), what: text(item.what) })),
  };
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends readonly (infer U)[] ? U[] : T[K] };
type Draft = Mutable<Task>;

export class TaskBoard {
  private readonly directory: string;
  /** Called after every change (the server refreshes the snapshots executors read). */
  public onChange: (task: Task) => void = () => {};

  public constructor(stateDirectory: string, private readonly now: () => Date = () => new Date()) {
    this.directory = join(stateDirectory, 'taskboard');
    mkdirSync(this.directory, { recursive: true });
  }

  private path(id: string): string {
    if (!/^[a-f0-9]{12}$/.test(id)) throw new TaskError('没有这个任务');
    return join(this.directory, id + '.json');
  }

  public get(id: string): Task | undefined {
    try { return parseTask(record(JSON.parse(readFileSync(this.path(id), 'utf8')))); } catch { return undefined; }
  }

  /** Every task, the latest change first. */
  public list(): Task[] {
    return readdirSync(this.directory).filter(name => /^[a-f0-9]{12}\.json$/.test(name)).flatMap(name => this.get(name.slice(0, 12)) ?? [])
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  /** One synchronous read-modify-write of one task, with a line in its 记录. `change` returns false when nothing changed. */
  private update(id: string, by: string, what: string, change: (task: Draft) => boolean | void): Task {
    const current = this.get(id);
    if (!current) throw new TaskError('没有这个任务');
    const draft = structuredClone(current) as Draft;
    if (change(draft) === false) return current;
    const at = this.now().toISOString();
    draft.updatedAt = at;
    draft.log = [...draft.log, { at, by, what }].slice(-MAX_LOG);
    atomicJSON(this.path(id), draft);
    this.onChange(draft);
    return draft;
  }

  private dispatchOf(task: Draft, dispatchId: string): Mutable<Dispatch> {
    const found = task.dispatches.find(item => item.id === dispatchId);
    if (!found) throw new TaskError('没有这次派发');
    return found as Mutable<Dispatch>;
  }

  public create(input: { title: string; project?: string; goal?: string; standard?: string; by?: '你' | '领航' | '定时'; scheduleId?: string }): Task {
    const title = input.title.trim();
    if (!title || title.length > MAX_TITLE) throw new TaskError('主题要写，且不超过 ' + MAX_TITLE + ' 字');
    const at = this.now().toISOString();
    const by = input.by ?? '你';
    const task: Task = {
      id: newId(), title, project: (input.project ?? '').trim(), status: 'todo',
      goal: (input.goal ?? '').slice(0, MAX_TEXT), standard: (input.standard ?? DEFAULT_STANDARD).slice(0, MAX_TEXT),
      dispatches: [], progress: [], ...(by === '领航' ? { source: 'lead' as const } : by === '定时' ? { source: 'schedule' as const, ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}) } : {}),
      createdAt: at, updatedAt: at, log: [{ at, by, what: by === '领航' ? '建了任务（你在领航里让它建的）' : by === '定时' ? '定时跑了一次，建了这个任务' : '建了任务' }],
    };
    atomicJSON(this.path(task.id), task, true);
    this.onChange(task);
    return task;
  }

  public setTitle(id: string, value: string): Task {
    const title = value.trim();
    if (!title || title.length > MAX_TITLE) throw new TaskError('主题要写，且不超过 ' + MAX_TITLE + ' 字');
    return this.update(id, '你', '改了主题：' + short(title), task => { if (task.title === title) return false; task.title = title; });
  }

  /** 目标 or 验收标准: saved as written (trailing blanks dropped). */
  public setText(id: string, field: 'goal' | 'standard', value: string): Task {
    const body = value.replace(/\s+$/, '');
    if (body.length > MAX_TEXT) throw new TaskError('太长了，不超过 ' + MAX_TEXT + ' 字');
    return this.update(id, '你', '改了' + (field === 'goal' ? '目标' : '验收标准'), task => { if (task[field] === body) return false; task[field] = body; });
  }

  public setProject(id: string, project: string): Task {
    const name = project.trim();
    return this.update(id, '你', name ? '项目改成 ' + name : '去掉了项目', task => { if (task.project === name) return false; task.project = name; });
  }

  /** Only what someone picks. Dropping also takes back what is still being worked on (the server stops its turns first: recallDispatch). */
  public setStatus(id: string, status: TaskStatus): Task {
    if (!STATUSES.includes(status)) throw new TaskError('不认识的状态');
    return this.update(id, '你', '状态改成「' + STATUS_LABEL[status] + '」', task => {
      if (task.status === status) return false;
      task.status = status;
      if (status === 'dropped') for (const item of task.dispatches) if (item.state === 'running') Object.assign(item, { state: 'recalled', back: this.now().toISOString() });
    });
  }

  /** Ticks or unticks checklist item `index` of 验收标准; `by` is 你 or the executor that ticked it. */
  public check(id: string, index: number, done: boolean, by = '你'): Task {
    const current = this.get(id);
    if (!current) throw new TaskError('没有这个任务');
    const item = checklist(current.standard).items[index];
    if (!Number.isInteger(index) || !item) throw new TaskError('验收标准里没有第 ' + (index + 1) + ' 条');
    return this.update(id, by, (done ? '勾了' : '取消勾选') + '「' + short(item.text) + '」', task => {
      const next = setBox(task.standard, index, done);
      if (next === undefined || next === task.standard) return false;
      task.standard = next;
    });
  }

  /** Records a hand-over; the caller then starts the work (and fills in the conversation with attach()). */
  public dispatch(id: string, target: Target, name: string, brief: string, options: { project?: string; branch?: boolean; branchNote?: string; by?: string } = {}): { task: Task; dispatch: Dispatch } {
    const words = brief.trim();
    if (!words || words.length > MAX_TEXT) throw new TaskError('写几句交代');
    const { project, branch, branchNote, by = '你' } = options;
    const dispatch: Dispatch = { id: newId(), target, name, brief: words, state: 'running', at: this.now().toISOString(), ...(project ? { project } : {}),
      ...(branch ? { branch: true } : {}), ...(branchNote ? { branchNote } : {}) };
    const task = this.update(id, by, '派给 ' + name + (branch ? '（在独立分支上做）' : branchNote ? '（' + branchNote + '）' : ''), task => {
      if (task.status === 'dropped') throw new TaskError('任务已放弃，先改回别的状态再派');
      task.dispatches.push(dispatch);
    });
    return { task, dispatch };
  }

  /** The conversation a dispatch started or was sent to. */
  public attach(id: string, dispatchId: string, conversationId: string, project: string): Task {
    return this.update(id, '你', '派发的活在对话里开始了', task => { Object.assign(this.dispatchOf(task, dispatchId), { conversationId, project }); });
  }

  /**
   * The work of a running dispatch has actually started in its conversation (a turn launched, or the brief
   * taken into the running turn): a task still 待开始 becomes 进行中. Any other status is the user's and stays.
   */
  public started(id: string, dispatchId: string): Task {
    const current = this.get(id);
    const item = current?.dispatches.find(entry => entry.id === dispatchId);
    if (!current || !item || item.state !== 'running' || current.status !== 'todo') return current as Task;
    return this.update(id, item.name, '开始做了，状态改成「' + STATUS_LABEL.doing + '」', task => {
      if (task.status !== 'todo' || this.dispatchOf(task, dispatchId).state !== 'running') return false;
      task.status = 'doing';
    });
  }

  /** A dispatch that could not start is taken out again, nothing left behind. */
  public undispatch(id: string, dispatchId: string, why: string): Task {
    return this.update(id, '你', '没派出去：' + short(why), task => { task.dispatches = task.dispatches.filter(item => item.id !== dispatchId); });
  }

  /** Takes a running dispatch back. `stopping`: the turn of it that was asked to stop; stopSettled says later whether it did. */
  public recall(id: string, dispatchId: string, stopping = ''): Task {
    return this.update(id, '你', '收回了派出去的活' + (stopping ? '，正在让它停下' : ''), task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'running') throw new TaskError('这次派发已经结束了');
      Object.assign(item, { state: 'recalled', back: this.now().toISOString(), ...(stopping ? { stopping } : {}) });
    });
  }

  /** The turn a recall asked to stop has ended (`stopped`), or is still running after the wait. Said once. */
  public stopSettled(id: string, dispatchId: string, stopped: boolean): Task {
    const current = this.get(id);
    const name = current?.dispatches.find(item => item.id === dispatchId)?.name ?? '';
    return this.update(id, name || '执行者', stopped ? '已经停下了' : '没能确认停下，去它的对话里看看', task => {
      const item = this.dispatchOf(task, dispatchId);
      if (!item.stopping) return false;
      delete item.stopping;
    });
  }

  /** Reports of an executor that were not taken (the dispatch had ended, no such item): one 记录 line for the batch. */
  public unapplied(id: string, dispatchId: string, count: number, sample: string, why: string): Task {
    const current = this.get(id);
    const name = current?.dispatches.find(item => item.id === dispatchId)?.name ?? '';
    return this.update(id, name || '执行者', '有 ' + count + ' 条回报没有采用（' + why + '）：' + short(sample), task => { this.dispatchOf(task, dispatchId); });
  }

  /** 进展 from an executor of a running dispatch, signed with its name. The status stays. */
  public report(id: string, dispatchId: string, words: string): Task {
    const body = words.trim().slice(0, MAX_REPORT);
    if (!body) throw new TaskError('进展是空的');
    const current = this.get(id);
    const name = current?.dispatches.find(item => item.id === dispatchId)?.name ?? '';
    return this.update(id, name || '执行者', '汇报进展：' + short(body), task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'running') throw new TaskError('这次派发已经结束了');
      task.progress = [...task.progress, { at: this.now().toISOString(), by: item.name, text: body }].slice(-MAX_PROGRESS);
    });
  }

  /** The executor hands its result back; the dispatch ends, the status stays. */
  public handBack(id: string, dispatchId: string, words: string): Task {
    const body = words.trim().slice(0, MAX_REPORT) || '做完了。';
    const current = this.get(id);
    const name = current?.dispatches.find(item => item.id === dispatchId)?.name ?? '';
    return this.update(id, name || '执行者', '交回：' + short(body), task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'running') throw new TaskError('这次派发已经结束了');
      Object.assign(item, { state: 'returned', back: this.now().toISOString(), result: body });
    });
  }

  /**
   * What the branch work of a dispatch became (the server reads the job): one report signed by `by`, the checklist
   * items the reviewer confirmed ticked (matched by their text), and an end when it was accepted or discarded.
   * `seen` marks it reported. The status stays the user's.
   */
  public branchEvent(id: string, dispatchId: string, event: { seen: string; by: string; report: string; ticks?: readonly string[]; end?: { state: 'returned' | 'recalled'; result: string } }): Task {
    // Nothing to say (the work just started): only remembered, no 记录 line.
    if (!event.report && !event.end && !event.ticks?.length) {
      const current = this.get(id);
      const item = current?.dispatches.find(entry => entry.id === dispatchId);
      if (!current || !item || item.seen === event.seen) return current as Task;
      const draft = structuredClone(current) as Draft;
      (draft.dispatches.find(entry => entry.id === dispatchId) as Mutable<Dispatch>).seen = event.seen;
      atomicJSON(this.path(id), draft);
      return draft;
    }
    return this.update(id, event.by, (event.end ? (event.end.state === 'returned' ? '交回：' : '结束：') : '汇报进展：') + short(event.end?.result ?? event.report), task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'running' || item.seen === event.seen) return false;
      item.seen = event.seen;
      const at = this.now().toISOString();
      if (event.report) task.progress = [...task.progress, { at, by: event.by, text: event.report.slice(0, MAX_REPORT) }].slice(-MAX_PROGRESS);
      if (event.ticks?.length) {
        // A task without a checklist takes the one the work was held to, as confirmed.
        task.standard = checklist(task.standard).all ? tickMatching(task.standard, event.ticks)
          : [task.standard.trim(), event.ticks.map(item => '- [x] ' + item).join('\n')].filter(Boolean).join('\n\n');
      }
      if (event.end) Object.assign(item, { state: event.end.state, back: at, result: event.end.result });
    });
  }

  /** How far a dispatch's report file has been applied. Not a change of the task, so no 记录 line. */
  public markRead(id: string, dispatchId: string, read: number): void {
    const current = this.get(id);
    if (!current) return;
    const draft = structuredClone(current) as Draft;
    const item = draft.dispatches.find(entry => entry.id === dispatchId) as Mutable<Dispatch> | undefined;
    if (!item || item.read === read) return;
    item.read = read;
    atomicJSON(this.path(id), draft);
  }

  /** Only a dropped task can be deleted. */
  public remove(id: string): void {
    const task = this.get(id);
    if (!task) throw new TaskError('没有这个任务');
    if (task.status !== 'dropped') throw new TaskError('先把状态改成「已放弃」再删除');
    unlinkSync(this.path(id));
  }
}

/**
 * The project filter's list, the one rule both Apps show: projects that have tasks first (most tasks first,
 * then by name), then the rest by name, each with its count; `none` counts the tasks without a project.
 * `names`: the workspace's projects; a project only a task still names is listed too.
 */
export function projectSummary(tasks: readonly Pick<Task, 'project'>[], names: readonly string[]): { projects: { id: string; tasks: number }[]; none: number } {
  const counts = new Map<string, number>(names.map(name => [name, 0]));
  let none = 0;
  for (const task of tasks) {
    if (!task.project) { none += 1; continue; }
    counts.set(task.project, (counts.get(task.project) ?? 0) + 1);
  }
  const byName = (left: string, right: string): number => left.localeCompare(right, 'zh-Hans-CN', { sensitivity: 'base' });
  const projects = [...counts].map(([id, count]) => ({ id, tasks: count }))
    .sort((left, right) => (right.tasks > 0 ? 1 : 0) - (left.tasks > 0 ? 1 : 0) || right.tasks - left.tasks || byName(left.id, right.id));
  return { projects, none };
}

/* ── The file channel executors in a container use ───────────────────────── */

/** Inside a project: where the snapshots, report files and the script live. */
export const CHANNEL = '.coderfleet-tasks/taskboard';

/** The script the brief tells an executor to run; plain Node, no dependencies. */
export const CHANNEL_SCRIPT = `#!/usr/bin/env node
// CoderFleet 任务：汇报进展、勾验收标准、交回结果。用法见任务的交代。
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const [id, verb, ...rest] = process.argv.slice(2);
const words = rest.join(' ');
const usage = () => { console.error('用法: node cf-task.mjs <派发号> show | progress "进展" | check <第几条> | uncheck <第几条> | done "结果"'); process.exit(2); };
if (!/^[a-f0-9]{12}$/.test(id ?? '')) usage();
if (verb === 'show') { process.stdout.write(readFileSync(join(here, id + '.md'), 'utf8')); process.exit(0); }
let line;
if (verb === 'progress' && words.trim()) line = { kind: 'progress', text: words };
else if ((verb === 'check' || verb === 'uncheck') && /^[1-9][0-9]*$/.test(words.trim())) line = { kind: verb, item: Number(words.trim()) };
else if (verb === 'done') line = { kind: 'done', text: words };
else usage();
appendFileSync(join(here, id + '.jsonl'), JSON.stringify({ ...line, at: new Date().toISOString() }) + '\\n');
console.log('已记下，任务面板上能看到了。');
`;

/** What the executor reads with `show`: the task as it stands, for one dispatch. */
export function snapshot(task: Task, dispatch: Dispatch): string {
  const { done, all } = checklist(task.standard);
  return ['# ' + task.title, '', '状态：' + STATUS_LABEL[task.status] + (all ? '，验收标准 ' + done + '/' + all : ''), '',
    '## 目标', '', task.goal || '（没写）', '', '## 验收标准', '', task.standard || '（没写）', '', '## 交代', '', dispatch.brief, ''].join('\n');
}

/** The text sent to a conversation: the brief, then how to report back through the script. */
export function briefFor(task: Task, dispatch: Dispatch, root = '/workspace'): string {
  // Absolute: work in a branch runs in its own directory, the channel stays in the project's.
  const run = 'node ' + root + '/' + CHANNEL + '/cf-task.mjs ' + dispatch.id;
  const boxes = checklist(task.standard).items;
  return [dispatch.brief, '',
    ...(boxes.length ? ['任务的验收标准（' + (dispatch.branch ? '就用这几条作为做完的标准' : '做完要逐条做到') + '）：', ...boxes.map(item => '- [' + (item.done ? 'x' : ' ') + '] ' + item.text), ''] : []),
    '---', '这是任务面板派来的活（任务「' + task.title + '」）。做的过程中请用这几条命令跟任务面板说：',
    '- 看任务全文（目标、验收标准）：`' + run + ' show`',
    '- 汇报进展（做到哪了、卡在哪）：`' + run + ' progress "进展"`',
    '- 勾一条验收标准（第几条，从 1 数）：`' + run + ' check 2`',
    '- 做完交回结果：`' + run + ' done "结果"`',
    '任务的状态由用户来改，你不用管。'].join('\n');
}

/** The dispatch a turn's prompt was written for (its brief names `cf-task.mjs <dispatch>`); '' when none. */
export function dispatchOfPrompt(prompt: string): string {
  return /\/cf-task\.mjs ([a-f0-9]{12}) /.exec(prompt)?.[1] ?? '';
}

/** Writes the script and a dispatch's snapshot into the project directory (host path). */
export function writeChannel(projectPath: string, task: Task, dispatch: Dispatch): void {
  const directory = join(projectPath, CHANNEL);
  mkdirSync(directory, { recursive: true });
  const script = join(directory, 'cf-task.mjs');
  if (!existsSync(script) || readFileSync(script, 'utf8') !== CHANNEL_SCRIPT) writeFileSync(script, CHANNEL_SCRIPT, { mode: 0o755 });
  writeFileSync(join(directory, dispatch.id + '.md'), snapshot(task, dispatch));
}

export type ChannelLine =
  | { readonly kind: 'progress'; readonly text: string }
  | { readonly kind: 'done'; readonly text: string }
  | { readonly kind: 'check' | 'uncheck'; readonly item: number };

/** Complete new lines of a dispatch's report file after byte `from`; `next` is where to start next time. Bad lines are skipped. */
export function readReports(projectPath: string, dispatchId: string, from: number): { lines: ChannelLine[]; next: number } {
  const file = join(projectPath, CHANNEL, dispatchId + '.jsonl');
  let size: number;
  try { size = statSync(file).size; } catch { return { lines: [], next: from }; }
  if (size <= from) return { lines: [], next: Math.min(from, size) };
  const length = Math.min(size - from, MAX_READ);
  const buffer = Buffer.alloc(length);
  const handle = openSync(file, 'r');
  try { readSync(handle, buffer, 0, length, from); } finally { closeSync(handle); }
  const end = buffer.lastIndexOf(10);
  if (end < 0) return { lines: [], next: length === MAX_READ ? from + length : from };
  const lines = buffer.subarray(0, end).toString('utf8').split('\n').flatMap((raw): ChannelLine[] => {
    let value: Record<string, unknown>;
    try { value = record(JSON.parse(raw)); } catch { return []; }
    if ((value.kind === 'progress' || value.kind === 'done') && typeof value.text === 'string') return [{ kind: value.kind, text: value.text }];
    if ((value.kind === 'check' || value.kind === 'uncheck') && Number.isInteger(value.item) && (value.item as number) > 0) return [{ kind: value.kind, item: value.item as number }];
    return [];
  });
  return { lines, next: from + end + 1 };
}

/** A report line as the 记录 shows it. */
export function lineWords(line: ChannelLine): string {
  return line.kind === 'progress' ? '进展：' + line.text : line.kind === 'done' ? '交回：' + line.text : (line.kind === 'check' ? '勾' : '取消勾') + '第 ' + line.item + ' 条';
}

/** Applies one line from an executor's file to its dispatch. Errors (the dispatch ended, no such item) are reported to the caller. */
export function applyLine(board: TaskBoard, taskId: string, dispatch: Dispatch, line: ChannelLine): void {
  if (line.kind === 'progress') board.report(taskId, dispatch.id, line.text);
  else if (line.kind === 'done') board.handBack(taskId, dispatch.id, line.text);
  else {
    if (dispatch.state !== 'running') throw new TaskError('这次派发已经结束了');
    board.check(taskId, line.item - 1, line.kind === 'check', dispatch.name);
  }
}
