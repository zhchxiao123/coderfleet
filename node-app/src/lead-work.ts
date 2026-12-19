// How 领航 starts work and when it may take work in by itself: which account and model new work goes to (派活选模型), in its
// own branch or read-only, and the gates a merge and an approval pass in code (fixed rules, review, size).
import { HELPER_CARD } from './helper-host.js';
import { commandOf, fixedRule, leaving, pathsOf, serious } from './fixed-rules.js';
import { record, type Permission } from './state.js';
import type { Changes } from './jobs.js';
import { DIFFICULTIES, type DispatchRules } from './conf.js';
import { EXPLICIT_ACCOUNTS, accountType } from './accounts.js';
import { clip } from './lead-text.js';
import { LeadError, type LeadProject, type MergeLimits, type WorkMode } from './lead-types.js';

/** The limits of a project's merge rule when the user grants it on a card without raising them (`mergeRule`). */
export const MERGE_LIMITS = { files: 10, lines: 400 };
/** What a project's limits may be raised to on a merge card: the first step that holds the job at hand. Past the last, the user decides each time. */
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

/**
 * Words that name what cannot be taken back with another message, read widely on purpose: any mention counts. What an approval
 * would let through is read this way (a question's option 领航 would pick, an outside tool's name: `userOnly`), where being
 * wrong lets something happen. What 领航 writes to a conversation itself is read as an instruction instead (`tellsOutward`).
 */
const OUTWARD = new RegExp([
  '合并', '合进', '合入', '合到', '合回', '合吧', '推送', '推到', '推上', '推吧', '推了', '推一下', '强推', '发布', '发版', '发吧', '发出', '发送', '发邮件', '发消息', '发给', '发到',
  '上线', '上架', '上传', '部署', '删', '移除', '清理', '清除', '清空', '清掉', '回滚', '重置', '重启', '提交审核', '提审', '转账', '付款', '购买', '打\\s*tag',
  '\\b(?:merg|push|releas|publish|deploy|delet|remov|revert|reset|restart|rollback|upload)\\w*', '\\b(?:drop|send|tag|PR)\\b', 'pull request', '\\brm\\s',
].join('|'), 'i');
/** Whether words name something that cannot be taken back with another message (`OUTWARD`). */
export const outward = (words: string): boolean => OUTWARD.test(words);
/**
 * What a sentence 领航 writes itself may not tell a conversation to do: the same line as `OUTWARD`, read as an instruction and
 * not as any mention. `OUTWARD` refused four in ten of its replies (2026-12, docs/plans/lead-quiet.md), nearly all of them
 * about the work itself: the product's own 发送 button, code that 清理s or 重启s something, a path with `uploads` in it, 「不合并、
 * 不推送」. So:
 * - Deleting and tidying (删、移除、清理、清空、重启, delete, remove, restart) are not here. In a conversation's own worktree they
 *   are ordinary work that git takes back; what is not (a whole directory, the remote, uncommitted files) is a fixed rule
 *   when the command runs, which only the user approves (fixed-rules.ts `rule`).
 * - 发送 / 发出 are the product's words far more often than an order; sending to someone stays (发邮件、发消息、发给、发到).
 * - A PR is named when it is to be opened, not whenever one is mentioned.
 * What merges, pushes, publishes, deploys, pays or goes to other people stays, as widely worded as before.
 */
const TOLD = new RegExp([
  '合并', '合进', '合入', '合到', '合回', '合吧', '推送', '推到', '推上', '推吧', '推了', '推一下', '强推', '发布', '发版', '发吧', '发邮件', '发消息', '发给', '发到',
  '上线', '上架', '上传', '部署', '回滚', '重置', '提交审核', '提审', '转账', '付款', '购买', '打\\s*(?:个|一个)?\\s*tag',
  '(?:提|开|发|建|创建)\\s*(?:个|一个)?\\s*(?:PR|pull request)', '(?:open|create|file|submit|raise)\\s+(?:an?\\s+)?(?:PR|pull request)',
  '\\b(?:merg|push|releas|publish|deploy|revert|reset|rollback|upload)\\w*', '\\b(?:drop|send|tag)\\b', '\\brm\\s+-\\w*[rRf]',
].join('|'), 'gi');
/** Right before one of those words: it is said not to be done (「不合并」「先别推送」「don't push」). Only right before it: 「不要等我，直接推送」 is not. */
const NOT_DONE = /(?:不要|不用|不必|不能|不得|不该|无需|禁止|先别|别|勿|不|没有|没|未|\bdon['’]?t|\bdo not|\bnever|\bnot|\bwithout|\bno)\s*(?:再|去|要|会|急着|自己|擅自)?\s*$/i;
/** …unless that is itself denied (「不能不合并」): then it is to be done. */
const DOUBLED = /(?:不能|不得|不可|不会|非)\s*(?:不|没)\s*(?:再|去|要|会)?\s*$/;
/** Code, paths, file names and identifiers: names of things, not orders (`.coderfleet-uploads/…`, `git-push.sh`, `reset_token`). */
const NAMES = /```[\s\S]*?```|`[^`\n]*`|(?:[\w.~@-]*\/)+[\w.@-]*|[\w-]+\.[a-z]{1,5}\b|[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)+/g;
// Check command words before stripping Markdown. Require a command boundary so git-push.sh, push.md and publish-log.ts stay names.
const OUTWARD_CLI = /(?<![\w.-])(?:git[ \t]+(?:push|tag)|gh[ \t]+(?:pr[ \t]+(?:create|merge)|release[ \t]+create)|npm[ \t]+publish|vercel[ \t]+deploy)(?=$|[\s`;&|<>()"'])/gi;
/** Whether a sentence of 领航's own tells a conversation to do what cannot be taken back with another message (`TOLD`). */
export function tellsOutward(words: string): boolean {
  for (const command of words.matchAll(OUTWARD_CLI)) {
    // A quoted step explicitly set aside (“`git push` 这一步先不做”). Never exempt a script or its other commands.
    if (words[command.index - 1] === '`' && /^`\s*这一步\s*(?:先|暂时)?不做(?:[，。,.\s]|$)/.test(words.slice(command.index + command[0].length))) continue;
    return true;
  }
  const said = words.replace(NAMES, ' ');
  for (const found of said.matchAll(TOLD)) {
    const before = said.slice(Math.max(0, found.index - 14), found.index);
    if (!NOT_DONE.test(before) || DOUBLED.test(before)) return true;
  }
  return false;
}
/** What every message 领航 sends into a conversation by itself ends with: how far the conversation may go on it. */
export const REPLY_BOUNDARY = '（这句是领航替我回的：只做能退回的事；要删除、推送、发布、合并或往外发东西，先停下问我。）';
/** What the model is told when words it would send name what cannot be taken back. */
export const OUTWARD_SAID = '这句话里有合并、推送、发布、部署、删除或往外发东西这类回不了头的事，不能替用户说：用 ask_user 交给用户，写上你的建议';

/**
 * Words 领航 sends into a conversation by itself (a reply, a gap to fill, a retry, the next step it dispatches), as they are
 * sent: with the line on how far they reach (`REPLY_BOUNDARY`). Throws when they tell the conversation to do what cannot be
 * taken back (`tellsOutward`): that is the user's to say.
 */
export function leadWords(words: string): string {
  if (tellsOutward(words)) throw new LeadError(OUTWARD_SAID);
  return words + '\n' + REPLY_BOUNDARY;
}

/** An outside tool (`mcp__server__tool`) whose name says it only reads. */
const READS = /(?:^|[_\W])(?:get|list|read|search|view|fetch|find|query|show|describe|lookup|browse|open|screenshot|snapshot|status|check|count|diff)(?:$|[_\W])/i;

/**
 * Why approving what a conversation's turn waits on is the user's alone, by what the approval would let it do: what a fixed
 * rule names (`mustAsk`), a merge (which may land on the main branch) or anything outward, read from the command or the tool
 * itself (`leaving`, `outward` of an outside tool's name); for its question, the question with the option picked (`answers`,
 * none: the question alone). '' when 领航 may judge it. Not the model's to weigh: a conversation can word a request any way.
 */
export function userOnly(permission: Pick<Permission, 'id' | 'title' | 'details' | 'questions' | 'manualOnly'>, answers?: Readonly<Record<string, string>>): string {
  if (permission.manualOnly) return '这个执行器的请求需要你本人确认';
  const fixed = mustAsk(permission);
  if (fixed) return fixed;
  if (permission.questions) {
    const picked = permission.questions.map(item => {
      const chosen = answers?.[item.question] ?? '';
      return [item.question, chosen, item.options.find(option => option.label === chosen)?.description ?? ''].join('\n');
    }).join('\n');
    return outward(picked) ? '这道题' + (answers ? '选的这一项' : '') + '涉及合并、推送、发布、删除或往外发东西' : '';
  }
  let input: Record<string, unknown> | undefined;
  try { const parsed: unknown = JSON.parse(permission.details); if (parsed && typeof parsed === 'object') input = record(parsed); } catch { /* not JSON: read as text */ }
  if (!input || !Object.keys(input).length) return leaving(permission.details || permission.title);
  const command = commandOf(input);
  if (command) return leaving(command);
  // Another tool: what it is called says what it does. Files of the conversation's own are its own work; an outside tool
  // (mcp__…) that does not say it only reads may write somewhere else.
  const name = permission.title.replace(/[_\W]+/g, ' ');
  if (outward(name)) return '要用工具「' + permission.title + '」做回不了头的事';
  if (pathsOf(input).length) return '';
  return /__|^mcp/i.test(permission.title) && !READS.test(permission.title) ? '要用外部工具「' + permission.title + '」（可能往外发东西）' : '';
}

/**
 * Why a job cannot be merged without the user: every reason, or none. `unreviewed`: why it has no review that lets it in
 * ('' only when a review of exactly its version passed).
 */
export function mergeBlockers(unreviewed: string, changes: Changes, limits: MergeLimits = MERGE_LIMITS): string[] {
  const reasons: string[] = unreviewed ? [unreviewed] : [];
  if (changes.files.length > limits.files) reasons.push('改了 ' + changes.files.length + ' 个文件，超过 ' + limits.files + ' 个');
  if (changes.added + changes.removed > limits.lines) reasons.push('改了 ' + (changes.added + changes.removed) + ' 行，超过 ' + limits.lines + ' 行');
  if (changes.files.some(file => file.status === 'deleted')) reasons.push('删了文件');
  return reasons;
}
/** Why a merge is the user's in a project where they never let 领航 merge by itself. */
export const NO_GRANT = '这个项目的合并都先问你（你在合并卡片上勾过「以后直接合」才由我直接合）';
/**
 * The one merge rule of every branch 领航 dispatched (统一交付): a review of exactly this version passed, within the project's
 * limits, deleting nothing: 领航 merges it; else it is the user's card (a change nobody reviewed always is). `grant`: the limits
 * under which the user let 领航 merge by itself in that project (ticked 以后直接合 on a merge card, `offeredGrant`); none: every
 * merge there is the user's. Answers every reason it is the user's; none: 领航 merges it.
 */
export function mergeRule(grant: MergeLimits | undefined, unreviewed: string, changes: Changes): string[] {
  return [...grant ? [] : [NO_GRANT], ...mergeBlockers(unreviewed, changes, grant ?? MERGE_LIMITS)];
}
/**
 * What a merge card may offer the user to tick (以后直接合): the limits for the project's merge rule that would have let this
 * one through. Only when nothing but the rule held it (its review passed, it deletes nothing): the limits
 * it has (none: the default) when it is within them, else the first step that holds it. Undefined otherwise, also past the last step.
 */
export function offeredGrant(grant: MergeLimits | undefined, unreviewed: string, changes: Changes): MergeLimits | undefined {
  if (mergeBlockers(unreviewed, changes, { files: Infinity, lines: Infinity }).length) return undefined;
  const limits = grant ?? MERGE_LIMITS;
  if (!mergeBlockers('', changes, limits).length) return grant ? undefined : limits;
  return MERGE_STEPS.map(step => ({ files: Math.max(step.files, limits.files), lines: Math.max(step.lines, limits.lines) }))
    .find(step => (step.files > limits.files || step.lines > limits.lines) && !mergeBlockers('', changes, step).length);
}
/**
 * How work is started, from the two things the dispatch tool says outright (`branch`, `review`: the model fills them from the
 * user's words, and leaves out what the user did not speak of) and what the work leaves behind (`deliverable`). Not said:
 * its own branch, reviewed by risk; only an answer wanted: a read-only turn, no branch.
 * `own`: 领航 dispatches it by itself (no words of the user's in this run). Then it never works straight in a project's
 * directory: its own branch, or read-only. Only the user's own run may start work there, when the user said so.
 */
export function workMode(input: { branch?: unknown; review?: unknown; deliverable?: unknown }, own = false): WorkMode {
  // (What it says of the review is kept on the branch (`TaskWork.reviewPolicy`): the task arranges the review by it, lead-review.ts.)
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
  const available = project.accounts.filter(item => !EXPLICIT_ACCOUNTS.has(item.type));
  if (!available.length && project.accounts.length) throw new LeadError('请点名项目账号，不能自动派给 ' + project.accounts.map(item => item.name).join('、'));
  const usual = available.find(item => item.name === project.defaultAccount) ?? available[0];
  if (!usual) throw new LeadError('项目 ' + project.id + ' 里没有能对话的账号');
  const ranked = rules.order.length > 0;
  const rank = (type: string): number => { const at = rules.order.indexOf(type); return at < 0 ? rules.order.length : at; };
  // Within a type (a project holds one of each, older ones may hold more), the usual account first.
  const candidates = [usual, ...available.filter(item => item !== usual)];
  if (ranked) candidates.sort((left, right) => rank(left.type) - rank(right.type));
  const [head, ...rest] = candidates;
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

/**
 * The account and model a branch's review starts on (复审): by the dispatch rules (`planWork`, at the work's 难度, 一般 when not
 * said), among the project's accounts other than the author's that are not billed by use; none such: the whole project's.
 */
export function reviewerPick(project: LeadProject, author: string, rules: DispatchRules = NO_RULES, difficulty = '', reviewer = ''): WorkPick {
  const others = project.accounts.filter(item => item.name !== author && !item.paid && !EXPLICIT_ACCOUNTS.has(item.type));
  const level = (DIFFICULTIES as readonly string[]).includes(difficulty) ? difficulty : '一般';
  if (reviewer) {
    if (reviewer === author) throw new LeadError('请点名执行者以外的复审账号');
    return planWork(project, { account: reviewer, difficulty: level }, rules).first;
  }
  if (!others.length) {
    const pick = planWork(project, { difficulty: level }, rules).first;
    return { ...pick, note: '项目里没有别的账号可用，和执行者同一个账号' + (pick.note ? '；' + pick.note : '') };
  }
  const usual = others.some(item => item.name === project.defaultAccount) ? project.defaultAccount : (others[0] as { name: string }).name;
  const pick = planWork({ ...project, accounts: others, defaultAccount: usual }, { difficulty: level }, rules).first;
  return { ...pick, note: '和执行者（' + author + '）用不同的账号' + (pick.note ? '；' + pick.note : '') };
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

