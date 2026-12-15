// 复审归任务: the independent review of a branch 领航 dispatched is a step of its task, done by a new conversation in the same
// project (it reads the branch's worktree there, read-only). Which version of a branch wants one, what a verdict means for the
// merge, and what the reviewer is asked are read here: one reading for lead.ts (arranging it, the merge rule) and
// lead-board.ts (both task pages).
import { risky, type Changes, type Job, type TaskWork } from './jobs.js';
import { clip } from './lead-text.js';

/** What start_work was told of the review (`review`: true required, false skip, not said auto: by risk). */
export type ReviewPolicy = NonNullable<TaskWork['reviewPolicy']>;
/**
 * Where a review stands: `running` its conversation works on it; `pass` / `changes` its verdict line said so; `unclear` it
 * gave none; `failed` its turn did not finish, or it could not be started; `void` the reviewer's turn changed the branch's
 * worktree (or the branch closed meanwhile): what it said holds for nothing.
 */
export type ReviewState = 'running' | 'pass' | 'changes' | 'unclear' | 'failed' | 'void';
/**
 * One review of a branch, kept on its task by the author's conversation. Bound to the version it looked at: the branch's commit
 * (`head`) and the worktree's snapshot tree (`tree`, committed or not). `after`: the author's turn whose hand-back it reviews;
 * `by`: arranged by the rule (`rule`) or asked for by 领航 (`lead`, start_work `review_of`). `conversation` / `turn`: the
 * reviewer's ('' while it is being started); `reasons` and `tests` what it wrote; `why` what made it fail or void.
 */
export interface BranchReview {
  readonly id: string;
  readonly conversation: string;
  readonly turn: string;
  readonly account: string;
  readonly head: string;
  readonly tree: string;
  readonly after: string;
  readonly by: 'rule' | 'lead';
  readonly state: ReviewState;
  readonly reasons?: string;
  readonly tests?: string;
  readonly why?: string;
  readonly at: string;
  readonly done?: string;
}
/** A version of a branch, as a review is bound to it. */
export interface Version { readonly head: string; readonly tree: string }

/** Whether a branch wants a review by the rule: the user asked for one, or the change is risky (jobs.ts `risky`) and they did not say none. */
export function reviewWanted(policy: ReviewPolicy, landing: Changes): boolean {
  return policy === 'required' || (policy !== 'skip' && risky(landing));
}
/** The review of exactly this version (its commit and its worktree's tree), the latest when there were several. */
export function reviewOf(reviews: readonly BranchReview[], version: Version): BranchReview | undefined {
  return reviews.findLast(review => review.head === version.head && review.tree === version.tree);
}
/**
 * Why no other review of a version may be opened ('' when one may): one runs, or one gave its verdict. A review that failed,
 * gave none or went void did not review the version: another may.
 */
export function reviewRefusal(reviews: readonly BranchReview[], version: Version): string {
  const found = reviewOf(reviews, version);
  if (found?.state === 'running') return '这个版本正在复审（对话 ' + (found.conversation || '正在开') + '）：等它的结论';
  if (found?.state === 'pass' || found?.state === 'changes') return '这个版本已经复审过了（结论：' + REVIEW_WORDS[found.state] + '）：同一个版本只复审一次，交回新版本后才能再复审';
  return '';
}

export const REVIEW_WORDS: Readonly<Record<ReviewState, string>> = { running: '复审中', pass: '复审通过', changes: '复审要改', unclear: '复审没给出结论', failed: '复审没跑成', void: '复审作废' };
/** A review in a few words, as cards and both pages say it: its state, and why it failed or went void. */
export function reviewLabel(review: Pick<BranchReview, 'state' | 'why'>): string {
  return REVIEW_WORDS[review.state] + (review.why && (review.state === 'failed' || review.state === 'void') ? '：' + clip(review.why, 200) : '');
}

/**
 * Where a branch's review stands for the version handed back, and what comes next:
 *   arrange  the rule wants one and this hand-back has none yet: the task arranges it (lead.ts `openReview`);
 *   wait     one is running;
 *   changes  its verdict for this version is 要改: back to the author, no merge decision;
 *   go       on to the task's check and its one merge card (passed, not wanted, or no usable verdict: then the user decides).
 * `review`: the one that counts (of this version; else of this hand-back, the version moved since). `label`: as the merge card
 * says it. `held`: why the review lets nothing in without the user ('' only when a review of exactly this version passed: a
 * change nobody reviewed, small or not, is never merged by 领航 itself, its card says 未复审 and why).
 * Automatic arrangement is once per hand-back (`after`): a review that failed or went void is not arranged again by itself.
 */
export interface ReviewStep {
  readonly next: 'arrange' | 'wait' | 'changes' | 'go';
  readonly wanted: boolean;
  readonly review?: BranchReview;
  readonly label: string;
  readonly held: string;
}
export function reviewStep(policy: ReviewPolicy, version: Version & { readonly landing: Changes }, reviews: readonly BranchReview[], after: string): ReviewStep {
  const wanted = reviewWanted(policy, version.landing);
  // (Unless it passed, a risky change, or one the user wanted reviewed, is the user's to let in: whatever they said of the review.)
  const needs = policy === 'required' || risky(version.landing);
  const own = reviewOf(reviews, version);
  const review = own ?? (after ? reviews.findLast(item => item.after === after) : undefined);
  if (!review) {
    if (wanted) return { next: 'arrange', wanted, label: '等复审', held: '还没复审' };
    const label = policy === 'skip' ? '未复审（你说这次不用复审）' : '未复审（小范围改动）';
    return { next: 'go', wanted, label, held: needs ? '你说这次不用复审，可改动较大或碰到敏感的地方' : label + '：没复审过的改动不由我直接合' };
  }
  if (review.state === 'running') return { next: 'wait', wanted, review, label: REVIEW_WORDS.running, held: '还在复审' };
  if (own?.state === 'changes') return { next: 'changes', wanted, review, label: REVIEW_WORDS.changes, held: REVIEW_WORDS.changes };
  if (own?.state === 'pass') return { next: 'go', wanted, review, label: REVIEW_WORDS.pass + '（账号 ' + own.account + '）', held: '' };
  const label = own ? reviewLabel(own) : '复审作废：复审之后分支又变了' + (review.state === 'void' && review.why ? '（' + clip(review.why, 200) + '）' : '');
  return { next: 'go', wanted, review, label, held: label };
}

/**
 * The author's turn a hand-back is: the conversation's last that is not a merge (role `accept`) or an older version's review
 * run in it (`review`). An older version's `review-feedback` turn was the author's own work on its reviewer's findings: it counts.
 */
export function handBack(turns: readonly { readonly id: string; readonly role?: string }[]): string {
  return turns.findLast(turn => turn.role !== 'accept' && turn.role !== 'review')?.id ?? '';
}

/**
 * What the reviewer's conversation is asked: review the changes from the branch's start against the task's goal and the part's
 * acceptance and the project's rules, run the tests itself, change nothing, end with a verdict line and its reasons.
 */
export function reviewPrompt(job: Pick<Job, 'directory' | 'branch' | 'base'>, goal: string, part: { readonly goal: string; readonly check: string }): string {
  return [
    '请复审另一个 AI 在这个目录里做的改动：' + job.directory + '（git 分支 ' + job.branch + '）。',
    '你是独立复审人，没有参与前面的实现：作者说的不算证据，改动自己看，测试自己跑。',
    '- 全部改动是 `git diff ' + job.base + '`（从分支的起点算，包含还没提交的）；新建的文件用 `git status --short` 找。',
    '- 只读：不要修改、创建或删除这个目录里的任何文件，不要提交。可以运行测试来验证；测试要装依赖、要写构建产物，放到这个目录外面（比如 /tmp）。',
    '- 你有做代码复审的 skill 就先用它查一遍，固定点用上面那个起点提交，需求就是下面要做的事；没有就自己查。',
    '- 对照两样东西看：要做的事和这一步的验收要求（下面原样附上，它提到的 PRD、issue 或需求文件也要读）有没有做到；项目自己的规矩（CLAUDE.md、AGENTS.md、README 里写的约定和要求跑的测试）有没有守住。',
    '- 自己跑项目的测试，说清楚跑了什么、结果怎样。',
    '- 只找真问题：会出错的、漏掉的情况、和周围代码明显不一致的。不照顾作者的面子，也不为了显得严格而挑毛病；不挑风格，不提可有可无的建议。',
    '- 最后单独一行写结论：没做到或有必须改的问题写 `结论：要改`，否则写 `结论：通过`；结论下面用几条短句写理由（要改的写清楚改什么、在哪），再单独一行写 `测试：` 跑了什么、结果怎样。',
    '', '任务要做的事：', goal.trim(),
    ...(part.goal.trim() && part.goal.trim() !== goal.trim() ? ['', '这一步的分工：', part.goal.trim()] : []),
    ...(part.check.trim() ? ['', '这一步的验收要求：', part.check.trim()] : []),
  ].join('\n');
}

const VERDICT_LINE = /结论\s*[:：]\s*[`*]*\s*(通过|要改)/;
const VERDICT_LINES = new RegExp(VERDICT_LINE.source, 'g');

/** The reviewer's verdict: its last verdict line; `unclear` when it gave none. */
export function reviewVerdict(answer: string): 'pass' | 'changes' | 'unclear' {
  const found = [...answer.matchAll(VERDICT_LINES)].at(-1)?.[1];
  return found === '通过' ? 'pass' : found === '要改' ? 'changes' : 'unclear';
}

/** At most this much of what a reviewer wrote goes on the task (and the user's card); the whole reply stays in its conversation. */
const REASONS = 2000;
/** What a reviewer wrote, for the user's card: from its last verdict line on when it gave reasons there, else the end of its reply. */
export function reviewReasons(answer: string): string {
  const text = answer.replace(/\r\n?/g, '\n').trim();
  const at = [...text.matchAll(VERDICT_LINES)].at(-1)?.index;
  const after = at === undefined ? '' : text.slice(at).trim();
  const reasons = after && after.split('\n').filter(line => line.trim()).length > 1 ? after : text;
  return reasons.length > REASONS ? '…' + reasons.slice(-REASONS) : reasons;
}

/** What a reviewer said of the tests it ran: its last `测试：` line ('' when it wrote none). */
export function reviewTests(answer: string): string {
  const found = [...answer.replace(/\r\n?/g, '\n').matchAll(/^[\s>*-]*测试\s*[:：]\s*(.+)$/gm)].at(-1)?.[1] ?? '';
  return found.trim().slice(0, 300);
}
