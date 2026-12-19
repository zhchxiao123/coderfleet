// A task records the user's request and links. Turns, approvals and branch work
// stay authoritative in their existing stores. Moving a task never moves a worker.
//
// What a task says of itself (摘要, 下一步, its steps, 决定与更新) is written by the conversation 领航 keeps for it (`record`,
// update_task in lead.ts). Where it stands is never written: `view` reads it from what is the case (turns running, cards open,
// the overall check), for both Apps alike (lead-progress.ts `phaseOf`, `stepStates`).
import { PHASE_LABELS, STEP_LABELS, TASK_BUDGET, TASK_BUDGET_MAX, TASK_TEXT, failureHint, startupFailure, handoff, phaseOf, stepStates, stepsFrom,
  type Assignment, type Phase, type Progress, type Review, type Step, type StepFacts } from './lead-progress.js';
import type { CarriedNotes } from './lead-files.js';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { active, atomicJSON, text, type Turn } from './state.js';
import type { LeadConversation, LeadHost } from './lead-types.js';
import { changeLessons, experience, type Lesson } from './lead-lessons.js';
import { newWatch, outstanding, samePull, type CIWait, type Watch } from './lead-watch.js';
import { riskLevel, branchStand, delivers, TARGET_FROM, type Changes, type Job, type TargetFrom } from './jobs.js';
import { checkDependency, dependencies } from './lead-dependencies.js';
import { masked } from './fixed-rules.js';
import { address } from './lead-routing.js';
import { acknowledge, humanStep, checklist, currentCriteria, revise, type TaskInput, decideItem, evaluate, requirements, revisionOf, taskGoal, type Agreement } from './lead-agreement.js';
import { archived, archiveRoot } from './lead-archive.js';
import { proofRuns, issueHistory, handBack, reviewEvidence, reviewLabel, reviewRefusal, reviewStep, type BranchReview } from './lead-review.js';

export class BoardError extends Error {}
export interface Scope { channel?: string; taskId?: string; targetProject?: string; verify?: boolean; verifyVersion?: string; transfer?: { from: string; turn?: string; account: string; checkout?: string } }
interface Channel { pinned?: boolean; id: string; name: string; purpose: string; projects: string[]; defaultProject: string }
/**
 * A delivery job's progress as both task pages show it (统一交付): where it started and goes, where it stands (`stage`, in
 * words `stageLabel`, and anything more of it in `note`), what lands (入库差异) apart from what stays out of git, and the
 * real merge once it happened. Waiting for work and a stopped branch are distinct from a running review or a user decision.
 */
export interface WorkerDelivery {
  branch: string; start: string; base: string; checkout: string; target: string; from: string; fromLabel: string;
  stage: DeliveryStage;
  reviewRequired?: boolean;
  reviewStatus?: string;
  head?: string;
  stageLabel: string;
  /** Its reviews (复审, a step of the task each), oldest first: each with its own conversation, the version it looked at and its verdict. */
  reviews: ReviewShown[];
  landing?: { count: number; added: number; removed: number; files: { path: string; status: string; added: number; removed: number }[] };
  loose: string[]; pending: string[];
  merged?: { target: string; head: string; commit: string; at: string };
  note: string;
}
/** Both task pages use stageLabel for the precise reason a branch is pending or stopped. */
export const DELIVERY_STAGES = ['pending', 'stopped', 'working', 'reviewing', 'review-failed', 'decide', 'merging', 'merged', 'closed'] as const;
export type DeliveryStage = typeof DELIVERY_STAGES[number];
/** A review of a branch as both pages show it: its conversation (to open), account, verdict in words, version, tests, reasons. */
export interface ReviewShown { conversation: string; account: string; state: BranchReview['state']; label: string; version: string; tests: string; reasons: string; by: BranchReview['by']; at: string }
/** What a delivery job came to once closed, kept on its task (the job's own record keeps no worktree): merged, or results only. */
interface Delivered { key: string; target: string; head: string; commit: string; landing: Changes; loose: string[]; only: boolean; at: string; branch: string }
interface Worker {
  delivery?: WorkerDelivery;
  branchPending?: boolean; reviewing?: boolean; control?:string; delegated?: boolean; turn?: string; part?: Assignment; previous?: boolean; canHandoff?: boolean; failure?: string;
  /** The turn its work stands at: its last one that is neither the independent review nor the merge, which change nothing of it. */
  work?: string;
  /** The conversation itself waits for an approval or an answer. */
  attention?: boolean;
  /** A delivery job's candidate, as the task's version counts it ('#<key>'; '' for any other). */
  mark?: string;
  id: string; name: string; project?: string; account?: string; state: string; running: boolean;
  question?: string; at: string; result: string; files: string[]; fileTurns: Record<string,string>;
}
/** Who a line of 决定与更新 is by: the user (said or did it on the task), 领航 (did or wrote it), or a check's result. */
type NoteKind = 'you' | 'lead' | 'check';
interface Task extends Progress, Agreement {
  waits?: Record<string,string>;
  watch?:Watch;
  ciWait?: CIWait;
  waitOnly?: boolean;
  lateTurns?: Record<string,string>;
  // Keep delivery receipts even when the watch is disabled and enabled again.
  watchReceipts?: { project:string; failures:string[]; repairs:string[] };
  createdAt?: string;
  firstCheck?: Review['verdict'];
  completedAt?:string;
  stopped?: boolean;
  retained?: Record<string, { key: string; version: string }>;
  delegated?: string[];
  /** Written by the conversation 领航 keeps for the task (`record`): what it comes to so far, what comes next, its steps. */
  summary?: string; next?: string; steps?: Step[];
  snapshot?: Worker[]; handedOff?: Record<string,Worker>; overall?: Review;
  /** 统一交付: the target the user named for this task's branches (start_work `target`), used again without asking. */
  target?: string;
  /** What each delivery job of it came to, by conversation: merged into its target (the real result), or results only. */
  deliveries?: Record<string, Delivered>;
  /** 复审: the reviews of each of its branches, by the author's conversation, oldest first (lead-review.ts). */
  branchReviews?: Record<string, BranchReview[]>;
  id: string; channel: string; title: string; goal: string; project: string; conversations: string[];
  state: 'later' | 'active' | 'done' | 'suggested'; pinned: boolean; updated: string;
  history: { at: string; text: string; evidence?: string; kind?: NoteKind }[];
}
interface Data { lessons?:Lesson[]; pinnedProjects?: string[]; channels: Channel[]; tasks: Task[]; notes?: Record<string,string> }

/**
 * What lead.ts knows of the moment and the board does not: which of its runs are going, which cards are open, whether it
 * advances anything by itself. `view` reads where each task stands from these and from the conversations.
 */
export interface BoardFacts {
  /** Tasks 领航 is on for the user's own words (a run going, or waiting its turn). */
  readonly arranging: ReadonlySet<string>;
  /** Tasks whose overall check is going or waits its turn. */
  readonly checking: ReadonlySet<string>;
  /** Conversations something of which 领航 is on, or is about to take up (a turn that ended, a branch that stopped). */
  readonly attending: ReadonlySet<string>;
  /** Open cards, each with what it waits for: by conversation, and those about a task itself (its budget). */
  readonly cards: ReadonlyMap<string, string>;
  readonly taskCards: ReadonlyMap<string, string>;
  /** Every open card of a task, of its conversations or of itself, by what it asks: a task with more than one says how many and names each. */
  readonly openCards?: ReadonlyMap<string, readonly string[]>;
  /** Conversations the user keeps to themselves. */
  readonly manual: ReadonlySet<string>;
  /** Why 领航 advances nothing just now ('' when it does): switched off, or today's spend at the cap. */
  readonly idle: string;
  /** Conversations whose delivery decision card (the one merge decision of a branch) is open. */
  readonly deciding?: ReadonlySet<string>;
  /**
   * Why the overall check of a task as it stands (`version`) will not come by itself ('' when it will): it was tried and
   * left no result, or its conversations stopped before 领航 was switched on.
   */
  readonly noCheck: (taskId: string, version: string) => string;
}
export const NO_FACTS: BoardFacts = { arranging: new Set(), checking: new Set(), attending: new Set(), cards: new Map(), taskCards: new Map(), manual: new Set(), idle: '', noCheck: () => '' };

/**
 * One file of a task's 成果: what 领航 wrote for it under its home's deliverables/<task id>/ (`path` relative to the home, read
 * with GET lead/files), or what one of its conversations sent (`path` relative to that project, read by its `turn`).
 */
export interface Deliverable {
  readonly name: string; readonly path: string; readonly source: 'lead' | 'conversation';
  /** Who wrote it, as the page says it: 领航, or the conversation's name. */
  readonly by: string;
  readonly at: string; readonly size?: number; readonly turn?: string; readonly project?: string; readonly conversation?: string;
  /**
   * Archived (统一交付): where its copy is in the task's archive (read with GET lead/archive?path=…, after the worktree is
   * gone too), and the branch and version it was archived from.
   */
  readonly archive?: string; readonly branch?: string; readonly version?: string;
}
/** How many files of a task's own directory are listed, and how deep. */
const DELIVERABLES_SHOWN = 40;
const DELIVERABLES_DEPTH = 3;
/** The directory names tasks' deliverables go by: an id that is a plain name, nothing that could leave the directory. */
const plainId = (id: string): boolean => /^[\w-]{1,80}$/.test(id);
const required = (value: unknown, max = 20000) => {
  const s = text(value).trim();
  if (!s || s.length > max) throw new BoardError('请填写 1 到 ' + max + ' 个字');
  return s;
};
const id = () => randomUUID().slice(0, 18);
const projectChannel = (project: string) => 'project:' + project;
/** How a task stands, as its overall check is bound to it: each conversation at the turn its work is at; `self` with none. */
const versionOf = (ids: string[], turn: (id: string) => string | undefined) =>
  ids.length ? ids.map(id => id + ':' + (turn(id) || '')).join('|') : 'self';
const currentIds = (t: Task) => t.conversations.filter(id => !t.retired?.includes(id));
const log = (task: Task, note: string, evidence?: string, kind?: NoteKind) => {
  task.updated = new Date().toISOString();
  task.history = [{ at: task.updated, text: note, ...(evidence ? {evidence} : {}), ...(kind ? {kind} : {}) }, ...task.history].slice(0, 60);
};
const clipped = (value: unknown, size: number): string => text(value).trim().slice(0, size);
// Asking words that start a request (请、帮我、麻烦你…), as words: not 请假 or 帮助, which are what the task is about.
const ASKING = /^(?:(?:请问|请(?![假教求客柬示])|麻烦|劳驾|拜托)\s*)?(?:(?:你|您)\s*)?(?:(?:能不能|可不可以|可以)\s*)?(?:(?:帮我们|帮我|帮忙|帮着|给我|替我)\s*)?(?:(?:再|先|去|来)(?=\S{2}))?/;
/** Asks for something: starts with one of the asking words. */
const ASKS = /^(?:请问|请(?![假教求客柬示])|麻烦|劳驾|拜托|(?:你|您)?(?:能不能|可不可以|可以)?(?:帮我们|帮我|帮忙|给我|替我))/;
// Said before the request without being it: a greeting, 有个问题, 对了.
const PREAMBLE = /^(?:你好|您好|hi|hello|嗨|哈喽|在吗|在不在|那个|嗯+|对了|另外|还有|老问题|我这边|我这里)*(?:有个|有一个|有件|有一件|一个)?(?:小)?(?:问题|事|事情|需求|请求)?(?:想问一下|问一下|想请你)?[啊呀哈哦]?$/i;
// (A 一下 at the end stays: 补一下 without it is cut short.)
const FILLER = /(?:就行了?|就好了?|就可以了?|吧|呢|哈|啊|呀|嘛)$/;
const clip = (value: string, size: number) => [...value].length <= size ? value : `${[...value].slice(0, size - 1).join('')}…`;
/** What a clause asks for, without the asking words and filler. */
function asked(clause: string): string {
  let head = clause.replace(ASKING, '').replace(/一下(\s*)(?=\S)/g, '$1').replace(/\s+/g, ' ').trim();
  for (let before = ''; before !== head;) { before = head; head = head.replace(FILLER, '').trim(); }
  return head;
}
/** A title made from the goal when 领航 gave none, keeping what the task is about: a short goal that is already a name stays as it is;
 *  otherwise the clause that asks (past a greeting or 有个问题, after a short topic said before it), without the asking words, at most 24 characters. */
export function goalSummary(goal: string): string {
  const flat = goal.replace(/\s+/g, ' ').trim();
  const clauses = flat.split(/[。！？!?；;，,、\n]|(?:顺便|然后|并且|再用|再把|另外|, then )/).map(c => c.trim()).filter(Boolean);
  if (clauses.length === 1 && !ASKS.test(flat) && [...flat].length <= 24) return flat;
  const said = clauses.filter(c => !PREAMBLE.test(c));
  if (!said.length) return clip(flat, 24);
  const asking = said.findIndex(c => ASKS.test(c));
  const main = (asking < 0 ? said[0] : said[asking]) ?? '', first = said[0] ?? '';
  const what = asked(main);
  // A short topic before the request (登录页，帮我看看为什么白屏): kept in front of it.
  const topic = asking > 0 && [...first].length <= 10 ? first : '';
  const title = [topic, [...what].length >= 2 ? what : main].filter(Boolean).join(' ');
  return clip(title, 24);
}
/** Whether a task's title is still the start of its goal as an older version cut it (the user's sentence, up to 65 characters). */
const untitled = (t: Pick<Task, 'title' | 'goal' | 'source'>): boolean => [...t.title].length > 24
  && [t.goal, t.source ?? ''].some(words => words && t.title === words.replace(/\s+/g, ' ').slice(0, 65));
/** A task's title: the short one 领航 wrote when it has one (one line, at most 40 characters), else a summary of the goal. */
export function taskTitle(goal: string, title = ''): string {
  const own = title.replace(/\s+/g, ' ').trim();
  // The model's own name, clipped when it ran long; a summary of the goal only when it gave none (never the whole sentence).
  if (own) return own.length <= 40 ? own : `${own.slice(0, 39)}…`;
  return goalSummary(goal);
}
function create(goal: string, channel: string, project: string, key = id(), title = ''): Task {
  return { id: key, createdAt: new Date().toISOString(), title: taskTitle(goal, title), goal, channel, project,
    state: 'later', conversations: [], history: [], pinned: false, updated: '' };
}

function blocksCompletion(t: Task) {
  return outstanding(t.ciWait) || (t.ciWait?.status === 'reported' && !t.ciWait.passed &&
    /(?:CI|持续集成|测试).{0,12}(?:通过|全绿|成功)/i.test([t.outcome, JSON.stringify(t.criteria)].join(' ')));
}

export class LeadBoard {
  private data: Data;
  private readonly file: string;
  /** Where 领航 writes what it hands over, a directory per task (lead-workspace.ts: /lead/deliverables in its 工作间). */
  private readonly deliverables: string;
  constructor(private directory: string, private host: LeadHost, private files: (turn: Turn) => string[]) {
    this.file = join(directory, 'board.json');
    this.deliverables = join(directory, 'home', 'deliverables');
    this.data = existsSync(this.file) ? JSON.parse(readFileSync(this.file,'utf8')) : {channels: [], tasks: []};
    for (const t of this.data.tasks as (Task & { attempts?: { retry?: boolean }[]; mergeAllowed?: string[]; autoMerge?: boolean; reviews?: unknown })[]) {
      // An older version counted a task's automatic follow-ups (three at most) as a list: they are the rounds it has used.
      if (Array.isArray(t.attempts)) {
        t.rounds ??= t.attempts.length;
        if (t.attempts.some(a => a?.retry)) t.retried = true;
        delete t.attempts;
      }
      // An older version had a switch per task, 做完直接合 (`autoMerge`), and before it merging allowed conversation by
      // conversation (`mergeAllowed`: the task's switch only where it held for every conversation 领航 follows there). Neither
      // grants anything now (only 以后直接合 on a merge card does); the user is told once (lead.ts `takeOldGrants`).
      const followed = currentIds(t).filter(id => t.assignments?.[id] || t.delegated?.includes(id));
      const granted = t.autoMerge === true || (t.autoMerge === undefined && Array.isArray(t.mergeAllowed) && followed.length > 0 && followed.every(id => t.mergeAllowed?.includes(id)));
      if (granted && t.state !== 'done') this.grants.push(t.title);
      delete t.mergeAllowed; delete t.autoMerge;
      // (An older version's checks of each conversation, `reviews`: a task is checked once, as a whole.)
      delete t.reviews;
      if (t.state === 'active' && !t.source) {
        const assigned = Object.values(t.assignments ?? {}).map(a => a.goal).join('\n');
        const goal = taskGoal(t.goal, t.project, assigned);
        if (goal !== t.goal) {
          t.source = t.goal;
          t.goal = goal;
          t.title = create(goal, t.channel, t.project).title;
        }
      }
      // An older version titled a task with the start of the user's own sentence (65 characters of it): in a list and in front
      // of every card of the task that is a wall of words. Summed up as a new task's is; 领航 may write a better one (`record`).
      if (t.state !== 'done' && untitled(t)) t.title = goalSummary(t.goal);
    }
  }
  /** The titles of the tasks (not done) an older version let 领航 merge by itself (做完直接合): for lead.ts to tell the user once. */
  private grants: string[] = [];
  oldGrants(): readonly string[] { return this.grants; }
  /** The old switches were told of: the board is written without them, so they are not told again after a restart. */
  forgetGrants() {
    if (!this.grants.length) return;
    this.grants = [];
    this.write(structuredClone(this.data));
  }
  onChange?: () => void;
  private write(data: Data) {
    mkdirSync(this.directory, { recursive: true });
    atomicJSON(this.file, data);
    this.data = data;
    this.onChange?.();
  }
  // Rebuilt while indexing the full saved thread, including messages off the first page.
  private readonly lastMessage = new Map<string, number>();
  indexMessage(scope: Scope, at: string) {
    const time = Date.parse(at);
    for (const id of [scope.channel, scope.targetProject && projectChannel(scope.targetProject)]) {
      if (id?.startsWith('project:') && time > (this.lastMessage.get(id) ?? 0)) this.lastMessage.set(id, time);
    }
  }

  channels(known = this.host.projects()) {
    const projects = known.map(p => p.id);
    return [...projects.map(name => ({ id: projectChannel(name), name, purpose: '', projects: [name], defaultProject: name, automatic: true })),
      ...this.data.channels];
  }
  channel(key: string) {
    if (!key) return undefined;
    const c = this.channels().find(c => c.id === key);
    if (!c) throw new BoardError('频道或关联项目已不存在');
    return c;
  }
  /**
   * The notes an older version kept for channels (`notes`) and tasks (a task's `note`), for lead-files.ts to carry into 记忆 once.
   * They stay in board.json as they were and are not read otherwise.
   */
  notes(): CarriedNotes {
    return {
      channels: Object.entries(this.data.notes ?? {}).map(([id, note]) => id.startsWith('project:')
        ? { name: id.slice(8), project: id.slice(8), note: text(note) }
        : { name: this.data.channels.find(c => c.id === id)?.name || id, note: text(note) }),
      tasks: this.data.tasks.map(t => ({ title: t.title, note: text((t as { note?: unknown }).note) })),
    };
  }
  private learned?: { data:Data; until:number; result: ReturnType<typeof experience> };
  private insights() {
    const now=Date.now();
    if (!this.learned || this.learned.data!==this.data || this.learned.until<=now) {
      this.learned={data:this.data,until:now+60_000,
        result:experience(this.data.tasks,this.host.projects(),this.data.lessons??[],now)};
    }
    return this.learned.result;
  }
  lessons(project:string) { return this.insights().lessons.filter(l=>!l.stale && l.project===project); }
  waits() { return this.data.tasks.filter(t => t.ciWait); }

  // No automatic repair may race an explicit read-only request for this PR.
  repairConflict(url: string) {
    return this.data.tasks.some(t => t.state === 'active' && t.watch?.mode === 'repair' && samePull(url,t.watch.url));
  }

  holdRepairs(url: string) {
    const data = structuredClone(this.data);
    for (const t of data.tasks) {
      if (t.state !== 'active' || t.watch?.mode !== 'repair' || !samePull(url,t.watch.url) || t.watch.repairHeld) continue;
      t.watch = {...t.watch,id:randomUUID(),repairHeld:true};
      log(t,'用户要求只读，已暂停此 PR 的自动修复。请重新选择巡查方式。',undefined,'you');
    }
    this.write(data);
  }

  registerWait(taskId: string | undefined, wait: CIWait, previous?: string) {
    const data = structuredClone(this.data);
    const current = data.tasks.find(t => t.id === taskId);
    if (taskId && (!current || current.state !== 'active' || current.paused || current.project !== wait.project ||
        current.channel !== wait.channel || current.ciWait?.id !== previous)) throw new BoardError('目标任务或等待已变化，请重新确认。');
    const t = current ?? create('只读跟进 ' + wait.url, wait.channel || projectChannel(wait.project), wait.project, id(), '等待 PR #' + wait.url.split('/').at(-1) + ' 测试');
    if (!current) {
      t.state = 'active';
      t.waitOnly = true;
      data.tasks.push(t);
    }
    t.ciWait = wait;
    log(t, wait.label, undefined, 'you');
    this.write(data);
    return t.id;
  }

  updateWait(taskId: string, id: string, expected: CIWait['status'], next: CIWait) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(item => item.id === taskId);
    if (!t || t.paused || t.state !== 'active' || t.ciWait?.id !== id || t.ciWait.status !== expected || t.project !== next.project) return false;
    t.ciWait = next;
    if (next.status === 'reported') {
      log(t,next.result!,undefined,'lead');
      if (t.waitOnly) { t.state = 'done'; t.completedAt = new Date().toISOString(); }
    }
    this.write(data);
    return true;
  }

  hasWatches() { return this.data.tasks.some(t=>t.state==='active' && t.watch && !t.paused); }
  updateWatch(key:string, watch:Watch) {
    const data=structuredClone(this.data);
    const t=data.tasks.find(t=>t.id===key);
    if (t?.watch?.id!==watch.id || t.paused || t.state!=='active' || t.project!==watch.project) return false;
    const receipts=t.watchReceipts?.project===t.project ? t.watchReceipts : {project:t.project,failures:[],repairs:[]};
    const failures=[...new Set([...receipts.failures,...watch.failures??[]])];
    const repairs=[...new Set([...receipts.repairs,...watch.attempted??[]])];
    t.watchReceipts={project:t.project,failures,repairs};
    t.watch={...watch,attempted:repairs,failures};
    this.write(data);
    return true;
  }
  task(key: string) { return this.data.tasks.find(t => t.id === key); }
  address(scope: Scope, words: string) { return address(this.data.tasks, scope, words); }
  /** The tasks the user confirmed done (历史). */
  finished() { return this.data.tasks.filter(t => t.state === 'done').map(t => t.id); }
  taskChannels() { return new Map(this.data.tasks.map(t => [t.id, t.channel])); }
  channelConversations(key: string) {
    return new Set(this.data.tasks.filter(t => t.channel === key).flatMap(currentIds));
  }
  links() {
    const result = new Map<string,{taskTitle: string; taskId: string; dispatched: boolean}>();
    for (const task of this.data.tasks) if (task.state !== 'done') {
      for (const id of task.conversations) if (!task.retired?.includes(id)) result.set(id, {
        taskTitle: task.title, taskId: task.id, dispatched: !!task.assignments?.[id],
      });
    }
    return result;
  }
  // Linking preserves context. Only a dispatch or an explicit delegation grants control.
  waitingOn(worker: string) {
    const owner = this.linked(worker);
    return owner && dependencies(this.data.tasks,owner).find(d=>d.worker===worker && d.blocked);
  }
  delegated() {
    const ids = new Set<string>();
    for (const t of this.data.tasks) {
      if (t.state !== 'active' || t.paused) continue;
      for (const id of currentIds(t)) if (t.assignments?.[id] || t.delegated?.includes(id)) ids.add(id);
      for (const d of dependencies(this.data.tasks,t)) if (d.blocked) ids.delete(d.worker);
    }
    return ids;
  }
  linked(conversation: string) {
    return this.data.tasks.find(t => t.conversations.includes(conversation) && !t.retired?.includes(conversation) && t.state !== 'done');
  }
  /** Custom single-project channel names as user-authored aliases for their project. */
  channelAliases(): ReadonlyMap<string, readonly string[]> {
    const map = new Map<string, string[]>();
    for (const c of this.data.channels) {
      if (c.projects.length !== 1 || !c.name.trim()) continue;
      const id = c.projects[0]!;
      if (c.name.trim().toLowerCase() === id.toLowerCase()) continue;
      let list = map.get(id);
      if (!list) { list = []; map.set(id, list); }
      list.push(c.name.trim());
    }
    return map;
  }
  /** Most recently used eligible project from recent tasks in this channel (within `withinMs`), or ''. */
  recentProject(channel: string, eligible: readonly string[], withinMs: number, now = Date.now()): string {
    const allowed = new Set(eligible);
    let best = '';
    let bestAt = -Infinity;
    for (const t of this.data.tasks) {
      if (!t.project || !allowed.has(t.project)) continue;
      if (channel && t.channel !== channel) continue;
      if (t.state === 'suggested' || (t.state === 'later' && !t.conversations.length)) continue;
      const at = Date.parse(t.updated || t.createdAt || '');
      if (!Number.isFinite(at) || now - at > withinMs || at < bestAt) continue;
      bestAt = at;
      best = t.project;
    }
    return best;
  }
  /** Candidate IDs for a project question, pinned projects first, retaining the host's order within each group. */
  projectOptions(ids: readonly string[]): string[] {
    const pinned = new Set(this.data.pinnedProjects);
    return ids.toSorted((a, b) => Number(pinned.has(projectChannel(b))) - Number(pinned.has(projectChannel(a))));
  }
  target(channel: string, requested: string, mustChoose = false) {
    const c = this.channel(channel);
    const projects = this.host.projects().map(p => p.id);
    const result = requested || c?.defaultProject || (c?.projects.length === 1 ? c.projects[0]! : !c?.projects.length && projects.length === 1 ? projects[0]! : '');
    if (result && (!projects.includes(result) || (c?.projects.length && !c.projects.includes(result)))) throw new BoardError('项目不存在或不属于该频道，请重新选择');
    if (!result && mustChoose) throw new BoardError('先选择在哪个项目执行');
    return result;
  }
  // One user message can open several workers. Only a successful start creates an implicit task.
  opened(scope: Scope, origin: string, words: string, conversation: LeadConversation, part: Assignment, replace?: Worker, agreement?: Agreement, title = '') {
    const data = structuredClone(this.data);
    const key = scope.taskId || origin;
    let t = data.tasks.find(x => x.id === key);
    if (!t) {
      t = create(taskGoal(words, conversation.projectId, part.goal), scope.channel || projectChannel(conversation.projectId), conversation.projectId, key, title);
      data.tasks.unshift(t);
    }
    t.source ??= words;
    if (!t.outcome && agreement && !t.conversations.length) {
      if (agreement.outcome) t.outcome = agreement.outcome;
      if (agreement.criteria?.length) t.criteria = agreement.criteria;
      if (agreement.resultOnly !== undefined && !t.resultOnly) t.resultOnly = agreement.resultOnly;
      if (agreement.confirm || agreement.outcome) t.confirm = t.confirm || agreement.confirm;
    }
    if (!t.conversations.includes(conversation.id)) t.conversations.push(conversation.id);
    const job = this.host.job(conversation.id)?.job;
    const environment = job?.owner?.taskId === key ? {id:job.id,branch:job.branch,directory:job.directory,
      ...(delivers(job) ? { start: job.baseBranch, base: job.base, checkout: job.checkout ?? '', target: job.target, from: job.targetFrom } : {})} : undefined;
    (t.assignments ??= {})[conversation.id] = {...part, environment};
    if (replace) {
      if (t.waits?.[replace.id]) {
        t.waits[conversation.id] = t.waits[replace.id]!;
        delete t.waits[replace.id];
      }
      if (t.watch?.branch?.worker === replace.id) {
        t.watch = {...t.watch,mode:'read',branch:undefined,id:randomUUID()};
        t.confirm = true;
        log(t,'旧分支的修复授权已结束，仅保留只读关注。',undefined,'lead');
      }
      (t.retired ??= []).push(replace.id);
      (t.handedOff ??= {})[replace.id] = {...replace, previous:true, canHandoff:false};
      // Its steps go on in the conversation that took over.
      for (const step of t.steps ?? []) if (step.by === replace.id) step.by = conversation.id;
      log(t, '已交接到新对话，保留原对话记录', undefined, 'lead');
    } else {
      // The task's steps begin with what this conversation was given to do, in the order it was given; 领航 rewrites them as it goes (`record`).
      const given = part.steps.length ? part.steps : [part.goal.split('\n')[0] ?? ''];
      t.steps = [...t.steps ?? [], ...given.map(step => ({ text: step.replace(/\s+/g, ' ').trim().slice(0, TASK_TEXT.step), by: conversation.id })).filter(step => step.text)].slice(0, TASK_TEXT.steps);
    }
    t.state = 'active';
    log(t, '派发到 ' + conversation.projectId + ' · ' + conversation.name, undefined, 'lead');
    this.write(data);
  }
  /**
   * A task 领航 does by itself, reading and writing in its 工作间, with no conversation: active from the start, under `key`
   * (the line of the user's it began on). Answers with its id; one already there under that key is left as it is.
   */
  own(key: string, goal: string, channel: string, agreement?: Agreement, title = '') {
    const data = structuredClone(this.data);
    if (data.tasks.some(t => t.id === key)) return key;
    const t = create(required(goal), channel, this.target(channel, ''), key, title);
    t.state = 'active';
    if (agreement?.outcome || agreement?.resultOnly || agreement?.confirm) Object.assign(t, agreement);
    log(t, '领航自己来做，没有派对话', undefined, 'lead');
    data.tasks.unshift(t);
    this.write(data);
    return key;
  }
  /**
   * What the conversation kept for the task writes of it (update_task), in one write: `summary` (what it comes to so far),
   * `next` (what comes next), `update` (a line of 决定与更新), `steps` (the whole list, each with who does it). Sizes are
   * bounded (lead-progress.ts TASK_TEXT). Where each step stands is not written here: `view` reads it.
   */
  record(key: string, input: Record<string, unknown>) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || t.state === 'done') throw new BoardError('这件任务不在了，或已经完成');
    const summary = clipped(input.summary, TASK_TEXT.summary), next = clipped(input.next, TASK_TEXT.next), update = clipped(input.update, TASK_TEXT.update);
    // (A title of 领航's own, for a task still named by a cut of the user's sentence; one it or the user already named keeps its name.)
    const title = t.title === goalSummary(t.goal) ? text(input.title).replace(/\s+/g, ' ').trim() : '';
    const steps = Array.isArray(input.steps) && input.steps.length ? stepsFrom(input.steps, new Set(currentIds(t))) : undefined;
    const expanded = checklist(input.criteria,t.criteria);
    if (expanded.length > (t.criteria?.length??0)) {
      t.criteria = expanded;
      t.revision = (t.revision??0)+1;
    } else if (!summary && !next && !update && !steps && !title) throw new BoardError('summary、next、update、steps 至少写一样');
    if (title) t.title = taskTitle(t.goal, title);
    if (summary) t.summary = summary;
    if (next) t.next = next;
    if (steps) t.steps = steps;
    if (update) log(t, update, undefined, 'lead'); else t.updated = new Date().toISOString();
    this.write(data);
  }
  // Whether the task has used up its budget: nothing more is advanced there by itself until the user gives it more.
  spent(key: string) {
    const t = this.task(key);
    return !!t && t.state === 'active' && !t.paused && (t.rounds ?? 0) >= (t.budget ?? TASK_BUDGET);
  }
  // Takes a round for the run on `event` (lead-progress.ts TASK_BUDGET), recorded before what the run does goes out, so an
  // interrupted action has used its round as well. A run takes one round whatever it does: asked again for the same
  // event, nothing more is taken. `retry`: a dropped connection is retried once per task.
  round(key: string, event: string, note = '', retry = false) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || t.state !== 'active' || t.paused || (retry && t.retried)) return false;
    const again = !!event && t.roundFor === event;
    if (!again && (t.rounds ?? 0) >= (t.budget ?? TASK_BUDGET)) return false;
    if (!again) { t.rounds = (t.rounds ?? 0) + 1; t.roundFor = event; }
    if (retry) t.retried = true;
    if (!again || note) { if (note) log(t, note, undefined, 'lead'); this.write(data); }
    return true;
  }
  // The user said to go on: one more budget's worth from where the task stands.
  extend(key: string) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || t.state !== 'active') throw new BoardError('任务状态已变');
    // (Past what may be typed on the task too: a yes always gives rounds to go on with.)
    t.budget = Math.max(t.budget ?? TASK_BUDGET, t.rounds ?? 0) + TASK_BUDGET;
    log(t, '你同意再推进 ' + TASK_BUDGET + ' 轮', undefined, 'you');
    this.write(data);
  }
  /** Commit the new terms and their source together, before sending anything. */
  receive(key: string, source: string, input: TaskInput, original = input.words) {
    const task = this.task(key);
    if (task?.state !== 'active' || !input.change) return;
    const t = structuredClone(task);
    if (!revise(t, source, input, original)) return;
    log(t, original, undefined, 'you');
    this.write({ ...this.data, tasks: this.data.tasks.map(old => old === task ? t : old) });
  }
  /** How the task stands now, as an overall check is bound to it (`versionOf`). */
  version(key: string) {
    const t = this.task(key);
    if (!t) return '';
    const byId = new Map(this.host.conversations().map(c => [c.id, c]));
    return this.versionFrom(t, byId);
  }
  private versionFrom(t: Task, byId: ReadonlyMap<string, LeadConversation>): string {
    return revisionOf(t) + versionOf(currentIds(t), id => { const c = byId.get(id); return c && this.stampOf(c); });
  }
  /**
   * Where a conversation's work stands, as a check is bound to it: the turn its work is at, and for a delivery job the
   * candidate it handed back (`Candidate.key`): a check, and a merge decided after it, hold for that candidate only.
   */
  private stampOf(c: LeadConversation): string {
    return (this.output(c).work || c.last?.id || '') + this.markOf(c.id, this.linked(c.id));
  }
  /**
   * A delivery job's candidate as a task's version counts it: the open job's, else (closed: merged or results only) the one
   * it was delivered on, so that closing it is no new version to check. '' for any other conversation.
   */
  private markOf(id: string, t: Task | undefined): string {
    const job = this.host.job(id)?.job;
    if (job) return delivers(job) && job.candidate ? '#' + job.candidate.key.slice(0, 12) : '';
    const done = t?.deliveries?.[id];
    return done?.key ? '#' + done.key.slice(0, 12) : '';
  }
  /** The task's overall check, when it holds for how the task stands now (undefined otherwise). */
  checkOf(key: string) {
    const t = this.task(key);
    return t?.overall && t.overall.turn === this.version(key) ? t.overall : undefined;
  }
  /**
   * Whether an unchanged legacy task is checked as a whole (lead.ts `checksDue`, `verifyTask`): it has more than one conversation, or what it
   * delivers is not code (no branch of 领航's with changes that land: a document, an analysis, a conversation's answer). A task
   * of one such branch is checked by that branch's review (复审, or by the rule none) and its one merge decision instead: no
   * overall check comes by itself, and once merged it is 待验收 (`checkFor`). The user's 再核对一次 still checks any task.
   */
  private checks(current: readonly Worker[]): boolean {
    const d = current.length === 1 ? current[0]?.delivery : undefined;
    return !(d && (d.stage === 'merged' || (d.stage !== 'closed' && (d.landing?.count ?? 1) > 0)));
  }
  /** `checks` of a task as it stands now (true when it is gone: nothing is skipped by mistake). */
  wantsCheck(key: string, current?: readonly Worker[]): boolean {
    const t = this.task(key);
    if (!t || t.outcome || t.revision || t.recovered) return true;
    if (current) return this.checks(current);
    const byId = new Map(this.host.conversations().map(c => [c.id, c]));
    return this.checks(this.workers(t, byId, new Map()).filter(w => !w.previous));
  }
  /**
   * The check a task stands on (`version`: how it stands now): its overall check, when it holds for that; else, for a task of
   * one code branch (not `checks`), its merge into the target, which is what that task comes to.
   */
  private checkFor(t: Task, current: readonly Worker[], version: string): Review | undefined {
    if (t.overall?.turn === version) return t.overall;
    const d = t.outcome || t.revision || t.recovered || this.checks(current) ? undefined : current[0]?.delivery;
    const review = d?.reviews.at(-1);
    return d?.merged ? { turn: version, verdict: 'ready', summary: t.summary || d.stageLabel,
      evidence: d.stageLabel + '：提交 ' + d.merged.head + '，' + d.merged.target + ' 现在在 ' + d.merged.commit + (review ? '；' + review.label + (review.tests ? '，测试：' + review.tests : '') : ''), next: '' } : undefined;
  }
  /** The reviews of a conversation's branch, on the task it is linked to (none: none). */
  historyOf(conversation: string): BranchReview[] {
    return this.linked(conversation)?.branchReviews?.[conversation] ?? [];
  }
  reviewsOf(conversation: string): BranchReview[] {
    const t = this.linked(conversation);
    return (t?.branchReviews?.[conversation] ?? []).filter(r => r.state === 'running' || r.revision === t?.revision);
  }
  /**
   * A review of a branch begins (复审): kept on its task, unless one of the same version runs or gave its verdict (`reviewRefusal`,
   * checked in the same write: two can never start for one version). Throws why not.
   */
  addReview(key: string, conversation: string, review: BranchReview) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || t.paused || t.state !== 'active' || this.linked(conversation)?.id !== key) throw new BoardError('这个对话不在这件任务里了');
    const list = (t.branchReviews ??= {})[conversation] ??= [];
    const refused = reviewRefusal(this.reviewsOf(conversation), review);
    if (refused) throw new BoardError(refused);
    if (review.revision !== t.revision) throw new BoardError('任务要求已变');
    list.push(review);
    t.branchReviews[conversation] = list.slice(-12);
    if (review.state === 'failed') log(t, '复审没开成：' + (review.why ?? ''), undefined, 'lead');
    this.write(data);
  }
  /** What became of a review: started (its conversation), or its verdict, failure or voiding. A line of 决定与更新 once it ends. */
  settleReview(key: string, conversation: string, id: string, change: Partial<BranchReview>) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    const list = t?.branchReviews?.[conversation];
    const at = list?.findIndex(item => item.id === id) ?? -1;
    if (!t || !list || at < 0) return;
    const before = list[at] as BranchReview;
    if (before.state !== 'running' && !(before.cancelled && change.conversation && !change.state)) return;
    const after = { ...before, ...change };
    list[at] = after;
    if (before.state === 'running' && after.state !== 'running')
      log(t, reviewLabel(after) + '（版本 ' + after.head.slice(0, 12) + '）' + (after.reasons ? '：' + after.reasons.split('\n').filter(Boolean).slice(1, 3).join('；').slice(0, 200) : ''),
        after.tests ? '测试：' + after.tests : undefined, 'check');
    this.write(data);
  }
  /** Delivery of the verified checkout itself. Never removes it or merges its contents. */
  canRetainInstead(key: string, conversation: string): boolean {
    const t = this.task(key);
    if (!t || t.state !== 'active' || t.paused || t.stopped || t.watch || t.resultOnly !== undefined ||
        currentIds(t).length !== 1 || currentIds(t)[0] !== conversation || !this.checkout(t,conversation)) return false;
    const job = this.host.job(conversation)?.job;
    const step = this.stepOf(t,conversation,job);
    const check = this.checkOf(key);
    return !!job?.candidate?.landing.files.length && !job.approved && !job.candidate.pending.length &&
      job.owner?.taskId === key && step?.next === 'go' && (!step.wanted || step.review?.state === 'pass') &&
      check?.verdict === 'ready' && !!check.evidence && !check.unconfirmed;
  }
  retain(key: string, conversation: string, candidate: string, userChoice = false) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    const check = this.checkOf(key);
    if (!t || !(userChoice ? this.canRetainInstead(key,conversation) : t.resultOnly) || t.paused || t.state !== 'active' || check?.verdict !== 'ready' || check.unconfirmed
        || this.host.job(conversation)?.job.candidate?.key !== candidate) return;
    (t.retained ??= {})[conversation] = { key: candidate, version: check.turn };
    log(t, '按约定保留分支，未合并。交付后可在原执行对话管理分支。', undefined, userChoice ? 'you' : 'lead');
    this.write(data);
    return true;
  }
  private kept(t: Task, id: string) {
    const item = t.retained?.[id];
    return !!item && this.host.job(id)?.job.candidate?.key === item.key && this.version(t.id) === item.version;
  }
  /** The target the user named for this task's branches ('' when none). */
  targetOf(key: string) { return this.task(key)?.target ?? ''; }
  /** The user named where this task's branches go: later ones go there too without asking again. */
  setTarget(key: string, target: string) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || !target || t.target === target) return;
    t.target = target;
    log(t, '交付目标定为 ' + target + '（你指定的），这件任务后面的分支也交到这里', undefined, 'you');
    this.write(data);
  }
  /**
   * A delivery job of the task closed (统一交付): merged into its target (the real result: the commit it landed as), or
   * closed with its results only, nothing in git. Kept for both pages after the job's worktree is gone; a line of 决定与更新.
   */
  delivered(key: string, conversation: string, job: Job) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t) return;
    const merge = job.merge;
    const landing = merge?.landing ?? job.merged ?? { files: [], added: 0, removed: 0 };
    const only = !merge;
    (t.deliveries ??= {})[conversation] = { key: job.approved?.key ?? job.candidate?.key ?? '', target: merge?.target ?? job.target ?? '', head: merge?.head ?? job.candidate?.head ?? '', commit: merge?.commit ?? '',
      landing: { ...landing, files: landing.files.slice(0, 60) }, loose: [...job.candidate?.loose ?? []].slice(0, 40), only, at: merge?.at ?? job.closedAt ?? new Date().toISOString(), branch: job.branch };
    log(t, only ? '只交成果，不入库：分支 ' + job.branch + ' 已关闭，成果已归档'
      : '已合入 ' + merge.target + '：提交 ' + merge.head.slice(0, 12) + '，' + merge.target + ' 现在在 ' + merge.commit.slice(0, 12) + '；入库 ' + landing.files.length + ' 个文件 +' + landing.added + ' −' + landing.removed,
      landing.files.slice(0, 20).map(f => f.path).join('、') || undefined, 'lead');
    this.write(data);
  }
  // Bind a task-wide assessment to the exact set of per-worker results. One that passed is what the task comes to: its summary.
  private proofStamp(t: Task, version: string, known?:ReadonlyMap<string,LeadConversation>) {
    let byId = known;
    return (worker?: string) => {
      if (!worker) return version;
      byId ??= new Map(this.host.conversations().map(c=>[c.id,c]));
      const c = currentIds(t).includes(worker) && byId.get(worker);
      return c ? JSON.stringify([t.revision, worker, this.stampOf(c)]) : '';
    };
  }
  overall(key: string, result: Review, checks?: unknown) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || t.state !== 'active') throw new BoardError('任务状态已变');
    if (this.version(key) !== result.turn) throw new BoardError('任务已变化，请重新核对');
    result = evaluate(t, this.proofStamp(t, result.turn), checks, result);
    // Older tasks lack the first observation. Don't count a later recheck as their first.
    if (t.createdAt) t.firstCheck ??= result.unconfirmed && result.verdict==='ready' ? 'gap' : result.verdict;
    // `at`: when it was checked (the task notice's time, which the phone places its notification by).
    result = { ...result, at: result.at ?? new Date().toISOString() };
    t.overall = result;
    if (result.verdict === 'ready') t.summary = result.summary;
    log(t, '整体核对 · ' + result.summary + (result.unconfirmed ? '（未确认：' + result.unconfirmed + '）' : ''), result.evidence, 'check');
    this.write(data);
    return result;
  }
  private checkout(t: Task, conversation: string) {
    const job = this.host.job(conversation)?.job;
    return job && job.owner?.taskId === t.id && job.id === t.assignments?.[conversation]?.environment?.id &&
      !job.approved ? job.id : undefined;
  }
  /** A retry that did no work is not a second deliverable. Keep its branch and history.
   * A different assignment, mixed outputs, outstanding authority or uncertain Git state must stay put. */
  async recoverAttempts(id: string, version: string, eligible: (worker: string) => boolean, confirmed = false): Promise<string[]> {
    const inspect = this.host.untouchedBranch;
    if (!inspect) return [];
    const plan = () => {
      const t = this.task(id);
      if (!t || t.state !== 'active' || t.stopped || t.paused || this.version(id) !== version) return;
      const ids = currentIds(t);
      const byId = new Map(this.host.conversations().map(c => [c.id, c]));
      if (t.watch || ids.length < 2 || ids.some(key => !eligible(key) || !this.checkout(t,key) ||
          byId.get(key)?.attention || this.host.queued?.(key).length || this.host.turns(key).some(turn => active(turn) || turn.permission))) return;
      const finished = ids.filter(key => byId.get(key)?.status === 'done');
      if (finished.length !== 1) return;
      const successor = finished[0]!;
      const job = this.host.job(successor)?.job;
      const part = t.assignments?.[successor];
      if (!job?.candidate?.landing.files.length || job.state !== 'open' || !part || job.candidate.pending.length) return;
      if (this.stepOf(t, successor, job)?.next !== 'go' || this.reviewsOf(successor).some(r => r.state === 'running')) return;
      const failed = ids.filter(key => key !== successor);
      for (const key of failed) {
        const old = this.host.job(key)?.job;
        const before = t.assignments?.[key];
        const turns = this.host.turns(key);
        if (!old || old.state !== 'open' || old.candidate || !before || !turns.length || !turns.every(startupFailure)
            || t.branchReviews?.[key]?.length || old.projectId !== job.projectId ||
            old.target !== job.target || old.base !== job.base || byId.get(key)?.status !== 'failed') return;
        if (old.owner?.reviewPolicy === 'required' && job.owner?.reviewPolicy !== 'required' && job.owner?.reviewPolicy !== 'skip') return;
        const exact = JSON.stringify(before.steps) === JSON.stringify(part.steps) && before.goal === part.goal && before.check === part.check;
        if (!exact && !confirmed) return;
      }
      return { successor, failed, byId };
    };
    const before = plan();
    if (!before) return [];
    for (const key of before.failed) if (!await inspect(key, this.host.job(key)!.job.id)) return [];
    const after = plan();
    if (!after || after.successor !== before.successor) return [];
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === id)!;
    const workers = this.workers(t, after.byId, new Map());
    const recipient = t.assignments![after.successor]!;
    const obligations = new Set<string>();
    for (const key of after.failed) {
      const old = t.assignments![key]!;
      if (old.goal !== recipient.goal) obligations.add(old.goal);
      if (old.check && old.check !== recipient.check) obligations.add(old.check);
      for (const step of old.steps) if (!recipient.steps.includes(step)) obligations.add(step);
      (t.retired ??= []).push(key);
      (t.handedOff ??= {})[key] = {...workers.find(w => w.id === key)!, previous:true, canHandoff:false};
      for (const step of t.steps ?? []) if (step.by === key) step.by = after.successor;
    }
    if (obligations.size) recipient.check = [recipient.check, '原分工仍须核对：', ...obligations].join('\n');
    t.recovered = (t.recovered ?? 0) + 1;
    log(t, '已核实 ' + after.failed.length + ' 个重复尝试启动失败且分支无改动。保留历史和分支，原验收要求由「' + after.byId.get(after.successor)!.name + '」一起交付。', undefined, 'lead');
    this.write(data);
    return after.failed;
  }
  // A new user conversation on a retired thread is unrelated. Only record late
  // receipts explicitly stamped for this task. Keep their content out of the new worker.
  recordRetired(ids?: ReadonlySet<string>) {
    let data: Data | undefined;
    for (const task of this.data.tasks) for (const key of task.retired ?? []) {
      if (task.state !== 'active' || (ids && !ids.has(key))) continue;
      const turn = this.host.turns(key).findLast(t => t.instruction?.task === task.id && !active(t) && t.instruction.source !== 'user');
      if (!turn || turn.id === task.handedOff?.[key]?.turn || task.lateTurns?.[key] === turn.id) continue;
      const history = this.host.turns(key);
      if (history.findIndex(t=>t.id===turn.id) <= history.findIndex(t=>t.id===task.handedOff?.[key]?.turn)) continue;
      data ??= structuredClone(this.data);
      const current = data.tasks.find(t=>t.id===task.id)!;
      (current.lateTurns ??= {})[key]=turn.id;
      log(current,'「'+(task.handedOff?.[key]?.name || '原对话')+'」迟到的报告仅存原对话，分工已交接，未计入验收。',undefined,'lead');
    }
    if (data) this.write(data);
  }

  transfer(id: string, conversation: string) {
    const t = this.task(id);
    const c = this.host.conversations().find(c => c.id === conversation);
    if (!t || t.state !== 'active' || !c || this.linked(conversation)?.id !== id) throw new BoardError('请选择当前任务的执行对话');
    if (this.host.queued?.(conversation).length) throw new BoardError('原对话有排队消息，请先处理后再交接');
    if (this.host.turns(conversation).some(t=>active(t) || t.permission)) throw new BoardError('请先处理原对话的执行或审批');
    const output = this.output(c);
    const checkout = this.checkout(t,c.id);
    if (output.running || output.permission || (this.host.job(c.id) && !checkout) || c.attention) throw new BoardError('请先处理执行、审批或分支');
    const snapshot = this.workers({...t,conversations:[conversation]},new Map([[c.id,c]]),new Map())[0]!;
    const step = this.stepOf(t,conversation,this.host.job(conversation)?.job);
    const findings = step?.next === 'changes' && step.review ? '\n' + reviewEvidence(step.review) : '';
    return { checkout, project:c.projectId, turn:c.last?.id, account:c.account, snapshot, part:t.assignments?.[conversation],
      message:masked(handoff([t.goal, requirements(t)].filter(Boolean).join('\n'),t.assignments?.[conversation],output.result,output.files,{
        head:this.host.job(c.id)?.job.candidate?.head, remaining:t.steps?.filter(s=>!s.done && s.by===conversation).map(s=>s.text),
        wait:t.ciWait && outstanding(t.ciWait) ? t.ciWait.label : undefined, next:t.next,
        dependency:this.waitingOn(c.id)?.reason, task:t.title,
      }) + findings) };
  }
  /**
   * A part dispatched for an answer only (its turns read-only) whose conversation the user's own words have since reached: typed
   * there, or an answer of theirs on a card passed on as they gave it. What they say there runs with the project open to it, so
   * how far the conversation may go is theirs from then on, and what 领航 sends it no longer says not to touch a file. Kept on
   * the task and said once in its record. Answers whether it changed anything.
   */
  opens(conversation: string): boolean {
    const task = this.linked(conversation);
    if (!task?.assignments?.[conversation]?.answerOnly) return false;
    const data = structuredClone(this.data);
    const t = data.tasks.find(item => item.id === task.id);
    const part = t?.assignments?.[conversation];
    if (!t || !part) return false;
    part.answerOnly = false;
    log(t, '这件原本只读着答；你自己又往它的对话里交代了事情，之后我往那里转话不再带「不要改文件」', undefined, 'lead');
    this.write(data);
    return true;
  }
  /** A line of 决定与更新: what the user said in the task (`you`), or what 领航 answered or did there. */
  reply(key: string, note: string, kind: NoteKind = 'lead') {
    const data = structuredClone(this.data);
    const task = data.tasks.find(t => t.id === key);
    if (task && note) { log(task, note.slice(0, 2000), undefined, kind); this.write(data); }
  }
  /** Active non-branch, non-read-only conversations of a task that may have edited the project directory directly. */
  directWorkers(key: string): { id: string; name: string; project: string; at: string }[] {
    const t = this.task(key);
    if (!t || t.waitOnly) return [];
    const archived = this.host.archived?.();
    const byId = new Map(this.host.conversations().map(c => [c.id, c]));
    return currentIds(t).flatMap(id => {
      if (archived?.has(id)) return [];
      const c = byId.get(id);
      if (!c) return [];
      const part = t.assignments?.[id];
      if (part?.answerOnly || part?.environment?.target || t.deliveries?.[id] || this.host.job(id)) return [];
      return [{ id: c.id, name: c.name, project: c.projectId, at: c.last?.finishedAt ?? '' }];
    }).sort((a, b) => b.at.localeCompare(a.at));
  }
  /** Shared precondition check for finishing a task or requesting a pre-finish commit. */
  private assertFinishable(data: Data, t: Task, pending: Set<string>): Worker[] {
    if (pending.has(t.id)) throw new BoardError('领航还在处理这件事');
    const workers = currentIds(t);
    const list = this.host.conversations();
    const busy = list.some(c => workers.includes(c.id) && (c.attention || ['starting','running'].includes(c.status)
      || (this.host.job(c.id) && !this.kept(t, c.id))));
    if (dependencies(data.tasks, t).some(d => d.blocked)) throw new BoardError('前置任务尚未完成');
    if (t.stopped) throw new BoardError('请先恢复已停止的任务，再确认完成');
    if (t.state === 'done') throw new BoardError('这件事已经完成');
    if (t.state === 'suggested' || busy) throw new BoardError('请先处理执行中的对话、审批或分支');
    const snapshot = this.workers(t, new Map(list.map(c => [c.id, c])), new Map());
    if (snapshot.some(w => w.running)) throw new BoardError('请先处理执行中的对话');
    return snapshot;
  }
  checkFinishable(key: string, pending: Set<string>): void {
    const t = this.data.tasks.find(item => item.id === key);
    if (!t) throw new BoardError('任务已不存在');
    this.assertFinishable(this.data, t, pending);
  }
  /** Holds automatic completion so the user can decide whether to commit uncommitted workspace changes. */
  requireConfirm(key: string, note: string): boolean {
    const data = structuredClone(this.data);
    const t = data.tasks.find(item => item.id === key);
    if (!t || t.state !== 'active' || t.confirm) return false;
    t.confirm = true;
    log(t, note, undefined, 'lead');
    this.write(data);
    return true;
  }
  /** Records the user's choice to have a direct worker commit local changes before finishing the task. */
  recordCommitRequest(key: string, conversationName: string, branch: string, note = ''): void {
    const data = structuredClone(this.data);
    const t = data.tasks.find(item => item.id === key);
    if (!t || t.state === 'done') return;
    if (t.state === 'later') t.state = 'active';
    const where = branch ? '到分支 ' + branch : '（当前处于分离的 HEAD）';
    const extra = note.trim() ? '；说明：' + note.trim().slice(0, 200) : '';
    log(t, '你选择交回「' + conversationName + '」提交本地改动' + where + extra, undefined, 'you');
    this.write(data);
  }
  change(input: Record<string, unknown>, pending: Set<string>, verified = '') {
    const data = structuredClone(this.data);
    const action = text(input.action), key = text(input.id), channel = text(input.channel);
    if (action === 'pinChannel') {
      const custom = data.channels.find(c => c.id === channel);
      if (!custom || typeof input.pinned !== 'boolean') throw new BoardError('请选择自建频道');
      custom.pinned = input.pinned;
      this.write(data);
      return channel;
    }
    if (action === 'pinProject') {
      if (typeof input.pinned !== 'boolean' || !this.channel(channel) || !channel.startsWith('project:'))
        throw new BoardError('请选择可用的项目频道');
      const pins = new Set(data.pinnedProjects);
      if (input.pinned) pins.add(channel); else pins.delete(channel);
      data.pinnedProjects = [...pins];
      this.write(data);
      return channel;
    }
    if (action === 'channel') {
      const name = required(input.name, 60);
      const projects = [...new Set(Array.isArray(input.projects) ? input.projects.map(p => required(p,100)) : [])];
      const known = this.host.projects();
      const preferred = text(input.defaultProject);
      if (projects.some(p => !known.some(k => k.id === p)) || (preferred && !projects.includes(preferred))) throw new BoardError('请检查关联项目及默认项目');
      if (this.channels().some(c => c.name === name && c.id !== key)) throw new BoardError('已有同名频道');
      const entry = { id: key || id(), name, purpose: text(input.purpose).trim().slice(0, 1500), projects, defaultProject: preferred };
      const old = data.channels.find(c => c.id === key);
      if (key && !old) throw new BoardError('项目频道自动生成，无法修改');
      if (old) Object.assign(old, entry); else data.channels.push(entry);
      this.write(data);
      return entry.id;
    }
    const convId = text(input.conversation);
    const conv = convId ? this.host.conversations().find(c => c.id === convId) : undefined;
    let t = data.tasks.find(t => t.id === key);
    if (action === 'create' || action === 'convert' || action === 'suggest') {
      if (action === 'convert' && !conv) throw new BoardError('对话已不存在');
      const dest = channel || (conv ? projectChannel(conv.projectId) : '');
      const goal = required(input.goal || conv?.name);
      const project = this.target(dest, conv?.projectId || text(input.project));
      if (action === 'suggest') {
        const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
        const existing = data.tasks.find(task => task.channel === dest && task.project === project
          && task.state !== 'done' && normalize(task.goal) === normalize(goal));
        if (existing) return existing.id;
      }
      // A conversation made a task keeps its name as the task's.
      t = create(goal, dest, project, id(), text(input.title) || (action === 'convert' && !input.goal ? conv?.name ?? '' : ''));
      data.tasks.unshift(t);
    }
    if (!t) throw new BoardError('任务已不存在');
    if (action==='lesson') {
      const proposal = this.insights().forTask(t.project,t.goal);
      if (input.proposal && (!proposal || input.proposal !== proposal.sources.join(','))) throw new BoardError('项目经验建议已变化，请重新审阅');
      try { data.lessons=changeLessons(data.lessons??[],t,this.host.projects().find(p=>p.id===t?.project),input,
        input.proposal ? proposal?.sources : undefined); }
      catch(error) { throw new BoardError((error as Error).message); }
      this.write(data);
      return t.id;
    }
    if (pending.has(t.id) && !['pin', 'pause', 'stop', 'budget','watch','criterion','cancel-wait'].includes(action)) throw new BoardError('领航还在处理这件事');
    const workers = currentIds(t);
    const busy = () => this.host.conversations().some(c => workers.includes(c.id) && (c.attention || ['starting','running'].includes(c.status)
      || (this.host.job(c.id) && !(action === 'done' && this.kept(t, c.id)))));
    let note = '';
    if (t.waitOnly && !['pin','rename','pause','cancel-wait','stop','done'].includes(action)) throw new BoardError('只读跟进任务不能派工或修改范围');
    switch (action) {
      case 'cancel-wait':
        if (!t.ciWait || t.ciWait.id !== input.wait || !outstanding(t.ciWait)) throw new BoardError('本次等待已结束或已变更');
        break;
      case 'convert': case 'link':
        if (!conv || t.state === 'done' || t.state === 'suggested') throw new BoardError('请选择未完成任务和已有对话');
        if (t.retired?.includes(conv.id)) throw new BoardError('该对话已交接，请选择接手的对话');
        if (this.linked(conv.id)) throw new BoardError('该对话已关联任务');
        t.conversations.push(conv.id); t.state = 'active';
        if (input.delegate === true) {
          (t.delegated ??= []).push(conv.id);
          note = '委托领航跟进 · ' + conv.name;
        } else note = '关联对话 · ' + conv.name;
        break;
      case 'delegate':
        if (!conv || t.state !== 'active' || !workers.includes(conv.id)) throw new BoardError('请先恢复任务');
        t.delegated = [...new Set([...(t.delegated || []),conv.id])];
        note = '委托领航跟进 · ' + conv.name;
        break;
      case 'suggest': t.state = 'suggested'; note = '领航建议'; break;
      case 'ignore':
        if (t.state !== 'suggested') throw new BoardError('这条建议已处理');
        data.tasks = data.tasks.filter(x => x !== t); break;
      case 'create': note = '已记到稍后'; break;
      case 'pause':
        if (t.state !== 'active') throw new BoardError('只能暂停当前任务');
        t.paused = input.paused === true;
        if (!t.paused) delete t.stopped;
        note = t.paused ? '暂停自动推进，当前执行继续' : '恢复自动推进'; break;
      // 停下这件任务: nothing more is advanced there; lead.ts stops the turns that run.
      case 'stop':
        if (t.state !== 'active') throw new BoardError('只能停下当前任务');
        t.paused = t.stopped = true;
        for (const r of Object.values(t.branchReviews ?? {}).flat()) if (r.state === 'running')
          Object.assign(r, { cancelled: true, state: 'void', done: new Date().toISOString(), why: '用户停止了任务' });
        note = '你停下了这件任务'; break;
      case 'depends': {
        if (t.state !== 'active' || !workers.includes(convId)) throw new BoardError('请选择当前任务的执行对话');
        const target = text(input.dependency);
        if (target) {
          try { checkDependency(data.tasks,t,target); }
          catch (error) { throw new BoardError((error as Error).message); }
          (t.waits ??= {})[convId] = target;
        } else if (t.waits) delete t.waits[convId];
        t.revision = (t.revision ?? 0)+1;
        note = (conv?.name ?? '该分工')+' · '+(dependencies(data.tasks,t).find(d=>d.worker===convId)?.reason ?? '已解除等待');
        break;
      }
      case 'watch': {
        if (t.state !== 'active') throw new BoardError('只能设置当前任务的巡查');
        const worker = workers[0] ?? '';
        const job = worker && this.host.job(worker)?.job;
        const branch = t.resultOnly && workers.length === 1 && job && job.owner?.taskId === t.id && !job.approved
          ? { worker, job: job.id, revision: t.revision } : undefined;
        const dependency = text(input.dependency);
        if (input.mode !== 'off' && dependency) {
          try { checkDependency(data.tasks,t,dependency); }
          catch (error) { throw new BoardError((error as Error).message); }
        }
        if (input.mode === 'repair' && this.waits().some(other => outstanding(other.ciWait) && samePull(text(input.url),other.ciWait!.url)))
          throw new BoardError('该 PR 正在只读等待，请先明确取消等待');
        const previous = t.watch;
        try { t.watch = newWatch(input, t.project, branch); }
        catch (error) { throw new BoardError((error as Error).message); }
        if (t.watch) {
          const receipts=t.watchReceipts?.project===t.project ? t.watchReceipts : undefined;
          t.watch.attempted=receipts?.repairs ?? previous?.attempted;
          t.watch.failures=receipts?.failures ?? previous?.failures;
        }
        note = !t.watch ? '关闭任务巡查' : ({ observe: '仅记录本地巡查', read: '只读关注公开 PR', repair: '允许在指定独立分支处理 CI 失败' })[t.watch.mode];
        break;
      }
      case 'criterion': {
        const item = text(input.item);
        if (t.state !== 'active' || typeof input.defer !== 'boolean' || !decideItem(t, item, input.defer))
          throw new BoardError('验收项已变化，请刷新任务');
        t.revision = (t.revision ?? 0) + 1;
        note = (input.defer ? '延期' : '恢复') + item + ' · ' + t.criteria!.find(c => c.id === item)!.title;
        (t.decisions ??= []).push({ source: 'criterion:' + t.revision, text: note });
        break;
      }
      case 'pin': t.pinned = !t.pinned; break;
      case 'budget': {
        const budget = typeof input.budget === 'number' ? input.budget : Number(text(input.budget).trim() || NaN);
        if (t.state === 'done') throw new BoardError('这件事已经完成');
        if (!Number.isInteger(budget) || budget < 1 || budget > TASK_BUDGET_MAX) throw new BoardError('预算填 1 到 ' + TASK_BUDGET_MAX + ' 之间的整数（轮）');
        t.budget = budget; note = '预算改为 ' + budget + ' 轮'; break;
      }
      case 'rename': t.title = required(input.title, 120); note = '改名为 ' + t.title; break;
      case 'move':
        this.channel(channel); t.channel = channel; note = '已调整频道，原执行项目不变'; break;
      case 'done':
        t.snapshot = this.assertFinishable(data, t, pending);
        if (verified && blocksCompletion(t)) throw new BoardError('约定的测试结果尚未满足');
        if (verified && (this.version(t.id) !== verified || t.confirm || !t.outcome || t.paused)) throw new BoardError('交付要求已变化');
        if (!verified) acknowledge(t, this.version(t.id), t.overall);
        t.completedAt = new Date().toISOString();
        t.state = 'done'; note = verified ? '已核对交付要求，任务完成' : '你确认完成'; break;
      case 'later':
        if (busy() || t.state === 'done') throw new BoardError('先停下执行或处理分支，再放到稍后');
        t.state = 'later'; note = '已放到稍后'; break;
      case 'resume':
        if (t.state !== 'later' || (!workers.length && !t.summary && !t.overall)) throw new BoardError('该任务没有可恢复的对话');
        t.state = 'active';
        if (t.stopped) { delete t.stopped; t.paused = false; }
        note = '恢复跟进'; break;
      case 'reopen':
        if (t.state !== 'done' || workers.some(c => this.linked(c))) throw new BoardError('任务未完成或对话已关联其他任务');
        delete t.snapshot; delete t.completedAt; delete t.watch; t.confirm = true; t.paused = workers.length > 0;
        t.state = workers.length ? 'active' : 'later'; note = '重新打开'; break;
      case 'start':
        if (workers.length || t.state === 'done') throw new BoardError('已有执行对话，请在任务中继续');
        t.project = this.target(t.channel, text(input.project) || t.project, true);
        t.state = 'active'; t.paused = false; delete t.stopped; note = '交给领航 · ' + t.project; break;
      default: throw new BoardError('未知任务操作');
    }
    if (['cancel-wait','done','stop','later'].includes(action) && t.ciWait && outstanding(t.ciWait)) {
      t.ciWait = {...t.ciWait, status:'cancelled', label:'已取消等待'};
      if (t.waitOnly) { t.state = 'done'; t.completedAt = new Date().toISOString(); }
      note = (note ? note + ' · ' : '') + '已取消等待，不再回报本次测试';
    }
    if (note) log(t, note, action === 'suggest' ? text(input.source).trim().slice(0, 300) || undefined : undefined, action === 'suggest' || verified ? 'lead' : 'you');
    this.write(data);
    return t.id;
  }

  // A task that was checked as it stands now (待验收, or the check found something), for the conversation feed's notices.
  // The turns' summaries are the cached ones (`output`): nothing is read anew on this polling path once a turn has ended.
  // (A task of one branch is checked by its merge, `checkFor`: only one that delivered something can have such a check.)
  notices(latest: ReadonlyMap<string, {id:string; finishedAt:string}>) {
    const checked = this.data.tasks.filter(t => t.state === 'active' && (t.overall || t.deliveries));
    if (!checked.length) return [];
    const byId = new Map(this.host.conversations().map(c => [c.id, c]));
    return checked.flatMap(t => {
      const ids = currentIds(t);
      if (ids.some(id => !latest.get(id)?.finishedAt)) return [];
      const version = revisionOf(t) + versionOf(ids, id => { const c = byId.get(id); return c && this.stampOf(c); });
      const result = t.overall?.turn === version ? t.overall : this.checkFor(t, this.workers(t, byId, new Map()).filter(w => !w.previous), version);
      if (!result) return [];
      // `at`: when the notice came to be (this service's clock), for the Apps' notifications: the latest of its
      // conversations' last turns ending, its check (an overall one records it) and its deliveries; '' when its check
      // is from a record older than that (the Apps then go by what they had).
      const dated = result === t.overall ? Boolean(t.overall.at) : true;
      const at = dated ? [...ids.map(id => latest.get(id)?.finishedAt ?? ''), result.at ?? '', ...Object.values(t.deliveries ?? {}).map(d => d.at)].reduce((a, b) => b > a ? b : a, '') : '';
      return [{id:t.id, title:t.title, version, verdict:result.verdict, conversations:ids, at}];
    });
  }

  // Most polls change only a draft. Reuse completed turn summaries until the last turn changes.
  private cache = new Map<string,{key:string; value:Pick<Worker,'result'|'at'|'files'|'fileTurns'|'running'|'work'> & {permission:boolean; failure:string}}>();
  private output(c: LeadConversation) {
    const key = c.last?.finishedAt ? c.last.id + ':' + c.last.finishedAt : '';
    const cached = this.cache.get(c.id);
    if (key && cached?.key === key) return cached.value;
    const turns = this.host.turns(c.id);
    const last = turns.at(-1);
    const result = turns.findLast(turn => !turn.role && turn.answer.trim());
    const sent = new Map<string,string>();
    for (const turn of turns) for (const file of this.files(turn)) sent.set(file,turn.id);
    const files = [...sent.keys()].slice(-25);
    const value = {
      at: last?.finishedAt || last?.createdAt || '', result: result?.answer.replace(/<!--\s*CF_SEND:[^>]*-->/g,'').trim().slice(-700) || '',
      files, fileTurns: Object.fromEntries(files.map(file => [file, sent.get(file)!])),
      failure: last?.status === 'failed' ? failureHint(last.error || '') : '',
      running: !!last && active(last), permission: !!last?.permission,
      // The independent reviewer's turn and the merge the user (or 领航) asked for add nothing to what was checked.
      work: turns.findLast(turn => turn.role !== 'review' && turn.role !== 'accept')?.id ?? '',
    };
    if (key && !value.running) this.cache.set(c.id,{key,value});
    return value;
  }
  private workers(t: Task, byId: Map<string,LeadConversation>, questions: ReadonlyMap<string,string>): Worker[] {
    if (t.snapshot) return t.snapshot;
    const single = currentIds(t).length === 1;
    // (The task's overall check as it stands, read only where a branch waits on it.)
    const checked = () => t.overall && t.overall.turn === this.versionFrom(t, byId) ? t.overall : undefined;
    return t.conversations.map(id => {
      if (t.handedOff?.[id]) return t.handedOff[id];
      const c = byId.get(id);
      const part = t.assignments?.[id];
      const previous = !!t.retired?.includes(id);
      if (!c) return { id, previous, part, name:'对话已归档或移除', state:'missing', running:false, result:'', at:'', files:[], fileTurns:{} };
      const {permission,...output} = this.output(c);
      const question = questions.get(id);
      const job = this.host.job(id)?.job;
      // Its branch was handed back and is not merged yet, and its review lets it on to the check and the merge card (none
      // wanted, passed, or done without a usable verdict); `reviewing`: a review of it runs.
      const step = this.stepOf(t, id, job);
      const branchPending = !!job && branchStand(job, this.host.turns(id).at(-1)) === 'back' && (!delivers(job) || step?.next === 'go');
      const reviewing = step?.next === 'wait';
      const mark = this.markOf(id, t);
      const delivery = this.deliveryOf(t, id, job, single, checked);
      const state = question || c.attention || permission ? 'wait' : output.running ? 'run'
        : job ? 'wait' : c.status === 'done' ? 'review' : 'wait';
      return {id, branchPending, ...(reviewing && branchStand(job as Job, this.host.turns(id).at(-1)) === 'back' ? { reviewing: true } : {}), delegated:!!part || !!t.delegated?.includes(id), turn:c.last?.id, part, previous,
        canHandoff: !previous && !t.paused && !output.running && !this.host.queued?.(id).length && !permission && !c.attention && (!job || !!this.checkout(t,id)),
        attention: c.attention || permission,
        name:c.name, project:c.projectId, account:c.account, state, question, ...output, ...(mark ? { mark } : {}), ...(delivery ? { delivery } : {})};
    });
  }
  /** Where the review of a delivery branch stands for the candidate it handed back (lead-review.ts `reviewStep`); none without one. */
  private stepOf(t: Task, id: string, job: Job | undefined) {
    if (!job || !delivers(job) || !job.candidate) return undefined;
    return reviewStep(job.owner?.reviewPolicy ?? 'auto', job.candidate, this.reviewsOf(id), handBack(this.host.turns(id)), this.historyOf(id));
  }
  /** Where a facts' set of open delivery decisions is kept for `workers` (set by `view` for the call). */
  private deciding: ReadonlySet<string> = new Set();
  /**
   * A conversation's delivery (统一交付) as the pages show it: only for a conversation 领航 started in its own branch with a
   * target recorded (`environment.target`); undefined for any other (manual branch work, older jobs, no branch).
   */
  private deliveryOf(t: Task, id: string, job: Job | undefined, single: boolean, check: () => Review | undefined): WorkerDelivery | undefined {
    const env = t.assignments?.[id]?.environment;
    const done = t.deliveries?.[id];
    if (!env?.target && !done) return undefined;
    const own = job && delivers(job) && job.id === env?.id ? job : undefined;
    const target = own?.target ?? done?.target ?? env?.target ?? '';
    const from = (own?.targetFrom ?? env?.from ?? '') as TargetFrom | '';
    const count = (changes: Changes) => ({ count: changes.files.length, added: changes.added, removed: changes.removed,
      files: changes.files.slice(0, 40).map(f => ({ path: f.path, status: f.status, added: f.added, removed: f.removed })) });
    const candidate = own?.candidate;
    const stand = own ? branchStand(own, this.host.turns(id).at(-1)) : undefined;
    const step = own ? this.stepOf(t, id, own) : undefined;
    // (Whether the task is checked as a whole before this branch's merge decision: `checks`.)
    const wants = !!t.outcome || !!t.revision || !!t.recovered || !(single && (done ? !done.only : !!own && (candidate?.landing.files.length ?? 1) > 0));
    const checked = wants ? check() : undefined;
    let stage: WorkerDelivery['stage'];
    let stageLabel: string;
    let note = '';
    if (done) { stage = done.only ? 'closed' : 'merged'; stageLabel = done.only ? '已收尾：只交成果，不入库' : '已合入 ' + done.target; }
    else if (!own) { stage = 'closed'; stageLabel = '已收尾：分支关了，没有合并'; }
    else if (stand === 'merging') { stage = 'merging'; stageLabel = '合并中：合到 ' + target; }
    else if (stand === 'not-merged') { stage = 'stopped'; stageLabel = '合并未完成'; note = '确认了合并，但还没合进 ' + target + (own.mergeError ? '：' + own.mergeError : ''); }
    else if (stand === 'working') { stage = 'working'; stageLabel = '在做'; }
    else if (stand === 'failed' || stand === 'stopped') {
      stage = 'stopped';
      stageLabel = stand === 'failed' ? '执行失败' : '已停止';
      if (stand === 'failed') note = this.host.turns(id).at(-1)?.error || '这一轮失败了';
    }
    else if (!candidate) { stage = 'pending'; stageLabel = '等待读取分支改动'; }
    else if (step?.next === 'arrange') { stage = 'pending'; stageLabel = '待复审'; }
    else if (step?.next === 'wait') { stage = 'reviewing'; stageLabel = '复审中'; note = step.review?.account ? '账号 ' + step.review.account + ' 在只读复审这个版本' : '正在开复审对话'; }
    else if (step?.next === 'blocked') { stage = 'review-failed'; stageLabel = step.label; note = step.held; }
    else if (step?.next === 'changes') {
      stage = 'review-failed'; stageLabel = '复审要改';
      note = step.stopRepair ? step.stopRepair + '，已停止自动返工，不能合并' : '这个版本未通过，不能合并';
    }
    else if (candidate.pending.length) { stage = 'pending'; stageLabel = '待提交'; note = '成果没齐：有改了没提交的文件 ' + candidate.pending.slice(0, 5).join('、'); }
    else if (this.kept(t, id)) { stage = 'closed'; stageLabel = '已交付，保留分支 ' + job?.branch; note = '没有合并或删除分支。'; }
    else if (this.deciding.has(id)) { stage = 'decide'; stageLabel = !candidate.landing.files.length ? '等你定：只交成果' : '等你定合并到 ' + target; }
    else if (wants && !(checked?.verdict === 'ready' && !checked.unconfirmed?.trim())) {
      stage = 'pending';
      stageLabel = checked?.unconfirmed?.trim() ? '整体核对待补证' : checked ? '整体核对未通过' : '待整体核对';
      note = checked?.unconfirmed?.trim() ? '没确认：' + checked.unconfirmed : checked?.summary || (t.resultOnly ? '核对通过后保留本地分支，不合并' : '等这件任务的整体核对，通过后才出合并决定');
    }
    else if (t.resultOnly) { stage = 'pending'; stageLabel = '核对交付分支'; note = '仅保留本地分支，不合并'; }
    else { stage = 'pending'; stageLabel = candidate.landing.files.length ? '待处理合并' : '待归档成果'; }
    return {
      branch: own?.branch ?? done?.branch ?? env?.branch ?? '', start: own?.baseBranch ?? env?.start ?? '', base: (own?.base ?? env?.base ?? '').slice(0, 12),
      checkout: own?.checkout ?? env?.checkout ?? '', target, from, fromLabel: from ? TARGET_FROM[from] : '',
      ...(step && candidate ? { reviewRequired: step.wanted, reviewStatus: step.label, head: candidate.head } : {}),
      stage, stageLabel, note: note || (step && stage !== 'merging' && stage !== 'working' ? step.label : ''),
      reviews: (t.branchReviews?.[id] ?? []).map(review => ({ conversation: review.conversation, account: review.account, state: review.state, label: reviewLabel(review),
        version: review.head.slice(0, 12), tests: review.tests ?? '', reasons: (review.reasons ?? '').slice(0, 600), by: review.by, at: review.at })),
      ...(candidate ? { landing: count(candidate.landing) } : done ? { landing: count(done.landing) } : {}),
      loose: [...candidate?.loose ?? done?.loose ?? []], pending: [...candidate?.pending ?? []],
      ...(done && !done.only ? { merged: { target: done.target, head: done.head.slice(0, 12), commit: done.commit.slice(0, 12), at: done.at } } : {}),
    };
  }
  /**
   * The files 领航 wrote for each task under its home's deliverables/, newest first; only the tasks that have any. Links are
   * not followed (the 工作间 can write one to anywhere on this machine): only real files and directories are listed.
   */
  private written(): Map<string, Deliverable[]> {
    const found = new Map<string, Deliverable[]>();
    let ids: string[];
    try { ids = readdirSync(this.deliverables); } catch { return found; }
    for (const id of ids) {
      if (!plainId(id)) continue;
      try { if (!lstatSync(join(this.deliverables, id)).isDirectory()) continue; } catch { continue; }
      const files: Deliverable[] = [];
      const walk = (relative: string, depth: number): void => {
        let names: string[];
        try { names = readdirSync(join(this.deliverables, id, relative)).sort(); } catch { return; }
        for (const name of names) {
          if (name.startsWith('.') || files.length >= DELIVERABLES_SHOWN) continue;
          const path = relative ? relative + '/' + name : name;
          let stat;
          try { stat = lstatSync(join(this.deliverables, id, path)); } catch { continue; }
          if (stat.isDirectory()) { if (depth < DELIVERABLES_DEPTH) walk(path, depth + 1); }
          else if (stat.isFile()) files.push({ name: path, path: 'deliverables/' + id + '/' + path, source: 'lead', by: '领航', at: stat.mtime.toISOString(), size: stat.size });
        }
      };
      walk('', 1);
      if (files.length) found.set(id, files.sort((a, b) => b.at.localeCompare(a.at)));
    }
    return found;
  }
  /**
   * The board as both Apps draw it. Each task says where it stands in `status`, `phase` and `label`, read from what is the
   * case (never stored): 等你 only when a card of it is open (`ask`) or its result awaits acceptance (`accept`, 待验收, also
   * `ready`); conversations that stopped and are not checked yet are 领航's (`check`), not the user's; `held` when nothing
   * moves by itself and nothing was asked, with why in `guide`. `guide` says whose move it is in a sentence; `summary`,
   * `next` and `steps` are what the task's conversation wrote, each step with the state read for it; `deliverables` is the
   * task's 成果, 领航's own files and those its conversations sent, in one list.
   */
  /** Include the owner of a reviewer turn, even when the reviewer isn't a worker. */
  affected(ids: ReadonlySet<string>) {
    return new Set(this.data.tasks.filter(t => t.conversations.some(id => ids.has(id)) ||
      Object.values(t.branchReviews ?? {}).some(reviews=>reviews.some(r=>r.conversation && ids.has(r.conversation))))
      .map(t => t.id));
  }

  view(list: LeadConversation[], facts: BoardFacts = NO_FACTS, only?: ReadonlySet<string>, reporting?: string) {
    this.deciding = facts.deciding ?? new Set();
    const byId = new Map(list.map(c => [c.id,c]));
    const last = new Map(this.lastMessage);
    const unfinished = new Set<string>();
    const written = this.written();
    const tasks = this.data.tasks.filter(t=>!only || only.has(t.id)).map(t => {
      const {snapshot,handedOff,lateTurns,branchReviews,assignments,roundFor,retried,retired,overall,watchReceipts,waits,steps:planned,...fields} = t;
      const links = dependencies(this.data.tasks,t);
      const waiting = t.state === 'active' && links.find(d=>d.blocked);
      // (An older version's note for the task: carried into 记忆, no longer the task's.)
      delete (fields as { note?: unknown }).note;
      const workers = this.workers(t, byId, facts.cards);
      for (const w of workers) if (!snapshot && !w.previous && facts.manual.has(w.id)) w.delegated = false;
      const current = workers.filter(w => !w.previous);
      // Use the task's own log, never conversation turn dates (the UI's updated field includes those).
      const time = Date.parse(t.updated || t.history[0]?.at || '');
      for (const id of [t.channel, t.project && projectChannel(t.project),
        ...current.map(w => w.project && projectChannel(w.project))]) {
        if (!id?.startsWith('project:')) continue;
        if (t.state !== 'done') unfinished.add(id);
        if (time > (last.get(id) ?? 0)) last.set(id, time);
      }
      const active = t.state === 'active';
      const arranging = facts.arranging.has(t.id);
      // (A review of one of its branches runs in a conversation of its own: the task is at work meanwhile.)
      // A live turn waiting for permission is still stoppable, but isn't another step making progress.
      const running = current.filter(w => (w.running && !w.attention) || w.reviewing).length;
      const version = revisionOf(t) + versionOf(current.map(w => w.id), id => { const w = current.find(w => w.id === id); return w && ((w.work || w.turn || '') + (w.mark ?? '')); });
      const assessment = snapshot ? overall : this.checkFor(t, current, version);
      const checks = !!t.outcome || !!t.revision || !!t.recovered || this.checks(current);
      // Handed back: every conversation stopped on a finished turn (or on a branch that passed its review), nothing pending in it.
      const back = current.every(w => (w.state === 'review' || (w.branchPending && !w.running)) && !!w.turn);
      const branch = current.some(w => w.branchPending && !this.kept(t, w.id));
      // What waits for the user: a card of one of its conversations or of the task itself, or a conversation nobody but
      // the user answers (领航 does not follow it) that asks for an approval or an answer.
      const open = facts.openCards?.get(t.id) ?? [];
      const asked = (open.length > 1 ? open.length + ' 件：' + open.join('；') : '') || current.find(w => w.question)?.question || facts.taskCards.get(t.id)
        || (current.some(w => w.attention && !w.delegated) ? '对话在等你批准或回答' : '');
      const attending = facts.checking.has(t.id) || current.some(w => facts.attending.has(w.id));
      const unfollowed = current.some(w => !w.delegated && w.state !== 'missing');
      // (A legacy task without new requirements can skip the overall check: handed back, its merge is the user's or 领航's by the merge rule.)
      const failure = current.find(w => w.delivery?.stage === 'review-failed')?.delivery?.note
        || current.filter(w => !w.delivery && !w.running).map(w => {
          const step = this.stepOf(t, w.id, this.host.job(w.id)?.job);
          return step?.next === 'blocked' ? step.held : step?.stopRepair;
        }).find(Boolean);
      const stalled = t.paused ? '自动推进暂停了，这件任务停在这里' : failure || (unfollowed ? '有对话只是关联，领航不替你跟' : '') || current.find(w => w.failure)?.failure || facts.idle
        || (!current.length ? '现在没有在推进的事' : !checks && branch ? '分支已交回，尚未合并' : facts.noCheck(t.id, version));
      const watched=t.watch?.mode==='repair' && t.watch.branch;
      const candidate=watched && this.host.job(watched.worker)?.job.candidate;
      const after = reporting && t.ciWait?.id === reporting ? {...t,ciWait:{...t.ciWait,status:'reported' as const}} : t;
      const waitForCI=(active && blocksCompletion(after)) || !!(active && watched && (watched.revision!==t.revision || !candidate ||
        t.watch?.pull?.head!==candidate.head || t.watch.pull.ci!=='passed' || t.watch.pull.state==='closed'));
      const phaseBeforeCI: Phase | '' = active ? phaseOf({ card: !!asked, running: running > 0, arranging, attending, back, checked: assessment?.verdict ?? '', branch, stalled }) : '';
      const stopped = active && !!t.stopped;
      const awaitingCI = !stopped && !t.paused && waitForCI && (t.waitOnly || phaseBeforeCI==='accept');
      const waitingOnly = waiting && !asked && !running && !arranging && !attending && !t.paused;
      const phase = stopped || awaitingCI || waitingOnly ? 'held' : phaseBeforeCI;
      const needsDecision = active && !!asked;
      const parallel = !stopped && needsDecision && running > 0;
      const deliveryStatus = t.state === 'done' ? '已交付' : !active ? '未开始' : stopped ? '已停止' : phase === 'accept' && !waitForCI ? '待验收' : '进行中';
      const cancelling = stopped && (current.some(w => w.running)
        || Object.values(branchReviews ?? {}).flat().some(r => r.cancelled && (!!r.conversation && this.host.turns(r.conversation).some(turn => turn.id === r.turn && ['running','starting'].includes(turn.status)))));
      const activity = !active ? '' : cancelling ? '仍有工作未停' : t.stopped ? '已停止' : current.some(w => w.reviewing) ? '复审中'
        : running ? '执行中' : t.paused ? '已暂停' : arranging ? '安排中' : phase === 'check' ? '核对中'
        : needsDecision ? '等待决定' : waitingOnly ? '等待前置任务' : awaitingCI ? '等待 CI' : phase === 'accept' ? '核对结束' : '已阻塞';
      const status = !active ? t.state : awaitingCI ? 'held' : parallel ? 'run' : phase === 'ask' || phase === 'accept' ? 'wait' : phase === 'held' ? 'held' : 'run';
      const ready = !waiting && phase === 'accept';
      const failed = current.filter(w => w.failure && w.delivery && !w.previous);
      const recoverVersion = active && !waiting && !t.watch && !stopped && !t.paused && !running && !arranging && failed.length > 0 &&
        failed.length === current.length - 1 && current.some(w => w.delivery?.landing?.count && w.branchPending && this.stepOf(t,w.id,this.host.job(w.id)?.job)?.next === 'go') &&
        current.every(w => w.delegated && !w.question && !w.attention) &&
        failed.every(w => this.host.turns(w.id).every(startupFailure)) ? version : undefined;
      const why = phase !== 'held' ? '' : stalled && !(back && assessment) ? stalled
        : assessment && assessment.verdict !== 'ready' ? '核对没过：' + assessment.summary
        : assessment && branch ? '核对过了，分支还没合并' : current.some(w => w.state === 'missing') ? '有关联对话不可用' : stalled || '对话停下了，没有在推进';
      const guide = stopped ? (cancelling ? '已请求停止，仍有执行没有结束，请查看执行对话。' : '已停止。恢复自动推进后才会继续核对或交付。')
        : waitingOnly ? waiting.reason : awaitingCI && t.ciWait ? t.ciWait.label : awaitingCI ? '等待当前分支的 CI 通过。若只需本地结果，可在设置巡查中关闭分支修复。'
        : t.state === 'suggested' ? '这是领航的建议，你点了才开工。'
        : t.state === 'done' ? '已完成，随时可以回看成果。'
        : t.state === 'later' ? (t.conversations.length ? '放在稍后了，恢复后接着推进。' : '只是记下了，还没开工。')
        : phase === 'ask' ? '有一步等你定。' + (running ? '别的步骤在继续，不用等这一步。' : '')
        : phase === 'accept' ? '成果在下面。看过没问题就确认完成；哪里不对，在最下面直接说。'
        : phase === 'check' ? (back ? '对话都交回了，领航在核对。这一步不用你，核对完会更新结果。' : '对话停下了，领航在看。这一步不用你。')
        : phase === 'work' ? (arranging && !running ? '领航在安排。现在不用你做什么。' : '现在不用你做什么，做完或有事要你定会告诉你。')
        : recoverVersion ? '有执行对话启动失败。若属于同一分工的重复尝试，可在右上角「⋯」选择「归并失败重试」。'
        : why + '。可以在最下面说一句让它接着做，或在右上角「⋯」里自己收掉。';
      const names = new Map(workers.map(w => [w.id, w.name]));
      const stepFacts = (id: string): StepFacts | undefined => {
        const w = current.find(w => w.id === id);
        if (!w || w.state === 'missing') return undefined;
        return { running: w.running || !!w.reviewing, card: !!w.question || (!!w.attention && !w.delegated),
          failed: !!w.failure || w.delivery?.stage === 'review-failed',
          checked: assessment?.verdict === 'ready', back: w.state === 'review' || !!w.branchPending };
      };
      const plan = planned ?? [];
      const states = t.state === 'done' ? plan.map(() => 'done' as const) : stepStates(plan, stepFacts, { busy: arranging || facts.checking.has(t.id), asked: !!asked });
      const steps = plan.map((step, index) => ({ text: step.text, by: step.by, who: step.by === 'lead' ? '领航' : step.by === 'user' ? '你' : names.get(step.by) ?? '对话已移除',
        state: states[index], label: STEP_LABELS[states[index] ?? 'todo'], note: step.note ?? '' }));
      const sent = new Set<string>();
      // (Archived copies, 统一交付: what a delivery job sent, kept after its worktree is gone; matched to the file as it was sent.)
      const kept = archived(archiveRoot(this.directory), t.id);
      const used = new Set<string>();
      const copyOf = (path: string, turn: string, conversation: string) => {
        const source = path.replace(/^\/workspace\//, '');
        // Its copy from that send; else the latest copy of the same file from the same conversation (archived when its
        // worktree went, the file as it last was): never the worktree path, which no longer opens.
        const found = kept.findLast(item => item.source === source && (!turn || item.turn === turn))
          ?? kept.findLast(item => item.source === source && item.conversation === conversation);
        if (!found) return {};
        used.add(found.file);
        return { archive: found.file, branch: found.branch, version: found.head.slice(0, 12) };
      };
      const deliverables: Deliverable[] = [...written.get(t.id) ?? [], ...current.flatMap(w => w.files.flatMap(path => {
        const turn = w.fileTurns[path] ?? '';
        const key = (turn || w.id) + '\n' + path;
        if (sent.has(key)) return [];
        sent.add(key);
        return [{ name: path.split('/').pop() || path, path, source: 'conversation' as const, by: w.name, at: w.at, turn, conversation: w.id, ...(w.project ? { project: w.project } : {}), ...copyOf(path, turn, w.id) }];
      }))];
      for (const item of kept) if (!used.has(item.file)) deliverables.push({ name: item.name, path: item.source, source: 'conversation', by: byId.get(item.conversation)?.name ?? '已归档',
        at: item.at, turn: item.turn, conversation: item.conversation, archive: item.file, branch: item.branch, version: item.head.slice(0, 12) });
      const summary = t.summary || assessment?.summary || '';
      // One line for the list: what waits for the user, else what comes next, else what it comes to, else the latest of its log.
      // A review can start or ask for a decision without the task session updating its old instructions.
      const reviewing = current.find(w => w.reviewing);
      const reviewingOnly = current.length === 1 && (reviewing || current[0]?.delivery?.stage === 'review-failed');
      const next = t.state === 'done' || phase === 'accept' || reviewingOnly ? '' : t.next ?? '';
      const line = stopped || awaitingCI || waitingOnly ? guide :(phase === 'ask' ? asked : phase === 'held' ? why : reviewing?.delivery?.stageLabel) || next || summary || t.history[0]?.text || '';
      // (As the `done` action holds it: nothing running, no approval pending, no branch left open.)
      const busy = !snapshot && current.some(w => w.attention || w.running || (w.state !== 'missing' && !!this.host.job(w.id) && !this.kept(t, w.id)));
      const canVerify = active && !t.waitOnly && !waiting && !stopped && back && !arranging && !facts.checking.has(t.id) && (current.length > 0 || !!t.summary || deliverables.length > 0);
      const canFinish = !waiting && !t.stopped && (active || t.state === 'later') && !arranging && !busy;
      // Primary task action is derived from the same facts used by both clients.
      // The command handler still rechecks the task version and permissions.
      const primary = phase === 'ask' ? 'decide' : phase === 'accept' && canFinish ? 'finish'
        : phase === 'held' && t.paused ? 'resume' : phase === 'held' && canVerify && !awaitingCI ? 'verify' : '';
      const checksNow = snapshot ? t.criteria ?? [] : currentCriteria(t,this.proofStamp(t,version,byId));
      const proofs = new Map<string, ReturnType<typeof proofRuns>>();
      const criteria = checksNow.map(item=>{
        if (!item.evidence || !item.stamp || !['passed','failed'].includes(item.status)) return item;
        const worker = current.find(w=>w.id===item.worker);
        const turn = worker?.work || worker?.turn;
        if (worker && turn && !proofs.has(turn))
          proofs.set(turn, proofRuns(this.host.turns(worker.id).find(x=>x.id===turn)?.tools ?? []));
        const source = worker ? {kind:'worker', runs:turn ? proofs.get(turn) : undefined, label:worker.name, conversation:worker.id, turn:worker.work || worker.turn,
          version:worker.delivery?.head || worker.work || worker.turn}
          : {kind:humanStep(item) && snapshot ? 'human' : 'lead', label:humanStep(item) && snapshot ? '人工验收' : '领航核对', version,
            screenshots:assessment?.screenshots};
        return {...item,source};
      });
      const heldFailed = active && !stopped && !awaitingCI && !parallel && phase === 'held' && !t.paused && current.some(w => w.failure);
      return { ...fields,learning:this.insights().forTask(t.project,t.goal),dependencies:links,recoverVersion,waitForCI, issues:issueHistory(branchReviews), risk: current.flatMap(w=>{ const changes=this.host.job(w.id)?.job.candidate?.landing; return changes?[riskLevel(changes)]:[]; }), criteria, primary, activity, deliveryStatus, needsDecision, conversations:current.map(w=>w.id), workers, arranging, status, phase,
        // Held, said apart: paused by the user, or a round of it failed (its reason in guide); otherwise just 停着.
        // `failed` is exactly when the label says 执行失败, so both clients colour red from the same state the label states.
        label: stopped ? activity : awaitingCI ? '等待 CI' : parallel ? activity + ' · 有待决定事项' : phase === 'held' && t.paused ? '已暂停'
          : heldFailed ? '执行失败' : phase === 'ask' && open.length > 1 ? PHASE_LABELS.ask + ' ' + open.length + ' 件' : phase ? PHASE_LABELS[phase] : ({ later: '稍后', done: '已完成', suggested: '领航建议' } as Record<string, string>)[t.state] ?? '',
        failed: heldFailed,
        guide, summary, next, line, steps, deliverables, assessment, version, ready, running,
        // (`canVerify`: 再核对一次 can be asked for; `canFinish`: 直接算完成 would go through as things are.)
        canVerify, canFinish,
        // (`budget`, `rounds`: how many rounds it may advance by itself and has; `spent`: none left, it waits for the user's word to go on.)
        budget:t.budget ?? TASK_BUDGET, rounds:t.rounds ?? 0, spent:this.spent(t.id),
        updated: [t.updated,...current.map(w => w.at)].sort().at(-1) };
    }).sort((a,b) => Number(b.pinned)-Number(a.pinned) || String(b.updated).localeCompare(String(a.updated)));
    const projects = this.host.projects();
    const pinned = new Set(this.data.pinnedProjects);
    const channels = this.channels(projects).map(c => ({
      ...c, ...('automatic' in c ? { pinned: pinned.has(c.id) } : {}),
    }));
    // Both clients render this order. All channels remain available for search and task assignment.
    const cutoff = Date.now() - 30 * 86400000;
    const projectShortcuts = projects.map(p => projectChannel(p.id))
      .filter(id => pinned.has(id) || unfinished.has(id) || (last.get(id) ?? 0) >= cutoff)
      .sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a))
        || (last.get(b) ?? 0) - (last.get(a) ?? 0) || a.localeCompare(b, 'zh-CN') || (a < b ? -1 : a > b ? 1 : 0));
    const accounts = Object.fromEntries(projects.map(p => [p.id,p.accounts.map(a => a.name)]));
    return { channels, projectShortcuts, tasks, accounts, lessons:this.insights().lessons };
  }
}
