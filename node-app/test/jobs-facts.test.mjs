// A branch closes by the facts in git (jobs.ts `settle`, `closeBranch`), on real temporary repositories (the fake docker runs
// git here, with the project's directory as /workspace). What must never happen: a worktree that is still there removed
// because its branch ref went missing, or a branch that did no work of its own counted as merged.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Jobs } from '../dist/jobs.js';
import { environment } from './helpers.mjs';

const git = (directory, ...args) => execFileSync('git', ['-C', directory, '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { encoding: 'utf8' }).trim();
const projectOf = env => ({ name: 'web', container: 'codex-web', path: env.project, record: {}, account: { name: 'codex-a', type: 'codex' }, accounts: [] });
async function setup() {
  const env = await environment({ containers: { 'codex-web': 'running' } });
  git(env.project, 'init', '-q', '-b', 'main');
  writeFileSync(join(env.project, 'readme.md'), 'one\n');
  git(env.project, 'add', 'readme.md'); git(env.project, 'commit', '-q', '-m', 'first');
  const jobs = new Jobs(join(env.root, 'state'), join(env.bin, 'docker'));
  const project = projectOf(env);
  const settle = async id => { await jobs.settle(project, jobs.get(id)); return jobs.get(id); };
  const commit = (directory, file, content) => { writeFileSync(join(directory, file), content); git(directory, 'add', file); git(directory, 'commit', '-q', '-m', file); };
  return { env, jobs, project, settle, commit };
}

test('a worktree still there whose branch ref is missing is never removed: a rename is followed, anything else stays open and says why', { timeout: 60_000 }, async () => {
  const { env, jobs, project, settle, commit } = await setup();
  try {
    let job = await jobs.start(project, 'c1', 'a1b2c3d4', 'rename');
    const work = join(env.project, '.coderfleet-work', job.id);
    commit(work, 'a.txt', 'a\n');
    writeFileSync(join(work, 'draft.txt'), 'not committed\n');
    // The agent renamed its branch: the job follows it, all kept.
    git(work, 'branch', '-m', job.branch, 'cf/renamed');
    job = await settle('c1');
    assert.deepEqual([job.state, job.branch], ['open', 'cf/renamed']);
    assert.equal(readFileSync(join(work, 'draft.txt'), 'utf8'), 'not committed\n');
    // Detached, its branch deleted: unclear where the work is. Open, the worktree and what is uncommitted in it untouched.
    git(work, 'checkout', '-q', '--detach');
    git(env.project, 'branch', '-D', 'cf/renamed');
    job = await settle('c1');
    assert.deepEqual([job.state, job.branch], ['open', 'cf/renamed']);
    assert.equal(readFileSync(join(work, 'draft.txt'), 'utf8'), 'not committed\n');
    assert.equal(readFileSync(join(work, 'a.txt'), 'utf8'), 'a\n');
    // Asked to close it as merged, it says why it cannot, and what to do.
    await assert.rejects(jobs.closeBranch(project, job, 'merged'), /分支 cf\/renamed 不在了，可工作目录 \S+ 还在（那里是分离的 HEAD）[\s\S]*git switch -c cf\/renamed/);
    // Another branch checked out there (not a rename of its own): unclear too.
    git(work, 'checkout', '-q', '-b', 'someone-else');
    job = await settle('c1');
    assert.deepEqual([job.state, job.branch], ['open', 'cf/renamed']);
    assert.equal(existsSync(work), true);
    // Switched back to its name: the job goes on as before.
    git(work, 'checkout', '-q', '-b', 'cf/renamed');
    commit(work, 'draft.txt', 'committed\n');
    git(env.project, 'merge', '-q', '--no-edit', 'cf/renamed');
    job = await settle('c1');
    assert.deepEqual([job.state, job.mergedInto], ['merged', 'main']);
    // Only the worktree being gone makes it dropped.
    const other = await jobs.start(project, 'c2', 'e5f6a7b8', 'gone');
    git(env.project, 'worktree', 'remove', '--force', join(env.project, '.coderfleet-work', other.id));
    assert.equal((await settle('c2')).state, 'dropped');
  } finally { await env.close(); }
});

test('a branch counts as merged only when it had commits of its own: fast-forwarded to its target\'s newer commit it did nothing, and one started detached is never merged by the facts', { timeout: 60_000 }, async () => {
  const { env, jobs, project, settle, commit } = await setup();
  try {
    let job = await jobs.start(project, 'c1', 'a1b2c3d4', 'forward');
    const work = join(env.project, '.coderfleet-work', job.id);
    // main moves on; the branch, with nothing of its own, is fast-forwarded to it: its tip is in main, yet nothing was merged.
    commit(env.project, 'other.txt', 'someone else\n');
    git(work, 'merge', '-q', '--ff-only', 'main');
    job = await settle('c1');
    assert.equal(job.state, 'open');
    assert.equal(existsSync(work), true);
    await assert.rejects(jobs.closeBranch(project, job, 'merged'), /上没有它自己做的提交（它现在的提交本来就在 main 里）/);
    // Its own commit, merged into main in the same turn (never seen ahead before): its reflog says it made it. Merged.
    commit(work, 'mine.txt', 'mine\n');
    git(env.project, 'merge', '-q', '--no-edit', job.branch);
    job = await settle('c1');
    assert.deepEqual([job.state, job.mergedInto], ['merged', 'main']);

    // Seen ahead of main once (remembered), then merged: merged, as before.
    let seen = await jobs.start(project, 'c2', 'b1b2c3d4', 'seen');
    const seenWork = join(env.project, '.coderfleet-work', seen.id);
    commit(seenWork, 'seen.txt', 'seen\n');
    seen = await settle('c2');
    assert.deepEqual([seen.state, seen.ahead], ['open', true]);
    git(env.project, 'merge', '-q', '--no-edit', seen.branch);
    assert.equal((await settle('c2')).state, 'merged');

    // Started on a detached HEAD: where it goes is not known, so its commits in any branch do not close it; drop does.
    git(env.project, 'checkout', '-q', '--detach');
    let loose = await jobs.start(project, 'c3', 'c1b2c3d4', 'detached');
    assert.equal(loose.baseBranch, '');
    const looseWork = join(env.project, '.coderfleet-work', loose.id);
    commit(looseWork, 'loose.txt', 'loose\n');
    git(env.project, 'checkout', '-q', 'main');
    git(env.project, 'merge', '-q', '--no-edit', loose.branch);
    loose = await settle('c3');
    assert.equal(loose.state, 'open');
    await assert.rejects(jobs.closeBranch(project, loose, 'merged'), /开分支时 \/workspace 没有检出分支，认不出分支 \S+ 该合进哪里：合好了、或者不要这些改动了，都用 how: drop 收掉分支/);
    assert.equal((await jobs.closeBranch(project, loose, 'drop')).state, 'dropped');
  } finally { await env.close(); }
});

test('the version a review is bound to is the commit and the tracked files: untracked files (a reviewer\'s test output) make no new version', { timeout: 60_000 }, async () => {
  const { env, jobs, project, commit } = await setup();
  try {
    const job = await jobs.start(project, 'c1', 'a1b2c3d4', 'tree', { taskId: 't' }, 'main');
    const work = join(env.project, '.coderfleet-work', job.id);
    commit(work, 'a.txt', 'a\n');
    const before = await jobs.candidate(project, jobs.get('c1'));
    writeFileSync(join(work, 'coverage.json'), '{}');
    const noise = await jobs.candidate(project, jobs.get('c1'));
    assert.equal(noise.tree, before.tree);
    assert.deepEqual(noise.loose, ['coverage.json']);
    // A tracked file changed: another version.
    writeFileSync(join(work, 'a.txt'), 'changed\n');
    assert.notEqual((await jobs.candidate(project, jobs.get('c1'))).tree, before.tree);
  } finally { await env.close(); }
});

test('empty retry detection permits only our own attachment symlink in an untouched checkout', async t => {
  const {env,jobs,project,commit}=await setup();
  t.after(env.close);
  const job=await jobs.start(project,'c1','a1b2c3d4','startup');
  const work=join(env.project,'.coderfleet-work',job.id);
  const uploads=join(work,'.coderfleet-uploads');
  const {unlinkSync, symlinkSync}=await import('node:fs');
  assert.equal(await jobs.untouched(project,job),true);
  unlinkSync(uploads);
  symlinkSync('/tmp',uploads);
  assert.equal(await jobs.untouched(project,job),false);
  unlinkSync(uploads);
  writeFileSync(uploads,'user data');
  assert.equal(await jobs.untouched(project,job),false);
  unlinkSync(uploads);
  writeFileSync(join(work,'notes'),'user data');
  assert.equal(await jobs.untouched(project,job),false);
  commit(work,'notes','saved');
  assert.equal(await jobs.untouched(project,job),false);
});
