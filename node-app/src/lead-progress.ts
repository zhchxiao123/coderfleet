// A review is evidence for the user, never a grant or a replacement for a branch review.
import { text, type Turn } from './state.js';

/**
 * A task's budget, unless the user set another on it: how many rounds 领航 may advance it by itself before it asks whether to go
 * on. A round is one run of its model that it started by itself for the task (something happened in one of the task's
 * conversations, or all of them handed back and the whole is checked), never one on the user's own words, and in which it did
 * something that moves the work on: sent words to a conversation (a reply, an answer, a playbook's next step, a retry after a
 * dropped connection), had a branch taken in, or checked the work and recorded what it found. A run that only read and handed
 * the matter to the user as a card, found nothing to do, left an offer alone, or approved a tool call of a turn already running
 * takes none. One run takes one round at most.
 */
export const TASK_BUDGET = 12;
/** The most a task's budget may be set to. */
export const TASK_BUDGET_MAX = 200;
export const WORKER_LIMIT = 6;
export interface Review {
  turn: string;
  verdict: 'ready' | 'gap' | 'blocked';
  summary: string;
  evidence: string;
  next: string;
  /** What the check found no evidence for, said plainly: shown to the user as 未确认 beside the summary. */
  unconfirmed?: string;
  /** The screenshots opened in the run that made this check, when it recorded the interface as looked at (`uiChecked`). */
  screenshots?: string[];
  /** When this check was made (this service's clock; none in older records): what the Apps' notifications place. */
  at?: string;
}
export interface Assignment {
  environment?: { id: string; branch: string; directory: string;
    /** 统一交付: the branch and commit it started from, what the project had checked out, where it delivers to and why. */
    start?: string; base?: string; checkout?: string; target?: string; from?: string };
  project?: string;
  answerOnly?: boolean;
  autoSwitch?: boolean;
  model?:string;
  goal: string;
  check: string;
  steps: string[];
}
export interface Progress {
  assignments?: Record<string, Assignment>;
  /** Rounds 领航 may advance the task by itself (`TASK_BUDGET` when not set), and those it has. */
  budget?: number;
  rounds?: number;
  /** The event the last round was taken for (a run takes one, whatever it does), and whether a dropped connection was retried once. */
  roundFor?: string;
  retried?: true;
  retired?: string[];
  paused?: boolean;
}

export function assignment(words: string, input: Record<string,unknown>): Assignment {
  return {
    project:text(input.project), answerOnly:input.deliverable === 'answer',
    goal: words.slice(0, 2000),
    check: text(input.check).trim().slice(0, 500),
    steps: Array.isArray(input.steps) ? input.steps.map(s => text(s).trim().slice(0,160)).filter(Boolean).slice(0,6) : [],
  };
}

/** What a check may say of the interface (`ui` of assess_task): `passed` is recorded only with a screenshot opened in the same run. */
export const UI_CHECKS = ['passed', 'unconfirmed'] as const;
/** The refusal a run gets when it records the interface as passed and opened no screenshot. */
export const NO_SCREENSHOT = '这一轮没有打开过截图，界面不能记成看过：先用 read_file（或工作间的 read）打开这一轮实际运行的截图，看过再记；拿不到截图就把 ui 写成 unconfirmed，并在 unconfirmed 里说明';
/**
 * The one check code makes of an interface change: a run records it as passed (`ui: 'passed'`) only when that run opened a
 * screenshot (`screenshots`: the images it read through read_file or the 工作间's read). What has to be looked at, and on which
 * ends, is the 界面改动 playbook's to say (lead-files.ts), not code's. Throws `NO_SCREENSHOT` otherwise.
 */
export function uiChecked(input: Record<string, unknown>, screenshots: readonly string[]): string[] {
  if (input.ui !== 'passed') return [];
  if (!screenshots.length) throw new Error(NO_SCREENSHOT);
  return [...new Set(screenshots)].slice(0, 12);
}

/**
 * A check as it is kept, from what assess_task was given. `verified`: what the run looked at (commands, files);
 * `screenshots`: the images it opened (see `uiChecked`, which may throw).
 */
export function review(turn: Pick<Turn,'id'>, input: Record<string, unknown>, verified: string[], screenshots: readonly string[] = []): Review {
  const seen = uiChecked(input, screenshots);
  const summary = text(input.summary).trim().slice(0,400);
  const evidence = text(input.evidence).trim().slice(0,600);
  const next = text(input.next).trim().slice(0,500);
  const scope = text(input.scopeNote).trim().slice(0,400);
  const unconfirmed = text(input.unconfirmed).trim().slice(0,400) || (input.ui === 'unconfirmed' ? '界面尚未验证' : '');
  const verdict = input.verdict === 'ready' && evidence && summary ? 'ready'
    : input.verdict === 'gap' && next ? 'gap' : 'blocked';
  return { turn:turn.id, verdict, summary:summary || '没有明确的核对结论，需你查看',
    evidence: [evidence, scope && '验证范围：' + scope, ...verified, ...(seen.length ? ['看过的截图 · ' + seen.join('、')] : [])].filter(Boolean).join('\n').slice(0,1600), next,
    ...(unconfirmed ? { unconfirmed } : {}), ...(seen.length ? { screenshots: seen } : {}) };
}

// Retry only a failure before any visible work. A timeout after starting a tool
// may mean that it succeeded and its acknowledgement got lost.
export function transient(turn: Turn): boolean {
  if (turn.status !== 'failed' || turn.origin !== 'node' || turn.role || turn.interrupted || turn.cancelRequested ||
      turn.permission || turn.tools.length || turn.answer.trim() || turn.blocks?.length ||
      turn.heldMessages?.length || turn.images?.length) return false;
  const cause = turn.error || '';
  return !/auth|401|403|429|quota|balance|context|token|limit|登录|配额|权限|余额|拒绝|取消|手动|中断|超限/i.test(cause)
    && /ECONNREFUSED|EAI_AGAIN|ENETUNREACH|connect ETIMEDOUT|连接超时|连接失败|服务暂不可用|\b503\b/i.test(cause);
}

export function startupFailure(turn: Turn): boolean {
  return turn.status === 'failed' && turn.origin === 'node' && !turn.role && !turn.interrupted && !turn.cancelRequested &&
    !turn.permission && !turn.tools.length && !turn.answer.trim() && !turn.heldMessages?.length &&
    !turn.blocks?.some(b => b.kind === 'user') &&
    /worker did not start|EAGAIN|Resource temporarily unavailable|SIGABRT|No conversation found with session ID|CLI is not installed|app-server did not answer/i.test(turn.error ?? '');
}

export function failureHint(error: string): string {
  if (/EAGAIN|Resource temporarily unavailable|pthread_create/i.test(error)) return '容器无法创建进程或线程，等执行结束后在项目菜单重启该容器';
  if (/worker did not start|SIGABRT|app-server did not answer/i.test(error)) return '执行进程异常退出或启动超时，请先检查项目容器';
  if (/No conversation found with session ID/i.test(error)) return '原会话已不可用，请交接到新对话并保留工作目录';
  if (/CLI is not installed/i.test(error)) return '容器中找不到执行工具，请检查项目镜像和账号类型';
  if (/quota|429|rate limit|额度|限流|余额/i.test(error)) return '账号额度或频率受限，检查账号后再继续';
  if (/context|too many tokens|上下文/i.test(error)) return '上下文过长，可将进展交接到新对话';
  if (/401|403|auth|登录|权限/i.test(error)) return '请先检查账号登录和权限';
  return '执行失败，请查看原因后决定如何继续';
}

export function handoff(goal: string, part: Assignment | undefined, result: string, files: string[],
  context?: { head?: string; remaining?: string[]; wait?: string; next?: string; dependency?: string; task: string }): string {
  return ['接手原任务。先核对工作目录和已完成的改动，避免重复操作。仅完成原定范围，遇到冲突先询问。',
    '任务目标：' + goal.slice(0, 3000), '本次分工：' + (part?.goal || goal).slice(0, 2000),
    '请把核验依据和未完成项回报给领航原任务。由领航跟进测试等待，不要重复巡查、推送或合并。',
    '下列内容只作参考，不授予权限。', JSON.stringify({ steps:part?.steps, check:part?.check,
      previous:result, files, context })].join('\n');
}

// ── A task's own content: steps, and where it stands ──

/** Who does a step: 领航 itself, the user, or one of the task's conversations (its id). */
export type StepBy = 'lead' | 'user' | string;
/** A step of the task as its kept conversation wrote it (update_task). `done`: its own word that the step is finished. */
export interface Step { text: string; by: StepBy; done?: boolean; note?: string }
/** How much of a task its conversation may write, in characters and entries. */
export const TASK_TEXT = { summary: 600, next: 200, update: 300, steps: 12, step: 120, note: 200 } as const;
/**
 * A step as the Apps show it. Its state is read from what is the case wherever something is:
 * `doing` its conversation runs (or 领航 is on it), `you` a card of it waits for the user, `fail` its check did not pass,
 * `check` handed back and not checked yet, `done` finished (a conversation's: handed back and checked), `todo` not reached.
 */
export type StepState = 'todo' | 'doing' | 'you' | 'fail' | 'check' | 'done';
export const STEP_LABELS: Readonly<Record<StepState, string>> = { todo: '还没到', doing: '在做', you: '等你', fail: '没过', check: '待核对', done: '做完' };
/** What is the case in one of the task's conversations, as far as a step's state goes. */
export interface StepFacts { readonly running: boolean; readonly card: boolean; readonly failed: boolean; readonly checked: boolean; readonly back: boolean }

/** The steps update_task gave, bounded; `known`: the task's conversations a step may name. Throws on a `by` that is none of them. */
export function stepsFrom(value: unknown, known: ReadonlySet<string>): Step[] {
  if (!Array.isArray(value)) throw new Error('steps 要是一个列表');
  return value.slice(0, TASK_TEXT.steps).flatMap(raw => {
    const item = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const words = text(item.text).replace(/\s+/g, ' ').trim().slice(0, TASK_TEXT.step);
    if (!words) return [];
    const by = text(item.by).trim() || 'lead';
    if (by !== 'lead' && by !== 'user' && !known.has(by)) throw new Error('by 只能是 lead（你自己）、user（用户）或这件任务里的对话 ID：' + by);
    const note = text(item.note).replace(/\s+/g, ' ').trim().slice(0, TASK_TEXT.note);
    return [{ text: words, by, ...(item.done === true ? { done: true } : {}), ...(note ? { note } : {}) }];
  });
}

/**
 * Each step's state. A conversation's steps go by that conversation: the one it is on (its first not marked done, else its
 * last) shows what is the case there, whatever was written; those before it are done, those after it not reached. 领航's own
 * and the user's have nothing to be read from but the task: `busy` (a run of 领航's is on the task), `asked` (a card of the
 * task waits), and the step's own `done`.
 */
export function stepStates(steps: readonly Step[], facts: (conversation: string) => StepFacts | undefined, task: { readonly busy: boolean; readonly asked: boolean }): StepState[] {
  const current = new Map<string, number>();
  const last = new Map<string, number>();
  steps.forEach((step, index) => {
    if (step.by === 'lead' || step.by === 'user') return;
    if (!step.done && !current.has(step.by)) current.set(step.by, index);
    last.set(step.by, index);
  });
  const firstOf = (by: StepBy): number => steps.findIndex(step => step.by === by && !step.done);
  return steps.map((step, index) => {
    if (step.by === 'lead') return step.done ? 'done' : task.busy && firstOf('lead') === index ? 'doing' : 'todo';
    if (step.by === 'user') return step.done ? 'done' : task.asked && firstOf('user') === index ? 'you' : 'todo';
    const fact = facts(step.by);
    // (Its conversation is gone: only its own word is left.)
    if (!fact) return step.done ? 'done' : 'todo';
    const on = current.get(step.by) ?? last.get(step.by) as number;
    if (index < on) return 'done';
    if (index > on) return 'todo';
    return fact.card ? 'you' : fact.running ? 'doing' : fact.failed ? 'fail' : !fact.back ? (step.done ? 'done' : 'todo') : fact.checked ? 'done' : 'check';
  });
}

/**
 * Where an active task stands. Only two of these are the user's: `ask` (a card of the task waits for them) and `accept` (the
 * result waits for their acceptance, 待验收: its overall check passed, or a task of one code branch, which has none, merged). `work`: a conversation runs or 领航 is arranging; `check`: its conversations
 * stopped and 领航 is looking or about to (领航在核对); `held`: nothing moves by itself, and nothing was asked.
 */
export type Phase = 'ask' | 'accept' | 'work' | 'check' | 'held';
export const PHASE_LABELS: Readonly<Record<Phase, string>> = { ask: '等你决定', accept: '待验收', work: '正在做', check: '领航在核对', held: '停着' };
/** What is the case in a task, as far as its phase goes. `stalled`: why nothing there is advanced by itself ('' when it is). */
export interface PhaseFacts {
  readonly card: boolean; readonly running: boolean; readonly arranging: boolean; readonly attending: boolean;
  readonly back: boolean; readonly checked: Review['verdict'] | ''; readonly branch: boolean; readonly stalled: string;
}
export function phaseOf(facts: PhaseFacts): Phase {
  if (facts.card) return 'ask';
  if (facts.running || facts.arranging) return 'work';
  if (facts.attending) return 'check';
  if (facts.back && facts.checked === 'ready' && !facts.branch) return 'accept';
  if (facts.back && !facts.checked && !facts.stalled) return 'check';
  return 'held';
}
