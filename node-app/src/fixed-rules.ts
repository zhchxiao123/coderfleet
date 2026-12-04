// 固定规矩 in code. Two readings of a command, for two uses:
//
// `fixedRule` / `serious`: what waits for the person as an approval card, whoever else could approve: 领航
// (lead.ts mustAsk) and the Claude worker in the container (claude-worker.ts), in every permission mode, auto
// included. Kept to what cannot be taken back or leaves the machine: deleting a whole tree that is not throwaway,
// git clean, a push that rewrites, deletes, tags or lands on the main branch, publishing, running a deploy or
// release script, piping a download into a shell, and reading or writing a real secret file. It reads the command
// the way a shell would (words, not text): `grep deploy`, a commit message that says "push", a here-document,
// `rm -rf node_modules` and `.env.example` ask nobody.
//
// `dangerous`: the wide, text-level reading, for 领航's run_command only (lead.ts refused). That tool only looks
// and checks, so anything that so much as mentions these is refused there; nobody is asked.
//
// Shipped into containers with the worker bundle (tasks.ts BUNDLE_FILES): node builtins only.
import { posix } from 'node:path';

const DANGEROUS: readonly [RegExp, string][] = [
  [/\brm\s+(?:-\w*\s+)*-\w*[rR]|\brm\s+(?:-\S+\s+)*--recursive\b|\bfind\b.*\s-delete\b|\bshred\b/, '要删除文件'],
  [/\bgit\b[^|;&\n]*\sclean\b/, '要清掉没提交的文件（git clean）'],
  [/\bgit\b[^|;&\n]*\sreset\s[^|;&\n]*--hard\b/, '要丢掉没提交的改动（git reset --hard）'],
  [/\bgit\b[^|;&\n]*\sbranch\s[^|;&\n]*(?:-D\b|--force\b|\s-f\b)/, '要强行删除分支'],
  [/\bgit\b[^|;&\n]*\spush\b/, '要推送'],
  [/\bgit\b[^|;&\n]*\stag\s+(?!-l\b|--list\b)\S/, '要打 tag'],
  [/\b(?:npm|pnpm|yarn|cargo|twine|gem)\s+(?:\S+\s+)*(?:publish|upload)\b|\bgh\s+release\b|\brelease\.sh\b/, '要发布'],
  [/deploy/i, '看起来是部署'],
  [/\bsudo\b|\bcurl\b.*\|\s*(?:ba)?sh\b/, '要用管理员权限或直接运行下载的脚本'],
];
export const SECRET = /(?:^|[\s/'"=:])\.env(?:\.[\w.-]+)?(?=$|[\s'"])|\.ssh\/|\bid_(?:rsa|ed25519|ecdsa)\b|\.npmrc\b|\.netrc\b|\.pem\b|\bcredentials?(?:\.json)?\b|\bauth\.json\b|\.aws\/|keychain|\/proc\/\S*(?:environ|[*?[])/i;

/** Why 领航's run_command refuses a shell command outright; '' when the wide reading has nothing against it. */
export function dangerous(command: string): string {
  for (const [pattern, why] of DANGEROUS) if (pattern.test(command)) return why;
  return SECRET.test(command) ? '要动密钥或登录信息' : '';
}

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
    if (MAIN_BRANCHES.test(to.replace(/^refs\/heads\//, ''))) return '要直接推送到主分支';
  }
  return '';
}

/** Why the command these words make must wait for the person; '' when it need not. */
function rule(words: readonly string[], heres: readonly string[], cwd: string, depth: number, root = cwd): string {
  let at = 0;
  for (;;) {
    const word = words[at] ?? '';
    if (KEYWORDS.has(word) || /^[A-Za-z_]\w*=/.test(word)) { at++; continue; }
    const skip = WRAPPERS[posix.basename(word)];
    if (skip === undefined) break;
    at++;
    while (words[at]?.startsWith('-') || /^[A-Za-z_]\w*=/.test(words[at] ?? '')) at++;
    at += skip;
  }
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
  const entries = Object.entries(input);
  const command = entries.filter(([key]) => COMMAND_KEY.test(key)).map(([, value]) => words(value)).filter(Boolean).join('\n');
  const changes = Array.isArray(input.changes) ? input.changes.map(change => change && typeof change === 'object' ? (change as Record<string, unknown>).path : '') : [];
  const paths = [...entries.filter(([key]) => PATH_KEY.test(key)).map(([, value]) => value), ...changes].map(words).filter(Boolean);
  return serious(command, cwd, 0, root) || (paths.some(secretPath) ? SECRET_WHY : '');
}
/** Input fields that hold a shell command, and ones that name files, whatever case the agent writes them in. */
const COMMAND_KEY = /^(?:command|cmd|script|command_?line)$/i;
const PATH_KEY = /^(?:(?:file|target|absolute|notebook|source|destination)_?)?(?:path|file)s?$|^(?:file|target)_?(?:path|file|name)$/i;
