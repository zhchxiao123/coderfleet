// 做完为止: a conversation that works in its own git worktree and branch until the
// user accepts (the agent merges it where it belongs) or discards it.
// A job is a record attached to one conversation, kept in the backend's own
// state directory; every git operation runs inside the project's container.
// A conversation has one job at a time: once it is closed the conversation goes on
// in the project's directory, and a later message can start the next job.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type WorkspaceProject } from './conf.js';
import { assertContainer, containerPath, quote } from './docker.js';
import { atomicJSON, record, text, type Tool } from './state.js';

const run = promisify(execFile);
const WORK = '.coderfleet-work';
const ROOT = containerPath('').replace(/\/$/, '');
/** Kept out of `git status` in the project and in every worktree of it. */
const EXCLUDED = ['/' + WORK + '/', '/.coderfleet-uploads', '/.coderfleet-tasks/'];

/**
 * working: a turn runs (or the next one is about to start);
 * waiting: the last turn failed or was stopped — the user says how to go on;
 * review: the agent stopped by itself — accept, ask for changes, or discard;
 * accepted | discarded: closed, its worktree and branch are gone.
 */
export type JobState = 'working' | 'waiting' | 'review' | 'accepted' | 'discarded';
export interface ChangedFile { readonly path: string; readonly added: number; readonly removed: number; readonly status: 'added' | 'modified' | 'deleted' }
export interface Changes { readonly files: ChangedFile[]; readonly added: number; readonly removed: number }
/**
 * One line of what "done" means for this job. The agent writes the list itself, from the
 * PRD or issue it was given or from the user's words, as a fenced block in its reply:
 *   ```标准
 *   - [ ] 还没做到的
 *   - [x] 做到了的 —— 证据
 *   - [?] 要用户定的 —— 要定什么
 *   ```
 * The latest block in the conversation is the current list, whoever wrote it (the author
 * when it starts and stops, the reviewer when it has checked each line).
 */
export interface Criterion { readonly text: string; readonly state: 'open' | 'done' | 'ask'; readonly note: string }
/** What the reviewer said about the changes (`account`: the one it ran on, the job's own). `unclear`: it gave no verdict line; `failed`: its turn did not finish. */
export interface Review {
  readonly account: string;
  readonly verdict: 'pass' | 'changes' | 'unclear' | 'failed';
  readonly turnId: string;
  readonly error?: string;
  readonly at: string;
}
/** The work goes back to the agent this many times (criteria not met, or the reviewer wants changes) before the user is asked. */
export const CHECK_ROUNDS = 3;

export interface Job {
  readonly id: string;
  readonly conversationId: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string;
  /** The worktree, as a container path. */
  readonly directory: string;
  /** The commit the branch started from, and the branch checked out in the project then. */
  readonly base: string;
  readonly baseBranch: string;
  /** The project had uncommitted changes at the start; they are not in the worktree. */
  readonly dirtyAtStart: boolean;
  readonly state: JobState;
  /** While working: the reviewer's turn runs (the author's does not). */
  readonly phase?: 'reviewing';
  /** Times the work went back to the agent since the user last spoke. */
  readonly round?: number;
  /** The last review. */
  readonly review?: Review;
  /**
   * Why it waits: `failed`, `stopped` (the turn's error comes with it); `question`: a criterion
   * needs the user's decision; `checks` / `review`: criteria still unmet, or the reviewer still
   * wanting changes, after CHECK_ROUNDS rounds; `merge`: accepted, but the agent's turn ended
   * with the branch not merged (it asked where to, or could not); `noresult`: task-held work passed its review without
   * changing anything and without a result to hand back; `unheld`: the task no longer follows it.
   */
  readonly reason?: string;
  readonly error?: string;
  /**
   * The user accepted: the agent has been asked to merge the branch. From then on each of its
   * turns ends with a look at whether the branch is merged, instead of the criteria.
   */
  readonly accepting?: boolean;
  /** What the last look found still missing. */
  readonly mergeError?: string;
  /** What was merged, kept after the worktree is gone, and the branch it went into ('' when there was nothing to merge into any). */
  readonly merged?: Changes;
  readonly mergedInto?: string;
  /**
   * Branch work a task dispatched: its criteria are that task's 验收标准 (kept on the task board, ticked there by the
   * author and checked there by the reviewer), not a ```标准 block of the conversation. Absent on older jobs.
   */
  readonly task?: { readonly id: string; readonly dispatch: string; readonly title: string; /** `false`: its 打法 asks for no independent check, the work goes straight to the user. */ readonly review?: boolean;
    /** Its spec works on an integration branch: this work starts from that branch (checked out in `directory`) and is merged back into it, not into the project's own. */
    readonly from?: { readonly branch: string; readonly directory: string } };
  /** Task-held work that changed nothing: its report, handed to the task instead of a merge (`deliver`). */
  readonly delivered?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt?: string;
}

/** How much of a delivered report a job keeps; the task's result (at most 4000 characters) also says how it ended. */
const DELIVERED_KEPT = 3_800;

export function open(job: Job): boolean { return job.state !== 'accepted' && job.state !== 'discarded'; }

/** What the first turn of a job is told before the user's own words. `continued`: the conversation was already going when the job started. */
export function preamble(job: Job, continued = false, guide = ''): string {
  return [
    (continued ? '从现在起，这件事换到一个独立的工作目录里做：' : '你在一个独立的工作目录里做这件事：') + job.directory + '（git 分支 ' + job.branch + '，从 ' + ROOT + ' 现在的提交分出来）。',
    ...(continued ? ['- 前面对话里说过的需求和定下的做法都算数。'] : []),
    ...(job.dirtyAtStart ? ['- ' + ROOT + ' 里还没提交的改动不在这个目录里；这件事要用到它们的话，先告诉我。'] : []),
    ...(job.base ? ['- 起点提交是 ' + job.base + '：全部改动就是 `git diff ' + job.base + '`，自查和复审都以它为固定点。'] : []),
    '- 只改这个目录里的文件；不要改 ' + ROOT + ' 下的其他位置，不要切换分支，不要合并或推送。',
    '- 这个目录是新建的，依赖还没有装；要跑测试就先自己装。',
    '- 能自己决定的不要问我，直接决定，最后说明你定了什么、哪些没有验证。',
    '',
    // Task-held work: the task's checklist is the criteria and the 打法 files say how to work (the brief points at them), nothing to write here.
    ...(guide ? [guide, '', '要做的事：', ''] : []),
  ].join('\n') + (guide ? '' : [
    '',
    '动手之前，先定下「做完的标准」：几条能逐条验证的话，说的是结果，不是步骤。',
    '- 我给了 PRD、issue 或别的需求文件，就从里面的验收标准来；没有就按我说的话（包括前面聊定的）定。项目自己的规矩（比如要求跑的测试）也算。',
    '- 写成下面这样的代码块，然后直接开工，不用等我确认：',
    '', '```标准', '- [ ] 第一条标准', '- [ ] 第二条标准', '```', '',
    '- 之后我在对话里要求增删标准，就照着改。',
    '- 停下之前逐条核对，把这个代码块完整地再写一遍：做到的写 `- [x] 标准 —— 证据`（跑了什么、结果怎样）；',
    '  必须由我来定、你定不了的写 `- [?] 标准 —— 要我定什么`；没做到的不要停，接着做。',
    '- 你停下之后，会有另一个 AI 只读地逐条核对，所以证据要经得起查。不要为了通过而删改测试或标准。',
    '', '要做的事：', '',
  ].join('\n'));
}

const FENCE = /^[ \t]*```[ \t]*(?:标准|做完的标准|核对)[ \t]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm;
/** The criteria in one reply: its last ```标准 block (```核对: a reviewer's report on a task's checklist); undefined when it has none. */
export function criteriaIn(answer: string): Criterion[] | undefined {
  const body = [...answer.replace(/\r\n?/g, '\n').matchAll(FENCE)].at(-1)?.[1];
  if (body === undefined) return undefined;
  const items: Criterion[] = [];
  for (const line of body.split('\n')) {
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX?？])\]\s*)?(.+)$/.exec(line);
    if (!item) continue;
    const [text, ...note] = (item[2] as string).split(/\s+(?:——|--|—)\s+/);
    const mark = item[1] ?? ' ';
    items.push({ text: (text as string).trim(), state: mark === ' ' ? 'open' : /x/i.test(mark) ? 'done' : 'ask', note: note.join(' —— ').trim() });
  }
  return items;
}

/** The job's current criteria: the latest list any of its turns wrote. */
export function criteria(turns: readonly { answer: string }[]): Criterion[] {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const found = criteriaIn((turns[index] as { answer: string }).answer);
    if (found?.length) return found;
  }
  return [];
}

function listed(items: readonly Criterion[]): string {
  return ['```标准', ...items.map(item => '- [' + (item.state === 'done' ? 'x' : item.state === 'ask' ? '?' : ' ') + '] ' + item.text + (item.note ? ' —— ' + item.note : '')), '```'].join('\n');
}

/** What the agent is told when it stopped with no criteria, or with some not met. */
export function unmetFeedback(items: readonly Criterion[], round: number): string {
  if (!items.length) {
    return ['你停下了，但没有列出「做完的标准」（第 ' + round + ' 轮，最多 ' + CHECK_ROUNDS + ' 轮）。',
      '请按要做的事定下标准，逐条核对，写成：', '', '```标准', '- [x] 标准 —— 证据', '```', '',
      '没做到的接着做完；必须由我来定的写 `- [?] 标准 —— 要我定什么`。'].join('\n');
  }
  return ['你停下了，但这些标准还没有做到（第 ' + round + ' 轮，最多 ' + CHECK_ROUNDS + ' 轮）：', '',
    ...items.filter(item => item.state === 'open').map(item => '- ' + item.text), '',
    '接着做，做到后把整个 ```标准 代码块连同证据再写一遍。确实必须由我来定的，把那条写成 `- [?] 标准 —— 要我定什么`。'].join('\n');
}

/**
 * What the reviewer is asked: check the changes against each criterion, change nothing, end with
 * a verdict line. With `subagent` (Claude, in the author's own session) the agent is told to hand
 * exactly that to a sub-agent, which has not seen the work, and to repeat its block and verdict.
 * In the foreground: once the turn's answer is in, the worker stops what is left in the
 * background after a short grace (claude-worker.ts BACKGROUND_GRACE), and a review takes longer.
 */
export function reviewPrompt(job: Job, task: string, items: readonly Criterion[], subagent = false, taskItems = ''): string {
  const fence = taskItems ? '```核对' : '```标准';
  const review = taskItems ? [
    '请核对另一个 AI 在这个目录里做的改动：' + job.directory + '（git 分支 ' + job.branch + '）。',
    '你是独立复审人，没有参与前面的实现：作者说的不算证据，改动自己看，测试自己跑。',
    '- 全部改动是 `git diff ' + job.base + '`（包含还没提交的）；新建的文件用 `git status --short` 找。',
    '- 只读：不要修改、创建或删除任何文件，不要提交。可以运行测试来验证。',
    HOW_TO_REVIEW,
    '- 下面是任务「' + (job.task?.title ?? job.title) + '」的验收标准（作者已勾的标着 [已勾]）。逐条核对：看改动，必要时自己跑一遍，不要只信作者的说法。',
    '- 另外只找真问题：会出错的、漏掉的情况、和周围代码明显不一致的。不照顾作者的面子，也不为了显得严格而挑毛病；不挑风格，不提可有可无的建议。',
    '- 按原来的顺序每条写一行，放进下面这样的代码块：确实做到的写 `- [x] 第 N 条 —— 你核对到的证据`，没做到的写 `- [ ] 第 N 条 —— 差在哪`。条数和顺序都不要变。',
    '- 最后单独一行写结论：有标准没做到或有必须改的问题写 `结论：要改`，否则写 `结论：通过`。',
    '', '验收标准：', taskItems, '', '```核对', '- [x] 第 1 条 —— 证据', '```', '', '它被要求做的事：', task,
  ].join('\n') : [
    '请核对另一个 AI 在这个目录里做的改动：' + job.directory + '（git 分支 ' + job.branch + '）。',
    '你是独立复审人，没有参与前面的实现：作者说的不算证据，改动自己看，测试自己跑。',
    '- 全部改动是 `git diff ' + job.base + '`（包含还没提交的）；新建的文件用 `git status --short` 找。',
    '- 只读：不要修改、创建或删除任何文件，不要提交。可以运行测试来验证。',
    HOW_TO_REVIEW,
    '- 下面是这件事「做完的标准」和它自己给的证据。逐条核对：看改动，必要时自己跑一遍，不要只信它的说法。',
    '- 另外只找真问题：会出错的、漏掉的情况、和周围代码明显不一致的。不照顾作者的面子，也不为了显得严格而挑毛病；不挑风格，不提可有可无的建议。',
    '- 把标准原样抄成下面的代码块：确实做到的写 `- [x] 标准 —— 你核对到的证据`，没做到的写 `- [ ] 标准 —— 差在哪`。',
    '- 最后单独一行写结论：有标准没做到或有必须改的问题写 `结论：要改`，否则写 `结论：通过`。',
    '', listed(items), '', '它被要求做的事：', task,
  ].join('\n');
  if (!subagent) return review;
  return [
    '请核对你在这个目录里做的改动：' + job.directory + '（git 分支 ' + job.branch + '）。这一轮你自己不审：',
    '- 用 Task 工具（有的版本叫 Agent）起一个子 agent，把两行 ---- 之间的要求原样交给它。它看不到前面的对话，由它做独立复审。',
    '- 子 agent 要在前台跑（`run_in_background: false`），等它回来再结束这一轮：这一轮一结束，留在后台的会被停掉。',
    '- 这一轮只读：你和子 agent 都不要修改、创建或删除文件，不要提交。',
    '- 子 agent 回来后，把它的 ' + fence + ' 代码块和最后那行 `结论：…` 原样输出，不改它的结论，也不替自己辩解。',
    '----', review, '----',
  ].join('\n');
}

/** How a reviewer may go about it: with a review skill of its own when it has one; what it writes at the end stays the format below. */
const HOW_TO_REVIEW = '- 你有做代码复审的 skill 就先用它查一遍，固定点用上面那个起点提交，需求就是下面的标准；没有就自己逐条查。不管用什么方法，最后都按下面的格式写。';

/** The reviewer's verdict: its verdict line, and no criterion it left unmet; `unclear` when it gave no line. */
export function reviewVerdict(answer: string): 'pass' | 'changes' | 'unclear' {
  const found = [...answer.matchAll(/结论\s*[:：]\s*[`*]*\s*(通过|要改)/g)].at(-1)?.[1];
  if (criteriaIn(answer)?.some(item => item.state !== 'done')) return 'changes';
  return found === '通过' ? 'pass' : found === '要改' ? 'changes' : 'unclear';
}

const VERDICT_LINE = /结论\s*[:：]\s*[`*]*\s*(通过|要改)/;
const HAND_BACK = '[Subagent hand-back]';

/**
 * What a sub-agent handed back, without the frame the CLI puts around it: Claude's hand-back
 * note above it, the indentation of every line, and the `agentId: …` / `<usage>` lines below it.
 */
export function subagentReport(output: string): string {
  let lines = output.replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.startsWith(HAND_BACK)) {
    // The report is the indented lines under the note; the first line at column zero ends it.
    const end = lines.findIndex((line, index) => index > 0 && line.trim() !== '' && !line.startsWith('  '));
    lines = lines.slice(1, end < 0 ? undefined : end).map(line => line.replace(/^ {2}/, ''));
  } else {
    lines = output.replace(/\n*<usage>[\s\S]*?<\/usage>\s*$/, '').replace(/\n*agentId: [^\n]*\s*$/, '').split('\n');
  }
  return lines.join('\n').trim();
}

/**
 * A sub-agent's review shown at its Agent (Task) call: a call that finished and whose report
 * ends with a verdict line. Any other call, and a report without that line, has none: what the
 * timeline shows is only what the reviewer wrote. The verdict is read as the job reads a review.
 */
export function subagentReview(tool: Pick<Tool, 'title' | 'status' | 'output'>): { verdict: 'pass' | 'changes'; report: string } | undefined {
  if (!/^(?:agent|task)$/i.test(tool.title) || tool.status !== 'completed' || !tool.output) return undefined;
  const report = subagentReport(tool.output);
  if (!VERDICT_LINE.test(report)) return undefined;
  const verdict = reviewVerdict(report);
  return verdict === 'unclear' ? undefined : { verdict, report };
}

/** What the author is told when the reviewer asked for changes. */
export function reviewFeedback(answer: string): string {
  return [
    '一个独立的复审人核对了你的改动，认为要改。它的意见：', '', answer.trim(), '',
    '逐条处理：确实是问题的就改掉；你认为不成立的，说明理由，不用改。改完把整个 ```标准 代码块连同证据再写一遍。',
  ].join('\n');
}

/**
 * What the agent is told when the user accepts. Where the changes belong is its call: the
 * branch was cut from whatever the project had checked out, which need not be where they go.
 */
export function acceptPrompt(job: Job): string {
  return [
    '我收下这件事了，请把改动合并回去。前面「不要合并」的要求到此为止，其余照旧。',
    '- 先把工作目录 ' + job.directory + ' 里还没提交的改动提交到分支 ' + job.branch + '。不想要的临时文件（截图、日志）删掉或挪到工作目录外面：里面还留着没提交的东西，这件事就收不了尾。',
    ...(job.task?.from ? ['- 这件活属于一份规格，合并到规格的集成分支 ' + job.task.from.branch + '：它检出在 ' + job.task.from.directory + '，就在那个目录里合并，不要合并到别的分支。'] : []),
    '- 合并到哪个分支由你判断：这个分支是从 ' + ROOT + (job.baseBranch ? ' 的 ' + job.baseBranch + ' 分支' : '') + '（提交 ' + job.base.slice(0, 12) + '）分出来的，一般合并回那里；'
      + '但对话里我说过别的去处，或者这件事的改动实际做在别的分支上，就按实际来。拿不准就先问我，不要猜。',
    '- 用普通的 git merge（不要 squash、rebase 或 cherry-pick），在检出了目标分支的那个目录里合并；不要替我切换 ' + ROOT + ' 的分支，不要动别人没提交的改动，不要推送。',
    '- 有冲突就解决并确认改动仍然正确；解决不了，或者目标分支现在合并不了，就停下告诉我原因。',
    '- 不要自己删除这个工作目录和分支 ' + job.branch + '：确认它已经合并进别的分支后，它们会被自动清理。',
    '- 最后用一两句话告诉我：合并进了哪个分支，或者为什么还没有合并。',
  ].join('\n');
}

/** What the first turn after a closed job is told: its directory is gone, the work goes on in the project's. */
export function closedNote(job: Job): string {
  return [
    (job.state === 'accepted' ? '前面那件事我已经收下' + (job.mergedInto ? '，改动合并进了 ' + job.mergedInto + ' 分支' : '（没有要合并的改动）') : '前面那件事的改动我丢弃了')
      + '：工作目录 ' + job.directory + ' 和分支 ' + job.branch + ' 已经删除。',
    '接下来回到 ' + ROOT + ' 里做；前面「只改那个工作目录」「不要合并或推送」的要求不再适用，其余照旧。',
    '', '',
  ].join('\n');
}

export class JobError extends Error {}

export class Jobs {
  private readonly path: string;

  public constructor(stateDirectory: string, private readonly dockerPath: string) {
    mkdirSync(stateDirectory, { recursive: true });
    this.path = join(stateDirectory, 'jobs.json');
  }

  // ── Records ──────────────────────────────────────────

  private read(): Record<string, Job> {
    try {
      const raw = record(JSON.parse(readFileSync(this.path, 'utf8')));
      return Object.fromEntries(Object.entries(raw).filter(([, value]) => text(record(value).id))) as unknown as Record<string, Job>;
    } catch { return {}; }
  }

  /** One synchronous read-modify-write (no await between load and save). */
  private update<T>(change: (all: Record<string, Job>) => T): T {
    const all = this.read();
    const result = change(all);
    atomicJSON(this.path, all);
    return result;
  }

  // A conversation's current job is stored under the conversation's ID, its earlier (closed)
  // ones under `<conversation>:<job>`.

  /** The current job of every conversation, newest first. */
  public list(): Job[] {
    return Object.entries(this.read()).filter(([key, job]) => key === job.conversationId).map(([, job]) => job)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  /** The conversation's current job: the one being done, or the last one closed. */
  public get(conversationId: string): Job | undefined { return this.read()[conversationId]; }

  /** The closed jobs the conversation had before its current one, oldest first. */
  public earlier(conversationId: string): Job[] {
    return Object.entries(this.read()).filter(([key, job]) => key !== conversationId && job.conversationId === conversationId).map(([, job]) => job)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  /** Changes the job if it is still in one of `from` states; returns the saved job, or undefined when it was not. */
  public patch(conversationId: string, from: readonly JobState[], change: Partial<Job>): Job | undefined {
    return this.update(all => {
      const job = all[conversationId];
      if (!job || !from.includes(job.state)) return undefined;
      const next: Job = { ...job, ...change, updatedAt: new Date().toISOString() };
      // `undefined` in a change clears the field.
      for (const [key, value] of Object.entries(next)) if (value === undefined) delete (next as unknown as Record<string, unknown>)[key];
      all[conversationId] = next;
      return next;
    });
  }

  /** Drops the current job's record (it never got going): the one before it is the conversation's job again. */
  public forget(conversationId: string): void {
    this.update(all => {
      delete all[conversationId];
      const before = Object.entries(all).filter(([, job]) => job.conversationId === conversationId).sort(([, left], [, right]) => right.createdAt.localeCompare(left.createdAt))[0];
      if (!before) return;
      delete all[before[0]];
      all[conversationId] = before[1];
    });
  }

  /** Drops every job record of a conversation that is being deleted. */
  public forgetAll(conversationId: string): void {
    this.update(all => { for (const [key, job] of Object.entries(all)) if (job.conversationId === conversationId) delete all[key]; });
  }

  // ── Git, inside the project container ────────────────

  private async exec(project: WorkspaceProject, argv: string[], timeout = 60_000): Promise<string> {
    try {
      const { stdout } = await run(this.dockerPath, ['exec', project.container, ...argv], { timeout, maxBuffer: 8_000_000 });
      return stdout;
    } catch (error) {
      const output = (text(record(error).stderr) + '\n' + text(record(error).stdout)).trim();
      throw new JobError(output.split('\n').slice(-12).join('\n') || 'git 命令失败');
    }
  }

  private git(project: WorkspaceProject, directory: string, ...args: string[]): Promise<string> {
    return this.exec(project, ['git', '-c', 'safe.directory=*', '-c', 'core.quotepath=false', '-C', directory, ...args]);
  }

  /** Commits need an author; a repository without one gets CoderFleet's. */
  private async identity(project: WorkspaceProject): Promise<string[]> {
    try { if ((await this.git(project, ROOT, 'config', 'user.email')).trim()) return []; } catch { /* not set */ }
    return ['-c', 'user.name=CoderFleet', '-c', 'user.email=coderfleet@localhost'];
  }

  /** Whether a job can start in this project, and why not. */
  public async support(project: WorkspaceProject): Promise<{ supported: boolean; reason: string }> {
    const no = (reason: string) => ({ supported: false, reason });
    if (project.account.type !== 'claude' && project.account.type !== 'codex') return no('目前只支持 Claude Code 和 Codex 账号');
    try { await assertContainer(this.dockerPath, project); } catch { return no('项目容器没有运行'); }
    let prefix = '';
    try { prefix = (await this.git(project, ROOT, 'rev-parse', '--show-prefix')).trim(); }
    catch { return no('项目不是 git 仓库，或它的 .git 在容器里访问不到'); }
    if (prefix) return no('项目目录不是 git 仓库的根目录');
    try { await this.git(project, ROOT, 'rev-parse', '--verify', '--quiet', 'HEAD'); }
    catch { return no('仓库还没有任何提交'); }
    return { supported: true, reason: '' };
  }

  /** Creates the record, then its worktree and branch from the project's HEAD. */
  public async start(project: WorkspaceProject, conversationId: string, id: string, title: string, task?: Job['task']): Promise<Job> {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
    const branch = 'cf/' + (slug ? slug + '-' + id.slice(0, 4) : id);
    const now = new Date().toISOString();
    const draft: Job = {
      id, conversationId, projectId: project.name, title: title.replace(/\s+/g, ' ').slice(0, 80), branch, directory: ROOT + '/' + WORK + '/' + id,
      base: '', baseBranch: '', dirtyAtStart: false, state: 'working', ...(task ? { task } : {}), createdAt: now, updatedAt: now,
    };
    this.update(all => {
      const last = all[conversationId];
      if (last && open(last)) throw new JobError('这个对话已经有一件在做的事');
      if (last) all[conversationId + ':' + last.id] = last;
      all[conversationId] = draft;
    });
    try {
      const base = (await this.git(project, ROOT, 'rev-parse', task?.from ? 'refs/heads/' + task.from.branch : 'HEAD')).trim();
      const baseBranch = task?.from ? task.from.branch : (await this.git(project, ROOT, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();
      // The shared exclude file: work directories, uploads and task files never show as changes.
      const exclude = EXCLUDED.map(line => 'grep -qxF ' + quote(line) + ' "$f" 2>/dev/null || echo ' + quote(line) + ' >> "$f"').join('; ');
      await this.exec(project, ['bash', '-c', 'set -e; cd ' + quote(ROOT) + '; d=$(git -c safe.directory=\'*\' rev-parse --git-common-dir); mkdir -p "$d/info"; f="$d/info/exclude"; ' + exclude]);
      const dirty = (await this.git(project, ROOT, 'status', '--porcelain')).trim() !== '';
      await this.git(project, ROOT, 'worktree', 'add', '-b', branch, draft.directory, base);
      // Attachments are resolved under the turn's directory; they live in the project's.
      await this.exec(project, ['ln', '-sfn', ROOT + '/.coderfleet-uploads', draft.directory + '/.coderfleet-uploads']);
      return this.patch(conversationId, ['working'], { base, baseBranch: baseBranch === 'HEAD' ? '' : baseBranch, dirtyAtStart: dirty }) as Job;
    } catch (error) {
      await this.remove(project, draft).catch(() => undefined);
      this.forget(conversationId);
      throw error;
    }
  }

  /** Everything the worktree differs from its base by, committed or not (the index is left alone). */
  public async changes(project: WorkspaceProject, job: Job): Promise<Changes> {
    if (!open(job)) return job.merged ?? { files: [], added: 0, removed: 0 };
    const script = [
      'set -e', 'cd ' + quote(job.directory), 'g() { git -c safe.directory=\'*\' -c core.quotepath=false "$@"; }',
      'export GIT_INDEX_FILE="$(mktemp -u)"', 'trap \'rm -f "$GIT_INDEX_FILE"\' EXIT',
      'g read-tree HEAD', 'g add -A', 'g diff --cached --no-renames --numstat ' + quote(job.base),
      'echo ---', 'g diff --cached --no-renames --name-status ' + quote(job.base),
    ].join('\n');
    const lines = (await this.exec(project, ['bash', '-c', script])).split('\n');
    const mark = lines.indexOf('---');
    const kinds = new Map(lines.slice(mark + 1).filter(Boolean).map(line => { const [kind, ...rest] = line.split('\t'); return [rest.join('\t'), kind] as const; }));
    const files = lines.slice(0, mark).filter(Boolean).map(line => {
      const [added, removed, ...rest] = line.split('\t');
      const path = rest.join('\t');
      const kind = kinds.get(path);
      return { path, added: Number(added) || 0, removed: Number(removed) || 0, status: kind === 'A' ? 'added' as const : kind === 'D' ? 'deleted' as const : 'modified' as const };
    });
    return { files, added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0) };
  }

  private async remove(project: WorkspaceProject, job: Job): Promise<void> {
    await this.git(project, ROOT, 'worktree', 'remove', '--force', job.directory).catch(() => undefined);
    await this.exec(project, ['rm', '-rf', job.directory]).catch(() => undefined);
    // Only this worktree's own registration: `git worktree prune` would also drop every worktree
    // made outside the container, whose path does not exist in here.
    await this.exec(project, ['bash', '-c', 'cd ' + quote(ROOT) + ' && d=$(git -c safe.directory=\'*\' rev-parse --git-common-dir) && for f in "$d"/worktrees/*/gitdir; do '
      + 'if [ "$(cat "$f" 2>/dev/null)" = ' + quote(job.directory + '/.git') + ' ]; then rm -rf "$(dirname "$f")"; fi; done']).catch(() => undefined);
    await this.git(project, ROOT, 'branch', '-D', job.branch).catch(() => undefined);
  }

  /**
   * After a turn of an accepted job: when nothing is left uncommitted and the branch's commit
   * is in another local branch, the worktree and branch are removed and the job is closed.
   * Otherwise it waits for the user, with what is still missing in `mergeError`.
   */
  // ── A spec's integration branch: its tickets start from it and are merged into it; the user takes it in once ──

  /** The branch and directory of a spec's integration branch (container paths). */
  public static integrationOf(specId: string): { branch: string; directory: string } {
    return { branch: 'cf/spec-' + specId, directory: ROOT + '/' + WORK + '/spec-' + specId };
  }

  /** Makes the integration branch from what the project has checked out now, in a directory of its own; a second call finds it there. */
  public async integrate(project: WorkspaceProject, specId: string): Promise<{ branch: string; directory: string; base: string; baseBranch: string }> {
    const { branch, directory } = Jobs.integrationOf(specId);
    const base = (await this.git(project, ROOT, 'rev-parse', 'HEAD')).trim();
    const baseBranch = (await this.git(project, ROOT, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();
    const there = await this.git(project, ROOT, 'rev-parse', '--verify', '--quiet', 'refs/heads/' + branch).then(() => true, () => false);
    if (!there) await this.git(project, ROOT, 'worktree', 'add', '-b', branch, directory, base);
    return { branch, directory, base, baseBranch: baseBranch === 'HEAD' ? '' : baseBranch };
  }

  /** What the integration branch holds beyond where it started. */
  public async integrationChanges(project: WorkspaceProject, integration: { branch: string; base: string }): Promise<Changes> {
    const lines = (await this.git(project, ROOT, '-c', 'core.quotepath=false', 'diff', '--no-renames', '--numstat', integration.base, 'refs/heads/' + integration.branch)).split('\n').filter(Boolean);
    const files = lines.map(line => { const [added, removed, ...rest] = line.split('\t'); return { path: rest.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0, status: 'modified' as const }; });
    return { files, added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0) };
  }

  /**
   * 收下 a spec: merges its integration branch into the branch it started from, in the project's own directory, which
   * must have that branch checked out and nothing uncommitted. A merge that does not go through is undone and said.
   */
  public async landIntegration(project: WorkspaceProject, integration: { branch: string; directory: string; baseBranch: string }, title: string): Promise<void> {
    const now = (await this.git(project, ROOT, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();
    if (integration.baseBranch && now !== integration.baseBranch) throw new JobError('项目目录现在在 ' + now + ' 分支上，这份规格是从 ' + integration.baseBranch + ' 分出来的：切回去再收下');
    if ((await this.git(project, ROOT, 'status', '--porcelain', '--untracked-files=no')).trim()) throw new JobError('项目目录里有没提交的改动，先提交或收起来再收下');
    try { await this.git(project, ROOT, 'merge', '--no-ff', '-m', '合并规格「' + title.slice(0, 60) + '」', integration.branch); }
    catch (error) {
      await this.git(project, ROOT, 'merge', '--abort').catch(() => undefined);
      throw new JobError('合并没成功（可能有冲突），已经撤回：' + (error instanceof Error ? error.message : String(error)).split('\n').slice(-2).join(' '));
    }
    await this.dropIntegration(project, integration);
  }

  /** Removes the integration branch and its directory (after it was merged, or to throw the whole spec's work away). */
  public async dropIntegration(project: WorkspaceProject, integration: { branch: string; directory: string }): Promise<void> {
    await this.remove(project, { directory: integration.directory, branch: integration.branch } as Job);
  }

  public async finish(project: WorkspaceProject, job: Job): Promise<Job> {
    const waiting = (mergeError: string): Job => this.patch(job.conversationId, ['working'], { state: 'waiting', phase: undefined, reason: 'merge', error: undefined, mergeError }) as Job;
    let tip = '';
    let holders: string[] = [];
    try {
      // Named, so the agent and the user see what holds it (a folder of screenshots left on purpose looks the same as a file forgotten).
      const left = (await this.git(project, job.directory, 'status', '--porcelain')).split('\n').map(line => line.trim()).filter(Boolean);
      if (left.length) return waiting('工作目录里还有没提交的东西：' + left.slice(0, 5).map(line => line.replace(/^\?\?\s+/, '（没加进 git）').replace(/^[A-Z]+\s+/, '')).join('、') + (left.length > 5 ? ' 等 ' + left.length + ' 项' : '') + '。要的就提交并合并，不要的就删掉，然后再说一声。');
      tip = (await this.git(project, ROOT, 'rev-parse', '--verify', 'refs/heads/' + job.branch)).trim();
      holders = (await this.git(project, ROOT, 'for-each-ref', '--contains', tip, '--format=%(refname:short)', 'refs/heads'))
        .split('\n').map(line => line.trim()).filter(name => name && name !== job.branch);
    } catch (error) { return waiting('没能确认有没有合并：' + (error instanceof Error ? error.message : String(error)).split('\n').slice(-2).join(' ')); }
    // With no commit of its own there is nothing to merge.
    if (!holders.length && tip !== job.base) return waiting('分支 ' + job.branch + ' 还没有合并进别的分支。');
    const merged = await this.changes(project, job);
    await this.remove(project, job);
    return this.patch(job.conversationId, ['working'], {
      state: 'accepted', phase: undefined, accepting: undefined, merged, mergeError: undefined, reason: undefined, error: undefined, closedAt: new Date().toISOString(),
      mergedInto: holders.includes(job.baseBranch) ? job.baseBranch : holders.slice(0, 3).join('、'),
    }) as Job;
  }

  /**
   * Work that changed nothing (an investigation, a review) has nothing to merge: its branch is removed and the job closed
   * with its report, which goes to its task (the server reads `delivered`). Refused when anything changed after all.
   */
  public async deliver(project: WorkspaceProject, job: Job, report: string, review: Review): Promise<Job> {
    if (!report.trim()) throw new JobError('没有要交回的结果');
    const kept = report.trim();
    if ((await this.changes(project, job)).files.length) throw new JobError('分支里有改动，要收下或丢弃');
    await this.remove(project, job);
    return this.patch(job.conversationId, ['working'], {
      state: 'accepted', phase: undefined, accepting: undefined, merged: { files: [], added: 0, removed: 0 }, mergedInto: '', mergeError: undefined,
      review, reason: undefined, error: undefined, delivered: kept.length > DELIVERED_KEPT ? kept.slice(0, DELIVERED_KEPT) + '…' : kept, closedAt: new Date().toISOString(),
    }) as Job;
  }

  public async discard(project: WorkspaceProject, job: Job): Promise<Job> {
    await this.remove(project, job);
    return this.patch(job.conversationId, ['review', 'waiting', 'working'], { state: 'discarded', accepting: undefined, mergeError: undefined, closedAt: new Date().toISOString() }) as Job;
  }
}
