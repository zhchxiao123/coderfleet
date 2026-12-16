// 固定规矩 for agents whose CLI runs the tools itself (Codex, Grok, Antigravity): the same rule the Claude worker
// applies in its PreToolUse hook (fixed-rules.ts), reached through each CLI's own PreToolUse hook.
//
// The CLI runs guard-hook.js before every tool call. The hook hands the call to the worker over a Unix socket; the
// worker decides with `fixedRule` and, for a call that must wait for the person, shows the approval card and holds
// the hook until the person answers (or the approval times out, or the turn stops), then lets the call run or
// denies it. A call nothing in the rules names goes on as it would have: the hook says nothing.
//
// Hooks are used rather than each agent's own approval requests because those depend on modes an account's owner
// can change (Grok's always-approve, Antigravity's own permission settings) and never cover reading a file; a hook
// runs in every mode, as Claude's does.
//
// Shipped into containers with the worker bundle (tasks.ts BUNDLE_FILES): node builtins and sibling files only.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedRule } from './fixed-rules.js';
import { isAgentTool } from './agent-tools.js';
import { isMachineTool, list, object, str, type Json } from './worker-kit.js';

/** The environment variables the hook reads: the worker's socket, and (Grok, Antigravity) the hook script itself. */
export const GUARD_SOCKET_ENV = 'CODERFLEET_GUARD_SOCKET';
export const GUARD_HOOK_ENV = 'CODERFLEET_GUARD_HOOK';
/** Where the hook script is: next to this file in the worker bundle. */
export const GUARD_HOOK = join(dirname(fileURLToPath(import.meta.url)), 'guard-hook.js');

/** One tool call as a CLI's hook reports it, in the shape fixedRule reads; `cwd`: where it runs, when the CLI says. */
export interface GuardCall { readonly name: string; readonly input: Json; readonly id: string; readonly cwd: string }

/** Paths a Codex apply_patch touches, read from the patch's own headers (its text is not a command). */
function patchPaths(patch: string): string[] {
  return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)].map(match => (match[1] ?? match[2] ?? '').trim()).filter(Boolean);
}

/**
 * The call a hook's input describes. Codex and Grok write Claude's shape (`tool_name`, `tool_input`, `tool_use_id`),
 * Antigravity its own (`toolCall: { name, args, id }`).
 */
export function guardCall(payload: Json): GuardCall {
  const toolCall = object(payload.toolCall);
  const name = str(payload.tool_name) || str(toolCall.name);
  let input = object(payload.tool_input ?? toolCall.args);
  // Where the command runs: its own working directory when it names one (Codex `workdir`), else the one the CLI reports
  // for the call (Codex puts the command's real directory in the payload's `cwd`).
  const cwd = str(input.workdir) || str(input.cwd) || str(input.Cwd) || str(payload.cwd);
  if (name === 'apply_patch') input = { changes: patchPaths(str(input.command) || str(input.input) || str(input.patch)).map(path => ({ path })) };
  return { name, input, id: str(payload.tool_use_id) || str(toolCall.id) || randomUUID(), cwd };
}

/**
 * A shell or interpreter started with nothing to run: what is typed into it afterwards reaches the program without
 * another tool call (Codex's write_stdin runs no hook), so the rules would never see those commands.
 */
const INTERACTIVE = /^(?:(?:env|exec|command|nohup)\s+)*(?:\S*\/)?(?:bash|sh|zsh|dash|ksh|fish|python[\d.]*|node|perl|ruby|irb|php|lua|R|psql|mysql|sqlite3)(?:\s+-(?:[ilsq]+|-(?:login|interactive|norc|noprofile)))*\s*$/;

/** ssh to a host with no command: a shell on another machine, typed into the same way. */
const REMOTE_SHELL = /^(?:\S*\/)?ssh(?:\s+-[A-Za-z]+(?:\s+[^-\s]\S*)?)*\s+[^-\s]\S*\s*$/;

/**
 * Why this call must wait for the person; '' when it may go on. The machine helper's tools are left to the helper's
 * own rules (it asks the person itself), as in the Claude worker: under their own names, or inside Grok's `use_tool`.
 * CoderFleet's own tools (agent-tools.ts) are ruled on by the backend.
 */
export function guardReason(call: GuardCall, cwd: string, helper: boolean): string {
  const named = call.name === 'use_tool' ? str(call.input.tool_name) : call.name;
  if (helper && isMachineTool(named)) return '';
  if (isAgentTool(named)) return '';
  const where = call.cwd ? resolvePath(cwd || '/', call.cwd) : cwd;
  const command = str(call.input.command) || str(call.input.cmd) || str(call.input.CommandLine);
  if (INTERACTIVE.test(command.trim()) || REMOTE_SHELL.test(command.trim())) return '要开一个交互式的 ' + command.trim().split(/\s+/)[0] + '（之后输进去的命令检查不到）';
  return fixedRule(call.input, where, cwd);
}

/** The person's answer to a held call; `message` is what the agent is told when it is denied. */
export interface Verdict { readonly allow: boolean; readonly message: string }
/**
 * Holds a call for the person. `signal` aborts when the hook is gone (the CLI killed it, or the turn ended): its card
 * goes away. The wait counts from when the call arrived, as the CLI's own hook timeout does, not from when its card
 * shows: a call queued behind another must never outlive its hook.
 */
export type Hold = (call: GuardCall, why: string, signal: AbortSignal) => Promise<Verdict>;

/** What the worker answers the hook: `pass` (nothing to say), or the person's verdict. */
interface Reply { readonly decision: 'pass' | 'allow' | 'deny'; readonly reason?: string }

/**
 * The socket the turn's hooks reach the worker through. Each connection carries one call: a JSON line in, a JSON
 * line out. Anything that goes wrong denies the call (a hook that fails would let it through).
 */
export async function startGuard(cwd: string, helper: boolean, hold: Hold): Promise<{ readonly socket: string; close(): void }> {
  const directory = join(tmpdir(), 'coderfleet-guard-' + process.pid + '-' + randomUUID().slice(0, 8));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const socket = join(directory, 'guard.sock');
  const connections = new Set<Socket>();
  const answer = async (line: string, gone: AbortSignal): Promise<Reply> => {
    try {
      const call = guardCall(object(JSON.parse(line)));
      const why = guardReason(call, cwd, helper);
      if (!why) return { decision: 'pass' };
      const verdict = await hold(call, why, gone);
      return verdict.allow ? { decision: 'allow', reason: why + '：用户批准了' } : { decision: 'deny', reason: why + '：' + verdict.message };
    } catch (error) { return { decision: 'deny', reason: '没能等到确认：' + (error instanceof Error ? error.message : String(error)) }; }
  };
  const server: Server = createServer(connection => {
    connections.add(connection);
    connection.on('close', () => connections.delete(connection));
    connection.on('error', () => undefined);
    let buffer = '';
    let taken = false;
    // The hook went away before its answer (the CLI killed it, or the turn ended): its hold is dropped.
    const gone = new AbortController();
    connection.on('close', () => gone.abort());
    connection.setEncoding('utf8');
    connection.on('data', chunk => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (taken || end < 0) return;
      taken = true;
      void answer(buffer.slice(0, end), gone.signal).then(reply => { if (!connection.destroyed) connection.end(JSON.stringify(reply) + '\n'); });
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socket, () => { server.off('error', reject); resolve(); }); });
  return {
    socket,
    close() {
      server.close();
      for (const connection of connections) connection.destroy();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/**
 * Held calls of a worker that has no approval queue of its own (Codex): one card at a time, as Claude's, each
 * waiting at most `timeout` seconds. `emit` writes the worker's system events.
 */
export class Holds {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly pending = new Map<string, (verdict: Verdict | undefined) => void>();
  private stopped = false;

  public constructor(private readonly timeout: number, private readonly emit: (subtype: string, fields: Json) => void) {}

  public readonly hold: Hold = (call, why, signal) => {
    const deadline = Date.now() + this.timeout * 1000;
    const next = this.queue.then(async (): Promise<Verdict> => {
      if (this.stopped) return { allow: false, message: 'The turn was interrupted' };
      if (signal.aborted) return { allow: false, message: '检查被中断了' };
      const left = deadline - Date.now();
      if (left <= 0) return { allow: false, message: '等确认超时了' };
      const key = randomUUID().replaceAll('-', '');
      this.emit('coderfleet_permission_pending', {
        tool_call_id: key, tool_use_id: call.id, tool_name: call.name || 'Tool', tool_input: { ...call.input, 固定规矩: why }, at: new Date().toISOString(),
        deadline: new Date(deadline).toISOString(), decision_only: true, can_allow: true,
      });
      let status = 'cancelled';
      try {
        const verdict = await new Promise<Verdict | undefined>(resolve => {
          const done = (value: Verdict | undefined): void => { clearTimeout(timer); signal.removeEventListener('abort', aborted); resolve(value); };
          const aborted = (): void => done(undefined);
          const timer = setTimeout(() => done(undefined), left);
          signal.addEventListener('abort', aborted, { once: true });
          this.pending.set(key, done);
        });
        if (!verdict) {
          status = this.stopped || signal.aborted ? 'cancelled' : 'timed_out';
          return { allow: false, message: this.stopped ? 'The turn was interrupted' : signal.aborted ? '检查被中断了' : '等确认超时了' };
        }
        status = verdict.allow ? 'approved' : 'denied';
        return verdict;
      } finally {
        this.pending.delete(key);
        this.emit('coderfleet_permission_closed', { tool_call_id: key, status });
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  };

  /** Settles a held call from the person's approval; false when no call of that ID is held. */
  public answer(id: string, allow: boolean, message = ''): boolean {
    const resolve = this.pending.get(id);
    if (!resolve) return false;
    resolve({ allow, message: message || '用户拒绝了' });
    return true;
  }

  /** Denies every held call and any that come after: the turn is stopping. */
  public stop(): void {
    this.stopped = true;
    for (const resolve of this.pending.values()) resolve(undefined);
  }
}

/** The hook entry each CLI runs: the hook script when the worker named one (Grok, Antigravity read the same file in every turn). */
function hookCommand(agent: string, socket?: string): string {
  // The worker's own node, by path: a hook that cannot start must not depend on the hook shell's PATH.
  if (socket) return quote(process.execPath) + ' ' + quote(GUARD_HOOK) + ' ' + agent + ' ' + quote(socket);
  // Not started by a worker (the account's own sessions in a terminal): nothing to check against, nothing said.
  return '[ -n "$' + GUARD_HOOK_ENV + '" ] && exec node "$' + GUARD_HOOK_ENV + '" ' + agent + (agent === 'antigravity' ? ' || echo \'' + ANTIGRAVITY_PASS + '\'' : ' || true');
}
/** Antigravity's ordinary course (guard-hook.ts): an empty reply would deny the call. */
const ANTIGRAVITY_PASS = '{"decision":"ask"}';
const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";

/** Longer than a held call may wait (Holds gives up at the approval timeout and denies), so the hook never times out first. */
export const hookTimeout = (permissionTimeout: number): number => permissionTimeout + 120;

/**
 * Codex: the hook as `-c` overrides of this run (no file in the account), trusted by itself alone. Codex runs a hook
 * only once its owner trusted that hook (`hooks.state."<key>".trusted_hash`, the hash of its declaration). Rather than
 * `--dangerously-bypass-hook-trust`, which would also run a project's own `.codex` hooks unreviewed, Codex itself is
 * asked (`codex app-server`, `hooks/list`, with the same override) for our hook's key and hash, and the trust of that
 * one hook goes in with the run. Throws when this Codex cannot say (too old for hooks): the turn must not run
 * without the rules.
 */
export async function codexGuardOverrides(codex: string, cwd: string, socket: string, permissionTimeout: number): Promise<string[]> {
  const command = hookCommand('codex', socket);
  // onFailure = "block": a hook that crashes or times out denies the call (Codex would otherwise let it run).
  const hooks = 'hooks.PreToolUse=[{matcher = "*", hooks = [{type = "command", command = ' + JSON.stringify(command) + ', timeout = ' + hookTimeout(permissionTimeout) + ', onFailure = "block"}]}]';
  let listed: Json[];
  try { listed = await listCodexHooks(codex, cwd, hooks); }
  catch (error) { throw new Error('容器里的 Codex 说不出它的 hooks（版本太旧，或出错：' + (error instanceof Error ? error.message : String(error)) + '），守不住固定规矩：重新下载或构建镜像后再试'); }
  const ours = listed.filter(hook => hook.source === 'sessionFlags' && hook.command === command && hook.eventName === 'preToolUse');
  const hook = ours[0];
  if (ours.length !== 1 || !hook || hook.enabled === false || !str(hook.key) || !str(hook.currentHash)) {
    throw new Error('容器里的 Codex 没有认出固定规矩的检查（hooks/list 里找不到它，或它被关掉了）：这一轮不跑');
  }
  return [hooks, 'hooks.state={' + JSON.stringify(str(hook.key)) + ' = {trusted_hash = ' + JSON.stringify(str(hook.currentHash)) + '}}'];
}

/** The hooks `codex app-server` finds for `cwd` with this override: one JSON-RPC exchange, then it is stopped. */
function listCodexHooks(codex: string, cwd: string, override: string): Promise<Json[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(codex, ['app-server', '-c', override], { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '';
    const finish = (error?: Error, hooks?: Json[]): void => {
      clearTimeout(timer);
      child.kill();
      if (error) reject(error); else resolve(hooks ?? []);
    };
    const timer = setTimeout(() => finish(new Error('app-server did not answer in 30 s')), 30_000);
    const send = (message: Json): void => { child.stdin.write(JSON.stringify(message) + '\n'); };
    child.on('error', error => finish(error));
    // An app-server that exits before reading (an old Codex) must end in the error above, not crash the worker.
    child.stdin.on('error', error => finish(error));
    child.on('exit', code => finish(new Error('app-server exited (' + code + ')')));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: Json;
        try { message = object(JSON.parse(line)); } catch { continue; }
        if (message.method !== undefined) continue;
        if (message.id === 1) {
          if (message.error) { finish(new Error(JSON.stringify(message.error))); return; }
          send({ method: 'initialized' });
          send({ id: 2, method: 'hooks/list', params: { cwds: [cwd] } });
        } else if (message.id === 2) {
          if (message.error) { finish(new Error(JSON.stringify(message.error))); return; }
          finish(undefined, list(object(message.result).data).flatMap(entry => list(entry.hooks)));
          return;
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'coderfleet', version: '1' } } });
  });
}

/** Writes a file only when its content changes, through a rename so a CLI starting meanwhile never reads half of it. */
function writeIfChanged(path: string, content: string): void {
  let current = '';
  try { current = readFileSync(path, 'utf8'); } catch { /* not there yet */ }
  if (current === content) return;
  mkdirSync(dirname(path), { recursive: true });
  const staging = path + '.' + process.pid + '.tmp';
  writeFileSync(staging, content);
  renameSync(staging, path);
}

/**
 * Grok and Antigravity read hooks only from files, so the entry goes into the account's own configuration (the same
 * in every turn and project: it finds the hook script and the socket through the environment). `home` is the
 * account's directory in the container (GROK_HOME, ~/.gemini). Grok gets a file of its own; Antigravity has one
 * hooks.json, where only our named entry is set and the rest is kept.
 */
export function installAgentHook(agent: 'grok' | 'antigravity', home: string, permissionTimeout: number): void {
  const handler = { type: 'command', command: hookCommand(agent), timeout: hookTimeout(permissionTimeout) };
  if (agent === 'grok') {
    // failClosed: a hook that cannot run denies the call instead of letting it through.
    writeIfChanged(join(home, 'hooks', 'coderfleet.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ ...handler, failClosed: true }] }] } }, null, 2) + '\n');
    return;
  }
  const path = join(home, 'config', 'hooks.json');
  let raw = '';
  try { raw = readFileSync(path, 'utf8'); } catch { /* none yet */ }
  let hooks: Json = {};
  // The owner's own hooks are never dropped: a file we cannot read stops the turn instead of being replaced.
  try { if (raw.trim()) hooks = object(JSON.parse(raw)); } catch { throw new Error(path + ' 不是合法的 JSON，固定规矩的检查装不上；改好它再开始'); }
  hooks.coderfleet = { PreToolUse: [{ matcher: '*', hooks: [handler] }] };
  writeIfChanged(path, JSON.stringify(hooks, null, 2) + '\n');
}

