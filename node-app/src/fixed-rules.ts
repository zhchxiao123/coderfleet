// 固定规矩 in code.
//
// `fixedRule` / `serious`: what waits for the person as an approval card, whoever else could approve: 领航
// (lead.ts mustAsk) and the Claude worker in the container (claude-worker.ts), in every permission mode, auto
// included. Kept to what cannot be taken back or leaves the machine: deleting a whole tree that is not throwaway,
// git clean, a push that rewrites, deletes, tags or lands on the main branch, publishing, running a deploy or
// release script, piping a download into a shell, and reading or writing a real secret file. It reads the command
// the way a shell would (words, not text): `grep deploy`, a commit message that says "push", a here-document,
// `rm -rf node_modules` and `.env.example` ask nobody.
//
// Shipped into containers with the worker bundle (tasks.ts BUNDLE_FILES): node builtins only.
import { posix } from 'node:path';

const SECRET_WHY = '要动密钥或登录信息';
const ENV_SAMPLE = /^\.env\.(?:example|sample|template|dist|defaults?|schema|test)$/i;
const SSH_PUBLIC = /^(?:known_hosts(?:\.old)?|config|authorized_keys|.*\.pub)$/;

/** A path that names a real secret: a key, a token store, an environment file that is not a sample. */
export function secretPath(path: string): boolean {
  const base = posix.basename(path);
  if (/^\/proc\/[^/]+\/environ$/.test(path)) return true;
  if (/^\.env(?:\.[\w.-]+)?$/.test(base)) return !ENV_SAMPLE.test(base);
  if (/(?:^|\/)\.ssh\/[^/]+$/.test(path)) return !SSH_PUBLIC.test(base);
  if (/^id_(?:rsa|ed25519|ecdsa|dsa)$/.test(base) || /\.(?:pem|p12)$/i.test(base)) return true;
  if (/(?:^|\/)\.aws\/credentials$/.test(path)) return true;
  return ['.npmrc', '.netrc', '.git-credentials', 'credentials.json', '.credentials.json', 'auth.json'].includes(base);
}

/** One simple command: its words after quote removal, the files it redirects to or from, here-document bodies, and what joined it to the one before. */
interface Simple { words: string[]; files: string[]; heres: string[]; join: string }

/**
 * Splits a command line the way a shell would, leniently: whatever it cannot read is taken as plain text.
 * `nested` gets the text of every command substitution, to be read as a command of its own.
 */
function split(command: string, nested: string[]): Simple[] {
  const simples: Simple[] = [];
  let current: Simple = { words: [], files: [], heres: [], join: '' };
  let word = '', has = false, redirect = false;
  const pending: { tag: string; strip: boolean }[] = [];
  let hereTag = false, hereStrip = false;
  const endWord = (): void => {
    if (!has) return;
    if (hereTag) pending.push({ tag: word, strip: hereStrip });
    else if (redirect) current.files.push(word);
    else current.words.push(word);
    word = ''; has = false; redirect = false; hereTag = false;
  };
  const endSimple = (join: string): void => {
    endWord();
    if (current.words.length || current.files.length || current.heres.length) simples.push(current);
    current = { words: [], files: [], heres: [], join };
  };
  /** Text from `from` up to the parenthesis that closes one already open; the index after it. */
  const closing = (from: number): number => {
    let depth = 1, at = from;
    for (; at < command.length && depth; at++) {
      const char = command[at];
      if (char === '\\') at++;
      else if (char === '(') depth++;
      else if (char === ')') depth--;
    }
    return at;
  };
  for (let index = 0; index < command.length; index++) {
    const char = command[index] as string;
    const next = command[index + 1] ?? '';
    if (char === '\\') { if (next !== '\n') { word += next; has = true; } index++; }
    else if (char === '\'') {
      const end = command.indexOf('\'', index + 1);
      word += command.slice(index + 1, end < 0 ? command.length : end); has = true;
      index = end < 0 ? command.length : end;
    } else if (char === '"') {
      has = true;
      for (index++; index < command.length && command[index] !== '"'; index++) {
        if (command[index] === '\\' && index + 1 < command.length) word += command[++index];
        else if (command[index] === '$' && command[index + 1] === '(') { const end = closing(index + 2); nested.push(command.slice(index + 2, end - 1)); index = end - 1; }
        else if (command[index] === '`') { const end = command.indexOf('`', index + 1); nested.push(command.slice(index + 1, end < 0 ? command.length : end)); index = end < 0 ? command.length : end; }
        else word += command[index];
      }
    } else if (char === '$' && next === '(') { const end = closing(index + 2); nested.push(command.slice(index + 2, end - 1)); has = true; index = end - 1; }
    else if (char === '`') { const end = command.indexOf('`', index + 1); nested.push(command.slice(index + 1, end < 0 ? command.length : end)); has = true; index = end < 0 ? command.length : end; }
    else if (char === '#' && !has) { while (index + 1 < command.length && command[index + 1] !== '\n') index++; }
    else if (char === '\n') {
      endSimple(';');
      // The bodies of the here-documents opened on this line: text, not commands (unless a shell reads them, see `rule`).
      for (const { tag, strip } of pending.splice(0)) {
        const lines: string[] = [];
        while (index + 1 < command.length) {
          const end = command.indexOf('\n', index + 1);
          const line = command.slice(index + 1, end < 0 ? command.length : end);
          index = end < 0 ? command.length : end;
          if ((strip ? line.replace(/^\t+/, '') : line) === tag) break;
          lines.push(line);
        }
        simples.at(-1)?.heres.push(lines.join('\n'));
      }
    } else if (char === ' ' || char === '\t') endWord();
    else if (char === ';' || char === '(' || char === ')') endSimple(';');
    else if (char === '&' && next === '&') { endSimple('&&'); index++; }
    else if (char === '|') { endSimple(next === '|' ? '||' : '|'); if (next === '|' || next === '&') index++; }
    else if (char === '&' && next !== '>' && !(word === '' && /[<>]/.test(command[index - 1] ?? ''))) endSimple(';');
    else if (char === '<' && next === '<' && command[index + 2] !== '<') {
      endWord(); hereStrip = command[index + 2] === '-'; hereTag = true; index += hereStrip ? 2 : 1;
    } else if (char === '<' || char === '>') {
      // `2>`, `&>`: the number or `&` before it is part of the redirection, not a word.
      if (has && /^\d*$/.test(word)) { word = ''; has = false; }
      endWord();
      while (command[index + 1] === '>' || command[index + 1] === '<' || command[index + 1] === '|') index++;
      if (command[index + 1] === '&') { index++; while (/[\d-]/.test(command[index + 1] ?? '')) index++; }
      else redirect = true;
    } else { word += char; has = true; }
  }
  endSimple(';');
  return simples;
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
/** Commands that run another one given as their arguments: read from the first word that is a command we have a rule for. */
const CARRIERS = new Set(['ssh', 'docker', 'podman', 'kubectl', 'su', 'watch', 'flock', 'parallel', 'script', 'find', 'xargs', 'npx', 'pnpx', 'bunx', 'uv', 'poetry']);
const HEADS = new Set(['rm', 'shred', 'git', 'eval', 'npm', 'pnpm', 'yarn', 'cargo', 'twine', 'gem', 'gh', 'make', ...SHELLS]);
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'fi', 'done']);
/** Wrappers in front of a command, and how many of their own arguments to skip (options are skipped anyway). */
const WRAPPERS: Readonly<Record<string, number>> = { sudo: 0, env: 0, nohup: 0, nice: 0, exec: 0, command: 0, rtk: 0, builtin: 0, timeout: 1, stdbuf: 0, ionice: 0, setsid: 0 };
const THROWAWAY = /^\/(?:tmp|var\/tmp|dev\/shm|private\/tmp)(?:\/|$)/;
const HOME_CACHES = new Set(['.cache', '.npm', '.pnpm-store', '.gradle', '.m2', 'tmp']);
const MAIN_BRANCHES = /^(?:main|master|trunk|release|production|prod)$/;

const options = (args: readonly string[], short: string, ...long: string[]): boolean => args.some(arg =>
  arg.startsWith('--') ? long.some(name => arg === name || arg.startsWith(name + '=')) : /^-[A-Za-z\d]+$/.test(arg) && [...short].some(letter => arg.includes(letter)));
const operands = (args: readonly string[]): string[] => {
  const end = args.indexOf('--');
  return end < 0 ? args.filter(arg => !arg.startsWith('-')) : [...args.slice(0, end).filter(arg => !arg.startsWith('-')), ...args.slice(end + 1)];
};

/**
 * Deleting this whole tree is not routine: the project itself or above it, a home or system folder, the repository's .git.
 * `cwd`: where the command runs (relative targets are read from there); `root`: the project, when it runs elsewhere.
 */
function precious(target: string, cwd: string, root = cwd): boolean {
  let path = target.replace(/^\$\{?HOME\}?(?=\/|$)/, '~');
  if (path.startsWith('~')) {
    const parts = path.replace(/^~[^/]*/, '').split('/').filter(part => part && part !== '*');
    return parts.length === 0 || (parts.length === 1 && !HOME_CACHES.has(parts[0] as string));
  }
  if (path.includes('$')) return false;
  if (!path.startsWith('/')) {
    path = posix.normalize(path);
    if (path === '.' || path === '*' || path === '..' || path.startsWith('../') || posix.basename(path) === '.git') return true;
    if (!cwd) return false;
    path = posix.join(cwd, path);
  }
  path = posix.normalize(path).replace(/(?:\/\*?)+$/, '') || '/';
  if (THROWAWAY.test(path)) return false;
  const parts = path.split('/').filter(Boolean);
  if (parts.length <= 1 || (parts.length === 2 && (parts[0] === 'home' || parts[0] === 'Users'))) return true;
  if (posix.basename(path) === '.git') return true;
  return [cwd, root].some(dir => Boolean(dir) && (posix.normalize(dir) === path || posix.normalize(dir).startsWith(path + '/')));
}

/** The fixed rule a push straight to a main branch trips. */
export const PUSH_MAIN = '要直接推送到主分支';
function git(args: readonly string[]): string {
  let index = 0;
  while (index < args.length && args[index]?.startsWith('-')) index += args[index] === '-C' || args[index] === '-c' ? 2 : 1;
  const sub = args[index] ?? '';
  const rest = args.slice(index + 1);
  // Only what is ignored (-X) is build output; a dry run deletes nothing.
  if (sub === 'clean') return options(rest, 'f', '--force') && !options(rest, 'nX', '--dry-run') ? '要清掉没提交的文件（git clean）' : '';
  if (sub !== 'push') return '';
  if (options(rest, 'f', '--force', '--force-with-lease', '--force-if-includes', '--mirror')) return '要强推（会改写远端的历史）';
  if (options(rest, 'd', '--delete', '--prune')) return '要删除远端的分支或 tag';
  if (options(rest, '', '--tags', '--follow-tags')) return '要推送 tag（可能触发发布）';
  const refs = operands(rest).slice(1);
  if (refs[0] === 'tag') return '要推送 tag（可能触发发布）';
  for (const ref of refs) {
    if (ref.startsWith('+')) return '要强推（会改写远端的历史）';
    if (ref.startsWith(':')) return '要删除远端的分支或 tag';
    const to = ref.slice(ref.indexOf(':') + 1);
    if (to.startsWith('refs/tags/') || /^(?:[\w-]+-)?v\d+(?:\.\d+)+/.test(to)) return '要推送 tag（可能触发发布）';
    if (MAIN_BRANCHES.test(to.replace(/^refs\/heads\//, ''))) return PUSH_MAIN;
  }
  return '';
}

/** Where the command itself is among these words: after keywords, assignments and wrappers (sudo, env, timeout…). */
function head(words: readonly string[]): number {
  let at = 0;
  for (;;) {
    const word = words[at] ?? '';
    if (KEYWORDS.has(word) || /^[A-Za-z_]\w*=/.test(word)) { at++; continue; }
    const skip = WRAPPERS[posix.basename(word)];
    if (skip === undefined) return at;
    at++;
    while (words[at]?.startsWith('-') || /^[A-Za-z_]\w*=/.test(words[at] ?? '')) at++;
    at += skip;
  }
}

/** Why the command these words make must wait for the person; '' when it need not. */
function rule(words: readonly string[], heres: readonly string[], cwd: string, depth: number, root = cwd): string {
  const at = head(words);
  const name = posix.basename(words[at] ?? '');
  const args = words.slice(at + 1);
  if (!name) return '';
  if (name === 'rm') return options(args, 'rR', '--recursive') && operands(args).some(target => precious(target, cwd, root)) ? '要删除整个目录：' + operands(args).filter(target => precious(target, cwd, root)).join(' ') : '';
  if (name === 'shred') return '要彻底抹掉文件';
  if (name === 'git') return git(args);
  if (name === 'eval') return serious(args.join(' '), cwd, depth + 1, root);
  if (SHELLS.has(name)) {
    const flag = args.findIndex(arg => /^-[a-z]*c$/.test(arg));
    const inner = [...(flag >= 0 ? [args[flag + 1] ?? ''] : []), ...heres].map(text => serious(text, cwd, depth + 1, root)).find(Boolean);
    if (inner) return inner;
  }
  if (['npm', 'pnpm', 'yarn', 'cargo', 'twine', 'gem', 'bun'].includes(name)) {
    const [first, second] = operands(args);
    if (first === 'publish' || (name === 'twine' && first === 'upload') || (name === 'gem' && first === 'push')) return '要发布';
    const script = first === 'run' || first === 'run-script' ? second ?? '' : name === 'yarn' || name === 'pnpm' || name === 'bun' ? first ?? '' : '';
    if (/deploy/i.test(script)) return '要部署（' + script + '）';
    if (/^(?:publish|release)(?:$|[:_-])/i.test(script)) return '要发布（' + script + '）';
    return '';
  }
  if (name === 'gh') return args[0] === 'release' && ['create', 'upload', 'delete', 'edit'].includes(args[1] ?? '') ? '要发布' : '';
  if (name === 'make') { const target = operands(args).find(arg => /deploy|^(?:publish|release)$/i.test(arg) && !arg.includes('=')); return target ? '要部署或发布（make ' + target + '）' : ''; }
  // A script run by name, or handed to an interpreter.
  const script = posix.basename(SHELLS.has(name) || ['node', 'python', 'python3'].includes(name) ? operands(args)[0] ?? '' : words[at]?.includes('/') ? name : '');
  if (/deploy/i.test(script)) return '要部署（' + script + '）';
  if (/^release(?:[\w-]*\.(?:sh|mjs|js|py))?$/.test(script)) return '要发布（' + script + '）';
  if (name === 'find' && (args.includes('-delete') || args.some((arg, index) => arg === '-exec' && posix.basename(args[index + 1] ?? '') === 'rm'))) {
    const first = args.findIndex(arg => /^[-(!]/.test(arg));
    const roots = first < 0 ? args : args.slice(0, first);
    const filtered = args.some(arg => /^-i?(?:name|path|regex|wholename)$/.test(arg));
    const bad = (roots.length ? roots : ['.']).filter(start => precious(start, cwd, root) && !(filtered && !/^[/~$]|^\.\./.test(start)));
    if (bad.length) return '要删除整个目录：' + bad.join(' ');
  }
  if (CARRIERS.has(name) && depth < 4) {
    for (let index = 0; index < args.length; index++) {
      const arg = args[index] as string;
      const why = /\s/.test(arg) ? serious(arg, cwd, depth + 1, root) : HEADS.has(posix.basename(arg)) ? rule(args.slice(index), [], cwd, depth + 1, root) : '';
      if (why) return why;
    }
  }
  return '';
}

/** Commands that only print, and the git subcommands that only read (or fetch): what may stand beside a granted push. */
const PRINTS = new Set(['echo', 'head', 'tail', 'wc', 'true']);
const GIT_READS = new Set(['log', 'status', 'diff', 'show', 'rev-parse']);
const PUSH_FLAGS = new Set(['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '--progress', '--no-progress', '--porcelain']);
const REF_NAME = /^[A-Za-z0-9][\w./-]*$/;
/**
 * Whether a command is one plain push of `branch` to `remote` and otherwise only looks: what a decision the user gave on a
 * card for exactly that push may let through without asking again (lead.ts `pushGranted`). Read strictly, since whatever is
 * beside the push runs before it: `git push <remote> <branch>` once, with no option that changes what is pushed or where, and
 * around it only `git fetch <remote> [<branch>]`, the git subcommands that read, and commands that print. Nothing that moves
 * a branch, changes the directory, the remote or the environment, no substitution, no file written. Anything else is false,
 * and the push is asked of the user as every other.
 */
export function onlyPushes(command: string, remote: string, branch: string): boolean {
  if (!REF_NAME.test(branch) || !REF_NAME.test(remote)) return false;
  const nested: string[] = [];
  const simples = split(command, nested);
  if (nested.length || !simples.length) return false;
  let pushes = 0;
  for (const simple of simples) {
    if (simple.heres.length || simple.files.some(file => !['&1', '&2', '/dev/null'].includes(file))) return false;
    const [name, ...args] = simple.words;
    if (!name || simple.words.some(word => /[$`*?{}~]|^-c$|^--output/.test(word))) return false;
    if (PRINTS.has(name)) continue;
    if (name !== 'git') return false;
    const [sub, ...rest] = args;
    if (sub === 'push') {
      const refs = rest.filter(arg => !arg.startsWith('-'));
      if (rest.some(arg => arg.startsWith('-') && !PUSH_FLAGS.has(arg))) return false;
      if (refs.length !== 2 || refs[0] !== remote || (refs[1] !== branch && refs[1] !== branch + ':' + branch)) return false;
      pushes += 1;
    } else if (sub === 'fetch') {
      if (rest.some(arg => !(arg === '-q' || arg === '--quiet' || REF_NAME.test(arg)))) return false;
    } else if (!sub || !GIT_READS.has(sub)) return false;
  }
  return pushes === 1;
}

/** Why a shell command must wait for the person, read as a shell would read it; '' when nothing in it is serious. */
export function serious(command: string, cwd = '', depth = 0, root = cwd): string {
  if (depth > 4) return '';
  const nested: string[] = [];
  const simples = split(command, nested);
  for (const [index, simple] of simples.entries()) {
    const why = rule(simple.words, simple.heres, cwd, depth, root);
    if (why) return why;
    if ([...simple.words, ...simple.files].some(secretPath)) return SECRET_WHY;
    const before = simples[index - 1];
    const runs = simple.words.find(word => !WRAPPERS[posix.basename(word)] && WRAPPERS[posix.basename(word)] !== 0 && !word.startsWith('-')) ?? '';
    if (simple.join === '|' && before && SHELLS.has(posix.basename(runs)) && before.words.some(word => ['curl', 'wget'].includes(posix.basename(word)))) return '要直接运行下载的脚本';
  }
  for (const inner of nested) { const why = serious(inner, cwd, depth + 1, root); if (why) return why; }
  return '';
}

const words = (value: unknown): string => Array.isArray(value) ? value.map(item => typeof item === 'string' ? item : '').join(' ') : typeof value === 'string' ? value : '';

/**
 * Why a tool call with this input must go to the user: its command, or a file path it touches; '' when nothing.
 * `cwd`, when known, is where the call runs: deleting that folder or one above it counts. `root`: the project, when
 * the call runs somewhere else (a command's own working directory): deleting it or above it counts too.
 */
export function fixedRule(input: Record<string, unknown>, cwd = '', root = cwd): string {
  // Each agent names its fields its own way: Claude `command` / `file_path`, Grok `target_file`, Antigravity
  // `CommandLine` / `Path` / `AbsolutePath`, Codex `changes[].path` (apply_patch, read by guard.ts).
  return serious(commandOf(input), cwd, 0, root) || (pathsOf(input).some(secretPath) ? SECRET_WHY : '');
}
/** The shell command a tool call's input holds ('' when none). */
export function commandOf(input: Record<string, unknown>): string {
  return Object.entries(input).filter(([key]) => COMMAND_KEY.test(key)).map(([, value]) => words(value)).filter(Boolean).join('\n');
}
/** The file paths a tool call's input names. */
export function pathsOf(input: Record<string, unknown>): string[] {
  const changes = Array.isArray(input.changes) ? input.changes.map(change => change && typeof change === 'object' ? (change as Record<string, unknown>).path : '') : [];
  return [...Object.entries(input).filter(([key]) => PATH_KEY.test(key)).map(([, value]) => value), ...changes].map(words).filter(Boolean);
}
/** Input fields that hold a shell command, and ones that name files, whatever case the agent writes them in. */
const COMMAND_KEY = /^(?:command|cmd|script|command_?line)$/i;
const PATH_KEY = /^(?:(?:file|target|absolute|notebook|source|destination)_?)?(?:path|file)s?$|^(?:file|target)_?(?:path|file|name)$/i;

// ── What leaves the conversation's own branch or this machine (`leaving`) ──
//
// Not a fixed rule: a conversation's own turn runs these as it always did (pushing its work branch, opening a PR). It is what
// 领航 never approves for the user by itself (lead-work.ts `userOnly`): a merge, which may land on the main branch, and anything
// outward. Read the way the fixed rules are (the same parser, wrappers, `sh -c`, `eval`, substitutions, commands run by
// another); what it cannot tell is taken as leaving: a git subcommand or a gh action it does not know (an alias, say).

const LEAVE_PUSH = '要推送到远端';
const LEAVE_MERGE = '要合并分支（可能合进主分支）';
const LEAVE_NET = '要往外发东西（网络写入、连别的机器或发邮件）';
/** git subcommands that change nothing outside this repository and land nothing on another branch. */
const GIT_LOCAL = new Set(['status', 'log', 'diff', 'show', 'add', 'commit', 'restore', 'checkout', 'switch', 'branch', 'stash', 'rev-parse', 'ls-files', 'ls-tree', 'blame',
  'grep', 'init', 'config', 'worktree', 'mv', 'rm', 'reset', 'clean', 'describe', 'shortlog', 'reflog', 'remote', 'fetch', 'clone', 'apply', 'format-patch', 'notes',
  'bisect', 'gc', 'fsck', 'cat-file', 'show-ref', 'symbolic-ref', 'name-rev', 'archive', 'version', 'help', 'var', 'check-ignore', 'sparse-checkout', 'for-each-ref',
  'rev-list', 'range-diff', 'whatchanged', 'hash-object', 'merge-base', 'difftool', 'count-objects', 'revert', 'submodule', 'lfs', 'tag', 'update-ref', 'ls-remote',
  'maintenance', 'verify-commit', 'verify-tag', 'request-pull', 'mergetool', 'cherry']);
const GIT_MERGE = new Set(['merge', 'rebase', 'pull', 'cherry-pick', 'am']);
/** A gh command that only reads: these top-level commands, or the action (second word) of the others. */
const GH_READ = new Set(['search', 'status', 'browse', 'version', 'help', 'completion', 'auth', 'config']);
const GH_READ_ACTIONS = new Set(['view', 'list', 'ls', 'status', 'diff', 'checks', 'watch', 'download', 'clone', 'checkout', 'verify']);
const NET_ALWAYS = new Set(['ssh', 'scp', 'sftp', 'ftp', 'telnet', 'nc', 'ncat', 'netcat', 'socat', 'mail', 'mailx', 'sendmail', 'mutt', 'msmtp', 'swaks']);
const KUBE_READ = new Set(['get', 'describe', 'logs', 'top', 'explain', 'version', 'api-resources', 'api-versions', 'cluster-info', 'config', 'diff', 'auth', 'wait', 'events']);

const mainRef = (ref: string): boolean => MAIN_BRANCHES.test(ref.replace(/^\+/, '').replace(/^refs\/heads\//, '').replace(/^[\w.-]+\//, ''));
/** A short option's letters, up to one that takes a value (the rest of the word, or the next one, is that value). */
const methodOf = (args: readonly string[], short: string, long: string): string => {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] as string;
    if (arg === long) return args[index + 1] ?? '';
    if (arg.startsWith(long + '=')) return arg.slice(long.length + 1);
    if (short && /^-[A-Za-z]/.test(arg) && !arg.startsWith('--')) { const at = arg.indexOf(short); if (at > 0) return arg.slice(at + 1) || (args[index + 1] ?? ''); }
  }
  return '';
};
const writes = (method: string): boolean => Boolean(method) && !/^(?:GET|HEAD|OPTIONS)$/i.test(method);

function gitLeaves(args: readonly string[], depth: number): string {
  let index = 0;
  while (index < args.length && args[index]?.startsWith('-')) index += ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'].includes(args[index] as string) ? 2 : 1;
  const sub = args[index] ?? '';
  const rest = args.slice(index + 1);
  const refs = operands(rest);
  if (!sub) return '';
  if (sub === 'push' || sub === 'send-email') return LEAVE_PUSH;
  if (GIT_MERGE.has(sub)) return rest.some(arg => ['--abort', '--quit', '--skip'].includes(arg)) ? '' : LEAVE_MERGE;
  if (!GIT_LOCAL.has(sub)) return '要运行一个认不出的 git 命令「' + sub + '」（可能是别名，可能会推送或合并）';
  if (sub === 'lfs') return refs[0] === 'push' ? LEAVE_PUSH : '';
  if (sub === 'submodule') return rest.filter(arg => /\s/.test(arg)).map(arg => leaving(arg, depth + 1)).find(Boolean) ?? '';
  if (sub === 'tag') return refs.length && !options(rest, 'lnv', '--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--verify') ? '要打 tag' : '';
  // Moving the main branch itself to other work is a merge by other means.
  if ((sub === 'branch' && options(rest, 'fmMcC', '--force', '--move', '--copy')) || (sub === 'checkout' && options(rest, 'B')) || (sub === 'switch' && options(rest, 'C', '--force-create')) || sub === 'update-ref') {
    return refs.some(mainRef) ? LEAVE_MERGE : '';
  }
  if (sub === 'fetch') return refs.some(ref => ref.includes(':') && mainRef(ref.slice(ref.indexOf(':') + 1))) ? LEAVE_MERGE : '';
  return '';
}

function ghLeaves(args: readonly string[]): string {
  const words = operands(args);
  const [sub = '', action = ''] = words;
  if (!sub || GH_READ.has(sub)) return '';
  if (sub === 'api') {
    const method = methodOf(args, 'X', '--method');
    const fields = options(args, 'fF', '--field', '--raw-field', '--input');
    return writes(method) || (!method && fields) ? '要在 GitHub 上写东西（gh api）' : '';
  }
  return GH_READ_ACTIONS.has(action) ? '' : '要在 GitHub 上做「' + [sub, action].filter(Boolean).join(' ') + '」（建 PR、评论、发布这类往外发的事）';
}

function curlLeaves(name: string, args: readonly string[]): boolean {
  if (name === 'wget') return args.some(arg => /^--(?:post|body)-(?:data|file)\b/.test(arg)) || writes(methodOf(args, '', '--method'));
  if (args.some(arg => /^--(?:data|form|upload-file|json|mail-rcpt)\b/.test(arg))) return true;
  // Short options: d, F, T send; X names the method. Letters after one that takes a value are that value.
  for (const arg of args) {
    if (!/^-[A-Za-z]/.test(arg) || arg.startsWith('--')) continue;
    for (const letter of arg.slice(1)) {
      if ('dFT'.includes(letter)) return true;
      if ('oHuAebcmwxrEKCYyzUQX'.includes(letter)) break;
    }
  }
  return writes(methodOf(args, 'X', '--request'));
}

function leaves(words: readonly string[], heres: readonly string[], depth: number): string {
  const at = head(words);
  const name = posix.basename(words[at] ?? '');
  const args = words.slice(at + 1);
  if (!name) return '';
  // Behind a wrapper whose own arguments were not all skipped (`sudo -u someone git push`): from the first command it may run.
  if (at > 0 && !LEAVE_HEADS.has(name)) {
    const next = words.findIndex((word, index) => index > at && LEAVE_HEADS.has(posix.basename(word)));
    if (next > 0) return leaves(words.slice(next), heres, depth + 1);
  }
  if (name === 'git') return gitLeaves(args, depth);
  if (name === 'gh') return ghLeaves(args);
  if (name === 'curl' || name === 'wget') return curlLeaves(name, args) ? LEAVE_NET : '';
  if (NET_ALWAYS.has(name)) return LEAVE_NET;
  if (name === 'rsync') return args.some(arg => /^[^/=-][^/]*:|^rsync:\/\//.test(arg)) || options(args, 'e', '--rsh') ? LEAVE_NET : '';
  if (name === 'kubectl') { const [sub = ''] = operands(args); return sub && !KUBE_READ.has(sub) ? '要改集群里的东西（kubectl ' + sub + '）' : ''; }
  if (['docker', 'podman'].includes(name) && (operands(args).slice(0, 2).includes('push') || args.includes('--push'))) return '要推送镜像';
  if (['npm', 'pnpm', 'yarn', 'cargo', 'bun'].includes(name)) {
    const [first = '', second = ''] = operands(args);
    if (['publish', 'unpublish', 'deprecate', 'dist-tag', 'owner', 'access', 'yank'].includes(first) || (first === 'npm' && second === 'publish')) return '要发布';
  }
  if (name === 'eval') return leaving(args.join(' '), depth + 1);
  if (SHELLS.has(name)) {
    const flag = args.findIndex(arg => /^-[a-z]*c$/.test(arg));
    const inner = [...(flag >= 0 ? [args[flag + 1] ?? ''] : []), ...heres].map(text => leaving(text, depth + 1)).find(Boolean);
    if (inner) return inner;
  }
  if (CARRIERS.has(name) && depth < 4) {
    for (let index = 0; index < args.length; index++) {
      const arg = args[index] as string;
      const why = /\s/.test(arg) ? leaving(arg, depth + 1) : LEAVE_HEADS.has(posix.basename(arg)) ? leaves(args.slice(index), [], depth + 1) : '';
      if (why) return why;
    }
  }
  return '';
}
const LEAVE_HEADS = new Set(['git', 'gh', 'curl', 'wget', 'rsync', 'kubectl', 'npm', 'pnpm', 'yarn', 'cargo', 'eval', ...NET_ALWAYS, ...SHELLS]);

/**
 * Why running this command would merge a branch (which may be the main one) or reach outside this machine (a push of any
 * branch, a PR or anything else written on GitHub, a network write, another machine, mail, publishing an image or package);
 * '' when it does neither. What it cannot read for sure counts as leaving.
 */
export function leaving(command: string, depth = 0): string {
  if (depth > 4) return '';
  const nested: string[] = [];
  for (const simple of split(command, nested)) { const why = leaves(simple.words, simple.heres, depth); if (why) return why; }
  for (const inner of nested) { const why = leaving(inner, depth + 1); if (why) return why; }
  return '';
}

// ── Secret-looking content, hidden (`masked`) ──

const HIDDEN = '***';
/** A variable or key named like it holds a secret. */
const SECRET_NAME = '[A-Za-z0-9_.-]*(?:passw(?:or)?d|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?|auth[_-]?key|session[_-]?key|signing[_-]?key|encryption[_-]?key)[A-Za-z0-9_.-]*';
const TOKENS: readonly RegExp[] = [
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}/g, /\bsk-[A-Za-z0-9_-]{16,}/g, /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g, /\bglpat-[A-Za-z0-9_-]{16,}/g, /\bnpm_[A-Za-z0-9]{30,}/g, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];
/** A value that only names where the secret comes from (a variable, a placeholder, code): left as it is. */
const NOT_A_VALUE = /^(?:\$|\{|<|\(|\[|%|process\.env|os\.environ|env\.|getenv)|\(|[;,]$|^(?:string|number|boolean|any|unknown|null|undefined|true|false|none|str|int|bool|bytes|optional)$/i;
const hideValue = (before: string, value: string): string => NOT_A_VALUE.test(value) || /^\*+$/.test(value) ? before + value : before + HIDDEN;

/**
 * Text with what looks like a secret replaced by ***: private key blocks, credentials in a URL, the common token shapes, an
 * Authorization header's value, and the value given to a variable or key named like a secret (password=…, API_KEY: …, "token": "…").
 * The common shapes only, not a promise that nothing is left: a secret with none of these shapes, under a name that says
 * nothing, goes through.
 */
export function masked(value: string): string {
  let result = value.replace(/-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g, (_, kind: string) => '-----BEGIN ' + kind + 'PRIVATE KEY-----\n' + HIDDEN + '\n-----END ' + kind + 'PRIVATE KEY-----')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@'"]+):([^\s/@'"]+)@/gi, '$1$2:' + HIDDEN + '@')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@'"]{16,})@/gi, '$1' + HIDDEN + '@');
  for (const pattern of TOKENS) result = result.replace(pattern, HIDDEN);
  result = result.replace(/\b((?:authorization|proxy-authorization)["']?\s*[:=]\s*["']?(?:(?:basic|bearer|token|digest)\s+)?)([^\s"',;]+)/gi, (_, before: string, secret: string) => hideValue(before, secret))
    .replace(/(\bBearer\s+)([A-Za-z0-9._~+/=-]{12,})/g, (_, before: string, secret: string) => hideValue(before, secret))
    .replace(new RegExp('(?<![\\w.-])(' + SECRET_NAME + '["\']?\\s*(?:=>|[:=])\\s*)(["\'`])([^"\'`\\n]*)\\2', 'gi'), (whole: string, before: string, quote: string, secret: string) => secret.trim() ? hideValue(before + quote, secret) + quote : whole)
    // Unquoted (an environment file, a config line, `grep` output of one): up to the end of the word.
    // (A count of tokens is not one: max_tokens: 4096.)
    .replace(new RegExp('(?<![\\w.-])(' + SECRET_NAME + '\\s*[:=]\\s*)([^\\s#\'"`=*][^\\s#]*)', 'gi'), (_, before: string, secret: string) => /tokens\W*$/i.test(before) && /^\d+$/.test(secret) ? before + secret : hideValue(before, secret));
  return result;
}
