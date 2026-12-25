// Shared pieces of the in-container workers. Workers, this module and the
// control mailbox are copied together into the project's .coderfleet-tasks,
// so only Node built-ins and sibling files may be imported here.
import { randomBytes } from 'node:crypto';
import { readFileSync, realpathSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { takeToolResult } from './agent-tools.js';
import { ControlMailbox, type Command } from './control.js';

export interface BaseSpec {
  task_id: string; cwd: string; prompt: string; session_id: string; model: string; env_auth: boolean;
  /** Project uploads (/workspace/.coderfleet-uploads/<name>) and whether tools run without asking. */
  images?: string[]; auto?: boolean;
  /** A reviewer's turn: it reads, it does not change files. */
  read_only?: boolean;
  /** The turn works in a branch the user opened: its CoderFleet tools include close_branch. */
  close_branch?: boolean;
  /** A fork's first turn: branch from `session_id` (optionally at `resume_session_at` and/or under `fork_session_id`). */
  fork_session?: boolean; fork_session_id?: string; resume_session_at?: string;
  state_path: string; control_module: string; control_directory: string; control_token: string; permission_timeout: number;
}

/** The App resolves file cards from the project root, even when the turn runs in a worktree. */
export function fileDeliveryHint(spec: Pick<BaseSpec, 'cwd' | 'read_only'>): string | undefined {
  if (spec.read_only) return undefined;
  const directory = spec.cwd.startsWith('/workspace/') ? spec.cwd.slice('/workspace/'.length) : '';
  return 'CoderFleet file delivery: when the user asks you to send, share or provide a file for preview or download, or you create a requested deliverable '
    + '(e.g. a report, image or HTML page), offer each file in your reply as soon as it is ready. '
    + 'Use one marker per line outside code, with the actual path relative to /workspace. '
    + 'Example for report.html in the current working directory:\n'
    + '<!-- CF_SEND: ' + posix.join(directory, 'report.html') + ' -->\n'
    + 'Verify the file exists first. Save generated files from /tmp in the working directory before offering them. '
    + 'Use this marker instead of manual download instructions. Omit it for ordinary source edits unless requested.';
}

export type Json = Record<string, unknown>;

export function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
}
export function list(value: unknown): Json[] { return Array.isArray(value) ? value.map(object) : []; }
export function str(value: unknown): string { return typeof value === 'string' ? value : ''; }

/** One stream-json event line on stdout (the Task log). */
export function emit(type: string, fields: Json = {}): void {
  process.stdout.write(JSON.stringify({ type, ...fields }) + '\n');
}

export function system(spec: BaseSpec, subtype: string, fields: Json = {}): void {
  emit('system', { subtype, task_id: spec.task_id, ...fields });
}

export function openMailbox(spec: BaseSpec): ControlMailbox {
  return new ControlMailbox(spec.control_directory, spec.task_id, spec.control_token);
}

/** Records the worker PID; the launcher starts it through `setsid`, so the PID is the process group. */
export function writeState(spec: BaseSpec): string {
  const ownershipToken = randomBytes(16).toString('hex');
  const temporary = spec.state_path + '.tmp';
  writeFileSync(temporary, JSON.stringify({ task_id: spec.task_id, pid: process.pid, pgid: process.pid, ownership_token: ownershipToken }));
  renameSync(temporary, spec.state_path);
  return ownershipToken;
}

/**
 * Delivers pending mailbox commands to `handle` until `stop()` is called.
 * File events wake the loop at once; a slow tick covers missed events.
 */
export function pumpCommands(spec: BaseSpec, mailbox: ControlMailbox, handle: (command: Command) => void | Promise<void>): { stop: () => void; done: Promise<void> } {
  let stopped = false;
  let wake: () => void = () => undefined;
  let watcher: FSWatcher | undefined;
  try { watcher = watch(join(spec.control_directory, 'requests'), () => wake()); }
  catch { /* polling alone still delivers commands */ }
  const done = (async () => {
    try {
      while (!stopped) {
        for (const command of mailbox.pending()) {
          mailbox.claim(command.id);
          // The backend's answer to a call of CoderFleet's own tools goes to the call waiting for it.
          if (takeToolResult(mailbox, command)) continue;
          await handle(command);
        }
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 200);
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
    } finally { watcher?.close(); }
  })();
  return { stop: () => { stopped = true; wake(); }, done };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error);
}

/** Entry point shared by all workers: `node <worker> --spec <path> --task-marker <marker>`. */
export async function runMain<T extends BaseSpec>(moduleUrl: string, run: (spec: T) => Promise<number>): Promise<void> {
  if (!process.argv[1] || moduleUrl !== pathToFileURL(process.argv[1]).href) return;
  const args = process.argv.slice(2);
  const index = args.indexOf('--spec');
  if (index < 0 || !args[index + 1] || !args.includes('--task-marker')) {
    process.stderr.write('Usage: worker --spec <path> --task-marker <marker>\n');
    process.exitCode = 2;
    return;
  }
  const code = await run(JSON.parse(readFileSync(args[index + 1] as string, 'utf8')) as T);
  process.exitCode = code;
  // Open SDK connections (event streams, pipes) must not keep a finished worker alive.
  setTimeout(() => process.exit(code), 500).unref();
}

export const IMAGE_TYPES: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
/** The largest image or PDF sent inside the message itself; a larger one is passed by its path. */
const MAX_NATIVE = 20 * 1024 * 1024;

/** `image` and `pdf` can go to a model natively; any other `file` is passed by its path. */
export interface Attachment { readonly path: string; readonly mime: string; readonly kind: 'image' | 'pdf' | 'file'; data(): string }

/**
 * Resolves the project uploads of a message (Python `_input_content`): each must be a file
 * directly in <cwd>/.coderfleet-uploads. `data()` reads it as base64.
 */
export function attachments(cwd: string, uploads: readonly string[] | undefined): Attachment[] {
  if (!uploads?.length) return [];
  const root = realpathSync(join(cwd, '.coderfleet-uploads'));
  return uploads.map(reference => {
    if (dirname(reference) !== '/workspace/.coderfleet-uploads' && dirname(reference) !== join(cwd, '.coderfleet-uploads')) throw new Error('Attachments must be project uploads');
    const path = realpathSync(join(root, basename(reference)));
    if (dirname(path) !== root || !statSync(path).isFile()) throw new Error('Attachment does not belong to this project');
    const extension = path.slice(path.lastIndexOf('.')).toLowerCase();
    const native = statSync(path).size <= MAX_NATIVE;
    const image = native ? IMAGE_TYPES[extension] : undefined;
    const kind = image ? 'image' : native && extension === '.pdf' ? 'pdf' : 'file';
    return { path, mime: image ?? (kind === 'pdf' ? 'application/pdf' : 'application/octet-stream'), kind, data: () => readFileSync(path).toString('base64') };
  });
}

/** The prompt with attachments listed by path, for whatever the agent cannot take natively. */
export function withPaths(text: string, files: readonly Attachment[]): string {
  if (!files.length) return text;
  const images = files.filter(file => file.kind === 'image');
  const others = files.filter(file => file.kind !== 'image');
  const lists = [
    images.length ? '[Attached images:\n' + images.map(file => file.path).join('\n') + ']' : '',
    others.length ? '[Attached files:\n' + others.map(file => file.path).join('\n') + ']' : '',
  ].filter(Boolean).join('\n');
  return (text ? text + '\n\n' : '') + lists;
}

/** Environment that carries a turn's machine-helper connection into its worker (helper-host.ts sets it). */
export const HELPER_URL_ENV = 'CODERFLEET_HELPER_URL';
export const HELPER_TOKEN_ENV = 'CODERFLEET_HELPER_TOKEN';
/** The MCP server name the machine helper gets in every agent; Claude shows its tools as `mcp__machine__…`. */
export const MACHINE_SERVER = 'machine';
/** How long one helper call may take, in seconds: it may wait for a person (10 minutes) and then run for up to 30. */
export const MACHINE_CALL_SECONDS = 2_500;
export interface HelperConnection { readonly url: string; readonly token: string }

/**
 * The machine helper's connection for this turn, when its project may use it. Taken out of the
 * environment, so that what the agent runs in the container does not inherit the token.
 */
export function takeHelper(): HelperConnection | undefined {
  const url = process.env[HELPER_URL_ENV]; const token = process.env[HELPER_TOKEN_ENV];
  delete process.env[HELPER_URL_ENV];
  delete process.env[HELPER_TOKEN_ENV];
  return url && token ? { url, token } : undefined;
}

/** The helper's tools (helper/src/server.ts TOOLS; test/helper-agents.test.mjs checks the two agree). */
export const MACHINE_TOOLS: readonly string[] = ['machine_info', 'run_command', 'list_serial_ports', 'read_serial'];

/**
 * Whether an approval an agent asks for is a call of the machine helper's tools, which the helper
 * rules on itself (asking here too would ask twice). Only one of its tools under the server's name
 * counts, as Claude (`mcp__machine__run_command`), Grok (`machine__run_command`) and Antigravity
 * (`mcp_machine_run_command`) spell it: an
 * agent's own tools may share the helper's names (Antigravity's shell is `run_command`), and a title
 * built from a path (`machine.py`) is not a call of the helper.
 */
export function isMachineTool(name: string): boolean { return isServerTool(MACHINE_SERVER, MACHINE_TOOLS, name); }

/** Whether `name` is one of `tools` of the MCP server `server`, as each agent spells it (see isMachineTool). */
export function isServerTool(server: string, tools: readonly string[], name: string): boolean {
  for (const prefix of ['mcp__' + server + '__', server + '__', 'mcp_' + server + '_']) {
    if (name.startsWith(prefix) && tools.includes(name.slice(prefix.length))) return true;
  }
  return false;
}
