// A task records the user's request and links. Turns, approvals and branch work
// stay authoritative in their existing stores. Moving a task never moves a worker.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { active, atomicJSON, text, type Turn } from './state.js';
import type { LeadConversation, LeadHost } from './lead.js';

export class BoardError extends Error {}
export interface Scope { channel?: string; taskId?: string; targetProject?: string }
interface Channel { id: string; name: string; purpose: string; projects: string[]; defaultProject: string }
interface Worker {
  id: string; name: string; project?: string; account?: string; state: string; running: boolean;
  question?: string; at: string; result: string; files: string[]; fileTurns: Record<string,string>;
}
interface Task {
  snapshot?: Worker[];
  id: string; channel: string; title: string; goal: string; project: string; conversations: string[];
  state: 'later' | 'active' | 'done' | 'suggested'; pinned: boolean; updated: string;
  history: { at: string; text: string }[];
}
interface Data { channels: Channel[]; tasks: Task[] }
const required = (value: unknown, max = 20000) => {
  const s = text(value).trim();
  if (!s || s.length > max) throw new BoardError('请填写 1 到 ' + max + ' 个字');
  return s;
};
const id = () => randomUUID().slice(0, 18);
const projectChannel = (project: string) => 'project:' + project;
const log = (task: Task, note: string) => {
  task.updated = new Date().toISOString();
  task.history = [{ at: task.updated, text: note }, ...task.history].slice(0, 60);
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
  }
  private write(data: Data) {
    mkdirSync(this.directory, { recursive: true });
    atomicJSON(this.file, data);
    this.data = data;
  }
  channels() {
    const projects = this.host.projects().map(p => p.id);
    return [...projects.map(name => ({ id: projectChannel(name), name, purpose: '', projects: [name], defaultProject: name, automatic: true })),
      ...this.data.channels];
  }
  channel(key: string) {
    if (!key) return undefined;
    const c = this.channels().find(c => c.id === key);
    if (!c) throw new BoardError('频道或关联项目已不存在');
    return c;
  }
  summaries(channel?: string) {
    return this.data.tasks.filter(t => !channel || t.channel === channel)
      .sort((a,b) => Number(a.state === 'done')-Number(b.state === 'done') || b.updated.localeCompare(a.updated))
      .slice(0, 40).map(({id,title,state,project,conversations}) => ({id,title,state,project,conversations}));
  }
  task(key: string) { return this.data.tasks.find(t => t.id === key); }
  links() {
    const result = new Map<string,string>();
    for (const task of this.data.tasks) if (task.state !== 'done') {
      for (const id of task.conversations) result.set(id,task.title);
    }
    return result;
  }
  linked(conversation: string) {
    return this.data.tasks.find(t => t.conversations.includes(conversation) && t.state !== 'done');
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
  opened(scope: Scope, origin: string, words: string, conversation: LeadConversation) {
    const data = structuredClone(this.data);
    const key = scope.taskId || origin;
    let t = data.tasks.find(x => x.id === key);
    if (!t) {
      t = create(words, scope.channel || projectChannel(conversation.projectId), conversation.projectId, key);
      data.tasks.unshift(t);
    }
    if (!t.conversations.includes(conversation.id)) t.conversations.push(conversation.id);
    t.state = 'active';
    log(t, '派发到 ' + conversation.projectId + ' · ' + conversation.name);
    this.write(data);
  }
  reply(key: string, note: string) {
    const data = structuredClone(this.data);
    const task = data.tasks.find(t => t.id === key);
    if (task && note) { log(task, note.slice(0, 2000)); this.write(data); }
  }
  change(input: Record<string, unknown>, pending: Set<string>) {
    const data = structuredClone(this.data);
    const action = text(input.action), key = text(input.id), channel = text(input.channel);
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
    if (pending.has(t.id) && action !== 'pin') throw new BoardError('领航还在处理这件事');
    const workers = t.conversations;
    const busy = () => this.host.conversations().some(c => workers.includes(c.id) && (c.attention || ['starting','running'].includes(c.status) || this.host.job(c.id)));
    let note = '';
    switch (action) {
      case 'convert': case 'link':
        if (!conv || t.state === 'done' || t.state === 'suggested') throw new BoardError('请选择未完成任务和已有对话');
        if (this.linked(conv.id)) throw new BoardError('该对话已关联任务');
        workers.push(conv.id); t.state = 'active'; note = '关联对话 · ' + conv.name; break;
      case 'suggest': t.state = 'suggested'; note = '领航建议'; break;
      case 'ignore':
        if (t.state !== 'suggested') throw new BoardError('这条建议已处理');
        data.tasks = data.tasks.filter(x => x !== t); break;
      case 'create': note = '已记到稍后'; break;
      case 'pin': t.pinned = !t.pinned; break;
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
        delete t.snapshot;
        t.state = workers.length ? 'active' : 'later'; note = '重新打开'; break;
      case 'start':
        if (workers.length || t.state === 'done') throw new BoardError('已有执行对话，请在任务中继续');
        t.project = this.target(t.channel, text(input.project) || t.project, true);
        t.state = 'active'; note = '交给领航 · ' + t.project; break;
      default: throw new BoardError('未知任务操作');
    }
    if (note) log(t,note);
    this.write(data);
    return t.id;
  }

  // Most polls change only a draft. Reuse completed turn summaries until the last turn changes.
  private cache = new Map<string,{key:string; value:Pick<Worker,'result'|'at'|'files'|'fileTurns'|'running'> & {permission:boolean}}>();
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
      running: !!last && active(last), permission: !!last?.permission,
    };
    if (key && !value.running) this.cache.set(c.id,{key,value});
    return value;
  }
  private workers(t: Task, byId: Map<string,LeadConversation>, questions: Map<string,string>): Worker[] {
    if (t.snapshot) return t.snapshot;
    return t.conversations.map(id => {
      const c = byId.get(id);
      if (!c) return { id, name:'对话已归档或移除', state:'missing', running:false, result:'', at:'', files:[], fileTurns:{} };
      const {permission,...output} = this.output(c);
      const question = questions.get(id);
      const state = question || c.attention || permission ? 'wait' : output.running ? 'run'
        : this.host.job(id) ? 'wait' : c.status === 'done' ? 'review' : 'wait';
      return {id, name:c.name, project:c.projectId, account:c.account, state, question, ...output};
    });
  }
  view(list: LeadConversation[], pending: Set<string>, questions: Map<string,string>) {
    const byId = new Map(list.map(c => [c.id,c]));
    const tasks = this.data.tasks.map(t => {
      const {snapshot,...fields} = t;
      const workers = this.workers(t, byId, questions);
      const arranging = pending.has(t.id);
      const status = t.state !== 'active' ? t.state : arranging ? 'run' : workers.some(w => w.state === 'wait' || w.state === 'missing') ? 'wait'
        : workers.some(w => w.state === 'run') ? 'run' : 'wait';
      const summary = arranging ? '领航在安排' : t.state !== 'active' ? t.history[0]?.text : !workers.length ? t.history[0]?.text || '尚未派发'
        : workers.find(w => w.question)?.question || (workers.some(w => w.state === 'missing') ? '有关联对话不可用'
        : workers.some(w => w.state === 'wait') ? '请查看执行对话' : status === 'run' ? workers.filter(w => w.running).length + ' 个对话在执行' : '执行已结束，请核对结果');
      return { ...fields, workers, arranging, status, summary, updated: [t.updated,...workers.map(w => w.at)].sort().at(-1) };
    }).sort((a,b) => Number(b.pinned)-Number(a.pinned) || String(b.updated).localeCompare(String(a.updated)));
    return { channels: this.channels(), tasks };
  }
}
