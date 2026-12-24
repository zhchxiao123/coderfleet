import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { preamble } from '../dist/jobs.js';
import { environment, lastTurn, systemModel, until } from './helpers.mjs';
import { fakeAcpAgent, fakeAgy, jobCodex } from './fakes.mjs';

// The service runs in this process: the command line must not block it.
const cli = async (...args) => (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' })).stdout;
const git = (directory, ...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
const jobOf = async (env, conversation) => (await env.get('conversations/' + conversation + '/job')).body.job;
const settled = (env, conversation, state) => until(() => jobOf(env, conversation), job => job?.state === state, 'job ' + state, 600);
const turnsOf = async (env, conversation) => (await env.get('conversations/' + conversation + '/turns')).body;
/** Waits until the conversation has `count` turns, all ended, and returns them. */
const ended = async (env, conversation, count) => (await until(() => env.get('conversations/' + conversation + '/turns'),
  result => result.body.length === count && result.body.every(turn => !['starting', 'running'].includes(turn.status)), count + ' turns')).body;
/** How the author's turn says it was started. */
const started = turn => JSON.parse(turn.answer.split('\n')[0]);
const initialCommit = env => {
  git(env.project, 'config', 'user.email', 'test@example.com');
  git(env.project, 'config', 'user.name', 'Test');
  writeFileSync(join(env.project, 'readme.md'), 'one\n');
  git(env.project, 'add', 'readme.md');
  git(env.project, 'commit', '-q', '-m', 'first');
};
const repository = env => {
  git(env.project, 'init', '-q', '-b', 'main');
  initialCommit(env);
};

// 在独立分支上做: the branch only says where the work happens. It is open, or closed (merged, dropped), read from the facts in
// git after every turn and once a minute; nothing reviews it and nothing in the Apps takes it in.

const sample = { directory: '/workspace/.coderfleet-work/j1', branch: 'cf/port-j1ab', base: 'abc123', baseBranch: 'main', dirtyAtStart: false };

test('a branch\'s first turn is told the facts, to merge or drop it only on the user\'s word and to say so with close_branch; 领航\'s is told the task decides', () => {
  const told = preamble(sample);
  assert.match(told, /^你在一个独立的工作目录里做这件事：\/workspace\/.coderfleet-work\/j1（git 分支 cf\/port-j1ab，从 \/workspace 的 main 分支现在的提交分出来/);
  assert.match(told, /起点提交是 abc123/);
  assert.match(told, /用户让你合并，就把分支合进 main（普通的 git merge），合完调 CoderFleet 的工具 close_branch（how: merged）；用户让你丢掉，就调 close_branch（how: drop）/);
  assert.match(told, /用户没说合并或丢掉，就别自己合，也别推送/);
  assert.match(told, /\n\n要做的事：\n$/);
  assert.doesNotMatch(told, /复审|收下|标准|逐条|核对/);
  // Started where no branch was checked out: where it goes is asked, not guessed.
  assert.match(preamble({ ...sample, baseBranch: '' }), /合进 用户说的那个分支（开分支时 \/workspace 没有检出分支，合之前先问清楚）/);
  // 领航's: commit only, the task decides; no close_branch.
  const owned = preamble({ ...sample, owner: { taskId: 't' }, target: 'main', checkout: 'main' });
  assert.match(owned, /只提交到分支，不要合并、不要推送：合不合由任务定/);
  assert.doesNotMatch(owned, /close_branch/);
});

// Write relative to the CLI process and record the directory the worker passed over ACP separately.
const jobAcp = cli => cli.replace("  else if (method === 'session/new') {", `
  if (method === 'session/new' || method === 'session/resume') {
    const { appendFileSync } = await import('node:fs');
    const { execFileSync } = await import('node:child_process');
    appendFileSync('work.txt', method + ' ' + params.cwd + '\\n');
    execFileSync('git', ['add', 'work.txt']);
    execFileSync('git', ['commit', '-q', '-m', method, '--', 'work.txt']);
  }
  if (method === 'session/new') {`);

for (const [type, bin, cli] of [['grok', 'grok', fakeAcpAgent], ['antigravity', 'agy', fakeAgy]]) {
  test(type + ' manual branch requires a Git commit and never falls back to the project directory', async () => {
    const env = await environment({
      accounts: `NAME=author TYPE=${type}\n`, projects: project => `NAME=web ACCOUNT=author PATH=${project}\n`,
      containers: { [type + '-web']: 'running' }, bins: { [bin]: jobAcp(cli) },
    });
    try {
      const id = (await env.post('conversations', { projectId: 'web' })).body.id;
      const start = () => env.post('conversations/' + id + '/turns', { prompt: 'write work.txt', job: true });
      git(env.project, 'init', '-q', '-b', 'main');
      const refused = await start();
      assert.equal(refused.status, 409);
      assert.match(refused.body.error, /还没有任何提交/);
      assert.equal(await jobOf(env, id), null);
      assert.deepEqual(await turnsOf(env, id), []);
      initialCommit(env);
      assert.equal((await start()).status, 200);
      const [turn] = await ended(env, id, 1);
      assert.equal(turn.status, 'done', turn.error);
      assert.match(turn.answer, /close_branch/);
      const job = await until(() => jobOf(env, id), value => value?.ahead, 'branch commit');
      assert.equal(job.owner, undefined);
      assert.equal(git(env.project, 'show', job.branch + ':work.txt'), 'session/new ' + join(env.project, '.coderfleet-work', job.id));
      assert.equal(existsSync(join(env.project, 'work.txt')), false);
    } finally { await env.close(); }
  });

  test(type + ' starts and resumes 领航 work on its own branch, leaving main alone', { timeout: 60_000 }, async () => {
    const account = type + '-a';
    const env = await environment({
      accounts: `NAME=k TYPE=kimi\nNAME=${account} TYPE=${type}\n`,
      projects: project => `NAME=web ACCOUNT=k SECONDARY_ACCOUNTS=${account} PATH=${project}\n`,
      containers: { 'kimi-web': 'running' }, bins: { [bin]: jobAcp(cli) },
    });
    const llm = await systemModel((prompt, results) => {
      if (results) return results.join();
      if (!prompt.includes('## 用户刚对你说\n')) return [['nothing', {}]];
      return [['start_work', { project: 'web', account, text: '写入 work.txt', branch: true, target: 'release' }]];
    });
    try {
      repository(env);
      const home = type === 'grok' ? '.grok' : '.gemini';
      writeFileSync(join(env.root, 'mounts.json'), JSON.stringify({ 'kimi-web': ['/workspace', '/home/byclaw/' + home] }));
      git(env.project, 'branch', 'release');
      git(env.project, 'commit', '-q', '--allow-empty', '-m', 'main only');
      const main = git(env.project, 'rev-parse', 'main');
      const release = git(env.project, 'rev-parse', 'release');
      writeFileSync(join(env.project, 'readme.md'), 'uncommitted\n');
      writeFileSync(join(env.workspace, 'models.conf'), `NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:${llm.port}\n`);
      await env.put('lead/settings', { enabled: true });
      assert.equal((await env.post('lead/messages', { text: '用 ' + account + ' 写入 work.txt，交付到 release' })).status, 200);
      const items = await until(async () => (await env.get('lead')).body.items, list => list.some(i => i.type === 'lead'), 'dispatch');
      const id = items.find(i => i.type === 'did')?.conversationId;
      assert.ok(id, items.find(i => i.type === 'lead').text);
      assert.equal((await env.get('projects/web/job-support?account=k')).body.supported, false);
      assert.deepEqual((await env.get('projects/web/job-support?account=' + account)).body, { supported: true, reason: '' });
      const job = await jobOf(env, id);
      assert.ok(job.owner.taskId);
      assert.deepEqual([job.target, job.base, job.dirtyAtStart], ['release', release, true]);
      const work = join(env.project, '.coderfleet-work', job.id);
      const [first] = await ended(env, id, 1);
      assert.equal(first.status, 'done', first.error);
      assert.equal(first.account, account);
      assert.equal(first.auto, true);
      assert.ok(first.answer.includes(job.branch));
      assert.match(first.answer, /只提交到分支，不要合并、不要推送/);
      // A turn can be done before the backend has finished reading its commit for delivery.
      const handBack = () => {
        const head = git(work, 'rev-parse', 'HEAD');
        return until(() => jobOf(env, id), value => value?.candidate?.head === head, 'hand-back');
      };
      await handBack();
      assert.equal((await env.post('conversations/' + id + '/turns', { prompt: '继续' })).status, 200);
      const [, next] = await ended(env, id, 2);
      assert.equal(next.status, 'done', next.error);
      assert.ok(next.answer.includes('resumed=' + first.sessionId));
      assert.equal(git(work, 'branch', '--show-current'), job.branch);
      assert.equal(git(env.project, 'show', job.branch + ':work.txt'), `session/new ${work}\nsession/resume ${work}`);
      assert.equal(readFileSync(join(work, 'readme.md'), 'utf8'), 'one\n');
      const back = await handBack();
      assert.equal(back.state, 'open');
      assert.deepEqual(back.candidate.landing.files.map(file => file.path), ['work.txt']);
      assert.equal(git(env.project, 'rev-parse', 'main'), main);
      assert.equal(git(env.project, 'rev-parse', 'release'), release);
      assert.equal(existsSync(join(env.project, 'work.txt')), false);
      assert.equal(readFileSync(join(env.project, 'readme.md'), 'utf8'), 'uncommitted\n');
    } finally { await env.close(); await llm.close(); }
  });
}

test('a branch works in its own worktree, stays open while it is handed back, and closes by the facts: merged once its commits are in main, dropped once its worktree is gone', { timeout: 180_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex }, branchCheckMs: 300,
  });
  try {
    // Not a git repository yet: the job cannot start, and says why.
    let support = (await env.get('projects/web/job-support')).body;
    assert.equal(support.supported, false);
    assert.match(support.reason, /git/);
    let conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    let response = await env.post('conversations/' + conversation + '/turns', { prompt: 'write a.txt x', job: true });
    assert.equal(response.status, 409);
    assert.equal(await jobOf(env, conversation), null);

    repository(env);
    support = (await env.get('projects/web/job-support')).body;
    assert.deepEqual(support, { supported: true, reason: '' });

    // The first message opens a worktree and branch; the turn runs there without asking for tools. Handed back, the
    // branch stays open: no review, nothing merged, no other turn.
    response = await env.post('conversations/' + conversation + '/turns', { prompt: 'Add greeting\nwrite hello.txt hi', job: true });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    let turns = await ended(env, conversation, 1);
    let job = await jobOf(env, conversation);
    assert.equal(job.state, 'open');
    assert.match(job.branch, /^cf\/add-greeting-write-hello-[a-f0-9]{4}$/);
    assert.equal(job.baseBranch, 'main');
    assert.equal(job.dirtyAtStart, false);
    for (const gone of ['review', 'reason', 'phase', 'accepting', 'reviewSkipped', 'criteria']) assert.equal(gone in job, false, gone);
    assert.deepEqual(turns.map(turn => [turn.role, turn.account, turn.auto, turn.status]), [[undefined, 'codex-a', true, 'done']]);
    const work = join(env.project, '.coderfleet-work', job.id);
    assert.deepEqual(started(turns[0]), { cwd: work, sandbox: 'danger-full-access', resumed: '', preamble: true, continued: false });
    assert.equal(readFileSync(join(work, 'hello.txt'), 'utf8'), 'hi\n');
    assert.equal(existsSync(join(env.project, 'hello.txt')), false);
    // Nothing of this shows as a change in the project itself.
    assert.equal(git(env.project, 'status', '--porcelain'), '');
    assert.equal((await env.get('conversations')).body.find(item => item.id === conversation).job, 'open');
    assert.deepEqual((await env.get('conversations/' + conversation + '/job/changes')).body,
      { files: [{ path: 'hello.txt', added: 1, removed: 0, status: 'added' }], added: 1, removed: 0 });
    // Nothing reads a branch's whole patch any more: that route is gone.
    assert.equal((await env.get('conversations/' + conversation + '/job/diff')).status, 404);
    // There is no 收下 or 丢弃 to press: those routes are gone.
    for (const action of ['accept', 'discard']) assert.equal((await env.post('conversations/' + conversation + '/job/' + action)).status, 404, action);
    // Left alone, it stays open (the check once a minute finds nothing to close).
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal((await jobOf(env, conversation)).state, 'open');

    // Asking for more continues in the same directory and session; a second job cannot start here.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'write readme.md two', job: true });
    turns = await ended(env, conversation, 2);
    assert.deepEqual(started(turns[1]), { cwd: work, sandbox: 'danger-full-access', resumed: 'author-thread', preamble: false, continued: false });
    assert.deepEqual((await env.get('conversations/' + conversation + '/job/changes')).body.files.map(file => [file.path, file.added, file.removed, file.status]),
      [['hello.txt', 1, 0, 'added'], ['readme.md', 1, 1, 'modified']]);

    // The service restarts: the job is still there, still open.
    await env.restart();
    assert.equal((await jobOf(env, conversation)).state, 'open');

    // The user says merge; the project moved on in a conflicting way, so it merges nothing: the branch stays open, all kept.
    const config = ['--config', join(env.root, 'config.json')];
    writeFileSync(join(env.project, 'readme.md'), 'other\n');
    git(env.project, 'commit', '-q', '-am', 'conflicting');
    await env.post('conversations/' + conversation + '/turns', { prompt: 'merge' });
    turns = await ended(env, conversation, 3);
    assert.match(turns[2].answer, /有冲突，没有合并/);
    await new Promise(resolve => setTimeout(resolve, 1000));
    job = await jobOf(env, conversation);
    assert.equal(job.state, 'open');
    assert.equal(readFileSync(join(work, 'readme.md'), 'utf8'), 'two\n');
    assert.match(git(env.project, 'rev-parse', '--verify', 'refs/heads/' + job.branch), /^[a-f0-9]{40}$/);
    assert.match(await cli('job', 'show', conversation, ...config), /开着/);

    // Without the conflict it merges: seen in main, the branch closes as merged and its worktree and branch go.
    git(env.project, 'reset', '-q', '--hard', 'HEAD~1');
    await env.post('conversations/' + conversation + '/turns', { prompt: 'merge' });
    job = await settled(env, conversation, 'merged');
    assert.deepEqual([job.mergedInto, job.mergeError], ['main', undefined]);
    assert.ok(job.closedAt);
    assert.deepEqual((await turnsOf(env, conversation)).map(turn => turn.role), [undefined, undefined, undefined, undefined]);
    assert.equal(readFileSync(join(env.project, 'hello.txt'), 'utf8'), 'hi\n');
    assert.equal(readFileSync(join(env.project, 'readme.md'), 'utf8'), 'two\n');
    assert.equal(existsSync(work), false);
    assert.equal(git(env.project, 'branch', '--list', 'cf/*'), '');
    assert.equal(git(env.project, 'status', '--porcelain'), '');
    const shown = await cli('job', 'show', conversation, ...config);
    assert.match(shown, /已合并/);
    assert.match(shown, /合并进了 main/);
    // What was merged stays readable.
    assert.equal((await env.get('conversations/' + conversation + '/job/changes')).body.files.length, 2);
    // The conversation goes on: the same session, back in the project's directory; the first of these turns is told the worktree is gone.
    const count = (await turnsOf(env, conversation)).length;
    response = await env.post('conversations/' + conversation + '/turns', { prompt: 'more' });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    turns = await ended(env, conversation, count + 1);
    assert.deepEqual(started(turns.at(-1)), { cwd: env.project, sandbox: 'danger-full-access', resumed: 'author-thread', preamble: false, continued: false, moved: true });

    // And it can start another job, its own worktree; the first one is kept.
    const firstJob = job.id;
    response = await env.post('conversations/' + conversation + '/turns', { prompt: 'write c.txt z', job: true });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    turns = await ended(env, conversation, count + 2);
    job = await jobOf(env, conversation);
    assert.notEqual(job.id, firstJob);
    assert.equal(job.state, 'open');
    assert.deepEqual(started(turns.at(-1)), { cwd: join(env.project, '.coderfleet-work', job.id), sandbox: 'danger-full-access', resumed: 'author-thread', preamble: true, continued: true });
    let found = (await env.get('conversations/' + conversation + '/job')).body;
    assert.deepEqual(found.earlier.map(item => [item.id, item.state, item.mergedInto]), [[firstJob, 'merged', 'main']]);
    assert.equal('taskDecides' in found, false);
    // The list has one line per conversation: its current job.
    assert.equal((await env.get('jobs')).body.filter(item => item.conversationId === conversation).length, 1);
    // Deleting the conversation is refused while its branch is open, and says what to do.
    const refused = await env.delete('conversations/' + conversation);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /先在对话里让它合并或丢掉分支/);
    // Its worktree removed by hand: dropped by the facts (the branch, still there, is left alone); the conversation goes on.
    git(env.project, 'worktree', 'remove', '--force', join(env.project, '.coderfleet-work', job.id));
    job = await settled(env, conversation, 'dropped');
    assert.match(git(env.project, 'branch', '--list', job.branch), /cf\//);
    assert.equal(existsSync(join(env.project, 'c.txt')), false);
    await env.post('conversations/' + conversation + '/turns', { prompt: 'again' });
    turns = await ended(env, conversation, count + 3);
    assert.deepEqual([started(turns.at(-1)).cwd, started(turns.at(-1)).moved], [env.project, true]);
    found = (await env.get('conversations/' + conversation + '/job')).body;
    assert.deepEqual([found.job.state, found.earlier.length], ['dropped', 1]);
    git(env.project, 'branch', '-D', job.branch);
    // Deleting the conversation takes all of its job records with it.
    assert.equal((await env.delete('conversations/' + conversation)).status, 200);
    found = (await env.get('conversations/' + conversation + '/job')).body;
    assert.deepEqual([found.job, found.earlier], [null, []]);

    // A conversation already going can become a job: from that message on its session continues in the worktree.
    const going = (await env.post('conversations', { projectId: 'web' })).body.id;
    await env.post('conversations/' + going + '/turns', { prompt: 'hello' });
    turns = await ended(env, going, 1);
    assert.equal(started(turns[0]).cwd, env.project);
    assert.equal(await jobOf(env, going), null);
    // Not while a turn runs.
    await env.post('conversations/' + going + '/turns', { prompt: 'slow' });
    const slow = await until(() => lastTurn(env, going), value => value.status === 'running', 'slow turn');
    response = await env.post('conversations/' + going + '/turns', { prompt: 'write b.txt y', job: true });
    assert.equal(response.status, 409);
    assert.match(response.body.error, /等这一轮结束/);
    assert.equal(await jobOf(env, going), null);
    await env.post('turns/' + slow.id + '/cancel');
    await ended(env, going, 2);
    assert.equal((await cli('job', 'continue', going, 'write', 'b.txt', 'y', ...config)).trim(), going);
    turns = await ended(env, going, 3);
    job = await jobOf(env, going);
    const goingWork = join(env.project, '.coderfleet-work', job.id);
    assert.deepEqual(started(turns[2]), { cwd: goingWork, sandbox: 'danger-full-access', resumed: 'author-thread', preamble: true, continued: true });
    assert.equal(readFileSync(join(goingWork, 'b.txt'), 'utf8'), 'y\n');
    // Merged by hand into another branch than the one it started from: not merged by the facts (main is where it goes).
    git(env.project, 'branch', 'side');
    await env.post('conversations/' + going + '/turns', { prompt: 'merge' });
    await ended(env, going, 4);
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal((await jobOf(env, going)).state, 'open');
    assert.equal(git(env.project, 'show', 'side:b.txt'), 'y');
    // Merged into main after all (by the user, outside any turn): the once-a-minute check closes it.
    git(env.project, 'merge', '-q', '--no-edit', 'side');
    job = await settled(env, going, 'merged');
    assert.equal(job.mergedInto, 'main');
    assert.equal(existsSync(goingWork), false);
    git(env.project, 'branch', '-D', 'side');

    // A failed turn leaves the job open; the command line lists it as 开着.
    writeFileSync(join(env.project, 'scratch.txt'), 'uncommitted\n');
    conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'fail', job: true });
    turns = await ended(env, conversation, 1);
    assert.equal(turns[0].status, 'failed');
    job = await jobOf(env, conversation);
    assert.deepEqual([job.state, job.dirtyAtStart], ['open', true]);
    assert.match(job.branch, /^cf\/fail-/);
    const listed = await cli('job', 'list', ...config);
    assert.match(listed, new RegExp(conversation + '  开着.*web  ' + job.branch.replace('/', '\\/')));
    // accept and discard are gone from the command line too.
    await assert.rejects(cli('job', 'accept', conversation, ...config), /Usage: coderfleet-backend job list \| show/);
    await assert.rejects(cli('job', 'discard', conversation, ...config), /Usage/);
  } finally { await env.close(); }
});

test('job files of older versions load: a branch waiting, in review or merging is open, its review and why it waited dropped; accepted is merged, discarded dropped; 领航\'s stay its task\'s', { timeout: 60_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex },
  });
  try {
    repository(env);
    const now = new Date().toISOString();
    const make = async () => (await env.post('conversations', { projectId: 'web' })).body.id;
    const [waiting, review, accepting, accepted, discarded, owned, detached] = [await make(), await make(), await make(), await make(), await make(), await make(), await make()];
    const old = (conversationId, extra) => ({ id: 'j' + conversationId.slice(0, 4), conversationId, projectId: 'web', title: 'old', branch: 'cf/old-' + conversationId.slice(0, 4),
      directory: '/workspace/.coderfleet-work/j' + conversationId.slice(0, 4), base: 'abc', baseBranch: 'main', dirtyAtStart: false, createdAt: now, updatedAt: now, ...extra });
    const review_ = { account: 'codex-a', verdict: 'changes', turnId: 't0', at: now, reasons: '结论：要改' };
    writeFileSync(join(env.root, 'state', 'jobs.json'), JSON.stringify({
      [waiting]: old(waiting, { state: 'waiting', reason: 'checks', round: 3, error: 'quota exceeded', review: review_ }),
      [review]: old(review, { state: 'review', review: { ...review_, verdict: 'pass' }, reviewedTree: 'tree', reviewSkipped: '小范围改动', phase: 'reviewing' }),
      [accepting]: old(accepting, { state: 'working', accepting: true, mergeError: '还没有合并进别的分支' }),
      [accepted]: old(accepted, { state: 'accepted', mergedInto: 'main' }),
      [discarded]: old(discarded, { state: 'discarded' }),
      // 领航's, from before 统一交付 (no target): still its task's, delivering to the branch it started from; one started on a
      // detached HEAD (no branch to deliver to) stays its task's too, with no target (its card only archives and closes it).
      [owned]: old(owned, { state: 'review', owner: { taskId: 't1', reviewPolicy: 'auto' } }),
      [detached]: old(detached, { state: 'waiting', baseBranch: '', owner: { taskId: 't2' } }),
    }));
    for (const id of [waiting, review, accepting]) {
      const job = await jobOf(env, id);
      assert.equal(job.state, 'open', id);
      for (const gone of ['review', 'reason', 'round', 'error', 'phase', 'accepting', 'reviewSkipped', 'reviewedTree', 'mergeError'])
        assert.equal(gone in job, false, id + ' ' + gone);
    }
    assert.deepEqual([(await jobOf(env, accepted)).state, (await jobOf(env, accepted)).mergedInto], ['merged', 'main']);
    assert.equal((await jobOf(env, discarded)).state, 'dropped');
    const kept = await jobOf(env, owned);
    assert.deepEqual([kept.state, kept.owner, kept.target, kept.targetFrom, kept.checkout], ['open', { taskId: 't1', reviewPolicy: 'auto' }, 'main', 'start', 'main']);
    const nowhere = await jobOf(env, detached);
    assert.deepEqual([nowhere.state, nowhere.owner, nowhere.target], ['open', { taskId: 't2' }, undefined]);
    const list = (await env.get('conversations')).body;
    assert.deepEqual([waiting, review, accepting, accepted, discarded].map(id => list.find(item => item.id === id).job), ['open', 'open', 'open', 'merged', 'dropped']);
    assert.match(await cli('job', 'list', '--config', join(env.root, 'config.json')), new RegExp(waiting + '  开着'));
  } finally { await env.close(); }
});

test('a branch that was merging when this version came (accepting) closes once its commits are in main, as any open one', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex }, branchCheckMs: 300,
  });
  try {
    repository(env);
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'write port.txt 8080', job: true });
    await ended(env, conversation, 1);
    const job = await jobOf(env, conversation);
    const work = join(env.project, '.coderfleet-work', job.id);
    git(work, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'add', '-A');
    git(work, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', 'port');
    // As an older version left it: accepted by the user, its merge turn not seen through yet.
    const file = join(env.root, 'state', 'jobs.json');
    const all = JSON.parse(readFileSync(file, 'utf8'));
    all[conversation] = { ...all[conversation], state: 'working', accepting: true, review: { verdict: 'pass' } };
    writeFileSync(file, JSON.stringify(all));
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal((await jobOf(env, conversation)).state, 'open', 'not merged yet: open');
    git(env.project, 'merge', '-q', '--no-edit', job.branch);
    const merged = await settled(env, conversation, 'merged');
    assert.equal(merged.mergedInto, 'main');
    assert.equal(existsSync(work), false);
  } finally { await env.close(); }
});
