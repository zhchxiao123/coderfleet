// What 领航's run_command may run: only commands that look and check (read files, read-only git,
// run tests, look at processes and disks). Its rule is that run_command changes nothing; a list of
// what is forbidden cannot keep that (sed -i, git commit, npm install, a redirect…), so this is a
// list of what is allowed, and anything it cannot read for sure is refused. The fixed rules
// (`dangerous` in lead.ts) still come first, as a second guard.
//
// The command is split as a shell would at the top level: `;`, newlines, `&&`, `||` and `|` join
// simple commands, each of which must be allowed. Refused outright: command substitution, process
// substitution, subshells and groups, running in the background, here-documents, and output
// redirections other than to /dev/null or between streams.

/** Variables a command may be given in front of it. */
const ASSIGNABLE = new Set(['CI', 'NODE_ENV', 'FORCE_COLOR', 'NO_COLOR', 'TZ', 'LANG', 'LC_ALL', 'TERM', 'COLUMNS']);

/** Commands that only read or print, whatever their arguments (those that can write are below, with rules). */
const READERS = new Set([
  'cat', 'head', 'tail', 'ls', 'wc', 'stat', 'du', 'df', 'pwd', 'echo', 'printf', 'diff', 'cmp', 'comm', 'nl', 'cut', 'tr',
  'basename', 'dirname', 'realpath', 'readlink', 'which', 'true', 'false', 'test', '[', 'sleep', 'uptime', 'free', 'ps', 'pgrep',
  'id', 'whoami', 'uname', 'nproc', 'lsof', 'jq', 'grep', 'egrep', 'fgrep', 'column', 'fold', 'expand', 'md5sum', 'sha1sum',
  'sha256sum', 'cksum', 'od', 'hexdump', 'strings', 'tac', 'rev', 'seq', 'cd', 'pytest',
]);

const options = (args: readonly string[]): string[] => args.filter(arg => arg.startsWith('-'));
const positional = (args: readonly string[]): string[] => args.filter(arg => !arg.startsWith('-'));
const has = (args: readonly string[], ...flags: string[]): boolean => args.some(arg => flags.some(flag => arg === flag || arg.startsWith(flag + '=')));
/** A short-option cluster (`-ni`) or long option naming `letter` / `long`. */
const flag = (args: readonly string[], letter: string, long: string): boolean =>
  args.some(arg => (/^-[A-Za-z]+$/.test(arg) && arg.includes(letter)) || arg === '--' + long || arg.startsWith('--' + long + '='));

const GIT_READ = new Set(['status', 'log', 'diff', 'show', 'blame', 'rev-parse', 'ls-files', 'ls-tree', 'grep', 'describe', 'shortlog', 'cat-file',
  'merge-base', 'rev-list', 'name-rev', 'count-objects', 'whatchanged', 'check-ignore', 'show-ref', 'for-each-ref', 'diff-tree', 'diff-index', 'diff-files']);

function git(args: readonly string[]): string {
  let index = 0;
  // Options before the subcommand: where to look, and nothing that runs anything.
  while (index < args.length && args[index]?.startsWith('-')) {
    const arg = args[index] as string;
    if (arg === '-C') index += 2;
    else if (arg === '-c') {
      const value = args[index + 1] ?? '';
      if (!/^(safe\.directory|color\.[\w.]+|core\.quotepath)=/.test(value)) return 'git -c 只放行 safe.directory、color.*、core.quotepath';
      index += 2;
    } else if (arg === '--no-pager' || arg.startsWith('--git-dir=') || arg.startsWith('--work-tree=')) index += 1;
    else return 'git 的选项 ' + arg + ' 不在白名单里';
  }
  const sub = args[index] ?? '';
  const rest = args.slice(index + 1);
  if (has(rest, '--output', '--ext-diff', '--textconv') || rest.some(arg => arg.startsWith('--output'))) return 'git ' + sub + ' 不能写文件或调外部程序';
  if (GIT_READ.has(sub)) return '';
  const listing = (allowed: (args: readonly string[]) => boolean, what: string): string => allowed(rest) ? '' : 'git ' + sub + ' 只放行 ' + what;
  switch (sub) {
    case 'branch': return listing(list => !has(list, '-d', '-D', '-m', '-M', '-c', '-C', '-f', '-u', '--delete', '--move', '--copy', '--force', '--set-upstream-to', '--unset-upstream', '--edit-description', '--track')
      && (!positional(list).length || has(list, '--list', '-l', '--contains', '--merged', '--no-merged', '--points-at')), '列出分支');
    case 'tag': return listing(list => !positional(list).length || (has(list, '-l', '--list') && !has(list, '-d', '-a', '-s', '-f', '-m', '--delete')), '列出 tag（-l）');
    case 'remote': return listing(list => !list.length || (list.length === 1 && list[0] === '-v') || list[0] === 'show' || list[0] === 'get-url', '查看远端');
    case 'stash': return listing(list => list[0] === 'list' || list[0] === 'show', 'stash list / show');
    case 'worktree': return listing(list => list[0] === 'list', 'worktree list');
    case 'config': return listing(list => list.some(arg => arg.startsWith('--get') || arg === '--list' || arg === '-l'), '读配置（--get / --list）');
    case 'submodule': return listing(list => list[0] === 'status', 'submodule status');
    case 'reflog': return listing(list => !list.length || list[0] === 'show' || list[0]?.startsWith('-') === true, '查看 reflog');
    default: return 'git ' + (sub || '') + ' 不是只读的 git 命令';
  }
}

/** Running a project's tests (or a type check without output): what each tool may be asked. */
function tests(name: string, args: readonly string[]): string | undefined {
  const first = args[0] ?? '';
  const ok = (allowed: boolean, what: string): string => allowed ? '' : name + ' 只放行 ' + what;
  switch (name) {
    case 'npm': case 'pnpm': case 'yarn': {
      const script = first === 'run' || first === 'run-script' ? args[1] ?? '' : first;
      return ok(['test', 't', 'ls', 'list', '-v', '--version'].includes(first) || ((first === 'run' || first === 'run-script') && /^(test|check|typecheck)(:[\w:-]+)?$/.test(script))
        || (name === 'yarn' && /^(test|check|typecheck)(:[\w:-]+)?$/.test(first)), '跑测试（test、run test*、run check / typecheck）和 ls');
    }
    case 'npx': return ok((first === 'tsc' && args.includes('--noEmit')) || first === 'vitest' || first === 'jest', 'tsc --noEmit、vitest、jest');
    case 'tsc': return ok(args.includes('--noEmit'), '--noEmit');
    case 'node': return ok(first === '--test' || first === '-v' || first === '--version', '--test 和 --version');
    case 'python': case 'python3': return ok((first === '-m' && ['pytest', 'unittest'].includes(args[1] ?? '')) || first === '--version' || first === '-V', '-m pytest / -m unittest');
    case 'go': return ok(['test', 'vet', 'version', 'list', 'env'].includes(first), 'test、vet、version、list、env');
    case 'cargo': return ok((['test', 'check', 'clippy', 'tree', 'metadata', '--version'].includes(first)) && !args.includes('--fix'), 'test、check、clippy（不带 --fix）、tree');
    case 'make': return ok(positional(args).length > 0 && positional(args).every(target => ['test', 'tests', 'check'].includes(target)) && options(args).every(arg => arg === '-k' || arg === '-s'), 'test / check');
    case 'flutter': case 'dart': return ok(['test', 'analyze', '--version'].includes(first), 'test、analyze');
    case 'mvn': return ok(first === 'test' || first === '-v' || first === '--version', 'test');
    case 'gradle': case './gradlew': return ok(first === 'test' || first === 'check', 'test、check');
    default: return undefined;
  }
}

/** Why one simple command is not allowed; '' when it is. */
function simple(words: readonly string[]): string {
  let index = 0;
  for (; index < words.length && /^[A-Za-z_]\w*=/.test(words[index] as string); index += 1) {
    const name = (words[index] as string).split('=')[0] as string;
    if (!ASSIGNABLE.has(name)) return '命令前设了变量 ' + name;
  }
  const name = words[index];
  if (name === undefined) return '';
  const args = words.slice(index + 1);
  if (name.includes('$')) return '命令名不能是变量';
  if (READERS.has(name)) return '';
  switch (name) {
    case 'date': return flag(args, 's', 'set') ? 'date -s 会改系统时间' : '';
    case 'hostname': return positional(args).length ? 'hostname 带参数会改主机名' : '';
    case 'tree': return args.some(arg => arg === '-o' || /^-[A-Za-z]*o/.test(arg)) ? 'tree -o 会写文件' : '';
    case 'file': return flag(args, 'C', 'compile') ? 'file -C 会写文件' : '';
    case 'rg': return has(args, '--pre', '--pre-glob') ? 'rg --pre 会运行别的程序' : '';
    case 'find': {
      const bad = args.find(arg => ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'].includes(arg));
      return bad ? 'find ' + bad + ' 会改文件或运行别的命令' : '';
    }
    case 'sort': return has(args, '-o', '--output') || args.some(arg => /^-[A-Za-z]*o/.test(arg)) ? 'sort -o 会写文件' : '';
    case 'uniq': return positional(args).length > 1 ? 'uniq 的第二个文件是输出，会被写' : '';
    case 'xxd': return flag(args, 'r', 'revert') ? 'xxd -r 会写文件' : '';
    case 'top': return args.includes('-b') ? '' : 'top 只放行 -b（批处理）';
    case 'sed': {
      // Only printing lines by number: `sed -n '10,40p' file`. Anything else could write (-i, w, e).
      const script = positional(args)[0] ?? '';
      return options(args).every(arg => arg === '-n') && args.includes('-n') && /^(\d+|\$)(,(\d+|\$))?p$/.test(script) ? '' : 'sed 只放行 sed -n \'起,止p\' 按行打印';
    }
    case 'git': return git(args);
    default: return tests(name, args) ?? name + ' 不在查证命令的白名单里';
  }
}

/**
 * Why `command` is not one run_command may run; '' when every simple command in it is allowed.
 * A word's quotes are removed the way the shell removes them, so `grep "a|b"` is one pattern.
 */
export function checkOnly(command: string): string {
  const segments: string[][] = [[]];
  let word: string | undefined;
  const end = (): void => { if (word !== undefined) (segments.at(-1) as string[]).push(word); word = undefined; };
  const next = (): void => { end(); segments.push([]); };
  const add = (value: string): void => { word = (word ?? '') + value; };
  /** `$((…))` (arithmetic) is let through when it is only numbers and operators. */
  const arithmetic = (at: number): number => {
    const close = command.indexOf('))', at + 3);
    return close > 0 && /^[\d\s+\-*/%()]*$/.test(command.slice(at + 3, close)) ? close + 2 : -1;
  };
  let index = 0;
  while (index < command.length) {
    const char = command[index] as string;
    const after = command[index + 1] ?? '';
    if (char === '\'') {
      const close = command.indexOf('\'', index + 1);
      if (close < 0) return '引号没有配对';
      add(command.slice(index + 1, close)); index = close + 1; continue;
    }
    if (char === '"') {
      let at = index + 1;
      add('');
      for (;;) {
        const inner = command[at];
        if (inner === undefined) return '引号没有配对';
        if (inner === '"') break;
        if (inner === '\\') { add(command[at + 1] ?? ''); at += 2; continue; }
        if (inner === '`' || (inner === '$' && command[at + 1] === '(')) {
          const skip = inner === '$' && command[at + 2] === '(' ? arithmetic(at) : -1;
          if (skip < 0) return '用了命令替换';
          add(command.slice(at, skip)); at = skip; continue;
        }
        add(inner); at += 1;
      }
      index = at + 1; continue;
    }
    if (char === '\\') { add(after); index += 2; continue; }
    if (char === '`') return '用了命令替换';
    if (char === '$' && after === '(') {
      const skip = command[index + 2] === '(' ? arithmetic(index) : -1;
      if (skip < 0) return '用了命令替换';
      add(command.slice(index, skip)); index = skip; continue;
    }
    if (char === ' ' || char === '\t') { end(); index += 1; continue; }
    if (char === '\n' || char === ';') { next(); index += 1; continue; }
    if (char === '|') { next(); index += after === '|' ? 2 : 1; continue; }
    if (char === '&') {
      if (after === '&') { next(); index += 2; continue; }
      if (after === '>') { index += 1; continue; }
      return '要放到后台运行';
    }
    if (char === '(' || char === ')' || char === '{' || char === '}') {
      // A brace in a word (`{a,b}`, `@{u}`) is not a group.
      if ((char === '{' || char === '}') && word !== undefined) { add(char); index += 1; continue; }
      if (char === '{' && after !== ' ' && after !== '\n') { add(char); index += 1; continue; }
      return '用了子 shell 或命令分组';
    }
    if (char === '<') {
      if (after === '<') return '用了 here-document';
      if (after === '(') return '用了进程替换';
      // `< file`: input read from a file.
      end(); index += 1;
      while (command[index] === ' ') index += 1;
      while (index < command.length && !/[\s;|&<>]/.test(command[index] as string)) index += 1;
      continue;
    }
    if (char === '>') {
      // Only between streams (`2>&1`, `>&2`) or into /dev/null; the fd number before it is not a word.
      if (word !== undefined && /^\d$/.test(word)) word = undefined;
      end();
      if (after === '(') return '用了进程替换';
      if (after === '>') return '会追加写文件（>>）';
      if (after === '&' && /\d/.test(command[index + 2] ?? '')) { index += 3; continue; }
      let at = index + 1;
      while (command[at] === ' ') at += 1;
      const start = at;
      while (at < command.length && !/[\s;|&<>]/.test(command[at] as string)) at += 1;
      if (command.slice(start, at) !== '/dev/null') return '会把输出写进文件（>）';
      index = at; continue;
    }
    add(char); index += 1;
  }
  end();
  for (const words of segments) {
    const why = simple(words);
    if (why) return why;
  }
  return '';
}
