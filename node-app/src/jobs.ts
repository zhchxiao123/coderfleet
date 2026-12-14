// 在独立分支上做 (once 做完为止): a conversation that works in its own git worktree and branch; when its agent stops,
// one independent read-only review looks at the changes, then the user (or 领航) accepts (the agent merges it where it
// belongs) or discards it.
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
 * review: the agent stopped by itself and its work was reviewed (`review` says how) — accept, ask for changes, or discard;
 * accepted | discarded: closed, its worktree and branch are gone.
 */
export type JobState = 'working' | 'waiting' | 'review' | 'accepted' | 'discarded';
export interface ChangedFile { readonly path: string; readonly added: number; readonly removed: number; readonly status: 'added' | 'modified' | 'deleted' }
export interface Changes { readonly files: ChangedFile[]; readonly added: number; readonly removed: number }
/**
 * What the independent reviewer said about the changes (`account`: the one it ran on, the job's own). `unclear`: it gave no
 * verdict line; `failed`: its turn did not finish (`error`). `reasons`: what it wrote, for the user's card.
 */
export interface Review {
  readonly account: string;
  readonly verdict: 'pass' | 'changes' | 'unclear' | 'failed';
  readonly turnId: string;
  readonly reasons?: string;
  readonly error?: string;
  readonly at: string;
}

// Manual branch jobs keep their original review contract. Lead jobs can
// skip the second model call, but a skipped review never counts as a pass.
export function reviewSkip(owner: TaskWork | undefined, changes: Changes): string | undefined {
  if (!owner || owner.reviewPolicy === 'required') return;
  if (owner.reviewPolicy === 'skip') return '按要求跳过独立复审';
  if (changes.files.length > 4 || changes.added + changes.removed > 100 ||
      changes.files.some(file => file.status === 'deleted' || /auth|permission|security|secret|migration|schema|billing|payment|lockfile|lock\.|package\.json|\.github|deploy|docker|\.sql$/i.test(file.path))) return;
  return '小范围改动，未触发独立复审';
}

export interface TaskWork {
  taskId: string;
  reviewPolicy: 'auto' | 'required' | 'skip';
}
export interface Job {
  readonly owner?: TaskWork;
  readonly reviewSkipped?: string;
  readonly reviewedTree?: string;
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
  /** The last review. */
  readonly review?: Review;
  /**
   * Why it waits: `failed`, `stopped` (the turn's error comes with it); `merge`: accepted, but the agent's turn ended
   * with the branch not merged (it asked where to, or could not). Job files of older versions may also hold `question`,
   * `checks` or `review` (their rounds of checks): read as plain waiting.
   */
  readonly reason?: string;
  readonly error?: string;
  /**
   * The user accepted: the agent has been asked to merge the branch. From then on each of its
   * turns ends with a look at whether the branch is merged, instead of a review.
   */
  readonly accepting?: boolean;
  /** What the last look found still missing. */
  readonly mergeError?: string;
  /** What was merged, kept after the worktree is gone, and the branch it went into ('' when there was nothing to merge into any). */
  readonly merged?: Changes;
  readonly mergedInto?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt?: string;
}

export function open(job: Job): boolean { return job.state !== 'accepted' && job.state !== 'discarded'; }

/**
 * 轮到谁 of open branch work, in the words every place that shows its conversation uses: `ai` it is working, `check` the
 * independent review runs, `you` it waits for the user. Undefined once it is closed, or when there is none.
 */
export interface Stand { readonly who: 'ai' | 'check' | 'you'; readonly says: string }
export function jobStand(job: { state: string; phase?: string; review?: string; reason?: string; accepting?: boolean } | undefined): Stand | undefined {
  if (!job || job.state === 'accepted' || job.state === 'discarded') return undefined;
  // Stopped for the user comes first: asked to merge and stopped without it merged is the user's move, not a merge going on.
  if (job.state === 'waiting') return { who: 'you', says: job.reason === 'merge' ? '收下了，还没合并好，等你看' : job.reason === 'stopped' ? '你把它停下了' : '停下来等你' };
  if (job.accepting) return { who: 'ai', says: '正在合并' };
  if (job.phase === 'reviewing') return { who: 'check', says: '在复审' };
  if (job.state === 'review') return { who: 'you', says: job.review === 'pass' ? '复审通过，等你收下' : job.review === 'changes' ? '复审要改，等你定' : '做完了，等你看' };
  return { who: 'ai', says: '在分支里做' };
}

/** What the first turn of a job is told before the user's own words. `continued`: the conversation was already going when the job started. */
export function preamble(job: Job, continued = false): string {
  return [
    (continued ? '从现在起，这件事换到一个独立的工作目录里做：' : '你在一个独立的工作目录里做这件事：') + job.directory + '（git 分支 ' + job.branch + '，从 ' + ROOT + ' 现在的提交分出来）。',
    ...(continued ? ['- 前面对话里说过的需求和定下的做法都算数。'] : []),
    ...(job.dirtyAtStart ? ['- ' + ROOT + ' 里还没提交的改动不在这个目录里；这件事要用到它们的话，先告诉我。'] : []),
    ...(job.base ? ['- 起点提交是 ' + job.base + '：全部改动就是 `git diff ' + job.base + '`。'] : []),
    '- 只改这个目录里的文件；不要改 ' + ROOT + ' 下的其他位置，不要切换分支，不要合并或推送。',
    '- 这个目录是新建的，依赖还没有装；要跑测试就先自己装。',
    job.owner ? '- 交回前自检并附实际验证结果与未覆盖项。等待任务验收和合并授权。'
      : '- 做完停下后，会有另一个 AI 独立复审这些改动，复审之后才能收下（合并）。',
    '', '要做的事：', '',
  ].join('\n');
}

/**
 * What the reviewer is asked: review the changes from the branch's start against what the user asked and the project's
 * rules, run the tests itself, change nothing, end with a verdict line and its reasons. With `subagent` (Claude, in the
 * author's own session) the agent is told to hand exactly that to a sub-agent, which has not seen the work, and to repeat
 * its report. In the foreground: once the turn's answer is in, the worker stops what is left in the background after a
 * short grace (claude-worker.ts BACKGROUND_GRACE), and a review takes longer.
 */
export function reviewPrompt(job: Job, task: string, subagent = false): string {
  const review = [
    '请复审另一个 AI 在这个目录里做的改动：' + job.directory + '（git 分支 ' + job.branch + '）。',
    '你是独立复审人，没有参与前面的实现：作者说的不算证据，改动自己看，测试自己跑。',
    '- 全部改动是 `git diff ' + job.base + '`（从分支的起点算，包含还没提交的）；新建的文件用 `git status --short` 找。',
    '- 只读：不要修改、创建或删除任何文件，不要提交。可以运行测试来验证。',
    '- 你有做代码复审的 skill 就先用它查一遍，固定点用上面那个起点提交，需求就是下面用户要做的事；没有就自己查。',
    '- 对照两样东西看：用户要做的事（下面原样附上，它提到的 PRD、issue 或需求文件也要读）有没有做到；项目自己的规矩（CLAUDE.md、AGENTS.md、README 里写的约定和要求跑的测试）有没有守住。',
    '- 自己跑项目的测试，说清楚跑了什么、结果怎样。',
    '- 只找真问题：会出错的、漏掉的情况、和周围代码明显不一致的。不照顾作者的面子，也不为了显得严格而挑毛病；不挑风格，不提可有可无的建议。',
    '- 最后单独一行写结论：没做到或有必须改的问题写 `结论：要改`，否则写 `结论：通过`；结论下面用几条短句写理由（要改的写清楚改什么、在哪）。',
    '', '用户要做的事：', task,
  ].join('\n');
  if (!subagent) return review;
  return [
    '请复审你在这个目录里做的改动：' + job.directory + '（git 分支 ' + job.branch + '）。这一轮你自己不审：',
    '- 用 Task 工具（有的版本叫 Agent）起一个子 agent，把两行 ---- 之间的要求原样交给它。它看不到前面的对话，由它做独立复审。',
    '- 子 agent 要在前台跑（`run_in_background: false`），等它回来再结束这一轮：这一轮一结束，留在后台的会被停掉。',
    '- 这一轮只读：你和子 agent 都不要修改、创建或删除文件，不要提交。',
    '- 子 agent 回来后，把它的结论那行 `结论：…` 和下面的理由原样输出，不改它的结论，也不替自己辩解。',
    '----', review, '----',
  ].join('\n');
}

const VERDICT_LINE = /结论\s*[:：]\s*[`*]*\s*(通过|要改)/;
const VERDICT_LINES = new RegExp(VERDICT_LINE.source, 'g');

/** The reviewer's verdict: its last verdict line; `unclear` when it gave none. */
export function reviewVerdict(answer: string): 'pass' | 'changes' | 'unclear' {
  const found = [...answer.matchAll(VERDICT_LINES)].at(-1)?.[1];
  return found === '通过' ? 'pass' : found === '要改' ? 'changes' : 'unclear';
}

/** At most this much of what a reviewer wrote goes on the job (and the user's card); the whole reply stays in the conversation. */
const REASONS = 2000;
/** What a reviewer wrote, for the user's card: from its last verdict line on when it gave reasons there, else the end of its reply. */
export function reviewReasons(answer: string): string {
  const text = answer.replace(/\r\n?/g, '\n').trim();
  const at = [...text.matchAll(VERDICT_LINES)].at(-1)?.index;
  const after = at === undefined ? '' : text.slice(at).trim();
  const reasons = after && after.split('\n').filter(line => line.trim()).length > 1 ? after : text;
  return reasons.length > REASONS ? '…' + reasons.slice(-REASONS) : reasons;
}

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

/**
 * What the agent is told when the user accepts. Where the changes belong is its call: the
 * branch was cut from whatever the project had checked out, which need not be where they go.
 */
export function acceptPrompt(job: Job): string {
  return [
    '我收下这件事了，请把改动合并回去。前面「不要合并」的要求到此为止，其余照旧。',
    '- 先把工作目录 ' + job.directory + ' 里还没提交的改动提交到分支 ' + job.branch + '。不想要的临时文件（截图、日志）删掉或挪到工作目录外面：里面还留着没提交的东西，这件事就收不了尾。',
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
      // `task` and `delivered`: work an older version's task board held; `round`: an older version's count of check rounds.
      // Read as the ordinary branch work it is now.
      return Object.fromEntries(Object.entries(raw).filter(([, value]) => text(record(value).id))
        .map(([key, value]) => { const { task: _task, delivered: _delivered, round: _round, ...job } = record(value); return [key, job]; })) as unknown as Record<string, Job>;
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

  /** Move a stopped worker's checkout without copying or closing it. */
  transfer(from: string, to: string, project: string, task: string, expected: string): Job {
    return this.update(all => {
      const job = all[from];
      if (!job || job.id !== expected || job.owner?.taskId !== task || job.projectId !== project ||
          job.state === 'working' || !open(job) || job.accepting || all[to])
        throw new JobError('工作目录已变化，无法交接');
      delete all[from];
      return all[to] = {...job, conversationId:to, updatedAt:new Date().toISOString()};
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
  public async start(project: WorkspaceProject, conversationId: string, id: string, title: string, owner?: TaskWork): Promise<Job> {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
    const branch = 'cf/' + (slug ? slug + '-' + id.slice(0, 4) : id);
    const now = new Date().toISOString();
    const draft: Job = {
      id, conversationId, owner, projectId: project.name, title: title.replace(/\s+/g, ' ').slice(0, 80), branch, directory: ROOT + '/' + WORK + '/' + id,
      base: '', baseBranch: '', dirtyAtStart: false, state: 'working', createdAt: now, updatedAt: now,
    };
    this.update(all => {
      const last = all[conversationId];
      if (last && open(last)) throw new JobError('这个对话已经有一件在做的事');
      if (last) all[conversationId + ':' + last.id] = last;
      all[conversationId] = draft;
    });
    try {
      const base = (await this.git(project, ROOT, 'rev-parse', 'HEAD')).trim();
      const baseBranch = (await this.git(project, ROOT, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();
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

  private async withSnapshot(project: WorkspaceProject, job: Job, commands: string[]): Promise<string> {
    const script = [
      'set -e', 'cd ' + quote(job.directory), 'g() { git -c safe.directory=\'*\' -c core.quotepath=false "$@"; }',
      'tmp=$(mktemp -d)', 'trap \'rm -f "$tmp/index" "$tmp/index.lock"; rmdir "$tmp"\' EXIT',
      'export GIT_INDEX_FILE="$tmp/index"', 'g read-tree HEAD', 'g add -A', ...commands,
    ].join('\n');
    return this.exec(project, ['bash', '-c', script]);
  }

  public async snapshot(project: WorkspaceProject, job: Job) {
    return (await this.withSnapshot(project,job,['g write-tree'])).trim();
  }

  public async diff(project: WorkspaceProject, job: Job): Promise<{ patch: string; truncated: boolean }> {
    if (!open(job)) throw new JobError('这份工作已结束');
    const limit = 512 * 1024;
    const patch = await this.withSnapshot(project, job, [
      'g diff --cached --no-ext-diff --no-textconv --no-color --no-renames ' + quote(job.base)
        + ' > "$tmp/patch" || { rm -f "$tmp/patch"; exit 1; }',
      'head -c ' + (limit + 1) + ' "$tmp/patch"', 'rm -f "$tmp/patch"',
    ]);
    return { patch: Buffer.from(patch).subarray(0, limit).toString(), truncated: Buffer.byteLength(patch) > limit };
  }

  /** Everything the worktree differs from its base by, committed or not (the index is left alone). */
  public async changes(project: WorkspaceProject, job: Job): Promise<Changes> {
    if (!open(job)) return job.merged ?? { files: [], added: 0, removed: 0 };
    const lines = (await this.withSnapshot(project, job, [
      'g diff --cached --no-renames --numstat ' + quote(job.base),
      'echo ---', 'g diff --cached --no-renames --name-status ' + quote(job.base),
    ])).split('\n');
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

  public async discard(project: WorkspaceProject, job: Job): Promise<Job> {
    await this.remove(project, job);
    return this.patch(job.conversationId, ['review', 'waiting', 'working'], { state: 'discarded', accepting: undefined, mergeError: undefined, closedAt: new Date().toISOString() }) as Job;
  }
}
