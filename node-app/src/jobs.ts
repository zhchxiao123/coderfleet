import { Uncertain } from './execution.js';
// 在独立分支上做: a conversation that works in its own git worktree and branch. A branch only says where the work is done:
// it is open until the facts close it (its commits are in its target, or it is gone) or its agent closes it on the user's
// word (`close_branch`). 领航's branches (`owner`) are merged by their task's one decision (统一交付), never by the agent.
// A job is a record attached to one conversation, kept in the backend's own
// state directory; every git operation runs inside the project's container.
// A conversation has one job at a time: once it is closed the conversation goes on
// in the project's directory, and a later message can start the next job.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type WorkspaceProject } from './conf.js';
import { assertContainer, containerPath, quote } from './docker.js';
import { atomicJSON, record, text } from './state.js';
import { AUTO_KEEPS_FIXED_RULES } from './tasks.js';

const run = promisify(execFile);
const WORK = '.coderfleet-work';
const ROOT = containerPath('').replace(/\/$/, '');
/** Kept out of `git status` in the project and in every worktree of it. */
const EXCLUDED = ['/' + WORK + '/', '/.coderfleet-uploads', '/.coderfleet-tasks/'];
const INTERNAL_PREFIXES = [WORK, '.coderfleet-uploads', '.coderfleet-tasks'];
const isInternalPath = (raw: string): boolean => {
  const clean = raw.replace(/^"(.*)"$/, '$1').split(' -> ').at(-1)?.trim().replace(/^\.?\//, '') ?? '';
  return INTERNAL_PREFIXES.some(dir => clean === dir || clean.startsWith(dir + '/'));
};

/** Uncommitted changes in a project's main workspace directory (for non-branch tasks before confirmation). */
export interface WorkspaceChanges {
  /** Current checked-out branch name, or '' when detached HEAD. */
  readonly branch: string;
  /** Whether the repository already has a HEAD commit. */
  readonly hasHead: boolean;
  /** Tracked modified/added/deleted/renamed files (not untracked ??). */
  readonly tracked: readonly string[];
  /** Untracked files (??), excluding CoderFleet internal paths. */
  readonly untracked: readonly string[];
  /** Total uncommitted files before any display cap. */
  readonly total: number;
}

/**
 * A job is only open or closed: open while its worktree and branch are there; `merged` once its commits are in its target
 * (`dropped`: thrown away, or its branch or worktree went). Where its conversation stands (working, handed back, stopped) is
 * the conversation's own, read from its turns (`branchStand` for 领航's branches). Job files of older versions with
 * `working`, `waiting` or `review` read as `open`, `accepted` as `merged`, `discarded` as `dropped` (`Jobs.read`).
 */
export type JobState = 'open' | 'merged' | 'dropped';
export interface ChangedFile { readonly path: string; readonly added: number; readonly removed: number; readonly status: 'added' | 'modified' | 'deleted' }
export interface Changes { readonly files: ChangedFile[]; readonly added: number; readonly removed: number }

/**
 * Where a job 领航 dispatched delivers to (统一交付), and where it was told it comes from:
 *   user     the user named the target (start_work `target`, or the task already had one the user named);
 *   project  the project's configured default integration branch (projects.conf MERGE_BRANCH);
 *   main     the project had its known main line checked out;
 *   only     no main line is known, and the project's one checked-out branch is it.
 * Never guessed from the checkout alone when that differs from the known main line: then the start is refused (`TargetQuestion`).
 */
export type TargetFrom = 'user' | 'project' | 'main' | 'only' | 'start';
export const TARGET_FROM: Record<TargetFrom, string> = { user: '你指定的', project: '项目配置的默认集成分支', main: '项目主线', only: '项目唯一检出的分支', start: '开分支时检出的分支' };
/**
 * A delivery job's candidate: what would land in its target, read once its author handed back (and again before a merge
 * is decided). `head` the branch's commit; `tree` the snapshot of its tracked files (committed or not); `landing` the committed diff
 * from where the branch meets its target (入库差异); `loose` files not in git (screenshots, scripts: never merged);
 * `pending` tracked changes left uncommitted (成果没齐: they would be lost or merged unseen). `key` binds all of it.
 */
export interface Candidate {
  readonly target: string; readonly head: string; readonly tree: string; readonly mergeBase: string;
  readonly landing: Changes; readonly loose: readonly string[]; readonly pending: readonly string[];
  readonly key: string; readonly at: string;
}
/** What a merge decision was given for: its target, candidate commit and range (`Candidate.key`). */
export interface Binding { readonly revision?: number; readonly target: string; readonly head: string; readonly key: string }
/** What a delivery job's merge actually did: the target it landed in, the candidate commit and the target's commit after. */
export interface MergeResult { readonly target: string; readonly head: string; readonly commit: string; readonly landing: Changes; readonly at: string }

/**
 * Whether a change is risky enough to want an independent review: more than 4 files or 100 lines, a deleted file, or a path
 * that touches auth, migrations, dependencies, deployment and the like. A pure reading of the change; who reviews is the task's.
 */
export function riskLevel(changes: Changes) {
  const sensitive = changes.files.some(file => file.status === 'deleted' || /auth|permission|privacy|vault|security|secret|migration|schema|billing|payment|lockfile|lock\.|package\.json|\.github|deploy|docker|\.sql$/i.test(file.path));
  return sensitive ? '敏感变更' : changes.files.length > 4 || changes.added + changes.removed > 100 ? '较大变更' : '小范围变更';
}
export function risky(changes: Changes): boolean {
  return riskLevel(changes) !== '小范围变更';
}

export interface TaskWork {
  taskId: string;
  /** What start_work was told of the review: the task arranges it by this (lead-review.ts `reviewStep`). */
  reviewPolicy?: 'auto' | 'required' | 'skip';
  /** A reviewer named for this branch, retained on hand-back and retry. */
  reviewer?: string;
}
export interface Job {
  readonly projectUid?:string; readonly hostId?:string;
  readonly owner?: TaskWork;
  /** 统一交付 (delivery jobs, 领航's own): the branch the work goes into, why that one, and the branch checked out when it started. */
  readonly target?: string;
  readonly targetFrom?: TargetFrom;
  readonly checkout?: string;
  readonly candidate?: Candidate;
  /** The merge decision it was accepted on (delivery jobs): only that commit, into that target, counts as merged. */
  readonly approved?: Binding;
  /** Where its target stood when the merge was decided: after the merge, nothing but the decided commit may have come in. */
  readonly approvedTip?: string;
  readonly merge?: MergeResult;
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
  /** Seen with commits of its own that its target did not have (`Jobs.settle`): only then can its tip being there mean merged. */
  readonly ahead?: boolean;
  readonly state: JobState;
  /** A delivery job whose merge was decided (`approved`): what the last look after its merge turn found still missing. */
  readonly mergeError?: string;
  /** What was merged, kept after the worktree is gone, and the branch it went into ('' when there was nothing to merge into any). */
  readonly merged?: Changes;
  readonly mergedInto?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt?: string;
}

export function open(job: Pick<Job, 'state'>): boolean { return job.state === 'open'; }
/** A job of 领航's that delivers to a target it recorded at the start (统一交付); manual branch work and older jobs do not. */
export function delivers(job: Pick<Job, 'owner' | 'target'> | undefined): boolean { return Boolean(job?.owner && job.target); }

/** The binding of a candidate: its target, commit, the range that lands and what stays out (a change in any is a new decision). */
export function candidateKey(input: Pick<Candidate, 'target' | 'head' | 'mergeBase' | 'landing' | 'loose' | 'pending'>): string {
  return createHash('sha256').update(JSON.stringify([input.target, input.head, input.mergeBase,
    input.landing.files.map(file => [file.path, file.status, file.added, file.removed]), [...input.loose].sort(), [...input.pending].sort()])).digest('hex').slice(0, 20);
}
/** Whether a decision still holds for a candidate: the same target, the same commit, the same range. */
export function sameBinding(binding: Binding | undefined, candidate: Pick<Candidate, 'target' | 'head' | 'key'>): boolean {
  return Boolean(binding) && binding!.target === candidate.target && binding!.head === candidate.head && binding!.key === candidate.key;
}


/**
 * Where an open branch of 领航's stands, from its merge decision and its conversation's last turn: `working` a turn runs (or
 * none yet), `back` handed back (the last turn ended by itself), `failed` / `stopped` its last turn failed or was stopped,
 * `merging` its merge was decided and is under way (or being looked at), `not-merged` the look after it found it not in
 * its target (`mergeError`). One reading for lead.ts and lead-board.ts.
 */
export type BranchStand = 'working' | 'back' | 'failed' | 'stopped' | 'merging' | 'not-merged';
export function branchStand(job: Pick<Job, 'approved' | 'mergeError'>, last: { status: string } | undefined): BranchStand {
  if (job.approved) return job.mergeError ? 'not-merged' : 'merging';
  return last?.status === 'done' ? 'back' : last?.status === 'failed' ? 'failed' : last?.status === 'cancelled' ? 'stopped' : 'working';
}

/** What the first turn of a job is told before the user's own words. `continued`: the conversation was already going when the job started. */
export function preamble(job: Job, continued = false): string {
  const delivery = delivers(job);
  const into = job.baseBranch || '用户说的那个分支（开分支时 ' + ROOT + ' 没有检出分支，合之前先问清楚）';
  return [
    (continued ? '从现在起，这件事换到一个独立的工作目录里做：' : '你在一个独立的工作目录里做这件事：') + job.directory + '（git 分支 ' + job.branch
      + (delivery ? '，从 ' + job.baseBranch + ' 分支的提交 ' + job.base.slice(0, 12) + ' 分出来' + (job.checkout && job.checkout !== job.baseBranch ? '；' + ROOT + ' 现在检出的是 ' + job.checkout + '，和这件事无关' : '') + '）。'
        : '，从 ' + ROOT + (job.baseBranch ? ' 的 ' + job.baseBranch + ' 分支' : ' ') + '现在的提交分出来）。'),
    ...(delivery ? ['- 交付目标是 ' + job.target + ' 分支：做完后合并进那里（合并由任务决定，不是你）。'] : []),
    ...(continued ? ['- 前面对话里说过的需求和定下的做法都算数。'] : []),
    ...(job.dirtyAtStart ? ['- ' + ROOT + ' 里还没提交的改动不在这个目录里；这件事要用到它们的话，先告诉我。'] : []),
    ...(job.base ? ['- 起点提交是 ' + job.base + '：全部改动就是 `git diff ' + job.base + '`。'] : []),
    '- 只改这个目录里的文件；不要改 ' + ROOT + ' 下的其他位置，不要切换分支。',
    '- 这个目录是新建的，依赖还没有装；要跑测试就先自己装。',
    ...(delivery ? [
      '- 要入库的改动提交到分支 ' + job.branch + '；截图、日志、临时脚本这类验证记录不要提交，要交给用户看的用 CF_SEND 发出来（它们会归档到任务里）。',
      '- 只提交到分支，不要合并、不要推送：合不合由任务定。交回前自检并附实际验证结果与未覆盖项。',
    ] : [
      job.baseBranch
        ? '- 用户让你合并，就把分支合进 ' + into + '（普通的 git merge），合完调 CoderFleet 的工具 close_branch（how: merged）；用户让你丢掉，就调 close_branch（how: drop）。'
        : '- 用户让你合并，就把分支合进 ' + into + '（普通的 git merge），合完调 CoderFleet 的工具 close_branch（how: drop）收掉分支（没有起点分支，认不出合进了哪里）；用户让你丢掉，也调 close_branch（how: drop）。',
      '- 用户没说合并或丢掉，就别自己合，也别推送。',
    ]),
    '', '要做的事：', '',
  ].join('\n');
}

/**
 * What a delivery job's agent is told once its merge was decided: exactly that commit, into exactly that target. Where it
 * goes is not its call; nothing of the worktree is committed now (what was not committed is evidence, archived, not merged).
 */
export function deliveryPrompt(job: Job, binding: Binding): string {
  const target = binding.target;
  return [
    '合并已经确认：把分支 ' + job.branch + ' 的提交 ' + binding.head + ' 合并进 ' + target + ' 分支。前面「不要合并」的要求到此为止，其余照旧。',
    '- 合并的就是这一个提交：用 `git merge --no-ff ' + binding.head + '`，不要先在工作目录里再提交什么；工作目录里没提交的截图、脚本是验证记录，不入库，留着就行。',
    '- 目标只能是 ' + target + '：在检出了 ' + target + ' 的那个目录里合并；没有目录检出它，就用 `git worktree add` 把它临时检出到 ' + ROOT + '/' + WORK + '/merge-' + job.id + '，合并后删掉这个临时目录。不要替我切换 ' + ROOT + ' 的分支，不要动别人没提交的改动，不要合进别的分支，不要推送。',
    '- 有冲突就解决并确认改动仍然正确；解决不了，或者 ' + target + ' 现在合并不了，就停下告诉我原因，不要改合到别处。',
    '- 不要自己删除这个工作目录和分支 ' + job.branch + '：确认它已经合并进 ' + target + ' 后，它们会被自动清理。',
    '- 最后用一两句话告诉我：合并进了 ' + target + '（合并后的提交号），或者为什么还没有合并。',
  ].join('\n');
}

/**
 * What a non-branch conversation is told when the user chooses to commit its changes before finishing a task:
 * commit only this task's work locally on the current branch, leave unrelated changes untouched, and never push.
 */
export function commitPrompt(title: string, changes: WorkspaceChanges, note = ''): string {
  const where = changes.branch
    ? '当前分支 ' + changes.branch + (changes.hasHead ? '' : '（仓库尚无初始提交）')
    : '当前分离的 HEAD（没有检出分支）';
  const sample = [...changes.tracked, ...changes.untracked].slice(0, 12);
  const listed = sample.length ? '当前检测到共 ' + changes.total + ' 处未提交改动（含：' + sample.join('、') + (changes.total > sample.length ? ' 等' : '') + '）。' : '';
  const extra = note.trim();
  return [
    '任务「' + title + '」已确认，请把本次任务在项目目录里的改动提交到' + where + '。',
    '- 先用 `git status` 和 `git diff` 核对工作区改动。' + listed,
    '- 只暂存并提交属于本次任务的改动；如果工作目录里有其他无关改动、临时文件、截图、日志或敏感文件（如 `.env`、密钥），不要提交，保留原样并在回复里说明。',
    changes.branch
      ? '- 只做本地 `git commit`，写清准确的提交说明；不要 `git push`，不要切换或合并分支，不要执行 `git clean` 或丢弃别人的修改。'
      : '- 当前处于分离的 HEAD：不要擅自切换分支或丢失提交；确认如何提交不清楚时先停下问我，不要 `git push`，不要执行 `git clean` 或丢弃别人的修改。',
    '- 如果 pre-commit hook 或格式检查失败，在本次任务范围内能安全修复的修完再提交；解决不了就停下说明原因。',
    ...(extra ? ['- 用户补充要求：' + extra] : []),
    '- 完成后用一两句话告诉我：提交到了哪个分支、commit 号是多少、提交了哪些文件，以及是否留有未提交的无关文件。',
  ].join('\n');
}

/** What the first turn after a closed job is told: its directory is gone, the work goes on in the project's. */
export function closedNote(job: Job): string {
  return [
    (job.state === 'merged' ? '前面那件事已经收尾' + (job.mergedInto ? '，改动合并进了 ' + job.mergedInto + ' 分支' : '（没有要合并的改动）') : '前面那件事的分支已经丢掉')
      + '：工作目录 ' + job.directory + ' 和分支 ' + job.branch + ' 已经删除。',
    '接下来回到 ' + ROOT + ' 里做；前面「只改那个工作目录」「不要合并或推送」的要求不再适用，其余照旧。',
    '', '',
  ].join('\n');
}

/** `git diff --numstat`, a `---` line, then `git diff --name-status` of the same: the files, each with its counts and kind. */
function countChanges(lines: readonly string[]): Changes {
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

export class JobError extends Error {}
/** Thrown when a delivery target cannot be told without the user: the checkout differs from the known main line and nothing is configured. */
export class TargetQuestion extends JobError {
  public constructor(public readonly checkout: string, public readonly main: string) {
    super('交付目标不明：项目现在检出的是 ' + (checkout || '分离的 HEAD') + '，' + (main ? '已知主线是 ' + main : '认不出主线（没有 main/master/trunk，也没有 origin/HEAD），仓库里不止一个分支') + '，项目也没有配置默认集成分支（MERGE_BRANCH）。'
      + '先问用户合到哪个分支' + (main || checkout ? '（' + [main, checkout].filter(Boolean).join(' 还是 ') + (main ? '' : ' 还是别的') + '）' : '') + '，再带上 target 派活');
  }
}

export class Jobs {
  public site?: <T>(p:WorkspaceProject,action:string,data:Record<string,unknown>)=>Promise<T>;
  private remote(p:WorkspaceProject){
    if ((p.record.HOST??'local')==='local') return false;
    if (!this.site) throw new JobError('执行机不可用');
    return true;
  }

  // No arbitrary exec operation crosses the wire. Even the shell scripts for
  // constructing a worktree or inspecting a scratch index live on the site.
  public async onSite(p:WorkspaceProject,action:string,data:Record<string,unknown>) {
    const job=data.job as Job|undefined;
    if(job && (job.projectId!==p.name || job.projectUid!==p.record.UID ||
        !/^[\w-]+$/.test(job.id) || job.directory!==ROOT+'/'+WORK+'/'+job.id)) throw new JobError('工作目录不匹配');
    switch(action){
      case 'support': return this.support(p);
      case 'prepare': return this.prepare(p,job!,text(data.requested));
      case 'facts': return this.facts(p,job!,text(data.into));
      case 'cleanup': return this.remove(p,job!,data.keepBranch===true);
      case 'workspace': return this.workspaceChanges(p);
      case 'snapshot': return this.snapshot(p,job!);
      case 'untouched': return this.untouched(p,job!);
      case 'changes': return this.changes(p,job!);
      case 'candidate': return this.candidate(p,job!);
      case 'query': {
        const args=data.args as string[];
        const directory=text(data.directory);
        if(!Array.isArray(args) || !['rev-parse','reflog','symbolic-ref','for-each-ref','merge-base','status','rev-list','diff','branch','config'].includes(args[0]??'')
          || directory!==ROOT && !(directory.startsWith(ROOT+'/'+WORK+'/') && /^[\w-]+$/.test(directory.slice((ROOT+'/'+WORK+'/').length))))
          throw new JobError('不支持的 Git 查询');
        if(args[0]==='branch' || args[0]==='config' && args.join(' ')!=='config user.email') throw new JobError('不支持的 Git 查询');
        return this.git(p,directory,...args);
      }
      default: throw new JobError('不支持的分支操作');
    }
  }

  private readonly path: string;

  public constructor(stateDirectory: string, private readonly dockerPath: string) {
    mkdirSync(stateDirectory, { recursive: true });
    this.path = join(stateDirectory, 'jobs.json');
  }

  // ── Records ──────────────────────────────────────────

  // The board looks up many branches synchronously. Parse each file generation once.
  // Atomic replacements change inode even when the timestamp and length match.
  private cached?: { key: string; jobs: Record<string, Job> };

  private read(): Record<string, Job> {
    try {
      const stat = statSync(this.path, { bigint: true });
      const key = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
      if (this.cached?.key === key) return this.cached.jobs;
      const raw = record(JSON.parse(readFileSync(this.path, 'utf8')));
      const jobs = Object.fromEntries(Object.entries(raw).filter(([, value]) => text(record(value).id)).map(([key, value]) => [key, migrate(record(value))])) as unknown as Record<string, Job>;
      this.cached = { key, jobs };
      return jobs;
    } catch {
      this.cached = undefined;
      return {};
    }
  }

  /** Summary only, without copying branch diffs into each conversation list. */
  public states(): Map<string, JobState> {
    const states = new Map<string, JobState>();
    for (const [id, job] of Object.entries(this.read())) if (id === job.conversationId) states.set(id, job.state);
    return states;
  }

  /** One synchronous read-modify-write (no await between load and save). */
  public onChange?: () => void;
  private update<T>(change: (all: Record<string, Job>) => T): T {
    const all = this.read();
    // Transfer ownership before mutation, even if change or the save throws.
    this.cached = undefined;
    const result = change(all);
    atomicJSON(this.path, all);
    this.onChange?.();
    return result;
  }

  // A conversation's current job is stored under the conversation's ID, its earlier (closed)
  // ones under `<conversation>:<job>`.

  /** The current job of every conversation, newest first. */
  public list(): Job[] {
    return Object.entries(this.read()).filter(([key, job]) => key === job.conversationId).map(([, job]) => structuredClone(job))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  /** The conversation's current job: the one being done, or the last one closed. */
  public get(conversationId: string): Job | undefined { const job = this.read()[conversationId]; return job && structuredClone(job); }

  /** The closed jobs the conversation had before its current one, oldest first. */
  public earlier(conversationId: string): Job[] {
    return Object.entries(this.read()).filter(([key, job]) => key !== conversationId && job.conversationId === conversationId).map(([, job]) => structuredClone(job))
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
          !open(job) || job.approved || all[to])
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
    if(this.remote(project)) throw new JobError('该操作必须在执行机进行');
    try {
      const { stdout } = await run(this.dockerPath, ['exec', project.container, ...argv], { timeout, maxBuffer: 8_000_000 });
      return stdout;
    } catch (error) {
      const output = (text(record(error).stderr) + '\n' + text(record(error).stdout)).trim();
      throw new JobError(output.split('\n').slice(-12).join('\n') || 'git 命令失败');
    }
  }

  private git(project: WorkspaceProject, directory: string, ...args: string[]): Promise<string> {
    if(this.remote(project)) return this.site!(project,'query',{directory,args});
    return this.exec(project, ['git', '-c', 'safe.directory=*', '-c', 'core.quotepath=false', '-C', directory, ...args]);
  }

  /** Commits need an author; a repository without one gets CoderFleet's. */
  private async identity(project: WorkspaceProject): Promise<string[]> {
    try { if ((await this.git(project, ROOT, 'config', 'user.email')).trim()) return []; } catch { /* not set */ }
    return ['-c', 'user.name=CoderFleet', '-c', 'user.email=coderfleet@localhost'];
  }

  /** Whether a job can start in this project, and why not. */
  public async support(project: WorkspaceProject): Promise<{ supported: boolean; reason: string }> {
    if(this.remote(project)) return this.site!(project,'support',{});
    const no = (reason: string) => ({ supported: false, reason });
    // Branch turns run in auto mode even when the user did not select it (server.ts startTurn).
    if (!AUTO_KEEPS_FIXED_RULES.has(project.account.type)) return no('这个账号不支持在独立分支上自动执行');
    try { await assertContainer(this.dockerPath, project); } catch { return no('项目容器没有运行'); }
    let prefix = '';
    try { prefix = (await this.git(project, ROOT, 'rev-parse', '--show-prefix')).trim(); }
    catch { return no('项目不是 git 仓库，或它的 .git 在容器里访问不到'); }
    if (prefix) return no('项目目录不是 git 仓库的根目录');
    try { await this.git(project, ROOT, 'rev-parse', '--verify', '--quiet', 'HEAD'); }
    catch { return no('仓库还没有任何提交'); }
    return { supported: true, reason: '' };
  }

  /** Whether the repository has the local branch. */
  private async hasBranch(project: WorkspaceProject, name: string): Promise<boolean> {
    if (!name || !/^[\w./-]+$/.test(name) || name.startsWith('-') || name.includes('..')) return false;
    try { await this.git(project, ROOT, 'rev-parse', '--verify', '--quiet', 'refs/heads/' + name); return true; } catch { return false; }
  }

  /**
   * The project's known main line: the branch origin/HEAD names, else the first of main, master, trunk it has ('' when none).
   */
  private async mainLine(project: WorkspaceProject): Promise<string> {
    try {
      const named = (await this.git(project, ROOT, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')).trim().replace(/^origin\//, '');
      if (await this.hasBranch(project, named)) return named;
    } catch { /* no origin/HEAD */ }
    for (const name of ['main', 'master', 'trunk']) if (await this.hasBranch(project, name)) return name;
    return '';
  }

  /**
   * Where 领航's work in this project delivers to (统一交付), never guessed from the checkout: the target the user named
   * (`requested`), else the project's configured default integration branch (MERGE_BRANCH in projects.conf), else the known
   * main line when it is what the project has checked out, or the checked-out branch when no main line is known. A checkout
   * that differs from the known main line, with nothing configured, is the user's question (`TargetQuestion`).
   */
  /** Where branch [name] stands now ('' when it does not exist). */
  public async tip(project: WorkspaceProject, name: string): Promise<string> {
    try { return (await this.git(project, ROOT, 'rev-parse', '--verify', 'refs/heads/' + name)).trim(); } catch { return ''; }
  }

  public async resolveTarget(project: WorkspaceProject, requested = ''): Promise<{ target: string; from: TargetFrom; checkout: string; main: string }> {
    let checkout = '';
    try { checkout = (await this.git(project, ROOT, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(); } catch { /* read below as detached */ }
    if (checkout === 'HEAD') checkout = '';
    const main = await this.mainLine(project);
    const wanted = requested.trim();
    if (wanted) {
      if (!await this.hasBranch(project, wanted)) throw new JobError('仓库里没有分支 ' + wanted + '：交付目标要是一个已有的本地分支');
      return { target: wanted, from: 'user', checkout, main };
    }
    const configured = (project.record.MERGE_BRANCH ?? '').trim();
    if (configured) {
      if (!await this.hasBranch(project, configured)) throw new JobError('项目配置的默认集成分支 ' + configured + ' 在仓库里不存在：改配置，或指定交付目标');
      return { target: configured, from: 'project', checkout, main };
    }
    if (main && checkout === main) return { target: main, from: 'main', checkout, main };
    // No main line known: the checkout only when it is the one branch there is; otherwise that would be a guess from the checkout.
    if (!main && checkout && (await this.git(project, ROOT, 'for-each-ref', '--format=%(refname)', 'refs/heads/')).split('\n').filter(Boolean).length === 1) return { target: checkout, from: 'only', checkout, main };
    throw new TargetQuestion(checkout, main);
  }

  /**
   * Creates the record, then its worktree and branch: from the project's HEAD, or, for 领航's work (`owner`), from the tip of
   * the target it delivers to (`resolveTarget`, `requested` the user's), so that what lands there is the work and nothing else.
   */
  public async start(project: WorkspaceProject, conversationId: string, id: string, title: string, owner?: TaskWork, requested = ''): Promise<Job> {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
    const branch = 'cf/' + (slug ? slug + '-' + id.slice(0, 4) : id);
    const now = new Date().toISOString();
    const draft: Job = {
      id, conversationId, owner, projectUid:project.record.UID, hostId:project.record.HOST??"local", projectId: project.name, title: title.replace(/\s+/g, ' ').slice(0, 80), branch, directory: ROOT + '/' + WORK + '/' + id,
      base: '', baseBranch: '', dirtyAtStart: false, state: 'open', createdAt: now, updatedAt: now,
    };
    this.update(all => {
      const last = all[conversationId];
      if (last && open(last)) throw new JobError('这个对话已经有一件在做的事');
      if (last) all[conversationId + ':' + last.id] = last;
      all[conversationId] = draft;
    });
    try {
      const fields=await this.prepare(project,draft,requested);
      return this.patch(conversationId,['open'],fields) as Job;
    } catch (error) {
      if(this.remote(project) && error instanceof Uncertain) throw error;
      await this.remove(project, draft).catch(() => undefined);
      this.forget(conversationId);
      throw error;
    }
  }

  private async prepare(project:WorkspaceProject,draft:Job,requested:string):Promise<Partial<Job>> {
    const {owner,branch}=draft;
    if(this.remote(project)) return this.site!(project,'prepare',{job:draft,requested});
      const delivery = owner ? await this.resolveTarget(project, requested) : undefined;
      const base = (await this.git(project, ROOT, 'rev-parse', delivery ? 'refs/heads/' + delivery.target : 'HEAD')).trim();
      const baseBranch = delivery ? delivery.target : (await this.git(project, ROOT, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();
      // The shared exclude file: work directories, uploads and task files never show as changes.
      const exclude = EXCLUDED.map(line => 'grep -qxF ' + quote(line) + ' "$f" 2>/dev/null || echo ' + quote(line) + ' >> "$f"').join('; ');
      await this.exec(project, ['bash', '-c', 'set -e; cd ' + quote(ROOT) + '; d=$(git -c safe.directory=\'*\' rev-parse --git-common-dir); mkdir -p "$d/info"; f="$d/info/exclude"; ' + exclude]);
      const dirty = (await this.git(project, ROOT, 'status', '--porcelain')).trim() !== '';
      await this.git(project, ROOT, 'worktree', 'add', '-b', branch, draft.directory, base);
      // Attachments are resolved under the turn's directory; they live in the project's.
      await this.exec(project, ['ln', '-sfn', ROOT + '/.coderfleet-uploads', draft.directory + '/.coderfleet-uploads']);
      return { base, baseBranch: baseBranch === 'HEAD' ? '' : baseBranch, dirtyAtStart: dirty,
        ...(delivery ? { target: delivery.target, targetFrom: delivery.from, checkout: delivery.checkout } : {}) };
  }

  /** Runs `commands` on a scratch index holding the worktree as it stands (`tracked`: only the files git knows, untracked ones left out). */
  private async withSnapshot(project: WorkspaceProject, job: Job, commands: string[], tracked = false): Promise<string> {
    const script = [
      'set -e', 'cd ' + quote(job.directory), 'g() { git -c safe.directory=\'*\' -c core.quotepath=false "$@"; }',
      'tmp=$(mktemp -d)', 'trap \'rm -f "$tmp/index" "$tmp/index.lock"; rmdir "$tmp"\' EXIT',
      'export GIT_INDEX_FILE="$tmp/index"', 'g read-tree HEAD', tracked ? 'g add -u' : 'g add -A', ...commands,
    ].join('\n');
    return this.exec(project, ['bash', '-c', script]);
  }

  /**
   * The worktree's tracked files as a tree, committed or not: what a review is bound to with the commit. Untracked files (a
   * reviewer's test output, screenshots) never land, so they do not make another version.
   */
  public async snapshot(project: WorkspaceProject, job: Job):Promise<string> {
    if(this.remote(project)) return this.site!(project,'snapshot',{job});
    return (await this.withSnapshot(project, job, ['g write-tree'], true)).trim();
  }

  /** Even ignored leftovers, a detached checkout, or an empty commit rule out an unused retry. */
  public async untouched(project: WorkspaceProject, job: Job): Promise<boolean> {
    if(this.remote(project)) return this.site!(project,'untouched',{job});
    if (!open(job) || !job.base || job.approved || job.candidate) return false;
    const read = (...args: string[]) => this.git(project, job.directory, '--no-optional-locks', ...args);
    if ((await read('symbolic-ref', 'HEAD')).trim() !== 'refs/heads/' + job.branch ||
        (await read('rev-parse', 'HEAD')).trim() !== job.base) return false;
    const status = await read('status', '--porcelain', '-z', '--untracked-files=all', '--ignored', '--ignore-submodules=none');
    if (!status) return true;
    // start() creates this one ignored symlink. A replacement, even an ignored file, belongs to the user.
    if (status !== '!! .coderfleet-uploads\0') return false;
    const result = await this.exec(project, ['bash', '-c',
      'if [ -L "$1" ] && [ "$(readlink "$1"; echo .)" = "$(printf "%s\\n." "$2")" ]; then echo same; fi',
      '_', job.directory + '/.coderfleet-uploads', ROOT + '/.coderfleet-uploads']);
    return result.trim() === 'same';
  }

  /** Everything the worktree differs from its base by, committed or not (the index is left alone). */
  public async changes(project: WorkspaceProject, job: Job): Promise<Changes> {
    if(this.remote(project)) return this.site!(project,'changes',{job});
    if (!open(job)) return job.merged ?? { files: [], added: 0, removed: 0 };
    const lines = (await this.withSnapshot(project, job, [
      'g diff --cached --no-renames --numstat ' + quote(job.base),
      'echo ---', 'g diff --cached --no-renames --name-status ' + quote(job.base),
    ])).split('\n');
    return countChanges(lines);
  }

  /**
   * Uncommitted changes in the project's main workspace directory (non-branch tasks).
   * Returns undefined when the container is not running or the project directory is not a git repository root.
   */
  public async workspaceChanges(project: WorkspaceProject): Promise<WorkspaceChanges | undefined> {
    if(this.remote(project)) return this.site!(project,'workspace',{});
    try { await assertContainer(this.dockerPath, project); } catch { return undefined; }
    let out = '';
    try {
      out = await this.exec(project, ['bash', '-c',
        'cd ' + quote(ROOT) + ' || exit 3; g() { git -c safe.directory=\'*\' -c core.quotepath=false "$@"; }; '
        + 'prefix=$(g rev-parse --show-prefix 2>/dev/null) || exit 4; [ -z "$prefix" ] || exit 5; '
        + 'b=$(g symbolic-ref --quiet --short HEAD 2>/dev/null || true); echo "$b"; '
        + 'if g rev-parse --verify --quiet HEAD >/dev/null 2>&1; then echo yes; else echo no; fi; '
        + 'g status --porcelain --untracked-files=all || exit 6']);
    } catch { return undefined; }
    const [branch = '', hasHead = '', ...lines] = out.split('\n');
    const tracked: string[] = [];
    const untracked: string[] = [];
    for (const raw of lines) {
      if (!raw || raw.length < 4) continue;
      const code = raw.slice(0, 2);
      const file = raw.slice(3).trim();
      if (!file || isInternalPath(file)) continue;
      if (code === '??') untracked.push(file);
      else tracked.push(file);
    }
    tracked.sort();
    untracked.sort();
    return { branch: branch.trim(), hasHead: hasHead.trim() === 'yes', tracked, untracked, total: tracked.length + untracked.length };
  }

  /**
   * A delivery job's candidate as it stands now (`Candidate`): read from git in its worktree, nothing changed. The range is
   * the committed diff from where the branch meets its target; untracked files are `loose`, other uncommitted ones `pending`.
   */
  public async candidate(project: WorkspaceProject, job: Job): Promise<Candidate> {
    if(this.remote(project)) return this.site!(project,'candidate',{job});
    if (!open(job) || !job.target) throw new JobError('这份工作没有交付目标');
    const head = (await this.git(project, job.directory, 'rev-parse', 'HEAD')).trim();
    const tree = await this.snapshot(project, job);
    const mergeBase = (await this.git(project, job.directory, 'merge-base', 'refs/heads/' + job.target, head)).trim();
    const landing = await this.range(project, job.directory, mergeBase, head);
    const status = (await this.git(project, job.directory, 'status', '--porcelain', '--untracked-files=all')).split('\n').filter(line => line.trim());
    const loose = status.filter(line => line.startsWith('??')).map(line => line.slice(3).trim()).sort();
    const pending = status.filter(line => !line.startsWith('??')).map(line => line.slice(3).trim()).sort();
    const facts = { target: job.target, head, mergeBase, landing, loose, pending };
    return { ...facts, tree, key: candidateKey(facts), at: new Date().toISOString() };
  }

  /** The committed changes between two commits, as `changes` counts them. */
  private async range(project: WorkspaceProject, directory: string, from: string, to: string): Promise<Changes> {
    if (from === to) return { files: [], added: 0, removed: 0 };
    const lines = (await this.exec(project, ['bash', '-c', 'cd ' + quote(directory) + ' && g() { git -c safe.directory=\'*\' -c core.quotepath=false "$@"; }; '
      + 'g diff --no-renames --numstat ' + quote(from) + ' ' + quote(to) + ' && echo --- && g diff --no-renames --name-status ' + quote(from) + ' ' + quote(to)])).split('\n');
    return countChanges(lines);
  }

  /** Removes the worktree, its registration and (unless `keepBranch`) the branch. */
  private async remove(project: WorkspaceProject, job: Job, keepBranch = false): Promise<void> {
    if(this.remote(project)) return this.site!(project,'cleanup',{job,keepBranch});
    await this.git(project, ROOT, 'worktree', 'remove', '--force', job.directory).catch(() => undefined);
    await this.exec(project, ['rm', '-rf', job.directory]).catch(() => undefined);
    // Only this worktree's own registration: `git worktree prune` would also drop every worktree
    // made outside the container, whose path does not exist in here.
    await this.exec(project, ['bash', '-c', 'cd ' + quote(ROOT) + ' && d=$(git -c safe.directory=\'*\' rev-parse --git-common-dir) && for f in "$d"/worktrees/*/gitdir; do '
      + 'if [ "$(cat "$f" 2>/dev/null)" = ' + quote(job.directory + '/.git') + ' ]; then rm -rf "$(dirname "$f")"; fi; done']).catch(() => undefined);
    if (!keepBranch) await this.git(project, ROOT, 'branch', '-D', job.branch).catch(() => undefined);
  }

  /**
   * Where the branch stands in git now: its tip ('' only when git says the ref is missing), whether its worktree is there, the
   * branch checked out in that worktree ('' when detached), whether its tip has commits `into` lacks, what is left uncommitted.
   * Any other failure of git throws (and changes nothing).
   */
  private async facts(project: WorkspaceProject, job: Job, into: string): Promise<{ tip: string; directory: boolean; head: string; ahead: boolean; left: string[] }> {
    if(this.remote(project)) return this.site!(project,'facts',{job,into});
    const out = await this.exec(project, ['bash', '-c', 'cd ' + quote(ROOT) + ' || exit 3; g() { git -c safe.directory=\'*\' -c core.quotepath=false "$@"; }; '
      // (rev-parse --verify --quiet: 1 when the ref is missing, 128 when git itself fails; symbolic-ref -q: 1 when detached.)
      + 'tip=$(g rev-parse --verify --quiet ' + quote('refs/heads/' + job.branch) + '); rc=$?; [ $rc -le 1 ] || exit $rc; echo "$tip"; '
      + 'n=0; if [ -n "$tip" ] && [ -n ' + quote(into) + ' ] && g rev-parse --verify --quiet ' + quote('refs/heads/' + into) + ' >/dev/null; then n=$(g rev-list --count "$tip" --not ' + quote('refs/heads/' + into) + ') || exit 4; fi; echo "$n"; '
      + 'if [ -d ' + quote(job.directory) + ' ]; then echo yes; cd ' + quote(job.directory) + ' || exit 5; '
      + 'h=$(g symbolic-ref -q --short HEAD); rc=$?; [ $rc -le 1 ] || exit $rc; echo "$h"; g status --porcelain --untracked-files=all || exit 6; else echo no; echo; fi']);
    const [tip = '', ahead = '', directory = '', head = '', ...left] = out.split('\n');
    return { tip: tip.trim(), ahead: Number(ahead.trim()) > 0, directory: directory.trim() === 'yes', head: head.trim(), left: left.map(line => line.trim()).filter(Boolean) };
  }

  /**
   * A worktree still there whose branch ref is missing: the branch was renamed in it (`git branch -m`, its reflog says so) and
   * the job follows it (the job, with its new branch); anything else (detached, another branch checked out there, the branch
   * deleted) is unclear: why, and the job stays open with everything in it. Never a reason to remove the worktree.
   */
  private async lost(project: WorkspaceProject, job: Job, head: string): Promise<Job | string> {
    if (head && head !== job.branch) {
      const log = await this.git(project, ROOT, 'reflog', 'show', '--format=%gs', 'refs/heads/' + head).catch(() => '');
      if (log.split('\n').some(line => line.trim() === 'Branch: renamed refs/heads/' + job.branch + ' to refs/heads/' + head))
        return this.patch(job.conversationId, ['open'], { branch: head }) ?? '这个分支刚刚变了';
    }
    return '分支 ' + job.branch + ' 不在了，可工作目录 ' + job.directory + ' 还在（' + (head ? '那里检出的是 ' + head : '那里是分离的 HEAD') + '）：'
      + '认不出这份工作现在在哪个分支上，先留着不动。要接着用就在那个目录里 `git switch -c ' + job.branch + '`；不要了就用 close_branch（how: drop）';
  }

  /**
   * Whether the branch's work is in `into`: it made commits of its own (seen ahead of `into` before, `ahead`; or its reflog
   * records commits made on it that are still in its history) and its tip is there. A branch whose tip only moved to commits
   * `into` already had (fast-forwarded to it) did no work there; one started without a branch checked out (`into` '') cannot
   * be told merged by the facts. The branch it went into, or why not (`why`).
   */
  private async landed(project: WorkspaceProject, job: Job, tip: string, into: string): Promise<{ into: string } | { why: string }> {
    if (!into) return { why: '开分支时 ' + ROOT + ' 没有检出分支，认不出分支 ' + job.branch + ' 该合进哪里' };
    if (!tip || tip === job.base) return { why: '分支 ' + job.branch + ' 上没有提交，没有东西合进去' };
    try { await this.git(project, ROOT, 'merge-base', '--is-ancestor', tip, 'refs/heads/' + into); }
    catch { return { why: '分支 ' + job.branch + ' 的提交 ' + tip.slice(0, 12) + ' 还不在 ' + into + ' 里' }; }
    if (!job.ahead && !(await this.madeHere(project, job, tip))) return { why: '分支 ' + job.branch + ' 上没有它自己做的提交（它现在的提交本来就在 ' + into + ' 里）' };
    return { into };
  }

  /** Whether the branch's reflog records a commit made on it that is still in its history since its start (false when git cannot tell). */
  private async madeHere(project: WorkspaceProject, job: Job, tip: string): Promise<boolean> {
    try {
      const since = new Set((await this.git(project, ROOT, 'rev-list', tip, '^' + job.base)).split('\n').map(line => line.trim()).filter(Boolean));
      return (await this.git(project, ROOT, 'reflog', 'show', '--format=%H %gs', 'refs/heads/' + job.branch)).split('\n')
        .some(line => /^[0-9a-f]+ commit( \(amend\))?:/.test(line.trim()) && since.has(line.trim().split(' ')[0] as string));
    } catch { return false; }
  }

  /** What is left uncommitted, as the user reads it ('' when nothing). `tracked`: only changed files git knows (untracked ones are evidence). */
  private static uncommitted(left: readonly string[], tracked: boolean): string {
    const lines = tracked ? left.filter(line => !line.startsWith('??')) : left;
    return lines.length ? '工作目录里还有没提交的东西：' + lines.slice(0, 5).map(line => line.replace(/^\?\?\s+/, '（没加进 git）').replace(/^[A-Z]+\s+/, '')).join('、') + (lines.length > 5 ? ' 等 ' + lines.length + ' 项' : '') : '';
  }

  /** Lost worktrees already reported in the log (once per job). */
  private readonly reported = new Set<string>();
  /**
   * Closes an open job by the facts, when they say so; called after each turn of its conversation and once a minute (never
   * while a turn of it runs). Its worktree gone: `dropped` (its branch, if still there, is kept). Its branch ref missing with
   * the worktree there: followed when it was renamed, else left open (`lost`). Its own commits in its target (领航's: the
   * target it recorded; manual: the branch checked out when it started) with nothing left uncommitted: `merged`, its worktree
   * and branch removed (a delivery job's evidence archived first). A delivery job whose merge was decided counts only as
   * `finishDelivery` says; when it does not, `mergeError` says why. Undefined when nothing closed or git could not be read.
   */
  public async settle(project: WorkspaceProject, job: Job): Promise<Job | undefined> {
    // (Still being started: no base yet, its worktree not made. Not gone.)
    if (!open(job) || !job.base) return undefined;
    const into = delivers(job) ? job.target as string : job.baseBranch;
    let facts: Awaited<ReturnType<Jobs['facts']>>;
    try { facts = await this.facts(project, job, into); } catch { return undefined; }
    if (!facts.directory) {
      await this.remove(project, job, Boolean(facts.tip));
      return this.patch(job.conversationId, ['open'], { state: 'dropped', mergeError: undefined, closedAt: new Date().toISOString() });
    }
    if (!facts.tip) {
      const found = await this.lost(project, job, facts.head);
      if (typeof found !== 'string') return undefined;
      if (!this.reported.has(job.id)) { this.reported.add(job.id); console.error('Branch kept open:', job.conversationId, found); }
      return undefined;
    }
    // Its own commits seen ahead of its target: remembered, so that once its tip is in the target it counts as merged.
    if (facts.ahead && !job.ahead) job = this.patch(job.conversationId, ['open'], { ahead: true }) ?? job;
    if (delivers(job) && job.approved) {
      const done = await this.finishDelivery(project, job);
      return done.state === 'open' && done.mergeError === job.mergeError ? undefined : done;
    }
    if (Jobs.uncommitted(facts.left, delivers(job))) return undefined;
    let found: { into: string } | { why: string };
    try { found = await this.landed(project, job, facts.tip, into); } catch { return undefined; }
    if ('why' in found) return undefined;
    return this.closeMerged(project, job, found.into, facts.tip);
  }

  /**
   * close_branch, by a conversation's agent on the user's word (manual branches only): `merged` once its own commits are really
   * in the branch it started from and nothing is left uncommitted (the same rule as `settle`), else refused with why; `drop`
   * removes worktree and branch.
   */
  public async closeBranch(project: WorkspaceProject, job: Job, how: 'merged' | 'drop'): Promise<Job> {
    if (!open(job)) throw new JobError('这个分支已经关了');
    if (job.owner) throw new JobError('这个分支是领航任务派的：合不合、关不关由任务定，你只管提交');
    if (how === 'drop') return this.drop(project, job);
    let facts = await this.facts(project, job, job.baseBranch);
    if (!facts.directory) throw new JobError('工作目录已经不在了，过一会儿它会被记成丢掉');
    if (!facts.tip) {
      const found = await this.lost(project, job, facts.head);
      if (typeof found === 'string') throw new JobError(found);
      job = found;
      facts = await this.facts(project, job, job.baseBranch);
    }
    if (facts.ahead && !job.ahead) job = this.patch(job.conversationId, ['open'], { ahead: true }) ?? job;
    const left = Jobs.uncommitted(facts.left, false);
    if (left) throw new JobError(left + '。要的就提交并合并，不要的就删掉，然后再调 close_branch');
    const found = await this.landed(project, job, facts.tip, job.baseBranch);
    if ('why' in found) throw new JobError(found.why + '：' + (job.baseBranch ? '先合进去再调 close_branch（how: merged）；不要这些改动就用 how: drop' : '合好了、或者不要这些改动了，都用 how: drop 收掉分支'));
    const closed = await this.closeMerged(project, job, found.into, facts.tip);
    if (!closed) throw new JobError('这个分支刚刚变了，再看一眼');
    return closed;
  }

  /** Records the job as merged into `into`, archiving a delivery job's evidence first, then removes its worktree and branch. */
  private async closeMerged(project: WorkspaceProject, job: Job, into: string, tip: string): Promise<Job | undefined> {
    const merged = await this.changes(project, job).catch(() => undefined) ?? { files: [], added: 0, removed: 0 };
    let commit = '';
    if (delivers(job)) {
      try { await this.beforeRemove?.(job); }
      catch (error) { return this.patch(job.conversationId, ['open'], { mergeError: '已经合进 ' + into + '，但交付的截图和验证记录没能归档，工作目录先留着：' + (error instanceof Error ? error.message : String(error)) }); }
      commit = await this.tip(project, into);
    }
    await this.remove(project, job);
    return this.patch(job.conversationId, ['open'], {
      state: 'merged', merged, mergedInto: into, mergeError: undefined, closedAt: new Date().toISOString(),
      ...(delivers(job) ? { merge: { target: into, head: tip, commit, landing: merged, at: new Date().toISOString() } } : {}),
    });
  }

  /**
   * A delivery job counts as merged only when the commit its merge was decided on (`approved`) is in its target: in another
   * branch it is not delivered. Tracked changes left uncommitted hold it (they would be lost); untracked files are evidence
   * the decision listed as not landing. What it delivered is archived (`beforeRemove`) before the worktree and branch go.
   * Not merged: it stays open with why in `mergeError`.
   */
  private async finishDelivery(project: WorkspaceProject, job: Job): Promise<Job> {
    const waiting = (mergeError: string): Job => this.patch(job.conversationId, ['open'], { mergeError }) ?? job;
    const target = job.approved?.target ?? job.target as string;
    const head = job.approved?.head ?? job.candidate?.head ?? '';
    let commit = '';
    try {
      const left = (await this.git(project, job.directory, 'status', '--porcelain')).split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('??'));
      if (left.length) return waiting('工作目录里还有改了没提交的文件：' + left.slice(0, 5).map(line => line.replace(/^[A-Z]+\s+/, '')).join('、') + (left.length > 5 ? ' 等 ' + left.length + ' 项' : '') + '。确认过的合并只含提交 ' + head.slice(0, 12) + '，这些改动不在里面。');
      if (!head) return waiting('没有记下确认合并的是哪个提交，要重新核对');
      commit = (await this.git(project, ROOT, 'rev-parse', '--verify', 'refs/heads/' + target)).trim();
      try { await this.git(project, ROOT, 'merge-base', '--is-ancestor', head, commit); }
      catch { return waiting('提交 ' + head.slice(0, 12) + ' 还没有合并进 ' + target + '（合进别的分支不算交付）。'); }
      // Only what was decided came in: its branch did not move on after the decision, and the target gained no commit (merges
      // aside) that is neither the decided work nor already there when it was decided.
      const tip = (await this.git(project, ROOT, 'rev-parse', '--verify', 'refs/heads/' + job.branch)).trim();
      if (tip !== head) return waiting('分支 ' + job.branch + ' 在确认合并之后又有提交（现在在 ' + tip.slice(0, 12) + '），确认的只是 ' + head.slice(0, 12) + '：要重新核对，再给新的合并决定。');
      // What this merge itself brought in (the merge commit whose second parent is the decided commit, on the target's
      // first-parent line since the decision): nothing but the decided work. Other commits that reached the target meanwhile
      // (another task's merge, the user's own) are not this job's doing and do not hold it.
      const merges = (await this.git(project, ROOT, 'rev-list', '--first-parent', '--merges', '--parents', commit, ...(job.approvedTip ? ['^' + job.approvedTip] : ['-n', '200']))).split('\n').filter(Boolean)
        .map(line => line.split(' ')).filter(parts => parts.slice(2).includes(head));
      if (merges.length) {
        const [mergeCommit, first] = merges[merges.length - 1] as [string, string];
        const base = (await this.git(project, ROOT, 'merge-base', first, head)).trim();
        const decided = new Set((await this.git(project, ROOT, 'diff', '--name-only', base, head)).split('\n').filter(Boolean));
        const brought = (await this.git(project, ROOT, 'diff', '--name-only', first, mergeCommit)).split('\n').filter(Boolean);
        const beyond = brought.filter(path => !decided.has(path));
        if (beyond.length) return waiting('合并提交 ' + mergeCommit.slice(0, 12) + ' 带进了确认之外的改动（' + beyond.slice(0, 3).join('、') + (beyond.length > 3 ? ' 等 ' + beyond.length + ' 个' : '') + '）：合进去的和确认的不一致，不算交付，先看一下怎么回事。');
      }
    } catch (error) { return waiting('没能确认有没有合并：' + (error instanceof Error ? error.message : String(error)).split('\n').slice(-2).join(' ')); }
    try { await this.beforeRemove?.(job); }
    catch (error) { return waiting('已经合进 ' + target + '，但交付的截图和验证记录没能归档，工作目录先留着：' + (error instanceof Error ? error.message : String(error))); }
    const landing = job.candidate?.landing ?? { files: [], added: 0, removed: 0 };
    await this.remove(project, job);
    return this.patch(job.conversationId, ['open'], {
      state: 'merged', merged: landing, mergeError: undefined, closedAt: new Date().toISOString(),
      mergedInto: target, merge: { target, head, commit, landing, at: new Date().toISOString() },
    }) ?? job;
  }

  /**
   * Called before a delivery job's worktree is removed (merged or dropped): archives what it delivered. Throwing keeps
   * the worktree (a merged job stays open with why; a drop is refused).
   */
  public beforeRemove?: (job: Job) => Promise<void>;

  /**
   * 只交成果、不入库: a delivery job with nothing to merge is closed as delivered (so is an older 领航 job with nowhere to merge,
   * `migrate`). What it sent is archived first; then its worktree and branch go. Recorded as merged with nothing merged into any branch.
   */
  public async close(project: WorkspaceProject, job: Job): Promise<Job> {
    if (!job.owner) throw new JobError('只有领航派的独立分支工作能这样关掉');
    try { await this.beforeRemove?.(job); }
    catch (error) { throw new JobError('交付的截图和验证记录没能归档，工作目录先留着：' + (error instanceof Error ? error.message : String(error))); }
    await this.remove(project, job);
    const closed = this.patch(job.conversationId, ['open'], { state: 'merged', merged: { files: [], added: 0, removed: 0 },
      mergedInto: '', mergeError: undefined, closedAt: new Date().toISOString() });
    if (!closed) throw new JobError('这个分支已经关了');
    return closed;
  }

  /** Throws the branch away: its worktree and branch are removed (a delivery job's evidence archived first). */
  public async drop(project: WorkspaceProject, job: Job): Promise<Job> {
    if (delivers(job)) {
      try { await this.beforeRemove?.(job); }
      catch (error) { throw new JobError('交付的截图和验证记录没能归档，工作目录先留着：' + (error instanceof Error ? error.message : String(error))); }
    }
    await this.remove(project, job);
    const dropped = this.patch(job.conversationId, ['open'], { state: 'dropped', mergeError: undefined, closedAt: new Date().toISOString() });
    if (!dropped) throw new JobError('这个分支已经关了');
    return dropped;
  }
}

/** Fields of older job files that mean nothing now: an older task board's work, rounds of checks, the job's own review and states. */
const GONE = ['task', 'delivered', 'round', 'phase', 'review', 'reason', 'error', 'accepting', 'reviewSkipped', 'reviewedTree'];
const STATES: Record<string, JobState> = { working: 'open', waiting: 'open', review: 'open', accepted: 'merged', discarded: 'dropped', open: 'open', merged: 'merged', dropped: 'dropped' };
/**
 * A job record as this version reads it: an open one of an older version (`working`, `waiting`, `review`, accepted and still
 * merging) is open, its review and why it waited dropped. A 领航 job without a target (from before 统一交付) stays its task's:
 * it delivers to the branch it started from (`start`), through the task's one merge card like any other; one started without
 * a branch checked out has nowhere to merge, and its task's card offers only to archive and close it (lead.ts `tellJob`).
 */
function migrate(value: Record<string, unknown>): Job {
  const job: Record<string, unknown> = { ...value, state: STATES[text(value.state)] ?? 'open' };
  for (const key of GONE) delete job[key];
  // (A record still being started has no base yet, nor its target: that is not an older job.)
  if (job.owner && !text(job.target) && text(job.base) && text(job.baseBranch))
    Object.assign(job, { target: job.baseBranch, targetFrom: 'start', checkout: text(job.checkout) || job.baseBranch });
  if (!job.approved) delete job.mergeError;
  return job as unknown as Job;
}
