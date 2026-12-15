// How 领航 starts work and when it may take work in by itself: which account and model new work goes to (派活选模型), in its
// own branch or read-only, and the gates a merge and an approval pass in code (fixed rules, review, size).
import { HELPER_CARD } from './helper-host.js';
import { fixedRule, serious } from './fixed-rules.js';
import { record, type Permission } from './state.js';
import type { Changes, Job } from './jobs.js';
import { DIFFICULTIES, type DispatchRules } from './conf.js';
import { accountType } from './accounts.js';
import { clip } from './lead-text.js';
import { LeadError, type LeadProject, type MergeLimits, type WorkMode } from './lead-types.js';

/** A job 领航 may accept by itself changes at most this much, and deletes nothing. */
export const MERGE_LIMITS = { files: 10, lines: 400 };
/** What a project's limits may be raised to on a job card: the first step that holds the job at hand. Past the last, the user decides each time. */
export const MERGE_STEPS: readonly MergeLimits[] = [{ files: 20, lines: 800 }, { files: 40, lines: 1600 }];
/** From here on an account counts as nearly used up, and new work goes to a less used one. */
export const NEARLY_FULL = 90;
// The fixed rules themselves live in fixed-rules.ts: the Claude worker in the container holds tool calls to the same ones.

/** Why an approval must go to the user (a fixed rule names it, or it is the machine helper's); '' when 领航 may judge it. */
export function mustAsk(permission: Pick<Permission, 'id' | 'title' | 'details'>): string {
  if (permission.id.startsWith(HELPER_CARD)) return '要在你这台机器上跑命令，这类一律由你定';
  let input: Record<string, unknown> | undefined;
  try { const parsed: unknown = JSON.parse(permission.details); if (parsed && typeof parsed === 'object') input = record(parsed); } catch { /* not JSON: read as text */ }
  // No structure to tell a command from file content by: the whole text is read as a command.
  if (!input || !Object.keys(input).length) return serious(permission.details || permission.title);
  return fixedRule(input);
}

/** Why a job cannot be accepted without the user: every reason, or none. */
export function mergeBlockers(job: Pick<Job, 'review'>, changes: Changes, limits: MergeLimits = MERGE_LIMITS): string[] {
  const reasons: string[] = [];
  const review = job.review;
  if (review?.verdict !== 'pass') {
    reasons.push(!review ? '没有复审的记录' : review.verdict === 'changes' ? '复审认为要改' : review.verdict === 'failed' ? '复审没跑成' + (review.error ? '（' + clip(review.error, 200) + '）' : '') : '复审没有给出结论');
  }
  if (changes.files.length > limits.files) reasons.push('改了 ' + changes.files.length + ' 个文件，超过 ' + limits.files + ' 个');
  if (changes.added + changes.removed > limits.lines) reasons.push('改了 ' + (changes.added + changes.removed) + ' 行，超过 ' + limits.lines + ' 行');
  if (changes.files.some(file => file.status === 'deleted')) reasons.push('删了文件');
  return reasons;
}
/**
 * The limits a job card may offer to raise the project's to: only when the job's size alone holds it back (review passed,
 * deleting nothing), and to the first step that holds it. Undefined otherwise, also for a job past the last step.
 */
export function raisedLimits(job: Pick<Job, 'review'>, changes: Changes, limits: MergeLimits = MERGE_LIMITS): MergeLimits | undefined {
  if (!mergeBlockers(job, changes, limits).length || mergeBlockers(job, changes, { files: Infinity, lines: Infinity }).length) return undefined;
  return MERGE_STEPS.map(step => ({ files: Math.max(step.files, limits.files), lines: Math.max(step.lines, limits.lines) }))
    .find(step => (step.files > limits.files || step.lines > limits.lines) && !mergeBlockers(job, changes, step).length);
}
/**
 * How work is started, from the two things the dispatch tool says outright (`branch`, `review`: the model fills them from the
 * user's words, and leaves out what the user did not speak of) and what the work leaves behind (`deliverable`). Not said:
 * its own branch, reviewed by risk; only an answer wanted: a read-only turn, no branch.
 * `own`: 领航 dispatches it by itself (no words of the user's in this run). Then it never works straight in a project's
 * directory: its own branch, or read-only. Only the user's own run may start work there, when the user said so.
 */
export function workMode(input: { branch?: unknown; review?: unknown; deliverable?: unknown }, own = false): WorkMode {
  const review = input.review === true ? { reviewPolicy: 'required' as const } : input.review === false ? { reviewPolicy: 'skip' as const } : {};
  const reviewed = input.review === true ? '按要求独立复审' : input.review === false ? '按要求不做独立复审（没有复审记录，合并由你定）' : '按风险复审';
  if (input.branch === true) return { job: true, answer: false, ...review, why: '在独立分支上做，' + reviewed + '，合并需授权' };
  if (input.deliverable === 'answer') return { job: false, answer: true, why: '只要结论，只读着答，不开分支' };
  if (input.branch === false && !own) return { job: false, answer: false, why: '你说这次不用开分支，直接在项目目录里做，不复审' };
  return { job: true, answer: false, ...review, why: '在独立分支上做，' + reviewed + '，合并需授权' };
}

/** One way new work can start: the account, the model it is told to use ('' = its default), and why, as 领航's line says it. */
export interface WorkPick { readonly account: string; readonly type: string; readonly model: string; readonly note: string; readonly modelNote: string }
export const NO_RULES: DispatchRules = { order: [], models: {} };
export const ruledModels = (rules: DispatchRules): boolean => Object.values(rules.models).some(row => row.some(Boolean));

/**
 * How new work starts (派活选模型). The account: the one named; else the first of the project's accounts in the rules' order
 * of types (none set: the project's usual account), unless it is nearly used up: then the first other one that is not
 * (none set: the least used), never one that is `paid`. The model: the one named; else the rules' model for that type at
 * the work's 难度 (none: the account's default). `fallback`: where the work goes once if it cannot start as `first`; only
 * under rules that are set, for an account picked here, with no model named.
 */
export function planWork(project: LeadProject, input: { account?: string; model?: string; difficulty?: string } = {}, rules: DispatchRules = NO_RULES): { first: WorkPick; fallback?: WorkPick } {
  const named = (input.account ?? '').trim();
  const model = (input.model ?? '').trim();
  const difficulty = (input.difficulty ?? '').trim();
  const level = (DIFFICULTIES as readonly string[]).indexOf(difficulty);
  if (difficulty && level < 0) throw new LeadError('difficulty 只能是 ' + DIFFICULTIES.join('、'));
  if (!difficulty && !model && ruledModels(rules)) throw new LeadError('difficulty 必填：按这件活的难易填 ' + DIFFICULTIES.join('、') + '，模型按它选');
  const pick = (entry: LeadProject['accounts'][number], note: string): WorkPick => {
    const set = level < 0 ? '' : rules.models[entry.type]?.[level] ?? '';
    const label = accountType(entry.type).label;
    const modelNote = model ? '点名的' : level < 0 || !ruledModels(rules) ? '' : set ? label + '「' + difficulty + '」的设置' : label + '「' + difficulty + '」没设模型，用账号默认';
    return { account: entry.name, type: entry.type, model: model || set, note, modelNote };
  };
  if (named) {
    const entry = project.accounts.find(item => item.name === named);
    if (!entry) throw new LeadError('项目 ' + project.id + ' 里没有能对话的账号 ' + named + '，可选：' + project.accounts.map(item => item.name).join('、'));
    return { first: pick(entry, '') };
  }
  const usual = project.accounts.find(item => item.name === project.defaultAccount) ?? project.accounts[0];
  if (!usual) throw new LeadError('项目 ' + project.id + ' 里没有能对话的账号');
  const ranked = rules.order.length > 0;
  const rank = (type: string): number => { const at = rules.order.indexOf(type); return at < 0 ? rules.order.length : at; };
  // Within a type (a project holds one of each, older ones may hold more), the usual account first.
  const [head, ...rest] = ranked ? [usual, ...project.accounts.filter(item => item !== usual)].sort((left, right) => rank(left.type) - rank(right.type)) : [usual, ...project.accounts.filter(item => item !== usual)];
  if (!head) throw new LeadError('项目 ' + project.id + ' 里没有能对话的账号');
  const free = rest.filter(item => !item.paid && item.used !== null && item.used < NEARLY_FULL);
  if (!ranked) free.sort((left, right) => (left.used as number) - (right.used as number));
  const next = free[0];
  if ((head.used ?? 0) < NEARLY_FULL) {
    const first = pick(head, ranked && rules.order.includes(head.type) ? '按设置的顺序排第一' : '');
    // A second try only under rules the user set: without them, a failed start is reported as before.
    return next && !model && (ranked || ruledModels(rules)) ? { first, fallback: pick(next, '') } : { first };
  }
  if (next) return { first: pick(next, head.name + ' 的额度用到 ' + head.used + '% 了，这件用 ' + next.name + '（' + next.used + '%）') };
  return { first: pick(head, head.name + ' 的额度用到 ' + head.used + '% 了，' + (rest.some(item => item.paid) ? '项目里别的账号可能按用量计费，不自动换，还是用它' : '项目里没有更空的账号，还是用它')) };
}

/** The account new work starts as: the project's usual one, or its least used when that one is nearly full. */
export function pickAccount(project: LeadProject): { account: string; note: string } {
  const { first } = planWork(project);
  return { account: first.account, note: first.note };
}

/** The account named for new work, when it can hold a conversation in the project; otherwise `pickAccount`'s. */
export function chooseAccount(project: LeadProject, name: string): { account: string; note: string } {
  const { first } = planWork(project, { account: name });
  return { account: first.account, note: first.note };
}

/** What 领航's line says about how new work was started: its 难度, the account and why, the model and why. */
export function workReason(pick: WorkPick, difficulty: string, retried = ''): string[] {
  return [difficulty ? '难度' + difficulty : '', '账号 ' + pick.account, retried || pick.note,
    pick.model ? '模型 ' + pick.model + (pick.modelNote ? '（' + pick.modelNote + '）' : '') : pick.modelNote ? '模型：' + pick.modelNote : ''];
}

/** 派活选模型 as 领航 is told it: the order and each type's models; empty when nothing is set. */
export function rulesText(rules: DispatchRules): string {
  if (!rules.order.length && !ruledModels(rules)) return '';
  return '\n\n## 派活选模型\n新开对话的账号和模型按下面的设置选：你只判断这件活的难度（difficulty），不用挑账号和模型；用户点名了账号或模型，才填 account / model。'
    + (rules.order.length ? '\n- 类型顺序：' + rules.order.map(type => accountType(type).label).join(' → ') : '')
    + Object.entries(rules.models).map(([type, row]) => '\n- ' + accountType(type).label + '：' + DIFFICULTIES.map((name, index) => name + ' ' + (row[index] || '默认')).join('，')).join('');
}

