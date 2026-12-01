// What 领航's run_command may run: only commands that look and check (read files, read-only git,
// run tests, look at processes and disks). Its rule is that run_command changes nothing; a list of
// what is forbidden cannot keep that (sed -i, git commit, npm install, a redirect…), so this is a
// list of what is allowed, and anything it cannot read for sure is refused. The fixed rules
// (`dangerous` in fixed-rules.ts) still come first, as a second guard.
//
// The command is split as a shell would at the top level: `;`, newlines, `&&`, `||` and `|` join
// simple commands, each of which must be allowed. What the shell would rewrite before running is
// refused, since the words checked would not be the words run: variables, `$'…'`, brace
// expansion, command and process substitution (only `$((digits))` and git's `@{…}` pass). So are
// subshells and groups, background jobs, here-documents, and output redirections other than to
// /dev/null or between streams. Unquoted wildcards are let through only to commands that have no
// option that writes or runs anything: expanded, one may become several words or an option.
//
// Running tests runs the project's own code: that is what checking it means, and a test that writes
// files (a build, a snapshot) writes them. What is refused is what turns a check into a change on
// purpose: so each test tool takes only a short list of options (filters, how much to print), not
// updating snapshots, writing reports or loading code from the command line.

/** One word of a command: its text after quote removal, and whether an unquoted wildcard is in it. */
interface Word { readonly text: string; readonly wild: boolean }
// `wild`: an unquoted wildcard is in it, so the shell may make it several words, or one that starts with `-`.

/** Variables a command may be given in front of it. */
const ASSIGNABLE = new Set(['CI', 'NODE_ENV', 'FORCE_COLOR', 'NO_COLOR', 'TZ', 'LANG', 'LC_ALL', 'TERM', 'COLUMNS']);

/** Commands that only read or print whatever their arguments are: no option of theirs writes a file or runs anything. */
const READERS = new Set([
  'cat', 'head', 'tail', 'ls', 'wc', 'stat', 'du', 'df', 'pwd', 'echo', 'cmp', 'comm', 'nl', 'cut', 'tr',
  'basename', 'dirname', 'realpath', 'readlink', 'which', 'true', 'false', 'test', '[', 'sleep', 'uptime', 'free', 'pgrep',
  'id', 'whoami', 'uname', 'nproc', 'lsof', 'column', 'fold', 'expand', 'md5sum', 'sha1sum',
  'sha256sum', 'cksum', 'od', 'hexdump', 'strings', 'tac', 'rev', 'seq', 'netstat',
]);

const positional = (args: readonly string[]): string[] => args.filter(arg => !arg.startsWith('-'));
/**
 * A long option written whole or abbreviated (`--outp` is `--output` to getopt and to git), with or without `=value`.
 * Every abbreviation counts, down to one letter, whatever else it could stand for.
 */
/** Real options of their own that only look like an abbreviation of a forbidden one (`git diff --text` is not `--textconv`). */
const WHOLE = new Set(['--text']);
const long = (arg: string, name: string): boolean => {
  const written = arg.split('=')[0] as string;
  if (WHOLE.has(written) && written !== name) return false;
  return written.startsWith('--') && written.length >= 3 && name.startsWith(written);
};
/** `--name` (or an abbreviation of it), or a short option `-x` alone, glued to its value (`-xvalue`) or in a cluster (`-ax`, `-5x`: digits are options too). */
const has = (args: readonly string[], ...names: string[]): boolean => args.some(arg => names.some(name => {
  if (name.startsWith('--')) return long(arg, name);
  if (arg === name) return true;
  return /^-[A-Za-z\d]/.test(arg) && !arg.startsWith('--') && arg.slice(1).includes(name.slice(1));
}));
const GIT_READ = new Set(['status', 'log', 'diff', 'show', 'blame', 'rev-parse', 'ls-files', 'ls-tree', 'grep', 'describe', 'shortlog', 'cat-file',
  'merge-base', 'rev-list', 'name-rev', 'count-objects', 'whatchanged', 'check-ignore', 'show-ref', 'for-each-ref', 'diff-tree', 'diff-index', 'diff-files']);

function git(args: readonly string[]): string {
  if (args.length === 1 && args[0] === '--version') return '';
  let index = 0;
  // Options before the subcommand: where to look, and nothing that runs anything.
  while (index < args.length && args[index]?.startsWith('-')) {
    const arg = args[index] as string;
    // Only this project's repository: another's configuration (core.fsmonitor…) would run what is not the project's.
    if (arg === '-C' || arg.startsWith('--git-dir=') || arg.startsWith('--work-tree=')) {
      const where = arg === '-C' ? args[index + 1] ?? '' : arg.slice(arg.indexOf('=') + 1);
      if (!local(where) || where.startsWith('-')) return 'git ' + arg.split('=')[0] + ' 只能指向项目里的目录（相对路径，或 /workspace 下面）';
      index += arg === '-C' ? 2 : 1;
    }
    else if (arg === '-c') {
      const value = args[index + 1] ?? '';
      if (!/^(safe\.directory|color\.[\w.]+|core\.quotepath)=/.test(value)) return 'git -c 只放行 safe.directory、color.*、core.quotepath';
      index += 2;
    } else if (arg === '--no-pager' || arg === '-P') index += 1;
    else return 'git 的选项 ' + arg + ' 不在白名单里';
  }
  const sub = args[index] ?? '';
  const rest = args.slice(index + 1);
  if (has(rest, '--output', '--ext-diff', '--textconv', '--open-files-in-pager', '--paginate', '--exec')
    || (sub === 'grep' && has(rest, '-O')))
    return 'git ' + sub + ' 的这个选项会写文件或调外部程序';
  // `git diff --no-index A B` compares any two folders, reading all of them: only the project's.
  if (sub === 'diff' && has(rest, '--no-index') && !positional(rest).every(local)) return 'git diff --no-index 只能比项目里的目录';
  if (GIT_READ.has(sub)) return '';
  const listing = (allowed: (args: readonly string[]) => boolean, what: string): string => allowed(rest) ? '' : 'git ' + sub + ' 只放行 ' + what;
  switch (sub) {
    // Listing branches and tags: only these options, and names only as patterns of --list.
    case 'branch': case 'tag': {
      const listed = has(rest, '--list') || rest.includes('-l');
      // `-n5` is `-n`, and switches written together (`-av`) are each of them.
      const options = rest.flatMap(arg => /^-n\d+$/.test(arg) ? ['-n'] : /^-[arvl]{2,}$/.test(arg) && arg !== '-vv' ? [...arg.slice(1)].map(letter => '-' + letter) : [arg]);
      return only('git ' + sub, options, sub === 'branch' ? GIT_BRANCH : GIT_TAG, () => listed);
    }
    case 'remote': return listing(list => !list.length || (list.length === 1 && list[0] === '-v') || (list.length === 2 && (list[0] === 'show' || list[0] === 'get-url') && !list[1]?.startsWith('-')), '查看远端（-v、show、get-url）');
    case 'stash': return listing(list => (list.length === 1 && list[0] === 'list') || (list[0] === 'show' && !only('git stash show', list.slice(1), { '-p': false, '--stat': false, '--name-only': false }, word => !word.startsWith('-'))), 'stash list / show');
    case 'worktree': return listing(list => list[0] === 'list' && list.slice(1).every(arg => arg === '--porcelain' || arg === '-v'), 'worktree list');
    // Reading the configuration: exactly `--list` / `-l`, or `--get`, `--get-all`, `--get-regexp` and one name.
    // (`list` and `get NAME` are how newer git writes the same.)
    // (`git config NAME` alone also reads it.)
    case 'config': return listing(list => (list.length === 1 && (['--list', '-l', 'list'].includes(list[0] as string) || /^[\w-]+(\.[\w-]+)+$/.test(list[0] as string)))
      || (list.length === 2 && ['--get', '--get-all', '--get-regexp', 'get'].includes(list[0] as string) && !list[1]?.startsWith('-')), '读配置（--list，或 --get 名字）');
    case 'submodule': return listing(list => list[0] === 'status' && list.slice(1).every(arg => arg === '--recursive'), 'submodule status');
    // Only `git reflog [options]` or `git reflog show [options] [ref]`: any other first word may be one of its commands (drop, expire…).
    case 'reflog': return listing(list => !only('git reflog', list[0] === 'show' ? list.slice(1) : list, { '-n': true, '--date': true, '--format': true, '--oneline': false },
      word => list[0] === 'show' && !word.startsWith('-')), 'git reflog [选项] 或 git reflog show [选项] [引用]');
    default: return 'git ' + (sub || '') + ' 不是只读的 git 命令';
  }
}

/** Options a command may be given: `true` for those that take a value (`-k expr` or `-k=expr`). */
/** `true`: the option takes a value; `'path'`: a value that names a file or folder, which must be inside the project. */
type Options = Readonly<Record<string, boolean | 'path'>>;
const GIT_BRANCH: Options = {
  '-a': false, '-r': false, '-v': false, '-vv': false, '--all': false, '--remotes': false, '--list': false, '-l': false, '--show-current': false, '--contains': true,
  '--no-contains': true, '--merged': true, '--no-merged': true, '--points-at': true, '--sort': true, '--format': true, '--color': false, '--no-color': false, '--verbose': false,
};
const GIT_TAG: Options = {
  '-l': false, '--list': false, '-n': false, '--sort': true, '--contains': true, '--no-contains': true, '--merged': true, '--no-merged': true, '--points-at': true, '--format': true,
  '--color': false, '--no-color': false,
};
const TEST_FILTERS: Options = {
  '--silent': false, '-s': false, '--grep': true, '-g': true, '-t': true, '--testNamePattern': true, '--test-name-pattern': true, '--run': false, '--bail': false,
  '--verbose': false, '--passWithNoTests': false, '--runInBand': false, '-i': false, '--ci': false, '--maxWorkers': true, '--testTimeout': true, '--color': false, '--no-color': false, '--colors': false,
};
const NPM_LS: Options = { '--depth': true, '--all': false, '-a': false, '--json': false, '--parseable': false, '-p': false, '--long': false, '-l': false, '--omit': true };
const NODE_TEST: Options = { '--test': false, '--test-name-pattern': true, '--test-skip-pattern': true, '--test-only': false, '--test-concurrency': true, '--test-timeout': true, '--no-warnings': false, '--enable-source-maps': false };
const PYTEST: Options = {
  '-q': false, '-v': false, '-vv': false, '-x': false, '-k': true, '-m': true, '--tb': true, '-s': false, '--lf': false, '--ff': false, '--last-failed': false, '--failed-first': false,
  '--maxfail': true, '-ra': false, '-rA': false, '--no-header': false, '--co': false, '--collect-only': false, '-n': true, '--durations': true, '--exitfirst': false, '--quiet': false, '--verbose': false,
  '--strict-markers': false, '--disable-warnings': false,
};
const UNITTEST: Options = { '-v': false, '-q': false, '-f': false, '-k': true, '-b': false };
const GO_TEST: Options = {
  '-v': false, '-run': true, '-skip': true, '-count': true, '-race': false, '-short': false, '-timeout': true, '-failfast': false, '-cover': false, '-json': false, '-p': true,
  '-bench': true, '-benchmem': false, '-benchtime': true, '-tags': true, '-shuffle': true, '-parallel': true, '-cpu': true,
};
const GO_LIST: Options = { '-f': true, '-json': false, '-m': false, '-deps': false, '-test': false, '-e': false };
const CARGO: Options = {
  '-p': true, '--package': true, '--all': false, '--workspace': false, '--lib': false, '--bins': false, '--tests': false, '--test': true, '--release': false, '--all-features': false,
  '--features': true, '-F': true, '--no-default-features': false, '-q': false, '--quiet': false, '--all-targets': false, '--locked': false, '--offline': false, '--frozen': false,
  '--no-fail-fast': false, '--message-format': true, '--depth': true, '--format-version': true, '--no-deps': false,
};
const DART: Options = {
  '--name': true, '--plain-name': true, '-n': true, '--reporter': true, '-r': true, '--fatal-infos': false, '--no-fatal-infos': false, '--fatal-warnings': false, '--no-fatal-warnings': false,
  '--no-pub': false, '--concurrency': true, '-j': true, '--tags': true, '-t': true, '--exclude-tags': true, '-x': true,
};
const MVN: Options = { '-q': false, '-B': false, '-o': false, '--offline': false, '-pl': 'path', '-am': false, '-fae': false, '--fail-at-end': false, '-e': false };
const GRADLE: Options = { '--tests': true, '-q': false, '--quiet': false, '--info': false, '-i': false, '--offline': false, '--console': true, '--continue': false, '--stacktrace': false };
const TSC: Options = {
  '--noEmit': false, '-p': 'path', '--project': 'path', '--pretty': false, '--skipLibCheck': false, '--listFiles': false, '--extendedDiagnostics': false, '--diagnostics': false,
  '--strict': false, '--noErrorTruncation': false,
};

/**
 * A word a test tool may be given as a file, a package or a filter: inside the project. Not an absolute path
 * (`/dev/stdin` would be run as a test), `~`, `..`, nor `@file` (tsc and pytest read options from it).
 */
// (A part that starts with `.` and has a wildcard, like `.?` or `.*`, may match `..`.)
// No brackets either: a tool that expands patterns itself reads `[.][.]` as `..`.
// An absolute path is inside only under the container's project root, /workspace.
// Plain characters only: some tools decode what they are given (dart reads `%2E%2E/x` and `file:///x` as URIs), so no `%`
// and no `:` but pytest's and cargo's `::`.
const local = (word: string): boolean => (!/^[/@~]/.test(word) || /^\/workspace(\/|$)/.test(word)) && /^[\w./*?+=,@-]*$/.test(word.replaceAll('::', ''))
  && word.split('/').every(part => part === '...' || (!part.includes('..') && !/^\.[^/]*[*?[]/.test(part)));
/** A file or directory given to a test tool that runs it (`test/a.test.mjs`, `./pkg/...`), not a word it could take as one of its commands (`init`). */
const pathish = (word: string): boolean => local(word) && /[/.]/.test(word);
/**
 * A file or folder of the project's tests, for tools that run what they are given (node --test, pytest, dart test):
 * in a test folder or named as a test, and not a package's (node_modules). Any other script of the project is not a test.
 */
const testish = (word: string): boolean => local(word) && !word.split('/').includes('node_modules')
  && (/(^|\/)(tests?|__tests__|specs?|integration_test)(\/|$)/.test(word)
    // Named as a test the usual ways: test_a.py, a_test.go, a.test.mjs, a.spec.ts, tests.py (not inspect.js, latest.py,
    // nor run_tests.js and the like, which run tests rather than being one).
    || /(^|\/)((test|spec)[._-][^/]*|[^/]+[._-](test|spec)(\.[^/.]+)+|(tests?|specs?)\.[^/.]+)$/i.test(word.replace(/::.*$/, '')));

/**
 * Why `args` are not all ones `tool` may be given: every option must be in `allowed` (a value taken
 * as the next word or after `=`); words that are not options are let through when `plain` says so.
 */
function only(tool: string, args: readonly string[], allowed: Options, plain: (word: string) => boolean = local): string {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    // After `--` the tool takes every word as a file or name, even one that starts with `-`: each is checked as one.
    if (arg === '--') {
      const odd = args.slice(index + 1).find(word => !plain(word));
      return odd === undefined ? '' : tool + ' 不能带 ' + odd + (local(odd) ? '（要跑的文件只能是项目里的测试文件或测试目录）' : '（只能是项目里的相对路径或名字）');
    }
    if (!arg.startsWith('-')) {
      // tsc and others read `--noEmit false` as the option's value.
      if ((arg === 'true' || arg === 'false') && args[index - 1]?.startsWith('-')) return tool + ' 的选项后面不能跟 ' + arg;
      if (!plain(arg)) return tool + ' 不能带 ' + arg + (local(arg) ? '（要跑的文件只能是项目里的测试文件或测试目录）' : '（只能是项目里的相对路径或名字）');
      continue;
    }
    const name = arg.split('=')[0] as string;
    if (!(name in allowed)) return tool + ' 的选项 ' + name + ' 不在白名单里（跑测试只放行筛选、输出详略这类选项）';
    // A short switch given `=…`: older argparse reads `-q=cFILE` as `-q -c FILE`.
    if (!allowed[name] && !name.startsWith('--') && arg.includes('=')) return tool + ' 的 ' + name + ' 是开关，不能带 =';
    if (allowed[name] && !arg.includes('=')) {
      // Some parsers (jest's) do not take a word starting with `-` as the value: it would be read as an option.
      const value = args[index + 1];
      if (value === undefined || value.startsWith('-')) return tool + ' 的 ' + name + ' 后面要跟值';
      if (allowed[name] === 'path' && !local(value)) return tool + ' 的 ' + name + ' 只能指向项目里的文件';
      index += 1;
    } else if (allowed[name] === 'path' && !local(arg.slice(name.length + 1))) return tool + ' 的 ' + name + ' 只能指向项目里的文件';
  }
  return '';
}

/** pytest's switches written together (`-xvs`) as they are one by one. */
const clusters = (args: readonly string[]): string[] => args.flatMap(arg => /^-[qvxs]{2,}$/.test(arg) && arg !== '-vv' ? [...arg.slice(1)].map(letter => '-' + letter) : [arg]);

function tsc(args: readonly string[]): string {
  return only('tsc', args, TSC, word => local(word) && /\.[cm]?tsx?$/.test(word)) || (args.includes('--noEmit') ? '' : 'tsc 只放行 --noEmit');
}

/**
 * The folders a search goes down into, for grep -r and rg: every word but the pattern and options' values. `takes`: its
 * short options that take a value. Searching down a folder reads every file in it, secrets too (~/.ssh, ~/.claude):
 * only the project's folders may be searched so.
 */
function searched(args: readonly string[], takes: string): string[] {
  const folders: string[] = [];
  // No pattern word when it is given by -e/-f (or --regexp/--file, abbreviated too), nor for `rg --files`.
  let pattern = args.some(arg => /^-[a-zA-Z\d]*[ef]/.test(arg) && !arg.startsWith('--')) || has(args, '--regexp', '--file', '--files');
  let options = true;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    // After `--` every word is the pattern or a folder, even one that starts with `-`.
    if (options && arg === '--') { options = false; continue; }
    if (options && arg.startsWith('-') && arg.length > 1) {
      // A short option that takes a value, written alone (`-e pat`), takes the next word.
      if (!arg.startsWith('--') && takes.includes(arg.slice(-1)) && arg.length === 2) at += 1;
      continue;
    }
    if (!pattern) { pattern = true; continue; }
    folders.push(arg);
  }
  return folders;
}

/** `python3 -P …` (`args`: after -P): pytest, unittest discover, json.tool. */
function python(name: string, args: readonly string[]): string {
  if (args[0] !== '-m') return name + ' 只放行 -P -m pytest / unittest discover / json.tool';
  const module = args[1] ?? '';
  const own = args.slice(2);
  if (module === 'pytest') return only('pytest', clusters(own), PYTEST, testish);
  // unittest calls whatever callable it is named (`unittest venv.main` makes a venv), and with -P cannot import the
  // project's modules by name anyway: only discover, which finds the tests itself.
  if (module === 'unittest') {
    // discover imports every module its pattern matches and each package's __init__ on the way: only from a test folder
    // (-s, required), no other top (-t), and a pattern that names tests.
    if (own[0] !== 'discover') return 'unittest 只放行 discover（python3 -P -m unittest discover -s tests）';
    const options = own.slice(1);
    // Each at most once: argparse keeps the last one, so a second -s would go unchecked.
    if (options.filter(arg => arg === '-s').length > 1 || options.filter(arg => arg === '-p').length > 1) return 'unittest discover 的 -s、-p 只能各写一次';
    const value = (flag: string): string | undefined => options[options.indexOf(flag) + 1];
    if (!options.includes('-s') || !testish(value('-s') ?? '') || !/(^|\/)(tests?|__tests__)(\/|$)/.test(value('-s') ?? '')) return 'unittest discover 要写 -s 测试目录（tests、test）';
    if (options.includes('-p') && !/^(test[*_\w-]*|\*_test)\.py$/.test(value('-p') ?? '')) return 'unittest discover 的 -p 只能是测试文件名的模式（test*.py、*_test.py）';
    return only('unittest discover', options, { ...UNITTEST, '-s': 'path', '-p': true }, () => false);
  }
  // json.tool's second file is where it writes: one file at most, or the input.
  if (module === 'json.tool') {
    let files = 0;
    return only('json.tool', own, { '--sort-keys': false, '--indent': true, '--compact': false, '--no-ensure-ascii': false }, word => (files += 1) === 1 && local(word));
  }
  return name + ' 只放行 -P -m pytest / unittest discover / json.tool';
}

/** Running a project's tests (or a type check without output): each tool, with what it may be asked; undefined for what is not a test tool. */
function tests(name: string, args: readonly string[]): string | undefined {
  const first = args[0] ?? '';
  const rest = args.slice(1);
  const version = first === '-v' || first === '--version' || first === '-V';
  switch (name) {
    case 'npm': case 'pnpm': case 'yarn': {
      if (version && args.length === 1) return '';
      if (first === 'ls' || first === 'list') return only(name, rest, NPM_LS);
      const run = first === 'run' || first === 'run-script';
      const script = run ? args[1] ?? '' : first;
      // Scripts that by name fix, update or write (`check:fix`, `test:update`) are not checks.
      const checking = /^(test|check|typecheck)(:[\w:-]+)?$/.test(script) && !/fix|updat|writ|snap|watch|record|gen|golden|(^|[:-])u$/i.test(script);
      if (!['test', 't'].includes(first) && !((run || name === 'yarn') && checking)) return name + ' 只放行跑测试（test、run test*、run check / typecheck）和 ls';
      // npm reads the options before `--` itself, as switches without a value; the script gets every other word, and
      // what a switch means there depends on the script (`-i` is --incremental to tsc). So only paths, and filters written `--name=value`.
      const words = run ? args.slice(2) : rest;
      const end = words.includes('--') ? words.indexOf('--') : words.length;
      const odd = words.find((word, at) => !(word === '--' || (word === '--silent' && at < end) || /^--(grep|testNamePattern|test-name-pattern|testPathPattern)=./.test(word) || (!word.startsWith('-') && testish(word))));
      return odd === undefined ? '' : name + ' 跑测试时只能带项目里的测试文件和 --grep=、--testNamePattern= 这样的筛选（不能带 ' + odd + '）';
    }
    case 'npx': {
      // Without `--no`, npx downloads and runs a package of that name when the project has none; without `--`,
      // npx reads the options after the tool's name itself (`--noEmit` would never reach tsc).
      if (first !== '--no' || args[1] !== '--') return 'npx 要写成 npx --no -- <工具> …：不带 --no 没装时会从网上下载同名的包来跑，不带 -- 后面的选项会被 npx 自己吃掉';
      const tool = args[2] ?? '';
      const own = args.slice(3);
      if (tool === 'tsc') return tsc(own);
      // vitest's words are files or filters, but some are its commands (init, watch…): only `run` is.
      if (tool === 'vitest') return only(tool, own, TEST_FILTERS, word => word === 'run' || testish(word));
      if (tool === 'jest') return only(tool, own, TEST_FILTERS, testish);
      return 'npx --no -- 只放行 tsc --noEmit、vitest、jest';
    }
    case 'tsc': return tsc(args);
    case 'node':
      if (version && args.length === 1) return '';
      return first === '--test' ? only('node', args, NODE_TEST, testish) : 'node 只放行 --test 和 --version';
    case 'pytest': return only('pytest', clusters(args), PYTEST, testish);
    case 'python': case 'python3': {
      if (version && args.length === 1) return '';
      // `-m` imports from the current folder first (a project's json/tool.py would run): only with -P, which leaves it out.
      if (first !== '-P') return name + ' 要写成 ' + name + ' -P -m …（-P 不让当前目录里的同名模块顶替）';
      return python(name, args.slice(1));
    }
    case 'go':
      // What follows -- (or -args) goes to the test binary as its own flags.
      if (rest.includes('--')) return 'go ' + first + ' 不能带 --';
      if (first === 'test' || first === 'vet') return only('go ' + first, rest, first === 'test' ? GO_TEST : { '-json': false });
      if (first === 'list') return only('go list', rest, GO_LIST);
      if (first === 'version') return only('go version', rest, {});
      if (first === 'env') return only('go env', rest, { '-json': false });
      return 'go 只放行 test、vet、list、version、env';
    case 'cargo': {
      if (version && args.length === 1) return '';
      if (!['test', 'check', 'clippy', 'tree', 'metadata'].includes(first)) return 'cargo 只放行 test、check、clippy、tree、metadata';
      const split = rest.indexOf('--');
      const own = only('cargo ' + first, split < 0 ? rest : rest.slice(0, split), CARGO, word => /^[\w:.-]+$/.test(word));
      if (own || split < 0) return own;
      // After -- the words go to the test harness (cargo test) or the compiler (clippy) as their own options: only what
      // chooses and reports, never what writes (--logfile, --emit, -o).
      const after = rest.slice(split + 1);
      if (first === 'test') return only('cargo test --', after, { '--nocapture': false, '--show-output': false, '--test-threads': true, '--exact': false, '--ignored': false,
        '--include-ignored': false, '-q': false, '--quiet': false }, word => /^[\w:]+$/.test(word));
      if (first === 'clippy') return only('cargo clippy --', after, { '-D': true, '-W': true, '-A': true }, () => false);
      return 'cargo ' + first + ' 不能带 --';
    }
    case 'make': return only('make', args, { '-k': false, '-s': false }, word => ['test', 'tests', 'check'].includes(word)) || (positional(args).length ? '' : 'make 只放行 test / check');
    case 'flutter': case 'dart':
      if (version && args.length === 1) return '';
      return first === 'test' || first === 'analyze' ? only(name + ' ' + first, rest, DART, first === 'test' ? testish : local) : name + ' 只放行 test、analyze';
    case 'mvn': {
      if (version && args.length === 1) return '';
      const property = (arg: string): boolean => /^-D(test|failIfNoTests|surefire\.failIfNoSpecifiedTests)=[\w.#*,-]*$/.test(arg);
      if (!args.includes('test')) return 'mvn 只放行 test';
      return only('mvn', args.filter(arg => !property(arg)), MVN, word => word === 'test');
    }
    case 'gradle': case './gradlew':
      if (!positional(args).some(task => task === 'test' || task === 'check')) return name + ' 只放行 test、check';
      return only(name, args, GRADLE, word => word === 'test' || word === 'check');
    default: return undefined;
  }
}

/** Why one simple command is not allowed; '' when it is. */
function simple(words: readonly Word[]): string {
  let index = 0;
  for (; index < words.length && /^[A-Za-z_]\w*=/.test(words[index]?.text as string); index += 1) {
    const name = (words[index]?.text as string).split('=')[0] as string;
    if (!ASSIGNABLE.has(name)) return '命令前设了变量 ' + name;
  }
  const head = words[index];
  if (head === undefined) return '';
  const name = head.text;
  const rest = words.slice(index + 1);
  const args = rest.map(word => word.text);
  if (head.wild) return '命令名里有通配符';
  // A wildcard into a hidden folder or the home directory may match a secret (`.env*`, `~/.ss?/id_*`), which the fixed rules cannot see.
  if (rest.some(word => word.wild && (word.text.startsWith('~') || word.text.split('/').some(part => part.startsWith('.') && part !== '.' && part !== '..'))))
    return '带通配符的路径不能进隐藏目录或 ~（可能读到密钥文件）；写出具体文件名';
  if (READERS.has(name)) return '';
  // Readers with a rule, which take wildcards like the others: nothing they are given can make them write.
  if (name === 'grep' || name === 'egrep' || name === 'fgrep') {
    // Searching down however it is written: -r, -R, --rec…, or any choice of what to do with folders (-d recurse, --directories …).
    const down = args.some(arg => (/^-[a-zA-Z\d]*[rRd]/.test(arg) && !arg.startsWith('--'))) || has(args, '--recursive', '--dereference-recursive', '--directories');
    return !down || searched(args, 'efmABCdD').every(local) ? '' : 'grep -r 往下搜的目录只能在项目里（往下搜会读到里面所有文件，包括密钥）';
  }
  // `env` and `$ENV` in a jq program print the environment: secrets.
  // jq's program must be on the command line, where it is seen (not -f FILE, -L modules, include/import).
  if (name === 'jq') return args.some(arg => /\benv\b|\$ENV|\b(include|import)\b/.test(arg)) || has(args, '-f', '-L', '--from-file')
    ? 'jq 的 env / $ENV 会打出环境变量；程序要写在命令行上（不能 -f、-L、include）' : '';
  // Wrappers: the command they run is checked in their place.
  if (name === 'timeout') {
    let at = 0;
    while (at < args.length && (args[at] as string).startsWith('-')) at += ['-s', '-k', '--signal', '--kill-after'].includes(args[at] as string) ? 2 : 1;
    if (!/^\d+(\.\d+)?[smhd]?$/.test(args[at] ?? '')) return 'timeout 后面要先写时长';
    // Its own words are not checked as a command: a wildcard there could expand into one.
    if (rest.slice(0, at + 1).some(word => word.wild)) return 'timeout 自己的参数里不能有通配符';
    // What it runs is a program: `CI=./x` there is a file to run, not a variable.
    if (/^[A-Za-z_]\w*=/.test(rest[at + 1]?.text ?? '')) return 'timeout 后面要直接写命令，不能写变量赋值';
    return simple(rest.slice(at + 1));
  }
  if (name === 'xargs') {
    let at = 0;
    while (at < args.length && (args[at] as string).startsWith('-')) {
      const arg = args[at] as string;
      if (['-0', '-r', '--null', '--no-run-if-empty'].includes(arg)) at += 1;
      else if (['-n', '-L', '-P'].includes(arg) && /^\d+$/.test(args[at + 1] ?? '')) at += 2;
      else if (/^-[nLP]\d+$/.test(arg)) at += 1;
      else return 'xargs 的选项 ' + arg + ' 不在白名单里';
    }
    const target = args[at] ?? '';
    if (rest.slice(0, at + 1).some(word => word.wild)) return 'xargs 自己的参数里不能有通配符';
    // What it is given comes from the input, any name at all: only commands no argument can make write.
    // grep too, but not searching down: the input could name any folder (`echo ~/.ssh | xargs grep -r …`).
    // grep too when its own words end with `--`: then what comes from the input is files, never an option (-r).
    // Nor searching down: the input could name any folder.
    const own = args.slice(at + 1, -1);
    const grep = ['grep', 'egrep', 'fgrep'].includes(target) && args.at(-1) === '--' && !simple(rest.slice(at, -1))
      && !own.some(arg => (/^-[a-zA-Z\d]*[rRd]/.test(arg) && !arg.startsWith('--')) || has([arg], '--recursive', '--dereference-recursive', '--directories'));
    return (READERS.has(target) && target !== 'cd') || grep ? '' : 'xargs 只放行接读文件的命令（cat、wc…），接 grep 要以 -- 结尾（xargs grep -l 词 --）';
  }
  // Expanded, a wildcard may become several words, landing where nothing checked them (`git -C r* log` → `git -C repo rm log`).
  if (rest.some(word => word.wild)) return name + ' 的参数里有不加引号的通配符：展开后可能变成好几个词或选项；加上引号交给命令自己匹配（比如 git 的路径、node --test \'test/*.mjs\'）';
  switch (name) {
    case 'command': return args[0] === '-v' || args[0] === '-V' ? '' : 'command 只放行 -v（查命令在不在）';
    case 'type': return '';
    case 'printf': return has(args, '-v') ? 'printf -v 会设变量' : '';
    // `-s` alone, after flags that take no value (`-us`), or `--set`; not `-Iseconds`.
    // Also `date MMDDhhmm`: a word that is not a format (`+%s`) sets the clock.
    // Showing a date (`-d yesterday`, `+%F`, `-Iseconds`); not `-s`, nor a bare date, which set the clock.
    case 'date': return only('date', args.filter(arg => !/^-I\w*$|^--iso-8601(=\w+)?$/.test(arg)), { '-d': true, '--date': true, '-u': false, '--utc': false, '--universal': false, '-R': false,
      '--rfc-email': false, '-r': true, '--reference': true, '--rfc-3339': true }, word => word.startsWith('+')) ? 'date 只放行显示日期（-d、-u、+格式），不能设时间' : '';
    case 'hostname': return only('hostname', args, { '-f': false, '--fqdn': false, '-s': false, '--short': false, '-d': false, '--domain': false, '-i': false, '--ip-address': false,
      '-I': false, '--all-ip-addresses': false, '-A': false, '--all-fqdns': false, '-a': false, '--alias': false }, () => false) ? 'hostname 只放行显示（-f、-s、-i…），带名字会改主机名' : '';
    case 'tree': return has(args, '-o', '-R') ? 'tree -o / -R 会写文件' : '';
    case 'file': return has(args, '-C', '--compile') ? 'file -C 会写文件' : '';
    case 'rg':
      if (has(args, '--pre', '--pre-glob', '--hostname-bin')) return 'rg --pre / --hostname-bin 会运行别的程序';
      return searched(args, 'efgtTmABCMj').every(local) ? '' : 'rg 往下搜的目录只能在项目里（往下搜会读到里面所有文件，包括密钥）';
    // Only into a folder of the project: tests run from elsewhere would run what is not the project's.
    // Not into a package (node_modules): tests run there would be the package's.
    case 'cd': return args.length === 1 && !rest[0]?.wild && local(args[0] as string) && !(args[0] as string).startsWith('-') && !(args[0] as string).split('/').includes('node_modules')
      ? '' : 'cd 只能进项目里的子目录（相对路径，或 /workspace 下面；不能进 node_modules）';
    // `ps e` (BSD style, no dash) prints each process's environment: secrets.
    // (A BSD flag word is letters only, and not the value of the option before it, as `user` in `ps -u user`.)
    // (After an option that takes a value, a word is that value: `user` in `ps -u user`. `-e` and `-A` take none.)
    case 'ps': return args.some((arg, at) => /^[a-zA-Z\d]+$/.test(arg) && arg.includes('e') && !/^-([oOpuUgGtCqs]|-(pid|ppid|user|format|sort|group|tty))$/.test(args[at - 1] ?? '')) || has(args, '--environment') ? 'ps e 会打出进程的环境变量（可能有密钥）' : '';
    // Comparing folders down reads all of them: only the project's.
    case 'diff': {
      // What it compares: the words, and --from-file= / --to-file= (abbreviated too).
      const compared = [...positional(args), ...args.filter(arg => arg.includes('=') && (long(arg, '--from-file') || long(arg, '--to-file'))).map(arg => arg.slice(arg.indexOf('=') + 1))];
      return (args.some(arg => /^-[a-zA-Z\d]*r/.test(arg) && !arg.startsWith('--')) || has(args, '--recursive')) && !compared.every(local) ? 'diff -r 只能比项目里的目录' : '';
    }
    case 'ss': return has(args, '-K', '--kill', '-D', '--diag') ? 'ss -K 会关掉连接，-D 会写文件' : '';
    case 'top': return args.some(arg => /^-[a-zA-Z\d]*b/.test(arg)) ? '' : 'top 只放行 -b（批处理）';
    case 'find': {
      // The folders before the expression are searched down: only the project's (see grep -r).
      // Options before the starting points: -H, -L, -P, -D what, -Olevel.
      let first = 0;
      while (/^-([HLP]|D|O\d*|-)$/.test(args[first] ?? '')) first += args[first] === '-D' ? 2 : 1;
      const end = args.findIndex((arg, at) => at >= first && /^[-(!]/.test(arg));
      const roots = args.slice(first, end < 0 ? args.length : end);
      if (!roots.every(local)) return 'find 往下找的目录只能在项目里（往下找再交给读命令，会读到里面的密钥）';
      if (args.some(arg => arg.startsWith('-files0-from'))) return 'find -files0-from 从别处读起点，看不到';
      const bad = args.find(arg => ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'].includes(arg));
      return bad ? 'find ' + bad + ' 会改文件或运行别的命令' : '';
    }
    // --files0-from reads the names of what it sorts from its input, as xargs would: unseen.
    case 'sort': return has(args, '-o', '--output', '--compress-program', '--files0-from') ? 'sort -o / --compress-program / --files0-from 会写文件、运行别的程序或读看不到的文件' : '';
    // A second file (`-` for the input counts) is where it writes.
    case 'uniq': return args.includes('--') || args.filter(arg => arg === '-' || !arg.startsWith('-')).length > 1 || rest.some(word => word.wild) ? 'uniq 的第二个文件是输出，会被写' : '';
    case 'sed': {
      // Only printing lines, by number or by pattern: `sed -n '10,40p' file`, `sed -n '/TODO/p' file`. Anything else could write (-i, w, e).
      const address = '(\\d+|\\$|/[^/\\\\]*/)';
      const script = positional(args)[0] ?? '';
      const print = address + '(,(' + address + '|\\+\\d+))?p';
      return args.filter(arg => arg.startsWith('-')).every(arg => arg === '-n') && args.includes('-n') && new RegExp('^' + print + '(;' + print + ')*$').test(script)
        ? '' : 'sed 只放行 sed -n \'起,止p\' 或 sed -n \'/模式/p\' 按行打印';
    }
    case 'git': return git(args);
    default: return tests(name, args) ?? name + ' 不在查证命令的白名单里';
  }
}

/** A word for the shell to take as it is: single-quoted. */
const quote = (value: string): string => '\'' + value.replaceAll('\'', '\'\\\'\'') + '\'';

/** One simple command as read: its words, and the redirections (between streams, into /dev/null, from a plain file) as they will be written. */
interface Simple { readonly words: Word[]; readonly redirects: string[] }
/** One word as read, and as it is handed to the shell: quoted, but for wildcards, `$((digits))` and a leading `~`. */
interface Read extends Word { readonly shell: string }

/**
 * The command read the way bash reads it, or why it cannot be let through. `joins[i]` is what comes
 * before `simples[i + 1]` (`;`, `&&`, `||` or `|`).
 */
function read(command: string): { why: string } | { simples: { words: Read[]; redirects: string[]; inputs: string[] }[]; joins: string[] } {
  const simples: { words: Read[]; redirects: string[]; inputs: string[] }[] = [{ words: [], redirects: [], inputs: [] }];
  const joins: string[] = [];
  let word: string | undefined;
  /** The word as the shell will get it: quoted text, with the raw pieces between. */
  let shell = '';
  let literal = '';
  let wild = false;
  /** Whether the word so far has a quote or an escape in it: then a lone digit before `>` is a word, not a file descriptor. */
  let quoted = false;
  /** Inside git's `@{…}` (`@{u}`, `HEAD@{1}`): a brace there is not brace expansion. */
  let reference = false;
  /** `&>`: both streams. */
  let both = false;
  const flush = (): void => { if (literal) shell += quote(literal); literal = ''; };
  const end = (): void => {
    if (word !== undefined) {
      flush();
      (simples.at(-1) as { words: Read[] }).words.push({ text: word, wild, shell: shell || '\'\'' });
    }
    word = undefined; shell = ''; literal = ''; wild = false; quoted = false;
  };
  const next = (join: string): void => { end(); joins.push(join); simples.push({ words: [], redirects: [], inputs: [] }); };
  const add = (value: string): void => { word = (word ?? '') + value; literal += value; };
  /** A piece the shell is to see as it is (already checked). */
  const raw = (value: string): void => { word = (word ?? '') + value; flush(); shell += value; };
  /** `$((…))`: the shell gets it as it is; the checks read a number there (`.env.$((1))` is `.env.1`). */
  const arith = (value: string): void => { word = (word ?? '') + '0'; flush(); shell += value; };
  /** `$((…))` (arithmetic) is let through when it is only numbers and operators; the index after it, or -1. */
  // Only after something literal that does not start with `-` (a negative result must not become an option), and with no
  // parentheses inside (bash may then read it as a command substitution).
  const arithmetic = (at: number): number => {
    const close = command.indexOf('))', at + 3);
    return word && !word.startsWith('-') && close > 0 && /^[\d\s+\-*/%]*$/.test(command.slice(at + 3, close)) ? close + 2 : -1;
  };
  /** At a `$`: the index after the arithmetic it starts, -2 for a literal `$`, or why it cannot be let through. */
  const dollar = (at: number): number | string => {
    const after = command[at + 1] ?? '';
    if (after === '(') return command[at + 2] === '(' && arithmetic(at) > 0 ? arithmetic(at) : '用了命令替换';
    if (after === '\'' || after === '"') return '用了 $\'…\' 写法，检查的和执行的会不一样';
    if (/[\w{@*#?$!\-[]/.test(after)) return '参数里用了变量或 $[…]，检查的和执行的会不一样';
    return -2;
  };
  const why = (reason: string): { why: string } => ({ why: reason });
  let index = 0;
  while (index < command.length) {
    const char = command[index] as string;
    const after = command[index + 1] ?? '';
    if (char === '\'') {
      const close = command.indexOf('\'', index + 1);
      if (close < 0) return why('引号没有配对');
      quoted = true; add(command.slice(index + 1, close)); index = close + 1; continue;
    }
    if (char === '"') {
      let at = index + 1;
      quoted = true; add('');
      for (;;) {
        const inner = command[at];
        if (inner === undefined) return why('引号没有配对');
        if (inner === '"') break;
        // In double quotes a backslash escapes only $ ` " \ and a newline (which then goes with it); before anything else it stays.
        if (inner === '\\') {
          const escaped = command[at + 1] ?? '';
          if (escaped !== '\n') add('$`"\\'.includes(escaped) && escaped ? escaped : '\\' + escaped);
          at += 2; continue;
        }
        if (inner === '`') return why('用了命令替换');
        // `$` right before the closing quote is just a `$`.
        if (inner === '$' && command[at + 1] !== '"') {
          const skip = dollar(at);
          if (typeof skip === 'string') return why(skip);
          if (skip > 0) { arith(command.slice(at, skip)); at = skip; continue; }
        }
        add(inner); at += 1;
      }
      index = at + 1; continue;
    }
    // Backslash and newline: the line goes on, as if neither were there. A backslash at the very end stays.
    if (char === '\\' && after === '\n') { index += 2; continue; }
    if (char === '\\') { quoted = true; add(after || '\\'); index += 2; continue; }
    if (char === '`') return why('用了命令替换');
    if (char === '$') {
      const skip = dollar(index);
      if (typeof skip === 'string') return why(skip);
      if (skip > 0) { arith(command.slice(index, skip)); index = skip; continue; }
      add(char); index += 1; continue;
    }
    if (char === ' ' || char === '\t') { end(); index += 1; continue; }
    // A comment hides what follows from the shell but not from this reading: refused.
    if (char === '#' && word === undefined) return why('用了注释（#），检查的和执行的会不一样');
    // A newline after `|`, `&&` or `||` goes on with the same command, as in bash.
    if (char === '\n' && word === undefined && joins.length && ['|', '&&', '||'].includes(joins.at(-1) as string) && !simples.at(-1)?.words.length && !simples.at(-1)?.redirects.length) { index += 1; continue; }
    if (char === '\n' || char === ';') { next(';'); index += 1; continue; }
    if (char === '|') { next(after === '|' ? '||' : '|'); index += after === '|' ? 2 : 1; continue; }
    if (char === '&') {
      if (after === '&') { next('&&'); index += 2; continue; }
      if (after === '>' && word === undefined) { both = true; index += 1; continue; }
      return why('要放到后台运行');
    }
    // `~` starting a word: the home directory, as the shell has it.
    // (Its slash stays unquoted too: bash expands `~` only up to an unquoted slash.)
    if (char === '~' && word === undefined && (after === '/' || after === '' || /[\s;|&]/.test(after))) { raw(after === '/' ? '~/' : '~'); index += after === '/' ? 2 : 1; continue; }
    if (char === '{') {
      if (command[index - 1] === '@' && word !== undefined) {
        const close = command.indexOf('}', index);
        const inside = close > 0 ? command.slice(index + 1, close) : ',';
        if (/^[\w.:+~^/-]*$/.test(inside) && !inside.includes('..')) { reference = true; add(char); index += 1; continue; }
      }
      return why('用了花括号展开或命令分组，检查的和执行的会不一样');
    }
    if (char === '}') {
      if (reference) { reference = false; add(char); index += 1; continue; }
      return why('用了花括号展开或命令分组，检查的和执行的会不一样');
    }
    if (char === '(' || char === ')') return why('用了子 shell 或命令分组');
    if (char === '*' || char === '?' || char === '[') {
      // A bracket goes to the shell whole (`[ab]`, `[!0-9]`) when it is plain, or is an ordinary character (`[ -d x ]`).
      const bracket = char === '[' ? /^\[[!^]?[\w.-]+\]/.exec(command.slice(index))?.[0] : char;
      if (bracket) {
        wild = true;
        raw(bracket); index += bracket.length; continue;
      }
    }
    if (char === '<') {
      if (after === '<') return why('用了 here-document');
      if (after === '(') return why('用了进程替换');
      // `< file`: input read from a file. Its name is a literal. A lone unquoted digit before it is a stream (`0<`).
      let fd = '';
      if (word !== undefined && !quoted && /^\d$/.test(word)) { fd = word; word = undefined; shell = ''; literal = ''; }
      end(); index += 1;
      while (command[index] === ' ') index += 1;
      const start = index;
      while (index < command.length && !/[\s;|&<>]/.test(command[index] as string)) index += 1;
      const name = command.slice(start, index);
      if (!/^[\w./@:+,=~-]+$/.test(name) || name.startsWith('~')) return why('读入的文件名要写成普通路径（不带引号和特殊字符）');
      // bash opens a connection for these.
      if (/^\/dev\/(tcp|udp)\//.test(name)) return why('不能从 /dev/tcp、/dev/udp 读（会连网络）');
      (simples.at(-1) as { redirects: string[] }).redirects.push(fd + '<' + quote(name));
      (simples.at(-1) as { inputs: string[] }).inputs.push(name);
      continue;
    }
    if (char === '>') {
      // Only between streams (`2>&1`, `>&2`) or into /dev/null; the fd number before it is not a word.
      let fd = both ? '&' : '';
      if (word !== undefined && !quoted && /^\d$/.test(word)) { fd = word; word = undefined; shell = ''; literal = ''; }
      both = false;
      end();
      if (after === '(') return why('用了进程替换');
      if (after === '>') return why('会追加写文件（>>）');
      if (after === '&' && /\d/.test(command[index + 2] ?? '')) {
        if (!/^$|[\s;|&]/.test(command[index + 3] ?? '') || fd === '&') return why('重定向要写成 2>&1、>&2 这样，后面不能接别的字');
        (simples.at(-1) as { redirects: string[] }).redirects.push(fd + '>&' + command[index + 2]);
        index += 3; continue;
      }
      let at = index + 1;
      while (command[at] === ' ') at += 1;
      const start = at;
      while (at < command.length && !/[\s;|&<>]/.test(command[at] as string)) at += 1;
      if (command.slice(start, at) !== '/dev/null') return why('会把输出写进文件（>）');
      (simples.at(-1) as { redirects: string[] }).redirects.push(fd + '>/dev/null');
      index = at; continue;
    }
    add(char); index += 1;
  }
  end();
  if (both) return why('要放到后台运行');
  return { simples, joins };
}

/** The words of `command` as the shell will get them, one line per simple command ('' when it cannot be read): what the fixed rules also look at, quotes undone. */
export function readWords(command: string): string {
  const reading = read(command);
  // Files read with `<` are among them: `cat <.env` reads a secret too.
  return 'why' in reading ? '' : reading.simples.map(({ words, inputs }) => [...words.map(item => item.text), ...inputs].join(' ')).join('\n');
}

/**
 * Why `command` is not one run_command may run; '' when every simple command in it is allowed.
 * A word's quotes are removed the way the shell removes them, so `grep "a|b"` is one pattern.
 */
export function checkOnly(command: string): string {
  const reading = read(command);
  if ('why' in reading) return reading.why;
  for (const [index, { words }] of reading.simples.entries()) {
    const why = simple(words);
    if (why) return why;
    // xargs hands on names it reads, which nothing here sees: only from what lists the project's files.
    const head = words.find(item => !/^[A-Za-z_]\w*=/.test(item.text))?.text;
    if (head === 'xargs' || (head === 'timeout' && words.some(item => item.text === 'xargs'))) {
      const before = reading.simples[index - 1]?.words.find(item => !/^[A-Za-z_]\w*=/.test(item.text))?.text ?? '';
      const listed = reading.simples[index - 1]?.words.map(item => item.text) ?? [];
      const lister = before === 'find' || (before === 'git' && listed.includes('ls-files')) || (['grep', 'egrep', 'fgrep', 'rg'].includes(before) && listed.some(word => /^-[a-zA-Z]*[lL]/.test(word) || word === '--files-with-matches' || word === '--files'));
      // …printing the names as they are (not find -printf, git ls-files --format), and not overridden by a `<` of its own.
      const printed = !listed.some(word => word.startsWith('-printf') || word.startsWith('-fprintf') || word.startsWith('--format'));
      if (reading.joins[index - 1] !== '|' || !lister || !printed || reading.simples[index]?.inputs.length) return 'xargs 只能接在 find、git ls-files、grep -l、rg -l 后面，原样拿它们列出的文件名（别的输入里的文件名看不到）';
    }
  }
  return '';
}

/**
 * The command to hand to the shell for one `checkOnly` let through: rebuilt from the words as they
 * were checked, each quoted, so the shell runs exactly those (no expansion, comment or line join can
 * make it read something else). Only checked wildcards, `$((digits))` and a leading `~` stay as they are.
 */
export function asChecked(command: string): string {
  const reading = read(command);
  if ('why' in reading || checkOnly(command)) throw new Error('asChecked: a command checkOnly refuses');
  const assignment = /^([A-Za-z_]\w*)=([\s\S]*)$/;
  const parts: string[] = [];
  reading.simples.forEach(({ words, redirects }, index) => {
    if (!words.length && !redirects.length) return;
    if (parts.length) parts.push(reading.joins[index - 1] as string);
    let leading = true;
    const written = words.map(item => {
      const named = leading ? assignment.exec(item.text) : null;
      if (named) return named[1] + '=' + quote(named[2] as string);
      leading = false;
      return item.shell;
    });
    parts.push([...written, ...redirects].join(' '));
  });
  return parts.join(' ');
}
