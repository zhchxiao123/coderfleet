// What 领航 is doing, step by step, as both Apps show it: each tool call of a run of its model is one short line (what it
// is, on what, whether it went through), with the model's own words before it. Nothing else of a call goes to the Apps:
// never its input as written, never what it gave back.
//
// The steps are kept in the thread file (`chat_step` lines: one when a call begins, one when it is over, the later one
// standing for the call) and replayed from it after a restart; this file holds what is in memory of them, bounded.
import { WORKSPACE_PROJECTS } from './lead-workspace.js';
import { text, type ToolStatus } from './state.js';

/** One tool call as the Apps show it. `target`: what it was on, in a few words; `summary`: what the model wrote before it. */
export interface LeadStep {
  readonly id: string;
  readonly title: string;
  readonly status: ToolStatus;
  readonly target?: string;
  readonly summary?: string;
}

/** Steps shown for one run (the latest), and runs whose steps are held in memory (the latest); how long a step's words may be. */
export const STEPS_KEPT = 60;
export const STEP_RUNS_KEPT = 400;
export const STEP_TARGET = 60;
export const STEP_SUMMARY = 300;

/** What each tool is called on the page. A tool that is not here still shows (`STEP_TITLE`), with whatever its input names. */
const STEP_TITLES: Readonly<Record<string, string>> = {
  read_conversation: '读取对话', job_status: '查看执行状态', read_file: '读取文件',
  list_tasks: '查询任务清单', read_task: '核对任务进展', list_schedules: '查看定时任务', schedule: '设置定时任务',
  run_schedule: '运行定时任务', ask_user: '询问用户', start_work: '派发任务', dispatch: '派发任务',
  save_task: '保存任务', suggest_task: '建议任务', start_saved_task: '启动任务', assess_task: '核对任务成果',
  send: '发送消息', answer: '回复对话', reply: '回复对话', answer_card: '处理确认卡', answer_question: '回答问题',
  approve: '处理授权', accept_job: '接收成果', stop: '停止执行', follow: '更新跟进', propose_project: '提议创建项目',
  propose_grant: '提议授权', propose_memory: '提议记住', read_playbook: '读取打法', write_playbook: '保存打法', add_rule: '添加规矩',
  remove_rule: '移除规矩', wake_me: '定闹钟', list_alarms: '查看闹钟', cancel_alarm: '取消闹钟',
  skip: '暂不处理', nothing: '确认无事',
  // What it does in its 工作间 (lead-workspace.ts `WORKSPACE_TOOLS`).
  read: '读取文件', grep: '搜索内容', find: '查找文件', ls: '查看目录', bash: '运行命令', write: '写文件',
};
const STEP_TITLE = '使用工具';
export const stepTitle = (name: string): string => Object.hasOwn(STEP_TITLES, name) ? STEP_TITLES[name] as string : STEP_TITLE;

/** What a step's target may name; each answers '' for what it does not know. */
export interface StepNames {
  conversation(id: string): string;
  task(id: string): string;
  /** A waiting card: the conversation it is about. */
  card(id: string): string;
}

const clip = (value: string, size: number): string => value.length > size ? value.slice(0, size) + '…' : value;
const quote = (name: string): string => name ? '「' + clip(name, 30) + '」' : '';
/** Programs whose first argument says what they do. */
const SUBCOMMANDS = new Set(['git', 'npm', 'pnpm', 'yarn', 'npx', 'go', 'cargo', 'docker', 'kubectl', 'flutter', 'dart', 'make']);

/**
 * A command as a step names it: the program it starts with (and what that program is told to do, for the likes of git),
 * never its arguments. A path, a pattern or a variable may be something the user would not put on a page.
 */
export function commandName(command: string): string {
  const words = command.trim().split(/\s+/).filter(word => !/^\w+=/.test(word));
  const program = (words[0] ?? '').split('/').pop() ?? '';
  if (!/^[\w.+-]{1,24}$/.test(program)) return '';
  const next = words[1] ?? '';
  return SUBCOMMANDS.has(program) && /^[a-z][a-z:-]{0,19}$/.test(next) ? program + ' ' + next : program;
}

/** A file as a step names it: its name and the directory it is in, not the whole path. */
export function fileName(path: string): string {
  const parts = path.trim().split(/[\\/]+/).filter(Boolean);
  return clip(parts.slice(-2).join('/'), STEP_TARGET);
}

/** A path as a step names it: a file by its name; one in a project of the 工作间, by that project and the file's name. */
function pathName(path: string): string {
  const inside = path.trim().startsWith(WORKSPACE_PROJECTS + '/') ? path.trim().slice(WORKSPACE_PROJECTS.length + 1).split('/').filter(Boolean) : undefined;
  if (!inside?.length) return fileName(path);
  return [clip(inside[0] as string, 30), fileName(inside.slice(1).join('/'))].filter(Boolean).join(' · ');
}

/**
 * What a call was on, from what its input names, whatever the tool: the conversation, task, card or project by name, a
 * file by its name, a command by its program. '' when its input names none of these. Nothing else of the input is ever
 * part of it: not what is searched for (`pattern`), not what is written (`content`).
 */
export function stepTarget(input: Readonly<Record<string, unknown>>, names: StepNames): string {
  const first = (...keys: string[]): string => keys.map(key => typeof input[key] === 'string' ? text(input[key]).trim() : '').find(Boolean) ?? '';
  const parts = [
    quote(names.conversation(first('conversation'))),
    quote(names.task(first('task'))),
    quote(names.card(first('card'))),
    first('conversation', 'task', 'card') ? '' : clip(first('project'), 30),
    pathName(first('path', 'file', 'file_path')),
    commandName(first('command')),
  ].filter(Boolean);
  return clip(parts.join(' · '), STEP_TARGET);
}

/**
 * The steps in memory, by what they are shown with: the user's line a run was for, or the run itself (an event's).
 * Bounded both ways: the latest steps of each, and the latest of them.
 */
export class LeadSteps {
  private readonly by = new Map<string, Map<string, LeadStep>>();
  /** Goes up with every step begun or over: an App never shows an older state of them over a newer one. */
  public version = 0;

  /** A step begun, or the same step (by id) as it is now. */
  public set(owner: string, step: LeadStep): void {
    let steps = this.by.get(owner);
    if (!steps) {
      this.by.set(owner, steps = new Map());
      for (const oldest of this.by.keys()) { if (this.by.size <= STEP_RUNS_KEPT) break; this.by.delete(oldest); }
    }
    steps.set(step.id, step);
    for (const oldest of steps.keys()) { if (steps.size <= STEPS_KEPT) break; steps.delete(oldest); }
    this.version += 1;
  }

  /** In the order they began; none: undefined. */
  public of(owner: string): LeadStep[] | undefined {
    const steps = this.by.get(owner);
    return steps?.size ? [...steps.values()] : undefined;
  }

  public status(owner: string, id: string): ToolStatus | undefined { return this.by.get(owner)?.get(id)?.status; }

  public running(owner: string): boolean { return [...this.by.get(owner)?.values() ?? []].some(step => step.status === 'running'); }

  /** After a restart: a call the last process left running cannot go on. */
  public interrupt(): void {
    for (const steps of this.by.values()) for (const step of steps.values()) {
      if (step.status === 'running') steps.set(step.id, { ...step, status: 'interrupted' });
    }
  }
}
