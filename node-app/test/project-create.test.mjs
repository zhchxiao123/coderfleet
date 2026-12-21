// Creating a project three ways (an existing directory, a public HTTPS clone, an empty Git repository from scratch), from the
// App's request and from 领航's card, which only the user's own tap carries out. Git runs for real, in the fake container
// (helpers.mjs maps its /workspace to the directory docker-compose.yml mounts); a clone of https://git.test/<name> is served
// from a local repository by a stand-in git in front of the real one.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CANCEL, CREATE, Lead } from '../dist/lead.js';
import { cloneAddress, planProject } from '../dist/project-create.js';
import { deviceAllowed } from '../dist/server.js';
import { fakeClaude } from './fakes.mjs';
import { environment, systemModel, until } from './helpers.mjs';

const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
/** git, with https://git.test/<name> answered from $FAKE_STATE/remotes/<name>. */
const fakeGit = `#!/bin/sh
for a in "$@"; do
  case "$a" in https://git.test/*) set -- "$@" "$FAKE_STATE/remotes/\${a#https://git.test/}" ;; *) set -- "$@" "$a" ;; esac
  shift
done
exec ${realGit} "$@"
`;

const git = (directory, ...args) => execFileSync(realGit, ['-C', directory, ...args], { encoding: 'utf8' }).trim();
const conf = env => readFileSync(join(env.workspace, 'projects.conf'), 'utf8');
const dockerCalls = env => readFileSync(join(env.root, 'docker.log'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
const finished = async (env, id) => (await until(() => env.get('operations/' + id), value => value.body.status !== 'running', 'operation ' + id)).body;

async function rig(extra = {}) {
  const env = await environment({ accounts: 'NAME=claude-a TYPE=claude\nNAME=direct-a TYPE=claude PROXY=off\n', bins: { git: fakeGit, claude: fakeClaude }, ...extra });
  const root = join(env.root, 'projects');
  writeFileSync(join(env.workspace, 'config.conf'), 'PROJECTS_ROOT=' + root + '\n');
  // A repository to clone, with one commit.
  const remote = join(env.root, 'remotes', 'hello.git');
  mkdirSync(remote, { recursive: true });
  git(remote, 'init', '-q', '-b', 'main');
  writeFileSync(join(remote, 'README.md'), 'hello\n');
  git(remote, 'add', 'README.md');
  git(remote, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'first');
  return { env, root };
}

test('a public HTTPS address is all a clone takes', () => {
  assert.equal(cloneAddress(' https://github.com/o/r.git '), 'https://github.com/o/r.git');
  for (const bad of ['http://github.com/o/r.git', 'git@github.com:o/r.git', 'https://u:p@github.com/o/r.git', 'https://token@github.com/o/r', 'https://github.com/', 'https://x/a b', 'ssh://h/r', ''])
    assert.throws(() => cloneAddress(bad), undefined, bad);
});

test('Linux root agent uses the image user for init and clone and only chowns new mounts', {
  skip: process.platform !== 'linux', timeout: 60000,
}, async t => {
  const { env } = await rig({ bins: { git: fakeGit,
    id: '#!/bin/sh\nif [ "$1" = -u ]; then echo 1777; else echo 1888; fi\n',
    chown: '#!/bin/sh\nexit 0\n',
  } });
  t.after(() => env.close());
  t.mock.method(process, 'getuid', () => 0);
  const empty = join(env.root, 'empty');
  mkdirSync(empty);
  for (const input of [{ name: 'fresh', mode: 'init' }, { name: 'copied', mode: 'clone', url: 'https://git.test/hello.git' },
    { name: 'given', mode: 'init', path: empty }]) {
    const result = await env.post('projects', { ...input, accounts: ['claude-a'] });
    const operation = await finished(env, result.body.operation.id);
    assert.equal(operation.status, 'succeeded', operation.output);
    const calls = dockerCalls(env).filter(call => call[0] === 'exec' && call.includes('claude-' + input.name));
    assert.deepEqual(calls.filter(call => call.includes('chown')), input.path ? [] : [
      ['exec', '--workdir', '/', '--user', '0:0', 'claude-' + input.name, 'chown', '-h', '1777:1888', '/workspace'],
    ]);
    assert.deepEqual(calls.find(call => call.includes('git')).slice(1, 3), ['--user', '1777:1888']);
  }
});

test('from scratch: an empty Git repository under 新项目放在哪, no remote, no push; the project is listed and takes a conversation', { timeout: 60_000 }, async () => {
  const { env, root } = await rig();
  try {
    const created = await env.post('projects', { name: 'fresh', accounts: ['claude-a'], mode: 'init' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const operation = await finished(env, created.body.operation.id);
    assert.equal(operation.status, 'succeeded', operation.output);
    const path = join(root, 'fresh');
    assert.deepEqual((await env.get('project-directories')).body, { path: root, directories: [path] });
    assert.deepEqual((await env.get('project-directories?path=fresh')).body.directories, []);
    assert.notEqual((await env.get('project-directories?path=..')).status, 200);
    assert.equal(deviceAllowed('GET', 'project-directories'), false);
    assert.equal(deviceAllowed('GET', 'conversations/abc/job/diff'), false);
    assert.ok(statSync(join(path, '.git')).isDirectory());
    assert.equal(git(path, 'remote'), '');
    assert.equal(git(path, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.throws(() => git(path, 'rev-parse', '--verify', '-q', 'HEAD'));
    // Owned by the backend's user: git ran in the account's own container as that user.
    assert.equal(statSync(join(path, '.git')).uid, process.getuid());
    const exec = dockerCalls(env).find(call => call[0] === 'exec' && call.includes('init'));
    assert.deepEqual(exec.slice(0, 3), ['exec', '--user', process.getuid() + ':' + process.getgid()]);
    assert.ok(exec.includes('claude-fresh'));
    assert.ok(!dockerCalls(env).some(call => call[0] === 'push' || call.includes('push') || call.includes('remote')));
    assert.match(conf(env), new RegExp('NAME=fresh .*PATH=' + path));
    // Both Apps read the same list; a conversation opens there.
    const listed = (await env.get('projects')).body.find(item => item.id === 'fresh');
    assert.deepEqual([listed.path, listed.state, listed.chat], [path, 'running', true]);
    assert.equal((await env.post('conversations', { projectId: 'fresh' })).status, 201);

    // With an empty first commit when asked, and in a directory given (empty, already there).
    const given = join(env.root, 'given');
    mkdirSync(given);
    const second = await env.post('projects', { name: 'with-commit', accounts: ['claude-a'], mode: 'init', path: given, commit: true });
    assert.equal((await finished(env, second.body.operation.id)).status, 'succeeded');
    assert.equal(git(given, 'log', '--format=%s'), '初始提交');
    assert.equal(git(given, 'remote'), '');
  } finally { await env.close(); }
});

test('clone: a public HTTPS repository, fetched from the account\'s own container (its way out), into a new directory', { timeout: 60_000 }, async () => {
  const { env, root } = await rig();
  try {
    const created = await env.post('projects', { name: 'hello', accounts: ['claude-a'], mode: 'clone', url: 'https://git.test/hello.git' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const operation = await finished(env, created.body.operation.id);
    assert.equal(operation.status, 'succeeded', operation.output);
    const path = join(root, 'hello');
    assert.equal(readFileSync(join(path, 'README.md'), 'utf8'), 'hello\n');
    assert.equal(git(path, 'log', '--format=%s'), 'first');
    // Ran inside claude-hello (on the relay network, docker-compose.yml), never in a container of its own or on the host.
    const calls = dockerCalls(env);
    const clone = calls.find(call => call.includes('clone'));
    assert.equal(clone[0], 'exec');
    assert.ok(clone.includes('claude-hello'));
    assert.ok(clone.includes('GIT_TERMINAL_PROMPT=0'));
    assert.ok(!calls.some(call => call[0] === 'run'));
    const compose = JSON.parse(readFileSync(join(env.workspace, 'docker-compose.yml'), 'utf8').replace(/^#.*\n/, ''));
    assert.deepEqual(Object.keys(compose.services['claude-project-hello'].networks), ['intnet']);
    assert.equal(compose.services['claude-project-hello'].environment.HTTPS_PROXY, 'http://172.21.0.2:7890');
    // A PROXY=off account clones from its own container too, which goes out directly.
    const direct = await env.post('projects', { name: 'hello-direct', accounts: ['direct-a'], mode: 'clone', url: 'https://git.test/hello.git' });
    assert.equal((await finished(env, direct.body.operation.id)).status, 'succeeded');
    const again = JSON.parse(readFileSync(join(env.workspace, 'docker-compose.yml'), 'utf8').replace(/^#.*\n/, ''));
    assert.deepEqual(Object.keys(again.services['claude-project-hello-direct'].networks), ['extnet']);
    assert.ok(dockerCalls(env).some(call => call.includes('clone') && call.includes('claude-hello-direct')));
  } finally { await env.close(); }
});

test('a name taken, a directory with files, no repository, a bad address: refused before anything changes', { timeout: 60_000 }, async () => {
  const { env, root } = await rig({ projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n` });
  try {
    const before = conf(env);
    const refused = async (input, pattern) => {
      const reply = await env.post('projects', { accounts: ['claude-a'], ...input });
      assert.equal(reply.status, 400, JSON.stringify(input));
      assert.match(reply.body.error, pattern);
      assert.equal(conf(env), before);
    };
    await refused({ name: 'app', mode: 'init' }, /项目 app 已存在/);
    await refused({ name: 'app', mode: 'existing', path: env.project }, /已存在/);
    // A directory with files is never cloned or initialised into; it stays as it was.
    const full = join(env.root, 'full');
    mkdirSync(full);
    writeFileSync(join(full, 'keep.txt'), 'mine');
    await refused({ name: 'x', mode: 'init', path: full }, /已经有文件了/);
    await refused({ name: 'x', mode: 'clone', path: full, url: 'https://git.test/hello.git' }, /已经有文件了/);
    assert.deepEqual(readdirSync(full), ['keep.txt']);
    await refused({ name: 'x', mode: 'clone', url: 'http://git.test/hello.git' }, /https/);
    await refused({ name: 'x', mode: 'clone', url: 'https://user:pw@git.test/hello.git' }, /用户名或密码/);
    await refused({ name: 'x', mode: 'nope' }, /不支持的建法/);
    await refused({ name: 'bad name', mode: 'init' }, /字母、数字和连字符/);
    await refused({ name: 'x', mode: 'init', path: 'relative/dir' }, /绝对路径/);
    // Places a container must not see: the home directory, the workspace, where keys live.
    await refused({ name: 'x', mode: 'existing', path: homedir() }, /主目录/);
    await refused({ name: 'x', mode: 'existing', path: env.workspace }, /工作区/);
    await refused({ name: 'x', mode: 'init', path: join(homedir(), '.ssh', 'x') }, /\.ssh/);
    await refused({ name: 'x', mode: 'existing', path: join(homedir(), '.claude') }, /\.claude/);
    await refused({ name: 'x', mode: 'init', path: '/tmp/a:b' }, /冒号/);
    // Never into, inside or around another project's directory: a failed creation empties its own.
    await refused({ name: 'x', mode: 'init', path: join(env.project, 'sub') }, /和项目 app 的目录重叠/);
    await refused({ name: 'x', mode: 'clone', path: join(env.project, 'sub'), url: 'https://git.test/hello.git' }, /重叠/);
    // 领航's 「已有 Git 仓库」 needs a repository's root; the App's 已有目录 takes any directory, as before.
    assert.throws(() => planProject(env.workspace, { name: 'x', accounts: ['claude-a'], mode: 'existing', path: full, requireRepo: true }), /不是 Git 仓库/);
    assert.equal(planProject(env.workspace, { name: 'x', accounts: ['claude-a'], mode: 'existing', path: full }).path, full);
    assert.ok(!existsSync(join(root, 'x')));
  } finally { await env.close(); }
});

test('a clone that fails takes back what it made: the directory, the line, the container; a directory that was there stays', { timeout: 60_000 }, async () => {
  const { env, root } = await rig();
  try {
    const created = await env.post('projects', { name: 'gone', accounts: ['claude-a'], mode: 'clone', url: 'https://git.test/missing.git' });
    assert.equal(created.status, 201);
    const operation = await finished(env, created.body.operation.id);
    assert.equal(operation.status, 'failed');
    // The reason is git's own words, not only an exit code.
    assert.match(operation.error, /^克隆没成功：.*(does not exist|not found|fatal)/i);
    assert.ok(!existsSync(join(root, 'gone')));
    assert.doesNotMatch(conf(env), /NAME=gone/);
    assert.ok(!('claude-gone' in JSON.parse(readFileSync(join(env.root, 'containers.json'), 'utf8'))));
    assert.ok(!(await env.get('projects')).body.some(item => item.id === 'gone'));
    // An empty directory given is emptied again, not removed.
    const empty = join(env.root, 'empty');
    mkdirSync(empty);
    const second = await env.post('projects', { name: 'gone2', accounts: ['claude-a'], mode: 'clone', path: empty, url: 'https://git.test/missing.git' });
    assert.equal((await finished(env, second.body.operation.id)).status, 'failed');
    assert.deepEqual(readdirSync(empty), []);
    // The name is free again.
    const third = await env.post('projects', { name: 'gone', accounts: ['claude-a'], mode: 'init' });
    assert.equal((await finished(env, third.body.operation.id)).status, 'succeeded');
  } finally { await env.close(); }
});

test('a directory already there whose container does not come up stays listed, as 新建项目 always did', { timeout: 60_000 }, async () => {
  const { env } = await rig();
  try {
    process.env.FAKE_COMPOSE_FAIL = '1';
    const created = await env.post('projects', { name: 'app', accounts: ['claude-a'], path: env.project });
    assert.equal(created.status, 201);
    const operation = await finished(env, created.body.operation.id);
    assert.deepEqual([operation.kind, operation.status], ['start', 'failed']);
    assert.match(conf(env), /NAME=app /);
    // A clone that cannot get its container up is taken back.
    const clone = await env.post('projects', { name: 'hello', accounts: ['claude-a'], mode: 'clone', url: 'https://git.test/hello.git' });
    assert.equal((await finished(env, clone.body.operation.id)).status, 'failed');
    assert.doesNotMatch(conf(env), /NAME=hello/);
  } finally { delete process.env.FAKE_COMPOSE_FAIL; await env.close(); }
});

test('adding a directory while another container operation runs is refused with nothing written; 领航\'s card stays open and works later', { timeout: 120_000 }, async () => {
  const repo = mkdtempSync(join(tmpdir(), 'cf-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  // Proposes once, then closes the run, as a model does once its card is out (asked again it would only be refused).
  const llm = await systemModel((prompt, results) => results === undefined && (prompt.split('## 用户刚对你说\n')[1] ?? '').startsWith('加已有')
    ? [['propose_project', { mode: 'existing', name: 'mine', accounts: ['claude-a'], path: repo }]] : '好了。');
  const { env } = await rig({ projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`, containers: { 'claude-app': 'running' } });
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  const items = async () => (await env.get('lead')).body.items;
  try {
    await env.put('lead/settings', { enabled: true });
    assert.equal((await env.post('lead/messages', { text: '加已有仓库' })).status, 200);
    const card = (await until(items, value => value.some(item => item.type === 'ask' && item.kind === 'project'), 'card')).find(item => item.kind === 'project');
    const before = conf(env);
    process.env.FAKE_COMPOSE_MS = '2500';
    const restart = await env.post('containers/restart');
    // The App's own request: refused, nothing written.
    const direct = await env.post('projects', { name: 'other', accounts: ['claude-a'], path: repo });
    assert.equal(direct.status, 400);
    assert.match(direct.body.error, /正在重启/);
    assert.equal(conf(env), before);
    // The card: refused the same way, still open, nothing written.
    const tapped = await env.post('lead/asks/' + card.id, { answer: CREATE });
    assert.equal(tapped.status, 409);
    assert.match(tapped.body.error, /现在建不了：正在重启/);
    assert.equal(conf(env), before);
    assert.equal((await items()).find(item => item.id === card.id).resolved, null);
    delete process.env.FAKE_COMPOSE_MS;
    await finished(env, restart.body.id);
    // Tapped again once the restart is over: created.
    assert.equal((await env.post('lead/asks/' + card.id, { answer: CREATE })).status, 200);
    await until(items, value => value.some(item => item.type === 'note' && /项目 mine 加好了/.test(item.text)), 'added');
    assert.match(conf(env), /NAME=mine /);
    assert.equal((await env.post('conversations', { projectId: 'mine' })).status, 201);
  } finally { delete process.env.FAKE_COMPOSE_MS; await env.close(); await llm.close(); }
});

test('a tap 创建 that cannot start leaves the card open and nothing made; a creation that ends is written down once', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cf-lead-tap-'));
  mkdirSync(join(directory, 'lead'));
  const at = new Date().toISOString();
  const plan = { name: 'fresh', accounts: ['a'], mode: 'init', path: '/srv/fresh', url: '', commit: false, start: true, makeDirectory: true };
  const card = id => ({ id, at, type: 'ask', kind: 'project', key: 'np:' + id, conversationId: '', conversation: '新项目 fresh', projectId: 'fresh', turnId: '',
    asked: '要建', why: '', lean: '', options: [CREATE, CANCEL], free: false, evidence: [], project: plan });
  writeFileSync(join(directory, 'lead', 'thread.jsonl'), [card('k1'), card('k2')].map(item => JSON.stringify(item)).join('\n') + '\n');
  let busy = true;
  const created = [];
  const host = { llm: () => ({ model: '', problem: 'none' }), models: () => ({ names: [], chosen: '' }), conversations: () => [], turns: () => [], liveTurns: () => [], projects: () => [],
    projectCreation: { accounts: () => [], plan: input => ({ ...plan, ...input }),
      create: given => { if (busy) throw new Error('正在重启 全部容器，等它完成后再试'); created.push(given.name); return Promise.resolve(''); } } };
  const lead = new Lead(directory, host);
  const open = () => lead.view().items.filter(item => item.type === 'ask' && item.kind === 'project' && !item.resolved).map(item => item.id);
  return (async () => {
    await assert.rejects(lead.answerAsk('k1', { answer: CREATE }), /现在建不了：正在重启/);
    assert.deepEqual(open(), ['k1', 'k2']);
    // 领航 passing on the user's words cannot create.
    await assert.rejects(lead.answerAsk('k1', { answer: CREATE }, 'lead'), /本人/);
    busy = false;
    await lead.answerAsk('k1', { answer: CREATE });
    await until(() => lead.view().items, items => items.some(item => item.type === 'note' && /建好了/.test(item.text)), 'done note');
    assert.deepEqual(created, ['fresh']);
    assert.deepEqual(open(), ['k2']);
    await lead.answerAsk('k2', { answer: CANCEL });
    assert.deepEqual(created, ['fresh']);
    // Nothing left to look at after a restart: the refused tap and the creation both ended.
    assert.equal(new Lead(directory, host).view().items.filter(item => item.type === 'ask' && item.kind === 'recheck').length, 0);
  })();
});

test('a phone creates projects only through 领航\'s card, never with a request of its own', () => {
  assert.equal(deviceAllowed('POST', 'projects'), false);
  assert.equal(deviceAllowed('POST', 'lead/messages'), true);
  assert.equal(deviceAllowed('POST', 'lead/asks/abc123'), true);
});

test('领航 proposes a project on a card; nothing changes until the user taps 创建, which 领航 cannot do for them', { timeout: 120_000 }, async () => {
  const llm = await systemModel((prompt, results) => {
    const said = (prompt.split('## 用户刚对你说\n')[1] ?? '').split('\n')[0];
    if (results) return /建不了|不能/.test(results.join()) ? '没办成：' + results.join() : '卡片发给你了。';
    if (/替我点/.test(said)) return [['answer_card', { card: said.split(' ').at(-1).trim(), answer: '创建' }]];
    if (/重名/.test(said)) return [['propose_project', { mode: 'init', name: 'app', accounts: ['claude-a'] }]];
    if (/已有/.test(said)) return [['propose_project', { mode: 'existing', name: 'plain', accounts: ['claude-a'], path: said.split(' ').at(-1).trim() }]];
    if (/克隆/.test(said)) return [['propose_project', { mode: 'clone', name: 'hello', accounts: ['claude-a'], url: 'https://git.test/hello.git' }]];
    return [['propose_project', { mode: 'init', name: 'fresh', accounts: ['claude-a'] }]];
  });
  const { env, root } = await rig({ projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`, containers: { 'claude-app': 'running' } });
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  const items = async () => (await env.get('lead')).body.items;
  const say = async text => {
    const before = (await items()).filter(item => item.type === 'lead').length;
    assert.equal((await env.post('lead/messages', { text })).status, 200);
    return (await until(items, value => value.filter(item => item.type === 'lead').length > before, 'reply to ' + text)).filter(item => item.type === 'lead').at(-1).text;
  };
  const cards = async () => (await items()).filter(item => item.type === 'ask' && item.kind === 'project');
  try {
    await env.put('lead/settings', { enabled: true });
    const before = conf(env);
    // The model sees the accounts a new project can be built on.
    await say('建个新项目');
    assert.match(llm.requests.at(-1).prompt, /## 能建项目用的账号\n- claude-a（claude，走 relay）\n- direct-a（claude，直连）/);
    const [card] = await cards();
    assert.deepEqual(card.options, [CREATE, CANCEL]);
    assert.equal(card.conversationId, '');
    assert.match(card.asked, /项目名：fresh/);
    assert.match(card.asked, new RegExp('目录：' + join(root, 'fresh') + '（新建）'));
    assert.match(card.asked, /不建远程仓库，不推送/);
    assert.equal((await env.get('lead')).body.waiting, 1);
    // Proposed only: nothing on disk, nothing in the list.
    assert.equal(conf(env), before);
    assert.ok(!existsSync(join(root, 'fresh')));

    // 领航 told to tap it: refused, the card still waits.
    assert.match(await say('替我点 ' + card.id), /没办成：.*本人/);
    assert.equal((await cards())[0].resolved, null);
    assert.equal(conf(env), before);

    // The user's tap: created, the thread says so, both Apps' list shows it and a conversation opens there.
    assert.equal((await env.post('lead/asks/' + card.id, { answer: CREATE })).status, 200);
    const done = await until(items, value => value.some(item => item.type === 'note' && /项目 fresh 建好了/.test(item.text)), 'created');
    assert.match(done.find(item => item.type === 'note' && /建好了/.test(item.text)).text, /没有建远程仓库，也没有推送/);
    assert.equal((await cards())[0].resolved.answer, CREATE);
    assert.ok(existsSync(join(root, 'fresh', '.git')));
    assert.ok((await env.get('projects')).body.some(item => item.id === 'fresh'));
    assert.equal((await env.post('conversations', { projectId: 'fresh' })).status, 201);
    // Tapped again: already handled.
    assert.deepEqual((await env.post('lead/asks/' + card.id, { answer: CREATE })).body, { accepted:true, alreadyProcessed:true });
    assert.equal((await env.get('projects')).body.filter(item=>item.id==='fresh').length,1);

    // A name taken is refused before a card; 取消 changes nothing.
    assert.match(await say('重名的'), /没办成：.*已存在/);
    await say('克隆一个');
    const clone = (await cards()).at(-1);
    assert.match(clone.asked, /克隆 https:\/\/git\.test\/hello\.git/);
    const listed = conf(env);
    assert.equal((await env.post('lead/asks/' + clone.id, { answer: CANCEL })).status, 200);
    assert.equal(conf(env), listed);
    assert.ok(!existsSync(join(root, 'hello')));

    // 「已有 Git 仓库」: a directory that is not one is refused.
    const plain = mkdtempSync(join(tmpdir(), 'cf-plain-'));
    assert.match(await say('已有 ' + plain), /没办成：.*不是 Git 仓库/);
  } finally { await env.close(); await llm.close(); }
});

test('a creation cut off by a restart goes to the user as a card to look at, never done twice', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cf-lead-create-'));
  mkdirSync(join(directory, 'lead'));
  const at = new Date().toISOString();
  const line = (key, extra = {}) => ({ id: key.replace(/\W/g, ''), at, type: 'intent', key, action: 'create', origin: key.split('#')[0], conversationId: '', conversation: '', projectId: 'fresh', turnId: '', said: 'fresh', ...extra });
  const settled = line('c:b2#create#1', { projectId: 'done' });
  writeFileSync(join(directory, 'lead', 'thread.jsonl'), [line('c:a1#create#1'), settled, { id: 'n1', at, type: 'note', text: '项目 done 建好了', settles: settled.key }].map(item => JSON.stringify(item)).join('\n') + '\n');
  const host = { llm: () => ({ model: '', problem: 'none' }), models: () => ({ names: [], chosen: '' }), conversations: () => [], turns: () => [], liveTurns: () => [], projects: () => [] };
  const lead = new Lead(directory, host);
  const rechecks = lead.view().items.filter(item => item.type === 'ask' && item.kind === 'recheck');
  assert.equal(rechecks.length, 1);
  assert.match(rechecks[0].asked, /建项目 fresh/);
  assert.match(rechecks[0].asked, /项目列表/);
  // Built again on the same state: still one card.
  assert.equal(new Lead(directory, host).view().items.filter(item => item.type === 'ask' && item.kind === 'recheck').length, 1);
});
