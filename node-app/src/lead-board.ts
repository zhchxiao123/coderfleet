// A task records the user's request and links. Turns, approvals and branch work
// stay authoritative in their existing stores. Moving a task never moves a worker.
import { TASK_BUDGET, TASK_BUDGET_MAX, failureHint, handoff, type Assignment, type Progress, type Review } from './lead-progress.js';
import { memoryProblem } from './lead-memory.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { active, atomicJSON, text, type Turn } from './state.js';
import type { LeadConversation, LeadHost } from './lead.js';

export class BoardError extends Error {}
export interface Scope { channel?: string; taskId?: string; targetProject?: string; verify?: boolean; transfer?: { from: string; turn?: string; account: string; checkout?: string } }
interface Channel { pinned?: boolean; id: string; name: string; purpose: string; projects: string[]; defaultProject: string }
interface Worker {
  branchPending?: boolean; delegated?: boolean; reviewSkipped?: string; turn?: string; assessment?: Review; part?: Assignment; previous?: boolean; canHandoff?: boolean; failure?: string;
  id: string; name: string; project?: string; account?: string; state: string; running: boolean;
  question?: string; at: string; result: string; files: string[]; fileTurns: Record<string,string>;
}
interface Task extends Progress {
  delegated?: string[]; mergeAllowed?: string[];
  snapshot?: Worker[]; handedOff?: Record<string,Worker>; overall?: Review;
  id: string; channel: string; title: string; goal: string; project: string; conversations: string[];
  state: 'later' | 'active' | 'done' | 'suggested'; pinned: boolean; updated: string;
  history: { at: string; text: string; evidence?: string }[];
}
interface Data { pinnedProjects?: string[]; channels: Channel[]; tasks: Task[]; notes?: Record<string,string> }
const required = (value: unknown, max = 20000) => {
  const s = text(value).trim();
  if (!s || s.length > max) throw new BoardError('请填写 1 到 ' + max + ' 个字');
  return s;
};
const id = () => randomUUID().slice(0, 18);
const projectChannel = (project: string) => 'project:' + project;
const versionOf = (ids: string[], turn: (id: string) => string | undefined) =>
  ids.map(id => id + ':' + (turn(id) || '')).join('|');
const currentIds = (t: Task) => t.conversations.filter(id => !t.retired?.includes(id));
const log = (task: Task, note: string, evidence?: string) => {
  task.updated = new Date().toISOString();
  task.history = [{ at: task.updated, text: note, ...(evidence ? {evidence} : {}) }, ...task.history].slice(0, 60);
};
function create(goal: string, channel: string, project: string, key = id()): Task {
  return { id: key, title: goal.replace(/\s+/g, ' ').slice(0, 65), goal, channel, project,
    state: 'later', conversations: [], history: [], pinned: false, updated: '' };
}

export class LeadBoard {
  private data: Data;
  private readonly file: string;
  constructor(private directory: string, private host: LeadHost, private files: (turn: Turn) => string[]) {
    this.file = join(directory, 'board.json');
    this.data = existsSync(this.file) ? JSON.parse(readFileSync(this.file,'utf8')) : {channels: [], tasks: []};
    // An older version counted a task's automatic follow-ups (three at most) as a list: they are the rounds it has used.
    for (const t of this.data.tasks as (Task & { attempts?: { retry?: boolean }[] })[]) {
      if (!Array.isArray(t.attempts)) continue;
      t.rounds ??= t.attempts.length;
      if (t.attempts.some(a => a?.retry)) t.retried = true;
      delete t.attempts;
    }
  }
  private write(data: Data) {
    mkdirSync(this.directory, { recursive: true });
    atomicJSON(this.file, data);
    this.data = data;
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
  note(channel: string) { return this.data.notes?.[channel] || ''; }
  remember(channel: string, taskId: string, value: string) {
    const note = value.trim();
    const why = note && memoryProblem(note);
    if (why) throw new BoardError(why);
    const data = structuredClone(this.data);
    if (taskId) {
      const t = data.tasks.find(t => t.id === taskId);
      if (!t) throw new BoardError('任务已不存在');
      t.note = note;
      delete t.overall;
    } else {
      if (!this.channel(channel)) throw new BoardError('请先选择频道');
      data.notes ??= {};
      if (note) data.notes[channel] = note;
      else delete data.notes[channel];
    }
    this.write(data);
    return taskId || channel;
  }
  task(key: string) { return this.data.tasks.find(t => t.id === key); }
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
  delegated() {
    return new Set(this.data.tasks.filter(t => t.state === 'active' && !t.paused)
      .flatMap(t => currentIds(t).filter(id => t.assignments?.[id] || t.delegated?.includes(id))));
  }
  linked(conversation: string) {
    return this.data.tasks.find(t => t.conversations.includes(conversation) && !t.retired?.includes(conversation) && t.state !== 'done');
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
  opened(scope: Scope, origin: string, words: string, conversation: LeadConversation, part: Assignment, replace?: Worker) {
    const data = structuredClone(this.data);
    const key = scope.taskId || origin;
    let t = data.tasks.find(x => x.id === key);
    if (!t) {
      t = create(words, scope.channel || projectChannel(conversation.projectId), conversation.projectId, key);
      data.tasks.unshift(t);
    }
    if (!t.conversations.includes(conversation.id)) t.conversations.push(conversation.id);
    const job = this.host.job(conversation.id)?.job;
    const environment = job?.owner?.taskId === key ? {id:job.id,branch:job.branch,directory:job.directory} : undefined;
    (t.assignments ??= {})[conversation.id] = {...part, environment};
    if (replace) {
      (t.retired ??= []).push(replace.id);
      (t.handedOff ??= {})[replace.id] = {...replace, previous:true, canHandoff:false};
      log(t, '已交接到新对话，保留原对话记录');
    }
    t.state = 'active';
    log(t, '派发到 ' + conversation.projectId + ' · ' + conversation.name);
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
    if (!again || note) { if (note) log(t, note); this.write(data); }
    return true;
  }
  // The user said to go on: one more budget's worth from where the task stands.
  extend(key: string) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || t.state !== 'active') throw new BoardError('任务状态已变');
    // (Past what may be typed on the task too: a yes always gives rounds to go on with.)
    t.budget = Math.max(t.budget ?? TASK_BUDGET, t.rounds ?? 0) + TASK_BUDGET;
    log(t, '你同意再推进 ' + TASK_BUDGET + ' 轮');
    this.write(data);
  }
  assess(key: string, conversation: string, result: Review) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || t.state !== 'active' || this.linked(conversation)?.id !== key) return;
    (t.reviews ??= {})[conversation] = result;
    log(t, '核对 · ' + result.summary, result.evidence);
    this.write(data);
  }
  // Bind a task-wide assessment to the exact set of per-worker results.
  overall(key: string, result: Review) {
    const data = structuredClone(this.data);
    const t = data.tasks.find(t => t.id === key);
    if (!t || t.state !== 'active') throw new BoardError('任务状态已变');
    t.overall = result;
    log(t, '整体验收 · ' + result.summary, result.evidence);
    this.write(data);
  }
  private checkout(t: Task, conversation: string) {
    const job = this.host.job(conversation)?.job;
    return job && job.owner?.taskId === t.id && job.id === t.assignments?.[conversation]?.environment?.id &&
      job.state !== 'working' && !job.accepting ? job.id : undefined;
  }
  transfer(id: string, conversation: string) {
    const t = this.task(id);
    const c = this.host.conversations().find(c => c.id === conversation);
    if (!t || t.state !== 'active' || !c || this.linked(conversation)?.id !== id) throw new BoardError('请选择当前任务的执行对话');
    const output = this.output(c);
    const checkout = this.checkout(t,c.id);
    if (output.running || output.permission || (this.host.job(c.id) && !checkout) || c.attention) throw new BoardError('请先处理执行、审批或分支');
    const snapshot = this.workers({...t,conversations:[conversation]},new Map([[c.id,c]]),new Map())[0]!;
    return { checkout, project:c.projectId, turn:c.last?.id, account:c.account, snapshot, part:t.assignments?.[conversation],
      message:handoff(t.goal,t.assignments?.[conversation],output.result,output.files,t.note || '',snapshot.assessment) };
  }
  reply(key: string, note: string) {
    const data = structuredClone(this.data);
    const task = data.tasks.find(t => t.id === key);
    if (task && note) { log(task, note.slice(0, 2000)); this.write(data); }
  }
  change(input: Record<string, unknown>, pending: Set<string>) {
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
    if (action === 'note') return this.remember(channel, key, text(input.note));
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
      t = create(goal, dest, this.target(dest, conv?.projectId || text(input.project)));
      data.tasks.unshift(t);
    }
    if (!t) throw new BoardError('任务已不存在');
    if (pending.has(t.id) && action !== 'pin' && action !== 'pause' && action !== 'budget') throw new BoardError('领航还在处理这件事');
    const workers = currentIds(t);
    const busy = () => this.host.conversations().some(c => workers.includes(c.id) && (c.attention || ['starting','running'].includes(c.status) || this.host.job(c.id)));
    let note = '';
    switch (action) {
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
        t.mergeAllowed = (t.mergeAllowed || []).filter(id => id !== conv.id);
        if (input.allowMerge === true) t.mergeAllowed.push(conv.id);
        note = '委托领航跟进 · ' + conv.name + (input.allowMerge === true ? ' · 已授权小改动合并' : '');
        break;
      case 'suggest': t.state = 'suggested'; note = '领航建议'; break;
      case 'ignore':
        if (t.state !== 'suggested') throw new BoardError('这条建议已处理');
        data.tasks = data.tasks.filter(x => x !== t); break;
      case 'create': note = '已记到稍后'; break;
      case 'pause':
        if (t.state !== 'active') throw new BoardError('只能暂停当前任务');
        t.paused = input.paused === true;
        note = t.paused ? '暂停自动推进，当前执行继续' : '恢复自动推进'; break;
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
        if (t.state === 'done') throw new BoardError('这件事已经完成');
        if (t.state === 'suggested' || busy()) throw new BoardError('请先处理执行中的对话、审批或分支');
        t.snapshot = this.workers(t, new Map(this.host.conversations().map(c => [c.id,c])), new Map());
        if (t.snapshot.some(w => w.running)) throw new BoardError('请先处理执行中的对话');
        t.state = 'done'; note = '你确认完成'; break;
      case 'later':
        if (busy() || t.state === 'done') throw new BoardError('先停下执行或处理分支，再放到稍后');
        t.state = 'later'; note = '已放到稍后'; break;
      case 'resume':
        if (t.state !== 'later' || !workers.length) throw new BoardError('该任务没有可恢复的对话');
        t.state = 'active'; note = '恢复跟进'; break;
      case 'reopen':
        if (t.state !== 'done' || workers.some(c => this.linked(c))) throw new BoardError('任务未完成或对话已关联其他任务');
        delete t.snapshot; t.paused = workers.length > 0; t.mergeAllowed = [];
        t.state = workers.length ? 'active' : 'later'; note = '重新打开'; break;
      case 'start':
        if (workers.length || t.state === 'done') throw new BoardError('已有执行对话，请在任务中继续');
        t.project = this.target(t.channel, text(input.project) || t.project, true);
        t.state = 'active'; t.paused = false; note = '交给领航 · ' + t.project; break;
      default: throw new BoardError('未知任务操作');
    }
    if (note) log(t, note, action === 'suggest' ? text(input.source).trim().slice(0, 300) || undefined : undefined);
    this.write(data);
    return t.id;
  }

  // Use the latest turn ids the conversation feed already has. No transcript reads,
  // assessment evidence, personal notes or model calls on this polling path.
  notices(latest: ReadonlyMap<string, {id:string; finishedAt:string}>) {
    return this.data.tasks.flatMap(t => {
      if (t.state !== 'active') return [];
      const ids = currentIds(t);
      if (!ids.length || ids.some(id => !latest.get(id)?.finishedAt)) return [];
      const version = versionOf(ids, id => latest.get(id)?.id);
      const reviews = ids.map(id => t.reviews?.[id]).filter((a,i): a is Review => !!a && a.turn === latest.get(ids[i]!)?.id);
      const result = t.overall?.turn === version ? t.overall :
        reviews.find(a => a.verdict !== 'ready') ?? (ids.length === 1 ? reviews[0] : undefined);
      if (!result) return [];
      return [{id:t.id, title:t.title, version, verdict:result.verdict, conversations:ids}];
    });
  }

  // Most polls change only a draft. Reuse completed turn summaries until the last turn changes.
  private cache = new Map<string,{key:string; value:Pick<Worker,'result'|'at'|'files'|'fileTurns'|'running'> & {permission:boolean; failure:string}}>();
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
    };
    if (key && !value.running) this.cache.set(c.id,{key,value});
    return value;
  }
  private workers(t: Task, byId: Map<string,LeadConversation>, questions: Map<string,string>): Worker[] {
    if (t.snapshot) return t.snapshot;
    return t.conversations.map(id => {
      if (t.handedOff?.[id]) return t.handedOff[id];
      const c = byId.get(id);
      const part = t.assignments?.[id];
      const previous = !!t.retired?.includes(id);
      const assessment = t.reviews?.[id];
      if (!c) return { id, previous, part, name:'对话已归档或移除', state:'missing', running:false, result:'', at:'', files:[], fileTurns:{} };
      const {permission,...output} = this.output(c);
      const question = questions.get(id);
      const job = this.host.job(id)?.job;
      const branchPending = job?.state === 'review' && !!(job.reviewSkipped || job.review?.verdict === 'pass');
      const state = question || c.attention || permission ? 'wait' : output.running ? 'run'
        : this.host.job(id) ? 'wait' : c.status === 'done' ? 'review' : 'wait';
      return {id, branchPending, reviewSkipped:job?.reviewSkipped, delegated:!!part || !!t.delegated?.includes(id), turn:c.last?.id, part, previous, assessment: assessment && assessment.turn === c.last?.id ? assessment : undefined,
        canHandoff: !previous && !t.paused && !output.running && !permission && !c.attention && (!this.host.job(id) || !!this.checkout(t,id)),
        name:c.name, project:c.projectId, account:c.account, state, question, ...output};
    });
  }
  view(list: LeadConversation[], pending: Set<string>, questions: Map<string,string>, manual = new Set<string>()) {
    const byId = new Map(list.map(c => [c.id,c]));
    const last = new Map(this.lastMessage);
    const unfinished = new Set<string>();
    const tasks = this.data.tasks.map(t => {
      const {snapshot,handedOff,reviews,assignments,roundFor,retried,retired,overall,...fields} = t;
      const workers = this.workers(t, byId, questions);
      for (const w of workers) if (!snapshot && !w.previous && manual.has(w.id)) w.delegated = false;
      const current = workers.filter(w => !w.previous);
      // Use the task's own log, never conversation turn dates (the UI's updated field includes those).
      const time = Date.parse(t.updated || t.history[0]?.at || '');
      for (const id of [t.channel, t.project && projectChannel(t.project),
        ...current.map(w => w.project && projectChannel(w.project))]) {
        if (!id?.startsWith('project:')) continue;
        if (t.state !== 'done') unfinished.add(id);
        if (time > (last.get(id) ?? 0)) last.set(id, time);
      }
      const arranging = pending.has(t.id);
      const blocked = current.find(w => w.state === 'wait' || w.state === 'missing');
      const running = current.filter(w => w.running).length;
      const status = t.state !== 'active' ? t.state : arranging ? 'run' : blocked ? 'wait' : running ? 'run' : 'wait';
      const gap = current.find(w => w.assessment && w.assessment.verdict !== 'ready');
      const turns = new Map(current.map(w => [w.id, w.turn]));
      const version = versionOf([...turns.keys()], id => turns.get(id));
      const assessment = overall?.turn === version ? overall : undefined;
      const canVerify = current.length > 0 && current.every(w => (w.state === 'review' || (w.branchPending && !w.running)) && w.turn);
      const ready = canVerify && !current.some(w=>w.branchPending) && (assessment ? assessment.verdict === 'ready' : current.length === 1 && current[0]?.assessment?.verdict === 'ready');
      const summary = arranging ? '领航在安排' : t.state !== 'active' ? t.history[0]?.text : !current.length ? t.history[0]?.text || '尚未派发'
        : current.find(w => w.question)?.question || blocked?.failure || (blocked?.state === 'missing' ? '有关联对话不可用'
        : blocked?.branchPending ? (assessment?.verdict === 'ready' ? '验收通过，等待确认合并' : assessment?.summary || '等待核对改动和分支') : blocked ? '请查看执行对话' : running ? running + ' 个对话在执行' : assessment?.summary || gap?.assessment?.summary ||
          (ready ? '领航已核对，等你验收' : '执行已结束，请核对结果'));
      const progress = blocked && running ? summary + ' · 另有 ' + running + ' 个对话在执行' : summary;
      return { ...fields, conversations:current.map(w=>w.id), workers, arranging, status, summary:progress, assessment, canVerify, version, ready,
        // (`budget`, `rounds`: how many rounds it may advance by itself and has; `spent`: none left, it waits for the user's word to go on.)
        budget:t.budget ?? TASK_BUDGET, rounds:t.rounds ?? 0, spent:this.spent(t.id),
        updated: [t.updated,...current.map(w => w.at)].sort().at(-1) };
    }).sort((a,b) => Number(b.pinned)-Number(a.pinned) || String(b.updated).localeCompare(String(a.updated)));
    const projects = this.host.projects();
    const pinned = new Set(this.data.pinnedProjects);
    const channels = this.channels(projects).map(c => ({
      ...c, note:this.note(c.id), ...('automatic' in c ? { pinned: pinned.has(c.id) } : {}),
    }));
    // Both clients render this order. All channels remain available for search and task assignment.
    const cutoff = Date.now() - 30 * 86400000;
    const projectShortcuts = projects.map(p => projectChannel(p.id))
      .filter(id => pinned.has(id) || unfinished.has(id) || (last.get(id) ?? 0) >= cutoff)
      .sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a))
        || (last.get(b) ?? 0) - (last.get(a) ?? 0) || a.localeCompare(b, 'zh-CN') || (a < b ? -1 : a > b ? 1 : 0));
    const accounts = Object.fromEntries(projects.map(p => [p.id,p.accounts.map(a => a.name)]));
    const brief = tasks.filter(t => t.status === 'wait' || t.status === 'suggested')
      .sort((a,b) => Number(a.status === 'suggested') - Number(b.status === 'suggested') || Number(a.ready)-Number(b.ready))
      .map(t => t.id);
    return { channels, projectShortcuts, tasks, brief, accounts };
  }
}
