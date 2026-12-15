// A task's archive (统一交付): the files a delivery job's conversation explicitly sent (CF_SEND: screenshots, verification
// records), copied out of its worktree before that worktree is removed, so the task page still opens them on both Apps.
//
// Kept in the backend's own state (<state>/lead/archive/<task>/), outside 领航's home: its 工作间 mounts the home only, so
// nothing an agent runs can change what was archived. Only what was sent and lies inside the job's own worktree is taken
// (no links followed out of it, no directories, nothing past the size limits); the whole worktree is never copied. Every
// file keeps where it came from: the conversation and turn that sent it, the job, its branch and the version (commit and
// tree) it was archived at. What lands in git (入库差异) is counted elsewhere (jobs.ts `Candidate`), never here.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { atomicJSON, record, text } from './state.js';
import { resolveInside } from './files.js';

export interface ArchivedFile {
  /** Where it is in the archive, relative to the archive's root: `<task>/<job>/<path in the worktree>`. */
  readonly file: string;
  readonly name: string;
  /** The path it was sent as, relative to the project (`.coderfleet-work/<job>/…`). */
  readonly source: string;
  readonly conversation: string; readonly turn: string;
  readonly job: string; readonly branch: string; readonly head: string; readonly tree: string;
  readonly size: number; readonly sha256: string; readonly at: string;
}
/** A file the archive did not take, and why (outside the worktree, a link, too big, gone). */
export interface Skipped { readonly source: string; readonly why: string }

export const ARCHIVE_FILE_MAX = 50 * 1024 * 1024;
export const ARCHIVE_JOB_MAX = 200 * 1024 * 1024;
export const ARCHIVE_FILES_MAX = 40;
const plainId = (id: string): boolean => /^[\w-]{1,80}$/.test(id);

export const archiveRoot = (leadDirectory: string): string => join(leadDirectory, 'archive');

/** The archive of a task, oldest first ([] when it has none). */
export function archived(root: string, taskId: string): ArchivedFile[] {
  if (!plainId(taskId)) return [];
  try {
    const raw: unknown = JSON.parse(readFileSync(join(root, taskId, 'manifest.json'), 'utf8'));
    return Array.isArray(raw) ? raw.map(record).filter(item => text(item.file) && text(item.source)) as unknown as ArchivedFile[] : [];
  } catch { return []; }
}

/**
 * Archives what a job's conversation sent from inside its worktree: `worktree` is that directory on this machine, `sent`
 * the files as the turns named them (relative to the project). A file already archived for the same turn and content is
 * not copied again. Answers what was taken and what was not, with why.
 */
export function archiveJob(root: string, input: {
  taskId: string; job: { id: string; branch: string }; head: string; tree: string; worktree: string;
  sent: readonly { path: string; turn: string; conversation: string }[];
}): { archived: ArchivedFile[]; skipped: Skipped[] } {
  if (!plainId(input.taskId) || !plainId(input.job.id)) throw new Error('任务或工作的编号不合法');
  const prefix = '.coderfleet-work/' + input.job.id + '/';
  const skipped: Skipped[] = [];
  const taken: ArchivedFile[] = [];
  const known = archived(root, input.taskId);
  let total = known.filter(item => item.job === input.job.id).reduce((sum, item) => sum + item.size, 0);
  // The worktree as the resolved paths are (a symlinked workspace, e.g. /var → /private/var on macOS, is no escape).
  let home: string;
  try { home = realpathSync(input.worktree); } catch { home = input.worktree; }
  // The latest send of each file: what is on disk now is that version (sent again after a change, the earlier send's
  // content is gone), and the task page names a file by its latest send.
  const latest = new Map<string, (typeof input.sent)[number]>();
  for (const item of input.sent) latest.set(item.path.replace(/^\/workspace\//, '').replace(/^\.\//, ''), item);
  for (const [source, item] of latest) {
    if (!source.startsWith(prefix) || source.includes('\0') || source.split('/').includes('..')) { skipped.push({ source, why: '不在这件活的工作目录里，不归档（原路径照旧能打开）' }); continue; }
    const inside = source.slice(prefix.length);
    let target: string;
    try { target = resolveInside(input.worktree, inside).target; } catch { skipped.push({ source, why: '文件不在了，或指向工作目录外面' }); continue; }
    let stat;
    try { stat = lstatSync(join(input.worktree, inside)); } catch { skipped.push({ source, why: '文件不在了' }); continue; }
    if (stat.isSymbolicLink() || !stat.isFile()) { skipped.push({ source, why: stat.isSymbolicLink() ? '是链接，不跟着归档' : '不是文件' }); continue; }
    if (relative(home, target).startsWith('..')) { skipped.push({ source, why: '指向工作目录外面' }); continue; }
    if (stat.size > ARCHIVE_FILE_MAX) { skipped.push({ source, why: '超过 50 MB，不归档' }); continue; }
    if (taken.length + known.length >= ARCHIVE_FILES_MAX * 4 || taken.filter(file => file.job === input.job.id).length >= ARCHIVE_FILES_MAX) { skipped.push({ source, why: '这件活归档的文件已经够多了' }); continue; }
    const content = readFileSync(target);
    const sha256 = createHash('sha256').update(content).digest('hex');
    if (known.some(file => file.source === source && file.turn === item.turn && file.sha256 === sha256)) continue;
    if (total + content.length > ARCHIVE_JOB_MAX) { skipped.push({ source, why: '这件活归档的总大小超过 200 MB' }); continue; }
    total += content.length;
    // A later version of the same file (sent again after a change) is kept beside the earlier one, under its turn.
    const again = known.some(file => file.source === source) || taken.some(file => file.source === source);
    const file = [input.taskId, input.job.id, ...(again ? [item.turn] : []), ...inside.split('/')].join('/');
    const destination = join(root, ...file.split('/'));
    mkdirSync(dirname(destination), { recursive: true });
    // The very bytes that were hashed (the file may change meanwhile).
    writeFileSync(destination, content);
    taken.push({ file, name: inside.split('/').pop() || inside, source, conversation: item.conversation, turn: item.turn, job: input.job.id,
      branch: input.job.branch, head: input.head, tree: input.tree, size: content.length, sha256, at: new Date().toISOString() });
  }
  if (taken.length) {
    // One synchronous read-modify-write of the manifest (nothing awaited between).
    const path = join(root, input.taskId, 'manifest.json');
    mkdirSync(dirname(path), { recursive: true });
    atomicJSON(path, [...archived(root, input.taskId), ...taken]);
  }
  return { archived: taken, skipped };
}

/** The archived file's name as the manifest lists it; refused when it lists no such file (nothing else under the archive is served). */
export function archivedName(root: string, file: string): string {
  const name = file.replace(/^\/+/, '');
  const [taskId] = name.split('/');
  if (!taskId || name.includes('\0') || name.split('/').includes('..') || !archived(root, taskId).some(item => item.file === name)) throw new Error('归档里没有这个文件');
  resolveInside(root, name);
  return name;
}

/** Drops a task's archive (used by tests and when a task is removed for good). */
export function dropArchive(root: string, taskId: string): void {
  if (plainId(taskId)) rmSync(join(root, taskId), { recursive: true, force: true });
}
