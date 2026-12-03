// 任务: the user's own list of things to get done, independent of any conversation.
// A task is 主题 + 状态 + 项目 and four free-form parts: 目标 and 验收标准 (Markdown, whatever
// the user writes; `- [ ]` lines of 验收标准 are its checklist), 派发 (handing it to 领航, an
// account or a conversation) and 进展 (what an executor reports while it works). 记录 is kept
// by itself. There are three statuses: 待开始, 进行中, 结束. Someone picks one, or the work moves it: a task
// turns 进行中 once work handed out for it has actually started in a conversation (started()), and 结束 once
// that work is really wrapped up (settle()): nothing handed out still runs and the last of it came back with a
// result — read-only work handed back, branch work accepted, or ended without a merge after it was handed back.
// A turn that stopped, an approval waiting, a review not passed or a merge not yet decided never ends a task;
// what waits for the user is said in the conversations (and by 领航), not by a status here.
// Design: docs/plans/task-module-design.md.
//
// One file per task in the backend's own state directory (taskboard/<id>.json), never in the
// workspace's tasks/ (the conversation turns of the Python format live there).
//
// Executors in a project container report through files instead of a network tool: the brief
// tells them to run `node .coderfleet-tasks/taskboard/cf-task.mjs <dispatch> progress "…"`, which
// appends a line to `.coderfleet-tasks/taskboard/<dispatch>.jsonl`; the backend reads new lines
// (readReports) and applies them here. 领航 calls the same functions directly.
import { randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installPlaybooks, SKILL_DIRECTORY } from './playbooks.js';
import { atomicJSON, entries, record, text } from './state.js';

export class TaskError extends Error {}

export type TaskStatus = 'todo' | 'doing' | 'done';
export const STATUSES: readonly TaskStatus[] = ['todo', 'doing', 'done'];
export const STATUS_LABEL: Record<TaskStatus, string> = { todo: '待开始', doing: '进行中', done: '结束' };
/**
 * A status as saved or asked for, older names included: 等你决定 / 卡住了 were 进行中 with something waiting
 * (said in the conversations now), 已完成 / 已放弃 were ends. Read this way; the file is rewritten on its next change.
 */
export function statusOf(value: unknown): TaskStatus | undefined {
  const raw = text(value);
  return raw === 'decide' || raw === 'stuck' ? 'doing' : raw === 'dropped' ? 'done' : (STATUSES as readonly string[]).includes(raw) ? raw as TaskStatus : undefined;
}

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
  /** The 打法 it was handed with (playbooks.ts): its file's name and the name shown. None: the executor picks by the kind of work. */
  readonly playbook?: { readonly id: string; readonly name: string };
  /** Why a branch was wanted but not opened. */
  readonly branchNote?: string;
  /** The branch work as last turned into a report (server's signature), so each change is reported once. */
  readonly seen?: string;
  /** When the executor last said it had checked its own work before handing back (`cf-task … reviewed`): what makes branch work read as 自查通过. */
  readonly reviewed?: string;
  /** When the executor last stopped to ask the user something (`cf-task … ask`). */
  readonly asked?: string;
  /** Branch work handed its result back (kept in `result`) while the branch was still open: it ends when accepted or discarded. */
  readonly handedBack?: string;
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
  /** Files given with 目标 / 验收标准: paths under TASK_UPLOADS, in the order added. Left out when there are none (older tasks have none). */
  readonly goalFiles?: readonly string[];
  readonly standardFiles?: readonly string[];
  readonly dispatches: readonly Dispatch[];
  readonly progress: readonly Report[];
  /** 'lead': 领航 created it (the user asked there); 'schedule': a run of a 定时 item created it. */
  readonly source?: 'lead' | 'schedule' | 'conversation';
  /** The task it is a part of (a spec and its tickets): a task with children is not dispatched itself, its children are. */
  readonly parent?: string;
  /** Tasks that must have ended before this one starts. */
  readonly blockedBy?: readonly string[];
  /** 自动往下做 (a task with tasks under it): its tickets are handed to 领航 to arrange as they become free, and merged into `integration` once checked. */
  readonly auto?: boolean;
  /** Its integration branch, once a ticket of it has been given a branch: where it is and where it started from. */
  readonly integration?: { readonly project: string; readonly branch: string; readonly directory: string; readonly base: string; readonly baseBranch: string };
  /** The 定时 item whose run created it. */
  readonly scheduleId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly log: readonly LogEntry[];
}

/**
 * 轮到谁: whose move a running dispatch is, read from the task's own records (its dispatches and their branch work),
 * never from a conversation's cards. `ai`: an executor is working; `check`: the independent check runs (领航's part);
 * `you`: it waits for the user. `says`: where it stands, in the words both Apps show.
 */
export type Who = 'ai' | 'check' | 'you';
export interface Stand { readonly who: Who; readonly says: string; /** The chip's words when they are not the usual ones for `who`. */ readonly label?: string }
export const WHO_LABEL = (who: Who, leadOn: boolean): string => who === 'ai' ? 'AI 在做' : who === 'you' ? '等你' : leadOn ? '领航在核对' : '在核对';
/** Where a dispatch stands; undefined once it has ended. `job`: its branch work, when it has one still open. */
export function standOf(dispatch: Pick<Dispatch, 'state' | 'target'>, job: { state: string; phase?: string; review?: string; reason?: string; accepting?: boolean } | undefined, leadOn: boolean): Stand | undefined {
  if (dispatch.state !== 'running') return undefined;
  // 让领航安排: it is picking an account and a 打法; no executor has it yet.
  if (dispatch.target.kind === 'lead') return { who: 'check', says: '领航在安排', label: '领航在安排' };
  return jobStand(job, leadOn) ?? { who: 'ai', says: '在做' };
}
/**
 * Where open branch work stands, in the words every place uses for it (a task's dispatch, its conversation in the list);
 * undefined once it is closed, or when there is none.
 */
export function jobStand(job: { state: string; phase?: string; review?: string; reason?: string; accepting?: boolean } | undefined, leadOn: boolean): Stand | undefined {
  if (!job || job.state === 'accepted' || job.state === 'discarded') return undefined;
  // Stopped for the user comes first: asked to merge and stopped without it merged is the user's move, not a merge going on.
  if (job.state === 'waiting') return { who: 'you', says: job.reason === 'question' ? '停下来要你定一件事' : job.reason === 'merge' ? '收下了，还没合并好，等你看' : job.reason === 'stopped' ? '你把它停下了' : '停下来等你' };
  if (job.accepting) return { who: 'ai', says: '正在合并' };
  if (job.phase === 'reviewing') return { who: 'check', says: WHO_LABEL('check', leadOn) };
  if (job.state === 'review') return { who: 'you', says: job.review === 'pass' ? '自查通过，等你收下' : '做完了，等你看' };
  return { who: 'ai', says: '在分支里做' };
}
/** A task's 轮到谁: the most pressing of its running dispatches (the user's move first, then the check, then the work). */
export function turnOf(stands: readonly (Stand | undefined)[], leadOn: boolean): (Stand & { readonly label: string }) | undefined {
  const found = (['you', 'check', 'ai'] as const).flatMap(who => stands.filter((item): item is Stand => item?.who === who))[0];
  return found ? { ...found, label: found.label ?? WHO_LABEL(found.who, leadOn) } : undefined;
}

/**
 * The order tasks are listed in beside each other (a spec's tickets, a project's board): oldest first; made in the
 * same instant (one run that published them), a spec before its tickets and a blocker before what it blocks.
 */
export function boardOrder(left: Pick<Task, 'id' | 'createdAt' | 'parent' | 'blockedBy'>, right: Pick<Task, 'id' | 'createdAt' | 'parent' | 'blockedBy'>): number {
  return left.createdAt.localeCompare(right.createdAt) || Number(Boolean(left.parent)) - Number(Boolean(right.parent))
    || (left.blockedBy?.length ?? 0) - (right.blockedBy?.length ?? 0) || left.id.localeCompare(right.id);
}

/** The tasks still in a task's way: its blockers that have not ended (one that is gone blocks nothing). */
export function blockersOf(task: Pick<Task, 'blockedBy'>, all: ReadonlyMap<string, Pick<Task, 'id' | 'title' | 'status'>>): { id: string; title: string }[] {
  return (task.blockedBy ?? []).flatMap(id => { const found = all.get(id); return found && found.status !== 'done' ? [{ id, title: found.title }] : []; });
}

/**
 * Files given with a task's 目标 or 验收标准: uploaded first (`POST taskboard/uploads`, kept in the backend's state directory
 * as 领航's are, since a task may have no project), then named by path in the task. A dispatch copies them into the project's
 * `.coderfleet-uploads` and sends them with the brief, as files the user attached there.
 */
export const TASK_UPLOADS = '/taskboard/uploads/';
export type FileField = 'goalFiles' | 'standardFiles';
export const FILE_FIELDS: readonly FileField[] = ['goalFiles', 'standardFiles'];
/** The most files one part (目标 or 验收标准) holds: as many as one message carries. */
export const MAX_TASK_FILES = 20;
const TASK_FILE = /^\/taskboard\/uploads\/[a-f0-9]{16}[-.][\p{L}\p{N}_.-]{0,120}$/u;
export const taskUploads = (stateDirectory: string): string => join(stateDirectory, 'taskboard', 'uploads');
/** Where a project's uploads are, as its container sees them: files given with a message, or handed over from 领航 or a task. */
export const PROJECT_UPLOADS = '/workspace/.coderfleet-uploads/';
/** Where a task's file is once a dispatch copied it into a project (container path, the same name). */
export const fileInProject = (path: string): string => PROJECT_UPLOADS + path.slice(TASK_UPLOADS.length);
/**
 * Hands a file kept by the backend (领航's or a task's, in `from`) to a project: copied into its uploads under the same name,
 * once, so the conversation gets it as a file the user added there. Answers its container path.
 */
export function handFile(from: string, file: string, projectPath: string): string {
  const into = join(projectPath, '.coderfleet-uploads');
  mkdirSync(into, { recursive: true });
  if (!existsSync(join(into, file))) copyFileSync(join(from, file), join(into, file));
  return PROJECT_UPLOADS + file;
}
/** A task's files, 目标's first. */
export const taskFiles = (task: Pick<Task, FileField>): string[] => [...(task.goalFiles ?? []), ...(task.standardFiles ?? [])];
const fileName = (path: string): string => path.split('/').pop()?.replace(/^[a-f0-9]{16}[-.]/, '') ?? path;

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

const ID = /^[a-f0-9]{12}$/;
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
  const status = statusOf(raw.status);
  if (!text(raw.id) || !status) return undefined;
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
        ...(text(record(item.playbook).id) ? { playbook: { id: text(record(item.playbook).id), name: text(record(item.playbook).name) || text(record(item.playbook).id) } } : {}),
        ...(text(item.branchNote) ? { branchNote: text(item.branchNote) } : {}), ...(text(item.seen) ? { seen: text(item.seen) } : {}),
        ...(text(item.asked) ? { asked: text(item.asked) } : {}), ...(text(item.reviewed) ? { reviewed: text(item.reviewed) } : {}), ...(text(item.handedBack) ? { handedBack: text(item.handedBack) } : {}),
        ...(text(item.stopping) ? { stopping: text(item.stopping) } : {}) }];
    }),
    ...Object.fromEntries(FILE_FIELDS.flatMap(field => {
      const list = (Array.isArray(raw[field]) ? raw[field] as unknown[] : []).map(text).filter(item => TASK_FILE.test(item));
      return list.length ? [[field, list]] : [];
    })),
    progress: entries(raw.progress).map(item => ({ at: text(item.at), by: text(item.by), text: text(item.text) })),
    ...(raw.source === 'lead' || raw.source === 'schedule' || raw.source === 'conversation' ? { source: raw.source } : {}),
    ...(ID.test(text(raw.parent)) ? { parent: text(raw.parent) } : {}), ...(raw.auto === true ? { auto: true } : {}),
    ...((value => text(value.branch) ? { integration: { project: text(value.project), branch: text(value.branch), directory: text(value.directory), base: text(value.base), baseBranch: text(value.baseBranch) } } : {})(record(raw.integration))),
    ...((list => list.length ? { blockedBy: list } : {})((Array.isArray(raw.blockedBy) ? raw.blockedBy : []).map(text).filter(item => ID.test(item)))), ...(text(raw.scheduleId) ? { scheduleId: text(raw.scheduleId) } : {}),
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
  /** Called once when a dispatch comes back with its result (handed back, or its branch work delivered or accepted): 领航 says so. */
  public onReturned: (task: Task, dispatch: Dispatch) => void = () => {};

  /** Where the files of 目标 / 验收标准 are (host path). */
  public readonly uploads: string;

  public constructor(stateDirectory: string, private readonly now: () => Date = () => new Date()) {
    this.directory = join(stateDirectory, 'taskboard');
    this.uploads = taskUploads(stateDirectory);
    mkdirSync(this.directory, { recursive: true });
  }

  /**
   * A part's files as they may be saved: at most MAX_TASK_FILES, each a path under TASK_UPLOADS that is still a file there.
   * One that did not upload (or is gone) is refused, so a save never reads as done while a file is missing.
   */
  private files(value: readonly unknown[]): string[] {
    const list = [...new Set(value)];
    if (list.length > MAX_TASK_FILES) throw new TaskError('一处最多 ' + MAX_TASK_FILES + ' 个附件');
    for (const item of list) {
      // No '/' after the prefix: a name with '..' in it (a..b.pdf) stays in the directory.
      if (typeof item !== 'string' || !TASK_FILE.test(item)) throw new TaskError('附件必须是任务面板上传的文件');
      if (!existsSync(join(this.uploads, item.slice(TASK_UPLOADS.length)))) throw new TaskError('附件「' + fileName(item) + '」没有传上去（或已不在了），请重新添加');
    }
    return list as string[];
  }

  /** How far each project's `board.jsonl` has been applied (bytes), kept beside the tasks. */
  public boardRead(project: string): number {
    try { return Number(record(JSON.parse(readFileSync(join(this.directory, 'board-read.json'), 'utf8')))[project]) || 0; } catch { return 0; }
  }
  public setBoardRead(project: string, read: number): void {
    let all: Record<string, unknown> = {};
    try { all = record(JSON.parse(readFileSync(join(this.directory, 'board-read.json'), 'utf8'))); } catch { /* first one */ }
    atomicJSON(join(this.directory, 'board-read.json'), { ...all, [project]: read });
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
    for (const item of draft.dispatches) {
      if (item.state !== 'returned' || !item.result || current.dispatches.find(entry => entry.id === item.id)?.state === 'returned') continue;
      try { this.onReturned(draft, item); } catch (error) { console.error('Hand-back not announced:', id, item.id, error instanceof Error ? error.message : String(error)); }
    }
    return draft;
  }

  private dispatchOf(task: Draft, dispatchId: string): Mutable<Dispatch> {
    const found = task.dispatches.find(item => item.id === dispatchId);
    if (!found) throw new TaskError('没有这次派发');
    return found as Mutable<Dispatch>;
  }

  /**
   * `by` 对话: an agent in a conversation of the project created it through the task channel (`board create`); it brings
   * its own `id`, so tasks made in one go can name each other, and one already taken is refused.
   */
  public create(input: { title: string; project?: string; goal?: string; standard?: string; goalFiles?: readonly unknown[]; standardFiles?: readonly unknown[]; by?: '你' | '领航' | '定时' | '对话'; scheduleId?: string; id?: string; parent?: string; blockedBy?: readonly string[] }): Task {
    const title = input.title.trim();
    if (!title || title.length > MAX_TITLE) throw new TaskError('主题要写，且不超过 ' + MAX_TITLE + ' 字');
    if (input.id !== undefined && (!ID.test(input.id) || this.get(input.id))) throw new TaskError('任务号 ' + input.id + ' 不能用（格式不对，或已经有这个任务）');
    const links = this.links(input.id ?? '', input.parent, input.blockedBy);
    const files = Object.fromEntries(FILE_FIELDS.flatMap(field => { const list = this.files(input[field] ?? []); return list.length ? [[field, list]] : []; }));
    const at = this.now().toISOString();
    const by = input.by ?? '你';
    const task: Task = {
      id: input.id ?? newId(), title, project: (input.project ?? '').trim(), status: 'todo',
      goal: (input.goal ?? '').slice(0, MAX_TEXT), standard: (input.standard ?? DEFAULT_STANDARD).slice(0, MAX_TEXT), ...files,
      dispatches: [], progress: [], ...links, ...(by === '对话' ? { source: 'conversation' as const } : by === '领航' ? { source: 'lead' as const } : by === '定时' ? { source: 'schedule' as const, ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}) } : {}),
      createdAt: at, updatedAt: at, log: [{ at, by, what: by === '对话' ? '建了任务（项目里的一个对话建的）' : by === '领航' ? '建了任务（你在领航里让它建的）' : by === '定时' ? '定时跑了一次，建了这个任务' : '建了任务' }],
    };
    atomicJSON(this.path(task.id), task, true);
    this.onChange(task);
    return task;
  }

  /**
   * A task's parent and blockers as they may be saved: each must exist, none is the task itself, and nothing goes in a
   * circle (a parent that is its own descendant, a blocker that this task blocks).
   */
  private links(id: string, parent: string | undefined, blockedBy: readonly string[] | undefined): { parent?: string; blockedBy?: string[] } {
    const all = new Map(this.list().map(task => [task.id, task] as const));
    const need = (other: string, what: string): Task => {
      const found = other === id ? undefined : all.get(other);
      if (!found) throw new TaskError(other === id ? '任务不能' + what + '自己' : '没有任务 ' + other);
      return found;
    };
    const result: { parent?: string; blockedBy?: string[] } = {};
    if (parent) {
      for (let up: Task | undefined = need(parent, '是'), seen = 0; up; up = up.parent ? all.get(up.parent) : undefined) {
        if (up.id === id || ++seen > all.size) throw new TaskError('父任务不能是它自己下面的任务');
      }
      result.parent = parent;
    }
    const blockers = [...new Set(blockedBy ?? [])];
    for (const blocker of blockers) {
      const queue = [need(blocker, '挡着')]; const seen = new Set<string>();
      for (let at = queue.shift(); at; at = queue.shift()) {
        if (at.id === id) throw new TaskError('这样会转圈：' + blocker + ' 自己也被这个任务挡着');
        if (seen.has(at.id)) continue;
        seen.add(at.id);
        for (const next of at.blockedBy ?? []) { const found = all.get(next); if (found) queue.push(found); }
      }
    }
    if (blockers.length) result.blockedBy = blockers;
    return result;
  }

  /** Sets a task's parent ('' for none) and / or the tasks that block it (an empty list for none). */
  public setLinks(id: string, input: { parent?: string; blockedBy?: readonly string[] }, by = '你'): Task {
    const current = this.get(id);
    if (!current) throw new TaskError('没有这个任务');
    const links = this.links(id, input.parent === undefined ? current.parent : input.parent, input.blockedBy === undefined ? current.blockedBy : input.blockedBy);
    const titles = (ids: readonly string[] = []): string => ids.map(item => '「' + short(this.get(item)?.title ?? item) + '」').join('、');
    const what = [input.parent === undefined ? '' : links.parent ? '放到' + titles([links.parent]) + '下面' : '不再属于别的任务',
      input.blockedBy === undefined ? '' : links.blockedBy ? '要等' + titles(links.blockedBy) + '结束' : '不用等别的任务'].filter(Boolean).join('；');
    return this.update(id, by, what, task => {
      if ((task.parent ?? '') === (links.parent ?? '') && (task.blockedBy ?? []).join() === (links.blockedBy ?? []).join()) return false;
      if (links.parent) task.parent = links.parent; else delete task.parent;
      if (links.blockedBy) task.blockedBy = links.blockedBy; else delete task.blockedBy;
    });
  }

  public setTitle(id: string, value: string): Task {
    const title = value.trim();
    if (!title || title.length > MAX_TITLE) throw new TaskError('主题要写，且不超过 ' + MAX_TITLE + ' 字');
    return this.update(id, '你', '改了主题：' + short(title), task => { if (task.title === title) return false; task.title = title; });
  }

  /**
   * A task opened with the start of its goal as its title (by 领航 or a schedule) takes the summarized title of the
   * conversation it was first dispatched to; only while its title is still that placeholder, so one the user wrote stays.
   */
  public retitle(id: string, placeholder: string, title: string): Task {
    const next = title.trim().slice(0, MAX_TITLE);
    return this.update(id, '任务面板', '主题按对话的总结改为：' + short(next), task => {
      if (!next || task.title !== placeholder || task.title === next) return false;
      task.title = next;
    });
  }

  /** 目标 or 验收标准: saved as written (trailing blanks dropped). */
  public setText(id: string, field: 'goal' | 'standard', value: string): Task {
    const body = value.replace(/\s+$/, '');
    if (body.length > MAX_TEXT) throw new TaskError('太长了，不超过 ' + MAX_TEXT + ' 字');
    return this.update(id, '你', '改了' + (field === 'goal' ? '目标' : '验收标准'), task => { if (task[field] === body) return false; task[field] = body; });
  }

  /** The files of 目标 (`goalFiles`) or 验收标准 (`standardFiles`), as a whole list: what is added and what is taken out. */
  public setFiles(id: string, field: FileField, value: readonly unknown[], by = '你'): Task {
    if (!FILE_FIELDS.includes(field)) throw new TaskError('不认识的附件位置');
    const list = this.files(value);
    const before = this.get(id)?.[field] ?? [];
    const added = list.filter(item => !before.includes(item)).map(fileName);
    const removed = before.filter(item => !list.includes(item)).map(fileName);
    const what = (field === 'goalFiles' ? '目标' : '验收标准') + '的附件：' + [added.length ? '加了 ' + added.join('、') : '', removed.length ? '去掉了 ' + removed.join('、') : ''].filter(Boolean).join('；');
    return this.update(id, by, what, task => {
      if ((task[field] ?? []).join('\n') === list.join('\n')) return false;
      if (list.length) task[field] = list; else delete task[field];
    });
  }

  public setProject(id: string, project: string): Task {
    const name = project.trim();
    return this.update(id, '你', name ? '项目改成 ' + name : '去掉了项目', task => { if (task.project === name) return false; task.project = name; });
  }

  /** What the user picks. Ending a task also takes back what is still being worked on (the server stops its turns first: recallDispatch). */
  /** Switches 自动往下做 of a task on or off. */
  public setAuto(id: string, on: boolean): Task {
    return this.update(id, '你', on ? '打开了「自动往下做」' : '关掉了「自动往下做」', task => {
      if (Boolean(task.auto) === on) return false;
      if (on) task.auto = true; else delete task.auto;
    });
  }

  /** Keeps (or with undefined, forgets) a spec's integration branch. */
  public setIntegration(id: string, integration: Task['integration'], what: string): Task {
    return this.update(id, '任务面板', what, task => { if (integration) task.integration = integration; else delete task.integration; });
  }

  public setStatus(id: string, status: TaskStatus, by = '你'): Task {
    if (!STATUSES.includes(status)) throw new TaskError('不认识的状态');
    return this.update(id, by, '状态改成「' + STATUS_LABEL[status] + '」', task => {
      if (task.status === status) return false;
      task.status = status;
      if (status === 'done') for (const item of task.dispatches) if (item.state === 'running') Object.assign(item, { state: 'recalled', back: this.now().toISOString() });
    });
  }

  /**
   * 进行中 → 结束 when the work is really wrapped up: no dispatch still runs and the one that ended last came back
   * with a result (state `returned`). Taken back without one (`recalled`), or nothing handed out: the user decides.
   * Called inside the change that ended a dispatch, so it is part of the same read-modify-write.
   */
  private static settle(task: Draft): boolean {
    if (task.status !== 'doing' || !task.dispatches.length || task.dispatches.some(item => item.state === 'running')) return false;
    const last = [...task.dispatches].sort((left, right) => (left.back ?? left.at).localeCompare(right.back ?? right.at)).at(-1);
    if (last?.state !== 'returned') return false;
    task.status = 'done';
    return true;
  }

  /**
   * Older tasks: one still 进行中 although its work was wrapped up (handed back, nothing running) — as before this rule,
   * when a hand-back left the status alone — ends now, unless the user picked its status after that hand-back (then it
   * is theirs). Nothing else is touched. Returns whether it ended.
   */
  public settleLeftOver(id: string): boolean {
    const current = this.get(id);
    if (!current || current.status !== 'doing') return false;
    const draft = structuredClone(current) as Draft;
    const back = draft.dispatches.filter(item => item.state === 'returned').map(item => item.back ?? '').sort().at(-1) ?? '';
    const picked = draft.log.filter(item => item.by === '你' && item.what.startsWith('状态改成')).map(item => item.at).sort().at(-1) ?? '';
    if (!back || picked > back || !TaskBoard.settle(draft)) return false;
    this.update(id, '任务面板', '派出去的活已经交回、没有在做的了，状态改成「' + STATUS_LABEL.done + '」', task => TaskBoard.settle(task));
    return true;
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
  public dispatch(id: string, target: Target, name: string, brief: string, options: { project?: string; branch?: boolean; branchNote?: string; by?: string; playbook?: Dispatch['playbook'] } = {}): { task: Task; dispatch: Dispatch } {
    const words = brief.trim();
    if (!words || words.length > MAX_TEXT) throw new TaskError('写几句交代');
    const { project, branch, branchNote, by = '你', playbook } = options;
    const dispatch: Dispatch = { id: newId(), target, name, brief: words, state: 'running', at: this.now().toISOString(), ...(project ? { project } : {}),
      ...(branch ? { branch: true } : {}), ...(playbook ? { playbook } : {}), ...(branchNote ? { branchNote } : {}) };
    const task = this.update(id, by, '派给 ' + name + (playbook ? '，打法「' + playbook.name + '」' : '') + (branch ? '（在独立分支上做）' : branchNote ? '（' + branchNote + '）' : ''), task => {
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
   * taken into the running turn): a task 待开始, or 结束 and handed out again, becomes 进行中.
   */
  public started(id: string, dispatchId: string): Task {
    const current = this.get(id);
    const item = current?.dispatches.find(entry => entry.id === dispatchId);
    if (!current || !item || item.state !== 'running' || current.status === 'doing') return current as Task;
    return this.update(id, item.name, '开始做了，状态改成「' + STATUS_LABEL.doing + '」', task => {
      if (task.status === 'doing' || this.dispatchOf(task, dispatchId).state !== 'running') return false;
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
      TaskBoard.settle(task);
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

  /**
   * The executor hands its result back. Work in a project's directory (or 领航's) ends with it, and the task ends when
   * nothing else runs (settle). Branch work keeps the result and goes on until the branch is accepted or discarded.
   */
  public handBack(id: string, dispatchId: string, words: string): Task {
    const body = words.trim().slice(0, MAX_REPORT) || '做完了。';
    const current = this.get(id);
    const name = current?.dispatches.find(item => item.id === dispatchId)?.name ?? '';
    return this.update(id, name || '执行者', '交回：' + short(body), task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'running') throw new TaskError('这次派发已经结束了');
      const at = this.now().toISOString();
      if (item.branch) { Object.assign(item, { result: body, handedBack: at }); return; }
      Object.assign(item, { state: 'returned', back: at, result: body });
      TaskBoard.settle(task);
    });
  }

  /** Branch work handed back before this rule ended its dispatch while the branch stayed open: tracked again until accepted or discarded. */
  public resume(id: string, dispatchId: string): Task {
    return this.update(id, '任务面板', '交回的活还在分支上，接着跟到收下或丢弃', task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'returned' || !item.branch) return false;
      Object.assign(item, { state: 'running', handedBack: item.back ?? this.now().toISOString() });
      delete item.back;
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
      if (event.end) {
        // Handed back before: the result stays, and a discard is an end without a merge, not a recall.
        const kept = item.handedBack && item.result ? item.result : '';
        const state = kept ? 'returned' : event.end.state;
        // How it ended is never cut off the result: the kept part gives way.
        const ending = kept ? '\n\n' + (event.end.state === 'returned' ? event.end.result : '没有合并：' + event.end.result) : '';
        Object.assign(item, { state, back: at, result: kept ? kept.slice(0, MAX_REPORT - ending.length) + ending : event.end.result.slice(0, MAX_REPORT) });
        TaskBoard.settle(task);
      }
    });
  }

  /** The executor stops to ask the user: a report signed by it, and the time, so the branch work waits for the user. */
  /**
   * The executor checked its own work the way its 打法 says (a review by agents that have not seen the conversation, the
   * real problems fixed) and says what that found. Nothing here verifies it: it is the executor's own word, kept with its name.
   */
  public reviewed(id: string, dispatchId: string, words: string): Task {
    const body = words.trim().slice(0, MAX_REPORT);
    if (!body) throw new TaskError('自查发现了什么、改了什么没写');
    const name = this.get(id)?.dispatches.find(item => item.id === dispatchId)?.name ?? '';
    return this.update(id, name || '执行者', '自查：' + short(body), task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'running') throw new TaskError('这次派发已经结束了');
      const at = this.now().toISOString();
      item.reviewed = at;
      task.progress = [...task.progress, { at, by: item.name, text: '自查：' + body }].slice(-MAX_PROGRESS);
    });
  }

  public ask(id: string, dispatchId: string, words: string): Task {
    const body = words.trim().slice(0, MAX_REPORT);
    if (!body) throw new TaskError('要问什么没写');
    const name = this.get(id)?.dispatches.find(item => item.id === dispatchId)?.name ?? '';
    return this.update(id, name || '执行者', '要你定：' + short(body), task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'running') throw new TaskError('这次派发已经结束了');
      const at = this.now().toISOString();
      item.asked = at;
      task.progress = [...task.progress, { at, by: item.name, text: '要你定：' + body }].slice(-MAX_PROGRESS);
    });
  }

  /** A task with no checklist yet gets one from its executor (the only list; never a second one). Refused once there is one. */
  public setCriteria(id: string, dispatchId: string, lines: string): Task {
    const items = lines.split(/\r?\n/).map(line => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/, '').trim()).filter(Boolean);
    if (!items.length) throw new TaskError('没写验收标准');
    const name = this.get(id)?.dispatches.find(item => item.id === dispatchId)?.name ?? '';
    return this.update(id, name || '执行者', '写了 ' + items.length + ' 条验收标准', task => {
      const item = this.dispatchOf(task, dispatchId);
      if (item.state !== 'running') throw new TaskError('这次派发已经结束了');
      if (checklist(task.standard).all) throw new TaskError('任务已经有验收标准了，照着它做；要改请让用户在任务里改');
      task.standard = [task.standard.trim(), items.map(text => '- [ ] ' + text).join('\n')].filter(Boolean).join('\n\n').slice(0, MAX_TEXT);
    });
  }

  /**
   * A review of branch work, against the task's own checklist: item `index` ticked or unticked as the reviewer found it,
   * and one report with its verdict and each item's evidence, signed by the reviewer. The status stays the user's.
   */
  public reviewResult(id: string, dispatchId: string, by: string, verdict: 'pass' | 'changes' | 'unclear', items: readonly { index: number; done: boolean; note: string }[]): Task {
    return this.update(id, by, '复审：' + (verdict === 'pass' ? '通过' : verdict === 'changes' ? '要改' : '没给出结论'), task => {
      this.dispatchOf(task, dispatchId);
      const boxes = checklist(task.standard).items;
      for (const item of items) {
        const next = boxes[item.index] ? setBox(task.standard, item.index, item.done) : undefined;
        if (next !== undefined) task.standard = next;
      }
      const lines = items.filter(item => boxes[item.index]).map(item => '- ' + (item.done ? '✓' : '✗') + ' 第 ' + (item.index + 1) + ' 条「' + short((boxes[item.index] as { text: string }).text) + '」' + (item.note ? '：' + item.note.slice(0, 300) : ''));
      const head = verdict === 'pass' ? '复审通过：验收标准逐条核对过了。' : verdict === 'changes' ? '复审：还要改，已经发回去接着改。' : '复审没给出结论。';
      task.progress = [...task.progress, { at: this.now().toISOString(), by, text: [head, ...lines].join('\n').slice(0, MAX_REPORT) }].slice(-MAX_PROGRESS);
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

  /** Only a task that ended, with nothing dispatched still running (a re-dispatch waiting in a queue included), can be deleted. */
  public remove(id: string): void {
    const task = this.get(id);
    if (!task) throw new TaskError('没有这个任务');
    if (task.status !== 'done') throw new TaskError('先把状态改成「' + STATUS_LABEL.done + '」再删除');
    if (task.dispatches.some(item => item.state === 'running')) throw new TaskError('还有派发在做（可能还在排队），先收回再删除');
    const others = this.list().filter(item => item.parent === id || item.blockedBy?.includes(id));
    if (others.some(item => item.parent === id)) throw new TaskError('它下面还有任务，先把它们删掉或挪走');
    unlinkSync(this.path(id));
    // Its files go with it, unless another task names the same one.
    const kept = new Set(this.list().flatMap(taskFiles));
    for (const path of taskFiles(task)) if (!kept.has(path)) rmSync(join(this.uploads, path.slice(TASK_UPLOADS.length)), { force: true });
    // Nothing waits for a task that is gone.
    for (const other of others) this.setLinks(other.id, { blockedBy: (other.blockedBy ?? []).filter(item => item !== id) }, '任务面板');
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
import { randomBytes } from 'node:crypto';
const here = dirname(fileURLToPath(import.meta.url));
// board: the project's tasks themselves, for any conversation of the project (the issue tracker of the skills that want one).
if (process.argv[2] === 'board') {
  const [action, ...args] = process.argv.slice(3);
  const help = () => { console.error('用法: node cf-task.mjs board list | show <任务号> | create "主题" [--goal "目标"] [--goal-file <文件>] [--standard "- [ ] 一条\\\\n- [ ] 另一条"] [--parent <任务号>] [--blocked-by <任务号,任务号>]'); process.exit(2); };
  const file = name => { try { return readFileSync(join(here, name), 'utf8'); } catch { return ''; } };
  if (action === 'list') { process.stdout.write(file('board.md') || '（还没有任务，或任务面板还没同步过来，稍等几秒再看）\\n'); process.exit(0); }
  if (action === 'show' && /^[a-f0-9]{12}$/.test(args[0] ?? '')) { process.stdout.write(file(join('board', args[0] + '.md')) || '没有这个任务（刚建的要等几秒才同步过来）\\n'); process.exit(0); }
  if (action !== 'create' || !(args[0] ?? '').trim() || args[0].startsWith('--')) help();
  const made = { kind: 'create', id: randomBytes(6).toString('hex'), title: args[0], goal: '', standard: undefined, parent: '', blockedBy: [] };
  for (let at = 1; at < args.length; at += 2) {
    const value = args[at + 1];
    if (value === undefined) help();
    if (args[at] === '--goal') made.goal = value;
    else if (args[at] === '--goal-file') made.goal = readFileSync(value, 'utf8');
    else if (args[at] === '--standard') made.standard = value.replaceAll('\\\\n', '\\n');
    else if (args[at] === '--parent') made.parent = value;
    else if (args[at] === '--blocked-by') made.blockedBy = value.split(',').map(item => item.trim()).filter(Boolean);
    else help();
  }
  appendFileSync(join(here, 'board.jsonl'), JSON.stringify({ ...made, at: new Date().toISOString() }) + '\\n');
  console.log('已记下，任务号 ' + made.id + '（几秒后出现在任务面板上；后面建的任务可以用这个号做 --parent 或 --blocked-by）。');
  process.exit(0);
}
const [id, verb, ...rest] = process.argv.slice(2);
const words = rest.join(' ');
const usage = () => { console.error('用法: node cf-task.mjs <派发号> show | progress "进展" | check <第几条> | uncheck <第几条> | ask "要用户定的事" | reviewed "自查发现了什么、改了什么" | criteria "- [ ] 一条" "- [ ] 另一条" | done "结果"'); process.exit(2); };
if (!/^[a-f0-9]{12}$/.test(id ?? '')) usage();
if (verb === 'show') { process.stdout.write(readFileSync(join(here, id + '.md'), 'utf8')); process.exit(0); }
let line;
if (verb === 'progress' && words.trim()) line = { kind: 'progress', text: words };
else if ((verb === 'check' || verb === 'uncheck') && /^[1-9][0-9]*$/.test(words.trim())) line = { kind: verb, item: Number(words.trim()) };
else if (verb === 'ask' && words.trim()) line = { kind: 'ask', text: words };
else if (verb === 'reviewed' && words.trim()) line = { kind: 'reviewed', text: words };
else if (verb === 'criteria' && rest.join('\\n').trim()) line = { kind: 'criteria', text: rest.join('\\n') };
else if (verb === 'done') line = { kind: 'done', text: words };
else usage();
appendFileSync(join(here, id + '.jsonl'), JSON.stringify({ ...line, at: new Date().toISOString() }) + '\\n');
console.log('已记下，任务面板上能看到了。');
`;

/** What the executor reads with `show`: the task as it stands, for one dispatch. */
export function snapshot(task: Task, dispatch: Dispatch, where: (path: string) => string = fileInProject): string {
  const { done, all } = checklist(task.standard);
  return ['# ' + task.title, '', '状态：' + STATUS_LABEL[task.status] + (all ? '，验收标准 ' + done + '/' + all : ''), '',
    '## 目标', '', task.goal || '（没写）', ...fileLines(task.goalFiles, where), '', '## 验收标准', '', task.standard || '（没写）', ...fileLines(task.standardFiles, where),
    '', '## 交代', '', dispatch.brief, ''].join('\n');
}

/** A part's files under its text: each where the reader finds it, with the name it was given. */
function fileLines(files: readonly string[] | undefined, where: (path: string) => string): string[] {
  return files?.length ? ['', '附件（随这一部分附上的文件，用到就读）：', ...files.map(path => '- ' + where(path) + '（' + fileName(path) + '）')] : [];
}

/**
 * Copies a task's files into a project's uploads (host path) and answers where the executor finds them. A file that is gone
 * is refused by name, never left out quietly: the brief and `show` would name a path that is not there.
 */
export function copyTaskFiles(projectPath: string, task: Task, uploads: string): string[] {
  const missing = taskFiles(task).filter(path => !existsSync(join(uploads, path.slice(TASK_UPLOADS.length))));
  if (missing.length) throw new TaskError('附件已不在了：' + missing.map(fileName).join('、') + '。去掉或重新添加后再派');
  return taskFiles(task).map(path => handFile(uploads, path.slice(TASK_UPLOADS.length), projectPath));
}

/** Where the 打法 files are for an executor (container path). */
export const skillPath = (root = '/workspace'): string => root + '/' + CHANNEL + '/' + SKILL_DIRECTORY;

/**
 * The text sent to a conversation: the brief, then where the 打法 files are (playbooks.ts: they say how to hold
 * itself to the task's 验收标准, when to stop and ask, how to check itself and hand back) and the commands it talks
 * to the task board with. How the work is done is said in those files, not here.
 */
export function briefFor(task: Task, dispatch: Dispatch, root = '/workspace'): string {
  // Absolute: work in a branch runs in its own directory, the channel stays in the project's.
  const run = 'node ' + root + '/' + CHANNEL + '/cf-task.mjs ' + dispatch.id;
  const skill = skillPath(root);
  return [dispatch.brief, '',
    '---', '这是任务面板派来的活（任务「' + task.title + '」）。动手之前先读 ' + skill + '/SKILL.md，照它做'
      + (dispatch.playbook ? '；这件活的打法是 ' + skill + '/playbooks/' + dispatch.playbook.id + '.md（' + dispatch.playbook.name + '）。' : '。'),
    '跟任务面板说话的命令（用法在那份规矩里）：',
    '- 看任务全文（目标、验收标准）：`' + run + ' show`',
    '- 汇报进展：`' + run + ' progress "进展"`',
    '- 勾一条验收标准（第几条，从 1 数）：`' + run + ' check 2`',
    '- 要我定一件事：`' + run + ' ask "要定什么"`',
    '- 自查完说一声（查出了什么、改了什么）：`' + run + ' reviewed "自查结果"`',
    '- 做完交回结果：`' + run + ' done "结果"`',
    '任务的状态由任务面板管，你不用管。'].join('\n');
}

/** A task as `board show` gives it: what it is, what it is a part of, what it waits for. */
function boardPage(task: Task, all: ReadonlyMap<string, Task>): string {
  const { done, all: total } = checklist(task.standard);
  const children = [...all.values()].filter(item => item.parent === task.id).sort(boardOrder);
  return ['# ' + task.title, '', '任务号：' + task.id, '状态：' + STATUS_LABEL[task.status] + (total ? '，验收标准 ' + done + '/' + total : ''),
    ...(task.parent ? ['属于：' + task.parent + '「' + (all.get(task.parent)?.title ?? '') + '」'] : []),
    ...(task.blockedBy?.length ? ['要等这些任务结束：' + task.blockedBy.map(id => id + '「' + (all.get(id)?.title ?? '') + '」（' + STATUS_LABEL[all.get(id)?.status ?? 'done'] + '）').join('、')] : []),
    ...(children.length ? ['它下面的任务：' + children.map(item => item.id + '「' + item.title + '」（' + STATUS_LABEL[item.status] + '）').join('、')] : []),
    '', '## 目标', '', task.goal || '（没写）', '', '## 验收标准', '', task.standard || '（没写）', ''].join('\n');
}

/**
 * Writes a project's tasks where `board list` / `board show` read them (host path); only into a project that already
 * has the task channel, and only what changed.
 */
export function writeBoard(projectPath: string, projects: string | readonly string[], all: ReadonlyMap<string, Task>): void {
  const directory = join(projectPath, CHANNEL);
  if (!existsSync(directory)) return;
  const put = (path: string, content: string): void => { if (!existsSync(path) || readFileSync(path, 'utf8') !== content) writeFileSync(path, content); };
  // Several projects may share one directory (one per account type): the board there is all of theirs.
  const names = new Set(typeof projects === 'string' ? [projects] : projects);
  const tasks = [...all.values()].filter(task => names.has(task.project)).sort(boardOrder);
  mkdirSync(join(directory, 'board'), { recursive: true });
  put(join(directory, 'board.md'), tasks.map(task => '- ' + task.id + '「' + task.title + '」' + STATUS_LABEL[task.status]
    + (task.parent ? '，属于 ' + task.parent : '') + (blockersOf(task, all).length ? '，被挡着：' + blockersOf(task, all).map(item => item.id).join('、') : '')).join('\n') + (tasks.length ? '\n' : ''));
  for (const task of tasks) put(join(directory, 'board', task.id + '.md'), boardPage(task, all));
}

export interface BoardLine { readonly id: string; readonly title: string; readonly goal: string; readonly standard?: string; readonly parent: string; readonly blockedBy: string[] }
/** Complete new `board create` lines of a project after byte `from`. Bad lines are skipped. */
export function readBoard(projectPath: string, from: number): { lines: BoardLine[]; next: number } {
  const file = join(projectPath, CHANNEL, 'board.jsonl');
  let size: number;
  try { size = statSync(file).size; } catch { return { lines: [], next: from }; }
  if (size <= from) return { lines: [], next: Math.min(from, size) };
  const length = Math.min(size - from, MAX_READ);
  const buffer = Buffer.alloc(length);
  const handle = openSync(file, 'r');
  try { readSync(handle, buffer, 0, length, from); } finally { closeSync(handle); }
  const end = buffer.lastIndexOf(10);
  if (end < 0) return { lines: [], next: length === MAX_READ ? from + length : from };
  const lines = buffer.subarray(0, end).toString('utf8').split('\n').flatMap((raw): BoardLine[] => {
    let value: Record<string, unknown>;
    try { value = record(JSON.parse(raw)); } catch { return []; }
    if (value.kind !== 'create' || !text(value.id) || !text(value.title)) return [];
    return [{ id: text(value.id), title: text(value.title), goal: text(value.goal), ...(typeof value.standard === 'string' ? { standard: value.standard } : {}),
      parent: text(value.parent), blockedBy: (Array.isArray(value.blockedBy) ? value.blockedBy : []).map(text).filter(Boolean) }];
  });
  return { lines, next: from + end + 1 };
}

/** The dispatch a turn's prompt was written for (its brief names `cf-task.mjs <dispatch>`); '' when none. */
export function dispatchOfPrompt(prompt: string): string {
  return /\/cf-task\.mjs ([a-f0-9]{12}) /.exec(prompt)?.[1] ?? '';
}

/** Writes the script and a dispatch's snapshot into the project directory (host path). */
/**
 * The task channel of a project (host path), with the script as it is now: there before any agent of the project runs,
 * so a conversation can reach the task board (`board …`) without having been dispatched anything. In a git repository
 * the directory is kept out of `git status` through the repository's own exclude file, never its .gitignore.
 */
export function ensureChannel(projectPath: string): string {
  const directory = join(projectPath, CHANNEL);
  mkdirSync(directory, { recursive: true });
  const script = join(directory, 'cf-task.mjs');
  if (!existsSync(script) || readFileSync(script, 'utf8') !== CHANNEL_SCRIPT) writeFileSync(script, CHANNEL_SCRIPT, { mode: 0o755 });
  const info = join(projectPath, '.git', 'info');
  try {
    if (statSync(join(projectPath, '.git')).isDirectory()) {
      const exclude = join(info, 'exclude');
      const rule = '/' + CHANNEL.split('/')[0] + '/';
      const now = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
      if (!now.split('\n').includes(rule)) { mkdirSync(info, { recursive: true }); writeFileSync(exclude, now + (now && !now.endsWith('\n') ? '\n' : '') + rule + '\n'); }
    }
  } catch { /* not a repository (or a worktree's .git file): nothing to exclude it from */ }
  return directory;
}

/** Answers the task's files as the executor finds them in the project (copied there with `uploads`, the board's directory). */
export function writeChannel(projectPath: string, task: Task, dispatch: Dispatch, playbookSource = '', uploads = ''): string[] {
  const directory = ensureChannel(projectPath);
  if (playbookSource) installPlaybooks(playbookSource, directory);
  const files = uploads ? copyTaskFiles(projectPath, task, uploads) : [];
  writeFileSync(join(directory, dispatch.id + '.md'), snapshot(task, dispatch));
  return files;
}

export type ChannelLine =
  | { readonly kind: 'progress'; readonly text: string }
  | { readonly kind: 'done'; readonly text: string }
  | { readonly kind: 'ask'; readonly text: string }
  | { readonly kind: 'reviewed'; readonly text: string }
  | { readonly kind: 'criteria'; readonly text: string }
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
    if ((value.kind === 'progress' || value.kind === 'done' || value.kind === 'ask' || value.kind === 'reviewed' || value.kind === 'criteria') && typeof value.text === 'string') return [{ kind: value.kind, text: value.text }];
    if ((value.kind === 'check' || value.kind === 'uncheck') && Number.isInteger(value.item) && (value.item as number) > 0) return [{ kind: value.kind, item: value.item as number }];
    return [];
  });
  return { lines, next: from + end + 1 };
}

/** A report line as the 记录 shows it. */
export function lineWords(line: ChannelLine): string {
  return line.kind === 'progress' ? '进展：' + line.text : line.kind === 'done' ? '交回：' + line.text : line.kind === 'ask' ? '要你定：' + line.text : line.kind === 'reviewed' ? '自查：' + line.text
    : line.kind === 'criteria' ? '写验收标准：' + line.text.replace(/\n/g, '；') : (line.kind === 'check' ? '勾' : '取消勾') + '第 ' + line.item + ' 条';
}

/** Applies one line from an executor's file to its dispatch. Errors (the dispatch ended, no such item) are reported to the caller. */
export function applyLine(board: TaskBoard, taskId: string, dispatch: Dispatch, line: ChannelLine): void {
  if (line.kind === 'progress') board.report(taskId, dispatch.id, line.text);
  else if (line.kind === 'done') board.handBack(taskId, dispatch.id, line.text);
  else if (line.kind === 'ask') board.ask(taskId, dispatch.id, line.text);
  else if (line.kind === 'reviewed') board.reviewed(taskId, dispatch.id, line.text);
  else if (line.kind === 'criteria') board.setCriteria(taskId, dispatch.id, line.text);
  else {
    if (dispatch.state !== 'running') throw new TaskError('这次派发已经结束了');
    board.check(taskId, line.item - 1, line.kind === 'check', dispatch.name);
  }
}

/* ── Branch work held to the task's own 验收标准 (what 做完为止's criteria block was) ── */

const command = (dispatch: Pick<Dispatch, 'id'>, root: string): string => 'node ' + root + '/' + CHANNEL + '/cf-task.mjs ' + dispatch.id;
const numbered = (task: Task): string[] => checklist(task.standard).items.map((item, at) => (at + 1) + '. ' + (item.done ? '[已勾] ' : '') + item.text);

/** The task's checklist for the reviewer, numbered, each as the author left it (ticked or not). */
export function reviewItems(task: Task): string {
  return numbered(task).join('\n');
}

/** What the author is told when the reviewer of task-held work wants changes. */
export function taskReviewFeedback(answer: string, dispatch: Pick<Dispatch, 'id'>, root = '/workspace'): string {
  return ['一个独立的复审人按任务的验收标准核对了你的改动，认为要改；没做到的条目已经在任务上取消勾选。它的意见：', '', answer.trim(), '',
    '逐条处理：确实是问题的就改掉，改好后用 `' + command(dispatch, root) + ' check 序号` 重新勾上；你认为不成立的，说明理由。不用在回复里写标准代码块。'].join('\n');
}
