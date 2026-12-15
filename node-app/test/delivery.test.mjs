// 统一交付 at the level of the job and the archive, on real temporary git repositories (the fake docker runs git here, with the
// project's directory as /workspace): where 领航's branch work starts and delivers to, what its candidate counts as landing
// apart from what stays out of git, that only the target named counts as merged, and the archive of what it sent.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { candidateKey, deliveryPrompt, delivers, Jobs, preamble, sameBinding, TargetQuestion } from '../dist/jobs.js';
import { archived, archivedName, archiveJob } from '../dist/lead-archive.js';
import { environment } from './helpers.mjs';

const git = (directory, ...args) => execFileSync('git', ['-C', directory, '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { encoding: 'utf8' }).trim();
/** A repository with main and a research branch that is ahead of it, `checkout` checked out. */
function repository(directory, checkout = 'research') {
  git(directory, 'init', '-q', '-b', 'main');
  writeFileSync(join(directory, 'readme.md'), 'one\n');
  git(directory, 'add', 'readme.md'); git(directory, 'commit', '-q', '-m', 'first');
  git(directory, 'checkout', '-q', '-b', 'research');
  writeFileSync(join(directory, 'research.md'), 'only on research\n');
  git(directory, 'add', 'research.md'); git(directory, 'commit', '-q', '-m', 'research');
  git(directory, 'checkout', '-q', checkout);
}
const projectOf = (env, record = {}) => ({ name: 'web', container: 'codex-web', path: env.project, record, account: { name: 'codex-a', type: 'codex' }, accounts: [] });
const owner = { taskId: 'task-1', reviewPolicy: 'auto' };

test('the target is what the user named, else the configured branch, else the main line when it is checked out; a different checkout is asked about', { timeout: 60_000 }, async () => {
  const env = await environment({ containers: { 'codex-web': 'running' } });
  try {
    repository(env.project, 'research');
    const jobs = new Jobs(join(env.root, 'state'), join(env.bin, 'docker'));
    const project = projectOf(env);
    // The research branch is checked out, main is the known main line, nothing configured: never guessed, asked.
    await assert.rejects(jobs.resolveTarget(project), error => error instanceof TargetQuestion && /检出的是 research，已知主线是 main[\s\S]*main 还是 research/.test(error.message));
    // Named by the user: either one, as said.
    assert.deepEqual(await jobs.resolveTarget(project, 'main'), { target: 'main', from: 'user', checkout: 'research', main: 'main' });
    assert.deepEqual(await jobs.resolveTarget(project, 'research'), { target: 'research', from: 'user', checkout: 'research', main: 'main' });
    await assert.rejects(jobs.resolveTarget(project, 'nope'), /没有分支 nope/);
    await assert.rejects(jobs.resolveTarget(project, '--force'), /没有分支/);
    // Configured for the project (MERGE_BRANCH): that one, whatever is checked out.
    assert.equal((await jobs.resolveTarget(projectOf(env, { MERGE_BRANCH: 'main' }))).from, 'project');
    await assert.rejects(jobs.resolveTarget(projectOf(env, { MERGE_BRANCH: 'gone' })), /默认集成分支 gone 在仓库里不存在/);
    // The main line checked out: it, without asking.
    git(env.project, 'checkout', '-q', 'main');
    assert.deepEqual(await jobs.resolveTarget(project), { target: 'main', from: 'main', checkout: 'main', main: 'main' });
    // origin/HEAD names the main line when there is one.
    git(env.project, 'branch', '-q', 'develop');
    git(env.project, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
    git(env.project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
    await assert.rejects(jobs.resolveTarget(project), /检出的是 main，已知主线是 develop/);
    // No main line at all and more than one branch: the checkout is not taken for one, it is asked about.
    git(env.project, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
    git(env.project, 'update-ref', '-d', 'refs/remotes/origin/develop');
    git(env.project, 'branch', '-q', '-m', 'main', 'feature-x');
    await assert.rejects(jobs.resolveTarget(project), error => error instanceof TargetQuestion && /检出的是 feature-x，认不出主线[\s\S]*feature-x 还是别的/.test(error.message));
    // The one branch there is: that one.
    git(env.project, 'branch', '-q', '-D', 'research', 'develop');
    assert.deepEqual(await jobs.resolveTarget(project), { target: 'feature-x', from: 'only', checkout: 'feature-x', main: '' });
  } finally { await env.close(); }
});

test('领航\'s branch starts from its target\'s tip and is told both; its candidate counts what lands apart from what stays out; manual work is as before', { timeout: 60_000 }, async () => {
  const env = await environment({ containers: { 'codex-web': 'running' } });
  try {
    repository(env.project, 'research');
    const jobs = new Jobs(join(env.root, 'state'), join(env.bin, 'docker'));
    const project = projectOf(env);
    const job = await jobs.start(project, 'c1', 'a1b2c3d4', '项目页去重', owner, 'main');
    assert.equal(delivers(job), true);
    assert.deepEqual([job.target, job.targetFrom, job.checkout, job.baseBranch, job.base], ['main', 'user', 'research', 'main', git(env.project, 'rev-parse', 'main')]);
    const work = join(env.project, '.coderfleet-work', job.id);
    // Cut from main: the research branch's work is not in it.
    assert.equal(existsSync(join(work, 'research.md')), false);
    const told = preamble(job);
    assert.match(told, /从 main 分支的提交 [0-9a-f]{12} 分出来；\/workspace 现在检出的是 research，和这件事无关/);
    assert.match(told, /交付目标是 main 分支/);
    assert.match(told, /截图、日志、临时脚本这类验证记录不要提交/);
    // Its agent cannot close it: the task decides.
    await assert.rejects(jobs.closeBranch(project, job, 'drop'), /领航任务派的：合不合、关不关由任务定/);
    assert.equal(existsSync(work), true);
    // Seven files committed, a screenshot, a log and a script left out of git.
    for (let index = 1; index <= 7; index += 1) {
      mkdirSync(join(work, 'src'), { recursive: true });
      writeFileSync(join(work, 'src', 'page' + index + '.ts'), 'export const x' + index + ' = ' + index + ';\n');
    }
    git(work, 'add', 'src'); git(work, 'commit', '-q', '-m', 'dedupe');
    mkdirSync(join(work, 'shots'));
    writeFileSync(join(work, 'shots', 'home.png'), 'png');
    writeFileSync(join(work, 'verify.log'), 'ok\n');
    writeFileSync(join(work, 'run.sh'), 'echo\n');
    let candidate = await jobs.candidate(project, jobs.get('c1'));
    assert.equal(candidate.landing.files.length, 7);
    assert.deepEqual([candidate.landing.added, candidate.landing.removed], [7, 0]);
    assert.deepEqual(candidate.loose, ['run.sh', 'shots/home.png', 'verify.log']);
    assert.deepEqual(candidate.pending, []);
    assert.equal(candidate.head, git(work, 'rev-parse', 'HEAD'));
    assert.equal(candidate.key, candidateKey(candidate));
    // Everything in the worktree, as the manual card counts it, includes the screenshots: not what lands.
    assert.equal((await jobs.changes(project, jobs.get('c1'))).files.length, 10);
    // A tracked file changed and not committed: the deliverables are not complete.
    writeFileSync(join(work, 'readme.md'), 'changed\n');
    const pending = await jobs.candidate(project, jobs.get('c1'));
    assert.deepEqual(pending.pending, ['readme.md']);
    assert.notEqual(pending.key, candidate.key);
    git(work, 'checkout', '--', 'readme.md');
    // A binding holds for the same target, commit and range only.
    const binding = { target: 'main', head: candidate.head, key: candidate.key };
    assert.equal(sameBinding(binding, candidate), true);
    assert.equal(sameBinding({ ...binding, target: 'research' }, candidate), false);
    writeFileSync(join(work, 'src', 'page8.ts'), 'x\n');
    git(work, 'add', 'src'); git(work, 'commit', '-q', '-m', 'more');
    candidate = await jobs.candidate(project, jobs.get('c1'));
    assert.equal(sameBinding(binding, candidate), false);
    // Manual branch work: cut from the checkout, no target; merged or dropped on the user's word, with close_branch.
    const manual = await jobs.start(project, 'c2', 'e5f6a7b8', 'manual');
    assert.deepEqual([delivers(manual), manual.target, manual.baseBranch], [false, undefined, 'research']);
    assert.match(preamble(manual), /从 \/workspace 的 research 分支现在的提交分出来/);
    assert.match(preamble(manual), /close_branch/);
    assert.doesNotMatch(told, /close_branch/);
  } finally { await env.close(); }
});

test('a delivery job counts as merged only once the decided commit is in its target; evidence is archived before the worktree goes', { timeout: 60_000 }, async () => {
  const env = await environment({ containers: { 'codex-web': 'running' } });
  try {
    repository(env.project, 'research');
    const jobs = new Jobs(join(env.root, 'state'), join(env.bin, 'docker'));
    const project = projectOf(env);
    const archives = [];
    jobs.beforeRemove = async job => { archives.push(job.id); };
    let job = await jobs.start(project, 'c1', 'a1b2c3d4', 'dedupe', owner, 'main');
    const work = join(env.project, '.coderfleet-work', job.id);
    writeFileSync(join(work, 'a.ts'), 'a\n'); git(work, 'add', 'a.ts'); git(work, 'commit', '-q', '-m', 'a');
    writeFileSync(join(work, 'shot.png'), 'png');
    const candidate = await jobs.candidate(project, job);
    const approved = { target: 'main', head: candidate.head, key: candidate.key };
    job = jobs.patch('c1', ['open'], { candidate, approved });
    assert.match(deliveryPrompt(job, approved), new RegExp('^合并已经确认：把分支 cf/dedupe-a1b2 的提交 ' + candidate.head + ' 合并进 main 分支'));
    assert.match(deliveryPrompt(job, approved), /不要合进别的分支/);
    // Merged into the research branch it happened to have checked out: not delivered, still open, saying why.
    git(env.project, 'merge', '-q', '--no-ff', '--no-edit', candidate.head);
    const settle = async id => { await jobs.settle(project, jobs.get(id)); return jobs.get(id); };
    job = await settle('c1');
    assert.equal(job.state, 'open');
    assert.match(job.mergeError, /还没有合并进 main（合进别的分支不算交付）/);
    assert.deepEqual(archives, []);
    assert.equal(existsSync(work), true);
    // Into main: delivered, the real result kept, evidence archived first, then the worktree goes.
    git(env.project, 'checkout', '-q', 'main');
    git(env.project, 'merge', '-q', '--no-ff', '--no-edit', candidate.head);
    git(env.project, 'checkout', '-q', 'research');
    job = await settle('c1');
    assert.deepEqual([job.state, job.mergedInto, job.merge.target, job.merge.head, job.merge.commit], ['merged', 'main', 'main', candidate.head, git(env.project, 'rev-parse', 'main')]);
    assert.deepEqual(job.merge.landing.files.map(file => file.path), ['a.ts']);
    assert.deepEqual(archives, [job.id]);
    assert.equal(existsSync(work), false);

    // Only what was decided may come in. The branch moved on after the decision (the merge turn committed more): not delivered.
    let third = await jobs.start(project, 'c4', 'c1b2c3d4', 'third', owner, 'main');
    const thirdWork = join(env.project, '.coderfleet-work', third.id);
    writeFileSync(join(thirdWork, 'c.ts'), 'c\n'); git(thirdWork, 'add', 'c.ts'); git(thirdWork, 'commit', '-q', '-m', 'c');
    const decided = await jobs.candidate(project, third);
    const tipThen = git(env.project, 'rev-parse', 'main');
    third = jobs.patch('c4', ['open'], { approved: { target: 'main', head: decided.head, key: decided.key }, approvedTip: tipThen, candidate: decided });
    writeFileSync(join(thirdWork, 'd.ts'), 'unreviewed\n'); git(thirdWork, 'add', 'd.ts'); git(thirdWork, 'commit', '-q', '-m', 'd');
    git(env.project, 'checkout', '-q', 'main'); git(env.project, 'merge', '-q', '--no-ff', '--no-edit', 'cf/third-c1b2'); git(env.project, 'checkout', '-q', 'research');
    third = await settle('c4');
    assert.equal(third.state, 'open');
    assert.match(third.mergeError, /在确认合并之后又有提交[\s\S]*确认的只是/);
    assert.deepEqual(archives, [job.id]);
    // The merge commit itself brings in more than was decided (a file added while merging): not delivered either.
    git(thirdWork, 'reset', '-q', '--hard', decided.head);
    git(env.project, 'checkout', '-q', 'main');
    git(env.project, 'reset', '-q', '--hard', tipThen);
    git(env.project, 'merge', '-q', '--no-ff', '--no-commit', decided.head);
    writeFileSync(join(env.project, 'sneaked.ts'), 's\n'); git(env.project, 'add', 'sneaked.ts'); git(env.project, 'commit', '-q', '--no-edit');
    git(env.project, 'checkout', '-q', 'research');
    third = await settle('c4');
    assert.match(third.mergeError, /合并提交 \S+ 带进了确认之外的改动（sneaked\.ts）/);
    assert.equal(existsSync(thirdWork), true);
    // Another task's merge (and a commit of the user's) reached main after this decision, then exactly the decided commit
    // was merged: delivered; what others brought in is not this job's overreach.
    git(env.project, 'checkout', '-q', 'main'); git(env.project, 'reset', '-q', '--hard', tipThen);
    git(env.project, 'checkout', '-q', '-b', 'other-task');
    writeFileSync(join(env.project, 'other.ts'), 'o\n'); git(env.project, 'add', 'other.ts'); git(env.project, 'commit', '-q', '-m', 'other task');
    git(env.project, 'checkout', '-q', 'main'); git(env.project, 'merge', '-q', '--no-ff', '--no-edit', 'other-task');
    writeFileSync(join(env.project, 'mine.md'), 'u\n'); git(env.project, 'add', 'mine.md'); git(env.project, 'commit', '-q', '-m', 'the user');
    git(env.project, 'merge', '-q', '--no-ff', '--no-edit', decided.head); git(env.project, 'checkout', '-q', 'research');
    third = await settle('c4');
    assert.deepEqual([third.state, third.mergedInto], ['merged', 'main']);

    // An archive that fails keeps the worktree: the merged job waits and says why.
    jobs.beforeRemove = async () => { throw new Error('disk full'); };
    let second = await jobs.start(project, 'c3', 'b1b2c3d4', 'second', owner, 'main');
    const secondWork = join(env.project, '.coderfleet-work', second.id);
    writeFileSync(join(secondWork, 'b.ts'), 'b\n'); git(secondWork, 'add', 'b.ts'); git(secondWork, 'commit', '-q', '-m', 'b');
    const next = await jobs.candidate(project, second);
    git(env.project, 'checkout', '-q', 'main'); git(env.project, 'merge', '-q', '--no-ff', '--no-edit', next.head); git(env.project, 'checkout', '-q', 'research');
    second = jobs.patch('c3', ['open'], { approved: { target: 'main', head: next.head, key: next.key }, candidate: next });
    second = await settle('c3');
    assert.match(second.mergeError, /已经合进 main，但交付的截图和验证记录没能归档，工作目录先留着：disk full/);
    assert.equal(existsSync(secondWork), true);
    await assert.rejects(jobs.drop(project, jobs.get('c3')), /没能归档/);

    // Merged into its target without a decision (the user did it by hand): closed by the facts as well, evidence archived first.
    jobs.beforeRemove = async job => { archives.push(job.id); };
    let fourth = await jobs.start(project, 'c5', 'd1b2c3d4', 'fourth', owner, 'main');
    const fourthWork = join(env.project, '.coderfleet-work', fourth.id);
    writeFileSync(join(fourthWork, 'e.ts'), 'e\n'); git(fourthWork, 'add', 'e.ts'); git(fourthWork, 'commit', '-q', '-m', 'e');
    assert.equal(await jobs.settle(project, jobs.get('c5')), undefined, 'not in main yet: nothing changes');
    git(env.project, 'checkout', '-q', 'main'); git(env.project, 'merge', '-q', '--no-ff', '--no-edit', 'cf/fourth-d1b2'); git(env.project, 'checkout', '-q', 'research');
    fourth = await settle('c5');
    assert.deepEqual([fourth.state, fourth.mergedInto, fourth.merge.target], ['merged', 'main', 'main']);
    assert.equal(archives.at(-1), fourth.id);
    assert.equal(existsSync(fourthWork), false);
  } finally { await env.close(); }
});

test('the archive takes only what was sent from inside the job\'s worktree, with where it came from; nothing else is served', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-archive-'));
  const worktree = mkdtempSync(join(tmpdir(), 'cf-worktree-'));
  const outside = mkdtempSync(join(tmpdir(), 'cf-outside-'));
  mkdirSync(join(worktree, 'shots'));
  writeFileSync(join(worktree, 'shots', 'home.png'), 'png-bytes');
  writeFileSync(join(worktree, 'verify.log'), 'all green\n');
  writeFileSync(join(outside, 'secret.txt'), 'secret\n');
  symlinkSync(join(outside, 'secret.txt'), join(worktree, 'link.txt'));
  mkdirSync(join(worktree, 'dir'));
  const sent = ['.coderfleet-work/j1/shots/home.png', '/workspace/.coderfleet-work/j1/verify.log', '.coderfleet-work/j1/link.txt', '.coderfleet-work/j1/../j2/x.txt',
    'src/page.ts', '.coderfleet-work/j1/dir', '.coderfleet-work/j1/gone.png'].map(path => ({ path, turn: 't1', conversation: 'c1' }));
  const result = archiveJob(root, { taskId: 'task-1', job: { id: 'j1', branch: 'cf/x' }, head: 'a'.repeat(40), tree: 'b'.repeat(40), worktree, sent });
  assert.deepEqual(result.archived.map(file => [file.file, file.source, file.branch, file.head.slice(0, 4), file.turn, file.conversation]), [
    ['task-1/j1/shots/home.png', '.coderfleet-work/j1/shots/home.png', 'cf/x', 'aaaa', 't1', 'c1'],
    ['task-1/j1/verify.log', '.coderfleet-work/j1/verify.log', 'cf/x', 'aaaa', 't1', 'c1'],
  ]);
  assert.deepEqual(result.skipped.map(item => item.source), ['.coderfleet-work/j1/link.txt', '.coderfleet-work/j1/../j2/x.txt', 'src/page.ts', '.coderfleet-work/j1/dir', '.coderfleet-work/j1/gone.png']);
  assert.equal(readFileSync(join(root, 'task-1', 'j1', 'shots', 'home.png'), 'utf8'), 'png-bytes');
  assert.equal(existsSync(join(root, 'task-1', 'j1', 'link.txt')), false);
  // Archived once: the same file of the same turn is not copied again; a later version is kept beside it.
  assert.equal(archiveJob(root, { taskId: 'task-1', job: { id: 'j1', branch: 'cf/x' }, head: 'a', tree: 'b', worktree, sent: sent.slice(0, 1) }).archived.length, 0);
  writeFileSync(join(worktree, 'shots', 'home.png'), 'png-bytes-2');
  const again = archiveJob(root, { taskId: 'task-1', job: { id: 'j1', branch: 'cf/x' }, head: 'c'.repeat(40), tree: 'd', worktree, sent: [{ path: sent[0].path, turn: 't2', conversation: 'c1' }] });
  assert.deepEqual(again.archived.map(file => file.file), ['task-1/j1/t2/shots/home.png']);
  assert.equal(archived(root, 'task-1').length, 3);
  // Sent in turn t3 and again, changed, in t4: one copy, of the latest send (the file on disk is that version), under t4.
  const resent = mkdtempSync(join(tmpdir(), 'cf-archive-'));
  writeFileSync(join(worktree, 'shots', 'home.png'), 'png-bytes-4');
  const both = archiveJob(resent, { taskId: 'task-2', job: { id: 'j1', branch: 'cf/x' }, head: 'e'.repeat(40), tree: 'f', worktree,
    sent: [{ path: sent[0].path, turn: 't3', conversation: 'c1' }, { path: sent[0].path, turn: 't4', conversation: 'c1' }] });
  assert.deepEqual(both.archived.map(file => [file.file, file.turn]), [['task-2/j1/shots/home.png', 't4']]);
  assert.equal(readFileSync(join(resent, 'task-2', 'j1', 'shots', 'home.png'), 'utf8'), 'png-bytes-4');
  // Served only by name from the manifest.
  assert.equal(archivedName(root, 'task-1/j1/verify.log'), 'task-1/j1/verify.log');
  assert.throws(() => archivedName(root, 'task-1/manifest.json'), /归档里没有这个文件/);
  assert.throws(() => archivedName(root, 'task-1/j1/../../etc/passwd'), /归档里没有这个文件/);
  assert.throws(() => archiveJob(root, { taskId: '../x', job: { id: 'j1', branch: 'b' }, head: '', tree: '', worktree, sent }), /编号不合法/);
});
