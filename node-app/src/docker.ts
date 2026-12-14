// Docker boundary. Like the Python scheduler, every operation runs inside the
// project's persistent container (created by `coderfleet apply`) through
// `docker exec`; this service never creates per-turn containers.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { accountType } from './accounts.js';
import { type Account, type WorkspaceProject } from './conf.js';

const run = promisify(execFile);
const CONTAINER_ROOT = '/workspace';
const NETWORK_CHECK_TTL = 60_000;
const internalNetworks = new Map<string, number>();

export function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export async function containerRunning(dockerPath: string, container: string): Promise<boolean> {
  try {
    const { stdout } = await run(dockerPath, ['inspect', '--format', '{{.State.Running}}', container], { timeout: 10_000 });
    return stdout.trim() === 'true';
  } catch { return false; }
}

/**
 * The container must be running and, unless the account opted out with
 * PROXY=off, attached only to internal networks so that all egress goes
 * through the relay. Running state is checked on every call; a network's
 * internal flag is cached briefly.
 */
export async function assertContainer(dockerPath: string, project: WorkspaceProject): Promise<void> {
  let networks: string[];
  try {
    const { stdout } = await run(dockerPath, ['inspect', '--format',
      '{{.State.Running}} {{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}', project.container], { timeout: 10_000 });
    const [running, ...names] = stdout.trim().split(/\s+/);
    if (running !== 'true') throw new Error('stopped');
    networks = names;
  } catch {
    throw new Error('Container ' + project.container + ' is not running. Start it with `coderfleet up` first.');
  }
  // An account added to the project after its container was created is not in the container yet.
  if (project.account.name !== project.accounts[0]?.name && !await accountMounted(dockerPath, project.container, project.account)) {
    throw new Error('账号 ' + project.account.name + ' 是后来加进项目的，重启这个项目后才能用（项目的「···」→「重启容器」）');
  }
  if (project.account.proxy === 'off') return;
  if (!networks.length) throw new Error('Container ' + project.container + ' has no network');
  for (const network of networks) {
    const key = dockerPath + '\0' + network;
    const checked = internalNetworks.get(key);
    if (checked && Date.now() - checked < NETWORK_CHECK_TTL) continue;
    const { stdout } = await run(dockerPath, ['network', 'inspect', '--format', '{{.Internal}}', network], { timeout: 10_000 });
    if (stdout.trim() !== 'true') throw new Error('Container ' + project.container + ' is attached to non-internal network ' + network + '; its traffic would bypass the relay');
    internalNetworks.set(key, Date.now());
  }
}

export function containerPath(relative: string): string { return CONTAINER_ROOT + '/' + relative; }

/** True when the container was created with the account's sign-in directory mounted. */
export async function accountMounted(dockerPath: string, container: string, account: Account): Promise<boolean> {
  try {
    const { stdout } = await run(dockerPath, ['inspect', '--format', '{{range .Mounts}}{{.Destination}} {{end}}', container], { timeout: 10_000 });
    return stdout.trim().split(/\s+/).includes(accountType(account.type).authDir);
  } catch { return false; }
}

/** Starts a detached command inside the container and returns once Docker accepted it. */
export async function execDetached(dockerPath: string, container: string, env: Record<string, string>, script: string, envFile?: string): Promise<void> {
  const args = ['exec', '-d', '--workdir', CONTAINER_ROOT];
  // A file, not `--env`: the values are keys and must not show in the process list.
  if (envFile) args.push('--env-file', envFile);
  for (const [key, value] of Object.entries(env)) args.push('--env', key + '=' + value);
  await run(dockerPath, [...args, container, 'bash', '-c', script], { timeout: 30_000 });
}

export async function execText(dockerPath: string, container: string, argv: string[], timeout = 15_000): Promise<string> {
  const { stdout } = await run(dockerPath, ['exec', container, ...argv], { timeout, maxBuffer: 1_000_000 });
  return stdout;
}

/** Runs a shell command in a directory of the container; answers with everything it printed and, when it failed, how it ended. */
export async function shellResult(dockerPath: string, container: string, directory: string, command: string, timeout = 120_000): Promise<string | { output: string; failed: true }> {
  try {
    const { stdout, stderr } = await run(dockerPath, ['exec', container, 'bash', '-c', 'cd ' + quote(directory) + ' && ' + command], { timeout, maxBuffer: 4_000_000 });
    return (stdout + (stderr ? '\n' + stderr : '')).trim();
  } catch (error) {
    const failed = error as { stdout?: unknown; stderr?: unknown; code?: unknown; killed?: unknown };
    const output = [failed.stdout, failed.stderr].filter((value): value is string => typeof value === 'string' && value !== '').join('\n').trim();
    return { failed: true, output: (output ? output + '\n' : '') + (failed.killed ? '（超过 ' + Math.round(timeout / 1000) + ' 秒，被停下了）' : '（退出码 ' + String(failed.code ?? '未知') + '）') };
  }
}

/** True when `pid` in the container is still the worker for this Task. */
export async function workerAlive(dockerPath: string, container: string, pid: number, taskId: string): Promise<boolean> {
  const check = 'tr "\\0" "\\n" < /proc/' + pid + '/environ 2>/dev/null | grep -qx ' + quote('CODERFLEET_TASK_ID=' + taskId);
  try { await run(dockerPath, ['exec', container, 'bash', '-c', check], { timeout: 10_000 }); return true; }
  catch (error) {
    // Exit status 1 is a definite "not running"; anything else (Docker down) is unknown.
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
}

export async function signalGroup(dockerPath: string, container: string, pgid: number, signal: 'TERM' | 'KILL'): Promise<void> {
  if (!Number.isInteger(pgid) || pgid <= 1) throw new Error('Invalid worker process group');
  await run(dockerPath, ['exec', container, 'kill', '-' + signal, '--', '-' + pgid], { timeout: 10_000 }).catch(() => undefined);
}

export async function models(dockerPath: string, project: WorkspaceProject): Promise<readonly { id: string; label: string }[]> {
  await assertContainer(dockerPath, project);
  const stdout = await execText(dockerPath, project.container, ['agy', 'models'], 25_000);
  return stdout.trim().split('\n').flatMap(line => {
    const [id, label] = line.trim().split('\t');
    return id && label ? [{ id, label }] : [];
  });
}

/**
 * What a command run for the project's account brings into the container: nothing when the account has the
 * container to itself (compose.ts gave it the account's settings and key file); in a container shared by several
 * accounts, which carries none of them, the account's own settings and (env sign-in) key file.
 */
export function accountExec(project: WorkspaceProject): { env: Record<string, string>; envFile?: string } {
  if (project.accounts.length <= 1) return { env: {} };
  const keys = project.account.auth === 'env' && existsSync(project.account.envFile) ? project.account.envFile : undefined;
  return { env: { ...accountType(project.account.type).envVars }, ...(keys ? { envFile: keys } : {}) };
}

/**
 * The models Grok offers this account (`grok models`), in its own order. Its own default (no model given) comes
 * first as id '', named after the model it is; Grok's `default` row is its Auto choice.
 */
export async function grokModels(dockerPath: string, project: WorkspaceProject): Promise<readonly { id: string; label: string }[]> {
  await assertContainer(dockerPath, project);
  const { env, envFile } = accountExec(project);
  const args = ['exec', ...(envFile ? ['--env-file', envFile] : []), ...Object.entries(env).flatMap(([key, value]) => ['--env', key + '=' + value]),
    project.container, 'grok', '--no-auto-update', 'models'];
  const { stdout } = await run(dockerPath, args, { timeout: 25_000, maxBuffer: 1_000_000 });
  let chosen = '';
  const rows = stdout.split('\n').flatMap(line => {
    const found = /^\s*[-*]\s+(\S+)(\s+\(default\))?\s*$/.exec(line);
    if (!found) return [];
    const id = found[1] as string;
    if (found[2]) chosen = id;
    return [{ id, label: id === 'default' ? 'Auto' : id }];
  });
  if (!rows.length) throw new Error(stdout.trim().split('\n')[0] || 'grok models listed nothing');
  return [{ id: '', label: chosen ? '默认（' + chosen + '）' : '默认模型' }, ...rows];
}

/** The models Codex offers this account in its picker (`codex debug models`, visibility `list`), in its own order. */
export async function codexModels(dockerPath: string, project: WorkspaceProject): Promise<readonly { id: string; label: string; title?: string }[]> {
  await assertContainer(dockerPath, project);
  // The catalog carries each model's full instructions: far more than the default buffer.
  const { stdout } = await run(dockerPath, ['exec', project.container, 'codex', 'debug', 'models'], { timeout: 25_000, maxBuffer: 20_000_000 });
  const catalog = (JSON.parse(stdout) as { models?: unknown }).models;
  const rows = (Array.isArray(catalog) ? catalog : []) as Record<string, unknown>[];
  return rows.filter(row => row.visibility === 'list' && typeof row.slug === 'string' && row.slug)
    .sort((left, right) => Number(left.priority ?? 0) - Number(right.priority ?? 0))
    .map(row => ({
      id: row.slug as string, label: typeof row.display_name === 'string' && row.display_name ? row.display_name : row.slug as string,
      ...(typeof row.description === 'string' && row.description ? { title: row.description } : {}),
    }));
}

