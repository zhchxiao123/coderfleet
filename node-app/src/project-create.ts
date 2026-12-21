// Creating a project, one way for every entry point (the App's 新建项目, 领航's card, the backend CLI):
// add a directory that is already there, clone a public HTTPS repository, or start an empty Git
// repository. `planProject` checks everything and changes nothing; Lifecycle.createProject carries a
// plan out and undoes what it made when a step fails. Git runs in the project's own container (the
// shared image has git; the backend's machine may have only Docker), as the backend's own user, so the
// files belong to the same user an existing directory would, and a clone leaves the machine the way
// that account's container does (through the relay, or directly for PROXY=off accounts).
// Nothing here adds a remote or pushes: a repository created from scratch stays on the backend's machine.
import { accessSync, constants, existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { assertConfPath, expandHome, loadConfig, NAME, parseConf, projectAccounts, projectNameTaken, SETTINGS, WorkspaceError } from './conf.js';

export type CreateMode = 'existing' | 'clone' | 'init';
export const CREATE_MODES: readonly CreateMode[] = ['existing', 'clone', 'init'];

export interface CreateProjectInput {
  readonly name: string;
  /** The first names the container; the others share it. */
  readonly accounts: readonly string[];
  readonly mode?: CreateMode;
  /** `existing`: the directory (required). `clone` / `init`: where to put it; '' = <PROJECTS_ROOT>/<name>. */
  readonly path?: string;
  /** `clone`: a public https:// address. */
  readonly url?: string;
  /** `init`: also make an empty first commit, so the project can have work branches at once. */
  readonly commit?: boolean;
  /** `existing`: start the container now (`clone` and `init` always do: git runs in it). */
  readonly start?: boolean;
  /** `existing`: the directory must be the root of a Git repository (领航's 「已有 Git 仓库」). */
  readonly requireRepo?: boolean;
}

export interface ProjectPlan {
  readonly uid?:string;
  readonly hostId?:string;
  readonly hostName?:string;
  readonly name: string;
  readonly accounts: readonly string[];
  readonly mode: CreateMode;
  /** Absolute, on the backend's machine. */
  readonly path: string;
  readonly url: string;
  readonly commit: boolean;
  readonly start: boolean;
  /** The directory is not there yet: it is made, and taken away again if creating fails. */
  readonly makeDirectory: boolean;
}

/** Directories a project must never be (or hold): its container would see the owner's keys or CoderFleet's own state. */
const SECRET_DIRS = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config/gh', '.config/gcloud', '.password-store',
  '.local/share/keyrings', 'Library/Keychains', '.coderfleet', '.coderfleet-backend', '.coderfleet-host',
  // The host's own sign-ins of the CLIs the accounts run: another account's container must never see them.
  '.claude', '.codex', '.gemini', '.config/opencode', '.local/share/opencode', '.kimi', '.grok', '.hermes', '.pi', '.kiro', '.copilot', '.factory', '.augment'];

/** macOS and Windows file systems ignore case by default: `/users/ME/.SSH` is `~/.ssh` there. */
const FOLD = process.platform === 'darwin' || process.platform === 'win32';

function inside(child: string, parent: string): boolean {
  const path = FOLD ? relative(parent.toLowerCase(), child.toLowerCase()) : relative(parent, child);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
}

function real(path: string): string {
  // A directory not made yet is judged by the nearest one that is there.
  let current = path;
  const rest: string[] = [];
  while (!existsSync(current) && dirname(current) !== current) { rest.unshift(current.slice(dirname(current).length).replace(/^[\\/]+/, '')); current = dirname(current); }
  // Unreadable on the way: refused, never judged by the path as written.
  try { return join(realpathSync.native(current), ...rest); } catch { throw new WorkspaceError('读不到目录 ' + current + '，没法确认它能不能用作项目目录'); }
}

/**
 * Refuses a directory whose container would reach too much: the file system root, the home directory or one
 * above it, the workspace (or one holding it), and the places keys live.
 */
export function assertProjectDirectory(workspace: string, path: string): void {
  const home = real(homedir());
  const target = real(path);
  const ws = real(resolve(workspace));
  if (dirname(target) === target) throw new WorkspaceError('项目目录不能是根目录');
  if (inside(home, target)) throw new WorkspaceError('项目目录不能是主目录或它上面的目录：容器会看到整个主目录');
  if (inside(target, ws) || inside(ws, target)) throw new WorkspaceError('项目目录不能是 CoderFleet 工作区，也不能在它里面或包含它');
  for (const secret of SECRET_DIRS) {
    const dir = join(home, secret);
    if (inside(target, dir) || inside(dir, target)) throw new WorkspaceError('项目目录不能是 ' + dir + '，也不能在它里面或包含它');
  }
}

/** A public HTTPS address to clone, or why not. No user name or password: credentials never go into projects.conf or a log. */
export function cloneAddress(raw: string): string {
  const value = raw.trim();
  if (!value) throw new WorkspaceError('填写要克隆的仓库地址');
  if (/[\s\0-\x1f]/.test(value)) throw new WorkspaceError('仓库地址不能有空白或控制字符');
  let url: URL;
  try { url = new URL(value); } catch { throw new WorkspaceError('仓库地址不对：' + value); }
  if (url.protocol !== 'https:') throw new WorkspaceError('只支持 https:// 开头的公开仓库地址');
  if (url.username || url.password) throw new WorkspaceError('地址里不能带用户名或密码；只支持公开仓库');
  if (!url.hostname || url.pathname === '/' || !url.pathname) throw new WorkspaceError('仓库地址要写到仓库，例如 https://github.com/owner/repo.git');
  return value;
}

/** Where a new project's directory goes when none is given. */
export function projectsRoot(workspace: string): string {
  return expandHome((loadConfig(workspace).PROJECTS_ROOT || SETTINGS.PROJECTS_ROOT as string).trim());
}

export function checkProjectsRoot(workspace: string, value: string): string {
  const path = expandHome(value || SETTINGS.PROJECTS_ROOT as string);
  if (!isAbsolute(path) || path.includes(':')) throw new WorkspaceError('填写执行机上的绝对路径或 ~/ 下的目录');
  assertConfPath(path);
  assertProjectDirectory(workspace, path);
  const target = real(path);
  let parent = target;
  while (!existsSync(parent)) parent = dirname(parent);
  if (!statSync(parent).isDirectory()) throw new WorkspaceError('所选路径不是目录');
  try { accessSync(parent, constants.W_OK | constants.X_OK); }
  catch { throw new WorkspaceError('执行机用户无法写入该目录'); }
  return target;
}

// Owner-only configuration picker. Never expand the project creation picker's scope.
export function projectRoots(workspace: string, value: string) {
  const home = real(homedir());
  const root = real(projectsRoot(workspace));
  if (value && !isAbsolute(expandHome(value))) throw new WorkspaceError('请选择绝对路径');
  const target = value ? real(expandHome(value)) : home;
  const base = inside(target, root) && !inside(home, root) ? root : home;
  if (!inside(target, base) || relative(base, target).split('/').some(part => part.startsWith('.')))
    throw new WorkspaceError('只可浏览执行机的主目录和默认项目目录，其他位置请手动填写');
  if (target !== home) assertProjectDirectory(workspace, target);
  let selectable = false;
  try { checkProjectsRoot(workspace, target); selectable = true; } catch { /* navigation only */ }
  const directories = readdirSync(target, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => join(target, entry.name)).sort();
  return { path: target, parent: target === base ? '' : dirname(target), selectable, directories,
    root: existsSync(root) && statSync(root).isDirectory() ? root : '' };
}

// The mobile picker only lists ordinary directories under the configured projects root.
// Creation still revalidates the selected path through planProject.
export function projectDirectories(workspace: string, path: string): { path: string; directories: string[] } {
  const root = projectsRoot(workspace);
  if (!isAbsolute(root) || !existsSync(root)) throw new WorkspaceError('默认项目目录不存在，请手动填写路径或先新建项目');
  const base = realpathSync(root);
  const target = resolve(base, path);
  if (!inside(target, base) || !existsSync(target) || !inside(realpathSync(target), base)) throw new WorkspaceError('不在项目目录内');
  assertProjectDirectory(workspace, target);
  const directories = readdirSync(target, { withFileTypes: true })
    .filter(item => item.isDirectory() && !item.name.startsWith('.')).map(item => join(target, item.name)).sort();
  return { path: target, directories };
}

/** Checks everything a creation needs, and changes nothing. */
export function planProject(workspace: string, input: CreateProjectInput): ProjectPlan {
  const mode = input.mode ?? 'existing';
  if (!CREATE_MODES.includes(mode)) throw new WorkspaceError('不支持的建法：' + String(mode));
  const name = input.name.trim();
  if (!NAME.test(name)) throw new WorkspaceError('项目名只能包含字母、数字和连字符');
  if (projectNameTaken(workspace, name)) throw new WorkspaceError('项目 ' + name + ' 已存在（项目名不分大小写），换个名字');
  const accounts = projectAccounts(workspace, input.accounts).map(account => account.name);
  const url = mode === 'clone' ? cloneAddress(input.url ?? '') : '';
  const given = (input.path ?? '').trim();
  if (mode === 'existing' && !given) throw new WorkspaceError('填写项目目录');
  const chosen = given ? expandHome(given) : join(projectsRoot(workspace), name);
  if (!isAbsolute(chosen)) throw new WorkspaceError(given ? '项目目录必须是绝对路径' : '「新项目放在哪」要是绝对路径（在设置里改）');
  const path = resolve(chosen);
  // docker-compose.yml mounts it as `<path>:/workspace`.
  if (path.includes(':') && !/^[A-Za-z]:[\\/]/.test(path)) throw new WorkspaceError('项目目录里不能有冒号：' + path);
  assertConfPath(path);
  assertProjectDirectory(workspace, path);
  const there = existsSync(path);
  if (there && !statSync(path).isDirectory()) throw new WorkspaceError(path + ' 不是目录');
  if (mode === 'existing') {
    if (!there) throw new WorkspaceError('项目目录不存在：' + path);
    if (input.requireRepo && !existsSync(join(path, '.git'))) throw new WorkspaceError(path + ' 不是 Git 仓库的根目录（里面没有 .git）；要从零建，用「新建空仓库」');
  } else {
    if (there && readdirSync(path).length) throw new WorkspaceError('目录 ' + path + ' 里已经有文件了，不会往里' + (mode === 'clone' ? '克隆' : '建仓库') + '；它本来就是仓库的话，用「已有目录」添加');
    // Not another project's directory, nor in or around one: a creation that fails empties or removes its directory, which must
    // never be someone else's (one being created at the same time is in projects.conf already: it is added before git runs).
    const other = parseConf(join(workspace, 'projects.conf')).find(record => {
      const theirs = record.PATH ? resolve(expandHome(record.PATH)) : '';
      return theirs && (inside(path, theirs) || inside(theirs, path));
    });
    if (other) throw new WorkspaceError('目录 ' + path + ' 和项目 ' + other.NAME + ' 的目录重叠了，换一个目录');
  }
  return { name, accounts, mode, path, url, commit: mode === 'init' && input.commit === true, start: mode !== 'existing' || input.start !== false, makeDirectory: !there };
}

/** What a confirmation shows about a plan, in a line each. */
export function describePlan(plan: ProjectPlan): string[] {
  return [
    ...(plan.hostName?['执行机：'+plan.hostName]:[]),
    '项目名：' + plan.name,
    '怎么建：' + (plan.mode === 'existing' ? '添加已有目录' : plan.mode === 'clone' ? '克隆 ' + plan.url : '新建空的 Git 仓库' + (plan.commit ? '（带一个空的初始提交）' : '')),
    '目录：' + plan.path + (plan.makeDirectory ? '（新建）' : ''),
    '账号：' + plan.accounts.join('、'),
    ...(plan.mode === 'existing' ? [] : ['不建远程仓库，不推送']),
    plan.start ? '建好后启动容器' : '建好后不启动容器',
  ];
}
