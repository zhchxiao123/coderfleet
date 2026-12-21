// The CoderFleet workspace: config.conf, accounts.conf, projects.conf and the
// per-account directories. Same formats as coderfleet/config.py and the
// Python account/project commands. Every mutation is one synchronous
// read-modify-write of a single file.
import { randomUUID } from 'node:crypto';
import { saveProvider } from './dsh.js';
import { WorkspaceError, writeText } from './workspace-files.js';
export { envKeys, WorkspaceError } from './workspace-files.js';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { ACCOUNT_TYPES, accountType } from './accounts.js';
import { systemTimeZone, validTimeZone } from './timezone.js';

export type ConfRecord = Record<string, string>;

export function parseConf(path: string): ConfRecord[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').map(parseLine).filter(record => Object.keys(record).length);
}

export function truthy(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
}

export function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}

/** Host directory bind-mounted for the container user (compose.py: ensure_bind_mount_dir). */
export function ensureBindMountDir(path: string): void {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o777);
}

function confLine(tokens: ConfRecord): string {
  return Object.entries(tokens).map(([key, value]) => key + '=' + value).join('  ');
}

function parseLine(line: string): ConfRecord {
  const trimmed = line.trim().replace(/\r$/, '');
  const record: ConfRecord = {};
  if (!trimmed || trimmed.startsWith('#')) return record;
  for (const token of trimmed.split(/\s+/)) {
    const index = token.indexOf('=');
    if (index > 0) record[token.slice(0, index).toUpperCase()] = token.slice(index + 1);
  }
  return record;
}

/** Rewrites matching lines of a conf file in one read-modify-write; `null` removes the line. */
export function rewriteConf(path: string, key: string, value: string, change: (record: ConfRecord) => ConfRecord | null): boolean {
  if (!existsSync(path)) return false;
  let found = false;
  const lines = readFileSync(path, 'utf8').split('\n').flatMap(line => {
    const record = parseLine(line);
    if (record[key] !== value) return [line];
    found = true;
    const next = change(record);
    return next ? [confLine(next)] : [];
  });
  if (found) writeText(path, lines.join('\n'));
  return found;
}

function appendConf(path: string, tokens: ConfRecord): void {
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const separator = existing && !existing.endsWith('\n') ? '\n' : '';
  writeText(path, existing + separator + confLine(tokens) + '\n');
}

export function loadConfig(workspace: string): ConfRecord {
  const result: ConfRecord = {};
  for (const record of parseConf(join(workspace, 'config.conf'))) Object.assign(result, record);
  return result;
}

export interface Account {
  readonly name: string;
  readonly type: string;
  readonly auth: 'login' | 'env';
  readonly envFile: string;
  readonly providerDir?: string;
  readonly proxy: 'relay' | 'off';
  readonly runtime: 'container' | 'local';
  readonly record: ConfRecord;
}

export interface WorkspaceProject {
  readonly name: string;
  /** The account this view of the project runs as: the project's first one unless `projectAs` chose another. */
  readonly account: Account;
  /** Every account the project's container holds, of different types, in selection order. */
  readonly accounts: readonly Account[];
  /** Host directory mounted at /workspace in the project's container. */
  readonly path: string;
  readonly active: boolean;
  /** Persistent container named after the original account type and project. */
  readonly container: string;
  readonly service: string;
  readonly record: ConfRecord;
}

export const NAME = /^[A-Za-z0-9-]+$/;

export function toAccount(workspace: string, record: ConfRecord): Account {
  const name = record.NAME ?? '';
  const auth = record.AUTH === 'env' ? 'env' : 'login';
  return {
    name, type: record.TYPE || 'codex', auth,
    ...(record.TYPE === 'dsh' ? { providerDir: join(workspace, 'dsh-providers', record.DSH_ID || 'legacy-' + name) } : {}),
    envFile: auth === 'env' ? resolve(workspace, record.ENV_FILE || './accounts/' + name + '/env') : '',
    proxy: record.PROXY === 'off' ? 'off' : 'relay',
    runtime: record.RUNTIME === 'local' ? 'local' : 'container',
    record,
  };
}

/** Keep the Compose service and container addressable after changing account types. */
export function projectContainer(record: ConfRecord, type: string): { container: string; service: string } {
  const prefix = record.CONTAINER_PREFIX || type;
  return { container: prefix + '-' + record.NAME, service: prefix + '-project-' + record.NAME };
}

export function readWorkspace(workspace: string): { accounts: Account[]; projects: WorkspaceProject[] } {
  return workspaceFromRecords(workspace,parseConf(join(workspace,'accounts.conf')),parseConf(join(workspace,'projects.conf')));
}

export function workspaceFromRecords(workspace:string,accountRecords:ConfRecord[],projectRecords:ConfRecord[]) {
  const accounts = accountRecords.filter(record => record.NAME).map(record=>toAccount(workspace,record));
  const byName = new Map(accounts.map(account => [account.name, account]));
  const projects = projectRecords.flatMap((record): WorkspaceProject[] => {
    const name = record.NAME ?? '';
    const account = byName.get(record.ACCOUNT ?? '');
    if (!name || !account || !record.PATH) return [];
    const path = (record.HOST??'local')==='local'?expandHome(record.PATH):record.PATH;
    const others = secondaryNames(record).flatMap(item => byName.get(item) ?? []);
    return [{
      name, account, accounts: [account, ...others], path: isAbsolute(path) || (record.HOST??'local')!=='local' ? path : resolve(workspace, path), active: truthy(record.ACTIVE ?? 'on'),
      ...projectContainer(record, account.type), record,
    }];
  });
  return { accounts, projects };
}

/** The project as one of its accounts runs it (same container and directory), or nothing when the account is not the project's. */
export function projectAs(project: WorkspaceProject, accountName: string): WorkspaceProject | undefined {
  const account = project.accounts.find(item => item.name === accountName);
  return account ? { ...project, account } : undefined;
}

function secondaryNames(record: ConfRecord): string[] {
  return (record.SECONDARY_ACCOUNTS ?? '').split(',').map(item => item.trim()).filter(Boolean);
}

export interface NewAccount { name: string; type: string; auth: 'login' | 'env'; proxy: 'relay' | 'off' }

export function addAccount(workspace: string, input: NewAccount, env: Record<string, string> = {}, provider?: Record<string, unknown>): Account {
  if (!NAME.test(input.name)) throw new WorkspaceError('账号名只能包含字母、数字和连字符');
  if (!ACCOUNT_TYPES[input.type]) throw new WorkspaceError('不支持的账号类型');
  const key = accountType(input.type).apiKeyEnv;
  if (provider && (input.type !== 'dsh' || Object.keys(env).length)) throw new WorkspaceError('请单独配置提供商');
  if (key && (input.auth !== 'env' || (!provider && !env[key]?.trim()))) throw new WorkspaceError('请填写 ' + key);
  if (input.auth === 'env' && !accountType(input.type).envAuth) throw new WorkspaceError(accountType(input.type).label + ' 不支持环境变量认证');
  const path = join(workspace, 'accounts.conf');
  if (parseConf(path).some(record => record.NAME === input.name)) throw new WorkspaceError('账号 ' + input.name + ' 已存在');
  const tokens: ConfRecord = { NAME: input.name, TYPE: input.type, AUTH: input.auth };
  if (input.auth === 'env') tokens.ENV_FILE = './accounts/' + input.name + '/env';
  if (input.type === 'dsh') tokens.DSH_ID = randomUUID();
  tokens.PROXY = input.proxy;
  tokens.RUNTIME = 'container';
  tokens.SANDBOX_CONFIRMED = 'false';
  tokens.CLAUDE_BACKEND = input.type === 'claude' ? 'sdk' : 'cli';
  const account = toAccount(workspace, tokens);
  const directory = join(workspace, 'accounts', input.name);
  if (key) mkdirSync(directory, { recursive: true, mode: 0o700 });
  else ensureBindMountDir(directory);
  if (provider) {
    saveProvider(account, { ...provider, makeDefault: true });
    updateEnv(account, { DEEPSEEK_API_KEY: '' });
  } else if (input.auth === 'env' && Object.keys(env).length) updateEnv(account, env);
  appendConf(path, tokens);
  return account;
}

export function removeAccount(workspace: string, name: string): void {
  const used = parseConf(join(workspace, 'projects.conf')).filter(record => record.ACCOUNT === name || secondaryNames(record).includes(name)).map(record => record.NAME);
  if (used.length) throw new WorkspaceError('账号仍被项目使用：' + used.join('、') + '。请先从这些项目中移除或替换该账号。');
  if (!rewriteConf(join(workspace, 'accounts.conf'), 'NAME', name, () => null)) throw new WorkspaceError('账号不存在');
}

/** Sets or removes variables in the env file. An empty value removes the variable. */
export function updateEnv(account: Account, values: Record<string, string>): void {
  if (account.auth !== 'env') throw new WorkspaceError('该账号使用登录认证');
  const keyName = accountType(account.type).apiKeyEnv;
  if (keyName) {
    if (Object.keys(values).some(name => name !== keyName)) throw new WorkspaceError('这个账号只接受 ' + keyName);
    const value = values[keyName];
    if (value === undefined) return;
    if (/[\s\0]/.test(value)) throw new WorkspaceError(keyName + ' 不能包含空白或空字符');
    // Reusing a removed account name must not resurrect other environment variables.
    writeText(account.envFile, value ? keyName + '=' + value + '\n' : '', 0o600);
    return;
  }
  for (const key of Object.keys(values)) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new WorkspaceError('无效的变量名 ' + key);
  for (const value of Object.values(values)) if (/[\r\n]/.test(value)) throw new WorkspaceError('变量值不能包含换行');
  mkdirSync(resolve(account.envFile, '..'), { recursive: true });
  const lines = existsSync(account.envFile) ? readFileSync(account.envFile, 'utf8').split('\n').filter(Boolean) : [];
  const remaining = { ...values };
  const next = lines.flatMap(line => {
    const index = line.indexOf('=');
    const key = index > 0 ? line.slice(0, index).trim() : '';
    if (!key || !(key in remaining)) return [line];
    const value = remaining[key] as string;
    delete remaining[key];
    return value ? [key + '=' + value] : [];
  });
  for (const [key, value] of Object.entries(remaining)) if (value) next.push(key + '=' + value);
  writeText(account.envFile, next.join('\n') + (next.length ? '\n' : ''), 0o600);
  chmodSync(account.envFile, 0o600);
}

/**
 * Project environment variables: projects/<name>/env (KEY=value lines), which the
 * compose file puts into the project's container, over the account's (compose.py).
 */
export function projectEnvPath(workspace: string, name: string): string {
  if (!/^[\w.-]+$/.test(name)) throw new WorkspaceError('无效的项目名');
  return join(workspace, 'projects', name, 'env');
}

export function readProjectEnv(workspace: string, name: string): Record<string, string> {
  const path = projectEnvPath(workspace, name);
  if (!existsSync(path)) return {};
  const result: Record<string, string> = {};
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim();
    const index = line.indexOf('=');
    if (!line || line.startsWith('#') || index < 0) continue;
    result[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return result;
}

/** Replaces the project's variables with `values` (owner-only file, like the Python service). */
export function writeProjectEnv(workspace: string, name: string, values: Record<string, string>): void {
  for (const key of Object.keys(values)) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new WorkspaceError('无效的变量名 ' + key);
  for (const value of Object.values(values)) if (/[\r\n]/.test(value)) throw new WorkspaceError('变量值不能包含换行');
  const path = projectEnvPath(workspace, name);
  mkdirSync(join(path, '..'), { recursive: true });
  const lines = Object.entries(values).filter(([, value]) => value !== '').map(([key, value]) => key + '=' + value.trim());
  writeText(path, lines.join('\n') + (lines.length ? '\n' : ''), 0o600);
  chmodSync(path, 0o600);
}

/**
 * The accounts one project may hold together, in the given order: container accounts of
 * different types that all leave the container the same way (through the relay, or all direct).
 */
export function projectAccounts(workspace: string, names: readonly string[]): [Account, ...Account[]] {
  const all = readWorkspace(workspace).accounts;
  if (!names.length) throw new WorkspaceError('至少选一个账号');
  const chosen = names.map(name => {
    const account = all.find(item => item.name === name);
    if (!account) throw new WorkspaceError('账号 ' + name + ' 不存在');
    if (account.runtime !== 'container') throw new WorkspaceError('桌面版只管理容器账号');
    return account;
  });
  for (const [index, account] of chosen.entries()) {
    const same = chosen.findIndex(item => item.type === account.type);
    if (same !== index) throw new WorkspaceError('一个项目里每种账号只能有一个：' + chosen[same]?.name + ' 和 ' + account.name + ' 都是 ' + accountType(account.type).label);
  }
  const first = chosen[0] as Account;
  const other = chosen.find(item => item.proxy !== first.proxy);
  if (other) throw new WorkspaceError('走 relay 的账号和不走代理的账号不能放在同一个项目里：' + first.name + ' 和 ' + other.name);
  return chosen as [Account, ...Account[]];
}

/** `accounts`: the first one names the container; the others share it. */
export interface NewProject { uid?:string; name: string; accounts: readonly string[]; path: string }

export function addProject(workspace: string, input: NewProject): void {
  if (!NAME.test(input.name)) throw new WorkspaceError('项目名只能包含字母、数字和连字符');
  const [account, ...others] = projectAccounts(workspace, input.accounts);
  const path = expandHome(input.path.trim());
  if (!isAbsolute(path)) throw new WorkspaceError('项目目录必须是绝对路径');
  if (!existsSync(path)) throw new WorkspaceError('项目目录不存在：' + path);
  assertConfPath(path);
  const conf = join(workspace, 'projects.conf');
  if (projectNameTaken(workspace, input.name)) throw new WorkspaceError('项目 ' + input.name + ' 已存在（项目名不分大小写）');
  appendConf(conf, { NAME: input.name, UID:input.uid??randomUUID(), ACCOUNT: account.name, PATH: path, ...(others.length ? { SECONDARY_ACCOUNTS: others.map(item => item.name).join(',') } : {}) });
}

/** Replaces the accounts in selection order. Compose applies the change on the next start. */
export function setProjectAccounts(workspace: string, name: string, names: readonly string[]): void {
  const project = readWorkspace(workspace).projects.find(item => item.name === name);
  if (!project) throw new WorkspaceError('项目不存在');
  const [first, ...others] = projectAccounts(workspace, names);
  rewriteConf(join(workspace, 'projects.conf'), 'NAME', name, record => {
    const { SECONDARY_ACCOUNTS: _previous, ...next } = record;
    if (first.type !== project.account.type) next.CONTAINER_PREFIX ||= project.account.type;
    next.ACCOUNT = first.name;
    if (others.length) next.SECONDARY_ACCOUNTS = others.map(item => item.name).join(',');
    return next;
  });
}

export function removeProject(workspace: string, name: string): void {
  if (!rewriteConf(join(workspace, 'projects.conf'), 'NAME', name, () => null)) throw new WorkspaceError('项目不存在');
}

/**
 * Moves what the workspace keeps for a removed project (projects/<name>: env, Dockerfile; ide-data/<name>) to
 * removed/<name>-<time>/, so a new project of the same name starts clean and nothing is lost. Returns that
 * directory, or '' when there was nothing to move.
 */
export function archiveProjectFiles(workspace: string, name: string): string {
  const sources = ['projects', 'ide-data'].filter(parent => existsSync(join(workspace, parent, name)));
  if (!sources.length) return '';
  const target = join(workspace, 'removed', name + '-' + new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(target, { recursive: true });
  for (const parent of sources) renameSync(join(workspace, parent, name), join(target, parent));
  return target;
}

/** Whether projects.conf has a project of this name; case is ignored, as macOS and Windows ignore it in the files named after it. */
export function projectNameTaken(workspace: string, name: string): boolean {
  return parseConf(join(workspace, 'projects.conf')).some(record => (record.NAME ?? '').toLowerCase() === name.toLowerCase());
}

/** projects.conf separates its fields with spaces: a path with whitespace in it would be cut short there. */
export function assertConfPath(path: string): void {
  if (/\s/.test(path)) throw new WorkspaceError('项目目录的路径里不能有空格：' + path + '。换一个没有空格的目录，或建一个没有空格的符号链接指向它');
}

export function setProjectActive(workspace: string, name: string, active: boolean): void {
  const found = rewriteConf(join(workspace, 'projects.conf'), 'NAME', name, record => ({ ...record, ACTIVE: active ? 'on' : 'off' }));
  if (!found) throw new WorkspaceError('项目不存在');
}

/** A project's extra mounts as written in projects.conf: `HOST:CONTAINER[:ro]` each. */
export function projectMountSpecs(project: WorkspaceProject): string[] {
  return (project.record.EXTRA_MOUNTS ?? '').split(',').map(item => item.trim()).filter(Boolean);
}

/** Replaces the project's EXTRA_MOUNTS; the caller has checked the specs (compose.ts: projectMounts). */
export function setProjectMounts(workspace: string, name: string, specs: readonly string[]): void {
  // projects.conf separates tokens by blanks and mounts by commas, so neither fits inside a path.
  for (const spec of specs) if (/[\s,]/.test(spec)) throw new WorkspaceError('挂载路径不能包含空格或逗号：' + spec);
  const found = rewriteConf(join(workspace, 'projects.conf'), 'NAME', name, record => {
    const { EXTRA_MOUNTS: _previous, ...rest } = record;
    return specs.length ? { ...rest, EXTRA_MOUNTS: specs.join(',') } : rest;
  });
  if (!found) throw new WorkspaceError('项目不存在');
}

/**
 * A project's own image (IMAGE in projects.conf, as in the Python version); without one its
 * container runs the shared image. The project's Dockerfile, projects/<name>/Dockerfile, is
 * what `Lifecycle.buildProject` builds it from.
 */
export function projectImage(project: WorkspaceProject): string { return (project.record.IMAGE ?? '').trim(); }

/** The name a project's image is built under when none is set. */
export function defaultProjectImage(name: string): string { return 'coderfleet-' + name.toLowerCase() + ':latest'; }

/** Sets the project's image, or with '' goes back to the shared one; applies when the container is recreated. */
export function setProjectImage(workspace: string, name: string, image: string): void {
  // A Docker image reference: [registry[:port]/]path[:tag][@digest].
  if (image && (image.length > 255 || !/^[a-z0-9]+([._:/-]+[A-Za-z0-9]+)*(@sha256:[0-9a-f]{64})?$/.test(image))) throw new WorkspaceError('无效的镜像名：' + image);
  const found = rewriteConf(join(workspace, 'projects.conf'), 'NAME', name, record => {
    const { IMAGE: _previous, ...rest } = record;
    return image ? { ...rest, IMAGE: image } : rest;
  });
  if (!found) throw new WorkspaceError('项目不存在');
}

export function projectDockerfilePath(workspace: string, name: string): string {
  return join(projectEnvPath(workspace, name), '..', 'Dockerfile');
}

export function readProjectDockerfile(workspace: string, name: string): string {
  const path = projectDockerfilePath(workspace, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

/** Saves the project's Dockerfile; empty content removes it. */
export function writeProjectDockerfile(workspace: string, name: string, content: string): void {
  if (content.length > 200_000) throw new WorkspaceError('Dockerfile 太长');
  const path = projectDockerfilePath(workspace, name);
  if (!content.trim()) { rmSync(path, { force: true }); return; }
  mkdirSync(join(path, '..'), { recursive: true });
  writeText(path, content.endsWith('\n') ? content : content + '\n');
}

export type HelperAccess = 'off' | 'command' | 'gui';

/** What the project's tasks may do on this machine through the helper (HELPER_ACCESS in projects.conf). */
export function projectHelperAccess(project: WorkspaceProject): HelperAccess {
  const value = (project.record.HELPER_ACCESS ?? '').toLowerCase();
  return value === 'command' || value === 'gui' ? value : 'off';
}

export function setProjectHelper(workspace: string, name: string, access: string): void {
  if (access !== 'off' && access !== 'command' && access !== 'gui') throw new WorkspaceError('机器操作只能是 off、command 或 gui');
  const found = rewriteConf(join(workspace, 'projects.conf'), 'NAME', name, record => {
    const { HELPER_ACCESS: _previous, ...rest } = record;
    return access === 'off' ? rest : { ...rest, HELPER_ACCESS: access };
  });
  if (!found) throw new WorkspaceError('项目不存在');
}

/**
 * The project's default integration branch (MERGE_BRANCH in projects.conf): where 领航's branch work delivers to when the
 * user names no target (jobs.ts `resolveTarget`). '' when none is set.
 */
export function projectMergeBranch(project: WorkspaceProject): string { return (project.record.MERGE_BRANCH ?? '').trim(); }

/** Sets or clears ('') the project's default integration branch; a name git would take as a branch, nothing else. */
export function setProjectMergeBranch(workspace: string, name: string, branch: string): void {
  const value = branch.trim();
  if (value && (!/^[\w./-]{1,120}$/.test(value) || value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.includes('..') || value.endsWith('.lock')))
    throw new WorkspaceError('分支名不合法：' + value);
  const found = rewriteConf(join(workspace, 'projects.conf'), 'NAME', name, record => {
    const { MERGE_BRANCH: _previous, ...rest } = record;
    return value ? { ...rest, MERGE_BRANCH: value } : rest;
  });
  if (!found) throw new WorkspaceError('项目不存在');
}

// UTF-8 locales built into the worker image. Both clients use this list from overview.
export const CONTAINER_LOCALES = {
  'zh_CN.UTF-8': '简体中文', 'zh_TW.UTF-8': '繁體中文', 'en_US.UTF-8': 'English (US)', 'en_GB.UTF-8': 'English (UK)',
  'ja_JP.UTF-8': '日本語', 'ko_KR.UTF-8': '한국어', 'fr_FR.UTF-8': 'Français', 'de_DE.UTF-8': 'Deutsch',
  'es_ES.UTF-8': 'Español', 'pt_BR.UTF-8': 'Português (Brasil)', 'it_IT.UTF-8': 'Italiano', 'ru_RU.UTF-8': 'Русский',
};

export function containerLocale(config: ConfRecord): string {
  const value = (config.CONTAINER_LOCALE ?? '').trim();
  if (value && !Object.hasOwn(CONTAINER_LOCALES, value)) throw new WorkspaceError('不支持的容器语言 ' + value + '，请在通用设置里重新选择');
  return value;
}

/** Settings shown in the desktop client, with config.conf defaults (compose.py / init_wizard.py). */
export const SETTINGS: Readonly<Record<string, string>> = {
  PROXY_HOST: 'host.docker.internal', PROXY_HTTP_PORT: '7890',
  // The workspace's one time zone (timezone.ts); empty: the backend machine's own.
  CONTAINER_TIMEZONE: '',
  CONTAINER_LOCALE: '', // Keep the image's own defaults until a language is chosen.
  BUILD_PLATFORM: 'linux/amd64', IMAGE_NAME: 'coderfleet', IMAGE_TAG: 'latest',
  // Where 下载镜像 takes the published image from; a registry mirror can replace it.
  IMAGE_SOURCE: 'ghcr.io/zhchxiao123/coderfleet-worker',
  // Where a project created from scratch or cloned gets its directory (<root>/<project>), on the backend's machine.
  PROJECTS_ROOT: '~/coderfleet-projects',
  // 检查新版本 (updates.ts): `on` asks the release list now and then and says when a newer App is out; `off` asks nothing.
  UPDATE_CHECK: 'on',
};
/** A secret the client sees in place of a stored one; sent back unchanged, the stored value stays. */
export const SECRET_PLACEHOLDER = '••••••••';

/**
 * The workspace's time zone: CONTAINER_TIMEZONE, else (unset or empty) the backend machine's own. The clock of
 * 定时, every time the App, the phone and the command line show, and TZ in the containers. A name Intl does not
 * know is reported, never replaced by another zone.
 */
export function workspaceTimeZone(config: ConfRecord): string {
  const value = (config.CONTAINER_TIMEZONE ?? '').trim();
  if (!value) return systemTimeZone();
  if (!validTimeZone(value)) throw new WorkspaceError('config.conf 里的时区 ' + value + ' 不认识，请在设置里重新选');
  return value;
}

export function readSettings(workspace: string): Record<string, string> {
  const config = loadConfig(workspace);
  return Object.fromEntries(Object.entries(SETTINGS).map(([key, fallback]) => [key, config[key] || fallback]));
}

/** Sets (or, with undefined, removes) config.conf keys in one read-modify-write, keeping comments and other keys. */
function writeConfig(workspace: string, values: Record<string, string | undefined>): void {
  const path = join(workspace, 'config.conf');
  const remaining = { ...values };
  const lines = (existsSync(path) ? readFileSync(path, 'utf8') : '').split('\n').flatMap(line => {
    const match = /^\s*([A-Z_][A-Z0-9_]*)=/.exec(line);
    const key = match?.[1];
    if (!key || !(key in remaining)) return [line];
    const value = remaining[key];
    delete remaining[key];
    return value === undefined ? [] : [key + '=' + value];
  });
  while (lines.length && lines.at(-1) === '') lines.pop();
  for (const [key, value] of Object.entries(remaining)) if (value !== undefined) lines.push(key + '=' + value);
  writeText(path, lines.join('\n') + '\n');
}

export function writeSettings(workspace: string, values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) {
    if (!(key in SETTINGS)) throw new WorkspaceError('不支持的设置 ' + key);
    if (!/^[^\s#]*$/.test(value)) throw new WorkspaceError(key + ' 不能包含空白或 #');
    if (key === 'CONTAINER_LOCALE') containerLocale(values);
    if (key === 'CONTAINER_TIMEZONE' && value && !validTimeZone(value)) throw new WorkspaceError('不认识的时区 ' + value + '，写成 Asia/Shanghai 这样的名字');
  }
  writeConfig(workspace, values);
}

/** 派活的难度, easiest first: what 领航 judges a piece of work to be, and the columns of each type's models below. */
export const DIFFICULTIES = ['简单', '一般', '难'] as const;
/**
 * 派活选模型: how 领航 picks for new work. `order`: account types, first tried first (empty: the project's usual account
 * first, as before). `models[type][i]`: the model that type takes for DIFFICULTIES[i] ('' or absent: the account's default).
 * In config.conf as DISPATCH_ORDER=claude,codex and DISPATCH_MODELS_CLAUDE=haiku,,claude-fable-5-2.
 */
export interface DispatchRules { readonly order: readonly string[]; readonly models: Readonly<Record<string, readonly string[]>> }
const modelsKey = (type: string): string => 'DISPATCH_MODELS_' + type.toUpperCase();
const listOf = (value: string | undefined): string[] => (value ?? '').split(',').map(item => item.trim());

export function readDispatch(workspace: string): DispatchRules {
  const config = loadConfig(workspace);
  const order = listOf(config.DISPATCH_ORDER).filter(type => type in ACCOUNT_TYPES);
  const models = Object.fromEntries(Object.keys(ACCOUNT_TYPES).flatMap(type => {
    const row = DIFFICULTIES.map((_, index) => listOf(config[modelsKey(type)])[index] ?? '');
    return row.some(Boolean) ? [[type, row]] : [];
  }));
  return { order: [...new Set(order)], models };
}

/** Replaces the rules as a whole: types it does not name lose their models. A model name: no blanks, `#` or `,`. */
export function writeDispatch(workspace: string, rules: DispatchRules): void {
  const order = rules.order.map(item => item.trim());
  const unknown = [...order, ...Object.keys(rules.models)].find(type => !(type in ACCOUNT_TYPES));
  if (unknown !== undefined) throw new WorkspaceError('不支持的账号类型 ' + unknown);
  if (new Set(order).size !== order.length) throw new WorkspaceError('类型顺序里有重复');
  const values: Record<string, string | undefined> = { DISPATCH_ORDER: order.length ? order.join(',') : undefined };
  for (const type of Object.keys(ACCOUNT_TYPES)) {
    const row = (rules.models[type] ?? []).map(item => item.trim());
    if (row.length > DIFFICULTIES.length) throw new WorkspaceError(accountType(type).label + ' 的模型最多 ' + DIFFICULTIES.length + ' 档');
    const bad = row.find(item => item.length > 180 || !/^[^\s#,]*$/.test(item));
    if (bad !== undefined) throw new WorkspaceError('模型名不能包含空白、# 或逗号，也不能超过 180 个字：' + bad);
    values[modelsKey(type)] = row.some(Boolean) ? DIFFICULTIES.map((_, index) => row[index] ?? '').join(',') : undefined;
  }
  writeConfig(workspace, values);
}

// The models the App itself calls (领航, translation, titles), never a pooled account: models.conf,
// one line each. Which one each use takes is a name in config.conf; none named, the first.
export interface SystemModel { name: string; provider: string; model: string; apiKey: string; baseUrl: string; proxy: string }
export type ModelUse = 'lead' | 'translate' | 'titles';
export const MODEL_USES: Readonly<Record<ModelUse, string>> = { lead: 'LEAD_MODEL', translate: 'TRANSLATE_MODEL', titles: 'TITLE_MODEL' };
const MODEL_FIELDS = { name: 'NAME', provider: 'PROVIDER', model: 'MODEL', baseUrl: 'BASE_URL', proxy: 'PROXY', apiKey: 'API_KEY' } as const;
const modelsPath = (workspace: string): string => join(workspace, 'models.conf');
// The old single system model (SYSTEM_LLM_*), moved into models.conf on first use.
const LEGACY = { provider: 'SYSTEM_LLM_PROVIDER', model: 'SYSTEM_LLM_MODEL', apiKey: 'SYSTEM_LLM_API_KEY', baseUrl: 'SYSTEM_LLM_BASE_URL', proxy: 'SYSTEM_LLM_PROXY' } as const;

function toModel(record: ConfRecord): SystemModel {
  return {
    name: record.NAME ?? '', provider: (record.PROVIDER || 'anthropic').toLowerCase(), model: record.MODEL ?? '', apiKey: record.API_KEY ?? '',
    baseUrl: (record.BASE_URL ?? '').replace(/\/+$/, ''), proxy: record.PROXY ?? '',
  };
}

function writeModels(workspace: string, models: readonly SystemModel[]): void {
  const lines = models.map(model => confLine(Object.fromEntries(Object.entries(MODEL_FIELDS).flatMap(([field, key]) => {
    const value = model[field as keyof SystemModel];
    return value || field === 'name' ? [[key, value]] : [];
  }))));
  // It holds API keys: readable by the owner only.
  writeText(modelsPath(workspace), lines.join('\n') + (lines.length ? '\n' : ''), 0o600);
}

/** Moves SYSTEM_LLM_* of an older workspace into models.conf as its first model; nothing to do when there is a models.conf. */
export function migrateSystemModel(workspace: string): void {
  if (existsSync(modelsPath(workspace))) return;
  const config = loadConfig(workspace);
  if (!Object.values(LEGACY).some(key => key in config)) return;
  const model = (config[LEGACY.model] ?? '').trim();
  if (model || config[LEGACY.apiKey]) {
    writeModels(workspace, [{
      name: model.replace(/[^\w.-]/g, '-').slice(0, 40) || 'default', provider: (config[LEGACY.provider] || 'anthropic').trim().toLowerCase(), model,
      apiKey: (config[LEGACY.apiKey] ?? '').trim(), baseUrl: (config[LEGACY.baseUrl] ?? '').trim().replace(/\/+$/, ''), proxy: (config[LEGACY.proxy] ?? '').trim(),
    }]);
  }
  writeConfig(workspace, Object.fromEntries(Object.values(LEGACY).map(key => [key, undefined])));
}

export function readModels(workspace: string): SystemModel[] {
  return parseConf(modelsPath(workspace)).map(toModel).filter(model => model.name);
}

/** The model a use takes: the one named for it, else the first; `missing` names a model that is no longer there. */
export function modelFor(workspace: string, use: ModelUse): { model?: SystemModel; chosen: string; missing?: string } {
  const chosen = (loadConfig(workspace)[MODEL_USES[use]] ?? '').trim();
  const models = readModels(workspace);
  if (!chosen) return { model: models[0], chosen };
  const model = models.find(item => item.name === chosen);
  return model ? { model, chosen } : { chosen, missing: chosen };
}

const MODEL_NAME = /^[\w.-]{1,40}$/;
const PROVIDERS = new Set(['anthropic', 'openai']);

function checkModel(model: SystemModel): void {
  if (!MODEL_NAME.test(model.name)) throw new WorkspaceError('名称只能用字母、数字、.、_、-，不超过 40 个字');
  if (!PROVIDERS.has(model.provider)) throw new WorkspaceError('接口类型只能是 anthropic 或 openai');
  if (!model.model) throw new WorkspaceError('要填模型');
  for (const [field, label] of [['model', '模型'], ['apiKey', 'API Key'], ['baseUrl', 'Base URL'], ['proxy', '出站代理']] as const) {
    if (!/^[^\s#]*$/.test(model[field])) throw new WorkspaceError(label + '不能包含空白或 #');
  }
  for (const [field, label] of [['baseUrl', 'Base URL'], ['proxy', '出站代理']] as const) {
    if (model[field] && !/^https?:\/\/[^/]/.test(model[field])) throw new WorkspaceError(label + '要以 http:// 或 https:// 开头');
  }
}

/**
 * Adds a model (`previous` empty) or changes the one named `previous`; a renamed model keeps the uses that
 * named it. An API key left as SECRET_PLACEHOLDER keeps the stored one.
 */
export function saveModel(workspace: string, previous: string, input: SystemModel): SystemModel {
  const models = readModels(workspace);
  const index = previous ? models.findIndex(item => item.name === previous) : -1;
  if (previous && index < 0) throw new WorkspaceError('没有这个模型：' + previous);
  const model = { ...input, apiKey: input.apiKey === SECRET_PLACEHOLDER ? models[index]?.apiKey ?? '' : input.apiKey };
  checkModel(model);
  if (!model.apiKey) throw new WorkspaceError('要填 API Key');
  if (models.some((item, at) => at !== index && item.name === model.name)) throw new WorkspaceError('已经有叫这个名字的模型');
  if (index < 0) models.push(model); else models[index] = model;
  writeModels(workspace, models);
  if (previous && previous !== model.name) {
    const config = loadConfig(workspace);
    writeConfig(workspace, Object.fromEntries(Object.values(MODEL_USES).filter(key => config[key] === previous).map(key => [key, model.name])));
  }
  return model;
}

/** Removes a model; refused while a use names it, so no use is left pointing at nothing. */
export function removeModel(workspace: string, name: string): void {
  const models = readModels(workspace);
  if (!models.some(item => item.name === name)) throw new WorkspaceError('没有这个模型：' + name);
  const config = loadConfig(workspace);
  const users = (Object.entries(MODEL_USES) as [ModelUse, string][]).filter(([, key]) => config[key] === name).map(([use]) => MODEL_USE_LABELS[use]);
  if (users.length) throw new WorkspaceError(users.join('、') + '正在用它，先给它们换一个');
  writeModels(workspace, models.filter(item => item.name !== name));
}

export const MODEL_USE_LABELS: Readonly<Record<ModelUse, string>> = { lead: '领航', translate: '翻译', titles: '对话标题' };

/** Names the model a use takes ('' = the first one). */
export function setModelUse(workspace: string, use: ModelUse, name: string): void {
  if (!(use in MODEL_USES)) throw new WorkspaceError('不支持的用途 ' + use);
  if (name && !readModels(workspace).some(item => item.name === name)) throw new WorkspaceError('没有这个模型：' + name);
  writeConfig(workspace, { [MODEL_USES[use]]: name || undefined });
}

/**
 * Creates a workspace like `coderfleet init`: directories, empty account and
 * project lists, config.conf, and the image build files bundled with the App.
 * Existing files are kept.
 */
export function initWorkspace(workspace: string, template: string): string[] {
  const created: string[] = [];
  for (const directory of ['accounts', 'tasks', 'conversations', 'scripts']) mkdirSync(join(workspace, directory), { recursive: true });
  const copy = (from: string, to: string, mode = 0o644): void => {
    if (existsSync(to)) return;
    writeFileSync(to, readFileSync(from), { mode });
    created.push(to);
  };
  copy(join(template, 'Dockerfile'), join(workspace, 'Dockerfile'));
  copy(join(template, 'entrypoint.sh'), join(workspace, 'entrypoint.sh'), 0o755);
  for (const name of ['install_claude_sdk.py', 'coderfleet_usage_status.py']) copy(join(template, 'scripts', name), join(workspace, 'scripts', name));
  for (const name of ['accounts.conf', 'projects.conf']) {
    const path = join(workspace, name);
    if (!existsSync(path)) { writeText(path, ''); created.push(path); }
  }
  if (!existsSync(join(workspace, 'config.conf'))) {
    writeSettings(workspace, { ...SETTINGS });
    created.push(join(workspace, 'config.conf'));
  }
  return created;
}
