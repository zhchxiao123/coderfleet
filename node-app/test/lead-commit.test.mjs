import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Jobs, commitPrompt } from '../dist/jobs.js';
import { fakeCodex } from './fakes.mjs';
import { environment, until } from './helpers.mjs';
import { CHECKING, later, rig } from './lead-world.mjs';

const git = (directory, ...args) =>
  execFileSync('git', ['-C', directory, '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { encoding: 'utf8' }).trim();

test('commitPrompt includes branch state, file list, user note and strict local-only commit rules', () => {
  const normal = commitPrompt('修登录状态', {
    branch: 'main',
    hasHead: true,
    tracked: ['src/auth.ts'],
    untracked: ['test/auth.test.ts'],
    total: 2,
  }, '按 conventional commits 写');
  assert.match(normal, /修登录状态/);
  assert.match(normal, /分支 main/);
  assert.match(normal, /src\/auth\.ts/);
  assert.match(normal, /test\/auth\.test\.ts/);
  assert.match(normal, /按 conventional commits 写/);
  assert.match(normal, /只做本地 `git commit`/);
  assert.match(normal, /不要 `git push`/);

  const detached = commitPrompt('修构建', { branch: '', hasHead: true, tracked: ['a.ts'], untracked: [], total: 1 });
  assert.match(detached, /分离的 HEAD/);

  const unborn = commitPrompt('初始化仓库', { branch: 'main', hasHead: false, tracked: [], untracked: ['README.md'], total: 1 });
  assert.match(unborn, /尚无初始提交/);
});

test('Jobs.workspaceChanges inspects git status, filters CoderFleet internal directories, and handles unborn, detached and non-git directories', { timeout: 60_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex PROXY=off\n',
    projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' },
  });
  try {
    const jobs = new Jobs(join(env.root, 'state'), join(env.bin, 'docker'));
    const project = { name: 'web', container: 'codex-web', path: env.project, record: {}, account: { name: 'codex-a', type: 'codex', proxy: 'off' }, accounts: [{ name: 'codex-a', type: 'codex', proxy: 'off' }] };

    // Non-git directory returns undefined without throwing.
    assert.equal(await jobs.workspaceChanges(project), undefined);

    // Unborn repo (git init, no initial commit yet).
    git(env.project, 'init', '-q', '-b', 'main');
    writeFileSync(join(env.project, 'first.txt'), 'hello\n');
    const unborn = await jobs.workspaceChanges(project);
    assert.deepEqual(unborn, { branch: 'main', hasHead: false, tracked: [], untracked: ['first.txt'], total: 1 });

    // Clean committed repo + CoderFleet internal directories must be ignored.
    git(env.project, 'add', 'first.txt');
    git(env.project, 'commit', '-q', '-m', 'init');
    for (const dir of ['.coderfleet-work', '.coderfleet-uploads', '.coderfleet-tasks']) {
      mkdirSync(join(env.project, dir), { recursive: true });
      writeFileSync(join(env.project, dir, 'temp.txt'), 'internal\n');
    }
    const clean = await jobs.workspaceChanges(project);
    assert.deepEqual(clean, { branch: 'main', hasHead: true, tracked: [], untracked: [], total: 0 });

    // Tracked modification + new untracked file.
    writeFileSync(join(env.project, 'first.txt'), 'updated\n');
    writeFileSync(join(env.project, 'second.txt'), 'new\n');
    const dirty = await jobs.workspaceChanges(project);
    assert.deepEqual(dirty, { branch: 'main', hasHead: true, tracked: ['first.txt'], untracked: ['second.txt'], total: 2 });

    // Detached HEAD reports empty branch string with hasHead = true.
    git(env.project, 'add', 'first.txt', 'second.txt');
    git(env.project, 'commit', '-q', '-m', 'second');
    git(env.project, 'checkout', '-q', '--detach');
    writeFileSync(join(env.project, 'first.txt'), 'detached-edit\n');
    const detached = await jobs.workspaceChanges(project);
    assert.deepEqual(detached, { branch: '', hasHead: true, tracked: ['first.txt'], untracked: [], total: 1 });
  } finally {
    await env.close();
  }
});

test('finishTask prompts before finishing dirty non-branch tasks and supports committing back or finishing without commit', async t => {
  const r = await rig(); t.after(r.close);
  let dirty = { branch: 'main', hasHead: true, tracked: ['src/app.ts'], untracked: ['src/new.ts'], total: 2 };
  r.host.workspaceChanges = async projectId => projectId === 'app' ? dirty : undefined;

  const lead = r.lead();
  const a = r.w.conv('改登录页', { projectId: 'app' });
  r.w.turn(a, { answer: '改好了' });
  const id = lead.boardAction({ action: 'convert', conversation: a.id, delegate: true });

  // checkCommit: true returns commitPrompt and leaves task active.
  const first = await lead.finishTask(id, true);
  assert.equal(first.id, id);
  assert.deepEqual(first.commitPrompt, {
    project: 'app',
    branch: 'main',
    hasHead: true,
    tracked: ['src/app.ts'],
    untracked: ['src/new.ts'],
    total: 2,
    conversation: a.id,
    conversationName: '改登录页',
    candidates: [{ id: a.id, name: '改登录页', project: 'app' }],
  });
  assert.equal(lead.view().board.tasks.find(x => x.id === id).state, 'active');

  // Invalid conversation id is explicitly rejected, never silently falling back.
  await assert.rejects(() => lead.commitTask(id, 'nonexistent'), /不属于当前任务/);

  // Queued messages block commit request.
  r.w.waiting = { [a.id]: [{ id: 'q1', createdAt: new Date().toISOString() }] };
  await assert.rejects(() => lead.commitTask(id, a.id), /排队中/);
  r.w.waiting = {};

  // Put task in `later` and confirm commitTask restores it to `active` and sends local-only commit prompt.
  lead.boardAction({ action: 'later', id });
  assert.equal(lead.view().board.tasks.find(x => x.id === id).state, 'later');
  await lead.commitTask(id, a.id, '只提交登录改动');
  assert.equal(r.w.counts.send, 1);
  const sentTurn = r.w.turns[a.id].at(-1);
  assert.equal(sentTurn.instruction.source, 'card');
  assert.match(sentTurn.prompt, /只做本地 `git commit`/);
  assert.match(sentTurn.prompt, /不要 `git push`/);
  assert.match(sentTurn.prompt, /只提交登录改动/);
  const afterCommit = lead.view().board.tasks.find(x => x.id === id);
  assert.equal(afterCommit.state, 'active');
  assert.match(afterCommit.history[0].text, /你选择交回「改登录页」提交本地改动到分支 main；说明：只提交登录改动/);
  // Sent via card & recorded in sentHere: conversation stays delegated, not taken over as manual.
  assert.equal(lead.view().manual.includes(a.id), false);

  // Finish the commit turn and make workspace clean: commitTask now rejects, finishTask completes directly.
  sentTurn.status = a.status = 'done';
  sentTurn.finishedAt = new Date().toISOString();
  a.last = { id: sentTurn.id, finishedAt: sentTurn.finishedAt };
  dirty = { branch: 'main', hasHead: true, tracked: [], untracked: [], total: 0 };
  await assert.rejects(() => lead.commitTask(id, a.id), /没有未提交改动/);

  const finished = await lead.finishTask(id, true);
  assert.equal(finished.commitPrompt, undefined);
  assert.equal(lead.view().board.tasks.find(x => x.id === id).state, 'done');

  // Reopen with dirty workspace again: choosing "不提交，直接完成" (checkCommit: false) finishes immediately.
  lead.boardAction({ action: 'reopen', id });
  dirty = { branch: 'main', hasHead: true, tracked: ['src/app.ts'], untracked: [], total: 1 };
  const skipped = await lead.finishTask(id, false);
  assert.equal(skipped.commitPrompt, undefined);
  assert.equal(lead.view().board.tasks.find(x => x.id === id).state, 'done');
});

test('finishTask skips commit prompt for branch tasks and read-only answer tasks, and requires explicit conversation when multiple direct workers exist', async t => {
  const r = await rig(); t.after(r.close);
  const projects = r.host.projects();
  r.host.projects = () => [...projects, { ...projects[0], id: 'web' }];
  const checked = [];
  r.host.workspaceChanges = async projectId => {
    checked.push(projectId);
    return { branch: 'main', hasHead: true, tracked: ['file.ts'], untracked: [], total: 1 };
  };
  const lead = r.lead();

  // 1. Read-only (answerOnly) dispatched task: workspaceChanges is never even called.
  r.w.script = ({ results }) => results ? '已派发' : [['start_work', { project: 'app', text: '回答原理', deliverable: 'answer' }]];
  const answerId = lead.boardAction({ action: 'create', goal: '回答原理', channel: 'project:app' });
  lead.boardAction({ action: 'start', id: answerId });
  await r.settle(lead);
  const answerConv = r.w.conversations[0];
  const answerTurn = r.w.turns[answerConv.id].at(-1);
  answerTurn.status = answerConv.status = 'done';
  answerTurn.finishedAt = new Date().toISOString();
  answerConv.last = { id: answerTurn.id, finishedAt: answerTurn.finishedAt };
  const answerDone = await lead.finishTask(answerId, true);
  assert.equal(answerDone.commitPrompt, undefined);
  assert.equal(checked.length, 0);

  // 2. Branch task (with open job, already retained so finishable): skipped too.
  const bConv = r.w.conv('分支改法', { projectId: 'app' });
  r.w.turn(bConv, { answer: 'done' });
  r.w.branch(bConv);
  const bTask = lead.boardAction({ action: 'convert', conversation: bConv.id });
  // Direct workers list must exclude branch conversations.
  assert.equal(lead.board.directWorkers(bTask).length, 0);

  // 3. Multi-worker & multi-project direct task: lists candidates for first dirty project + moreProjects, rejects empty conversationId.
  const w1 = r.w.conv('主端改动', { projectId: 'app' });
  r.w.turn(w1, { answer: 'done', finishedAt: '2026-12-19T10:00:00.000Z' });
  const w2 = r.w.conv('主端补丁', { projectId: 'app' });
  r.w.turn(w2, { answer: 'done', finishedAt: '2026-12-19T11:00:00.000Z' });
  const w3 = r.w.conv('网页改动', { projectId: 'web' });
  r.w.turn(w3, { answer: 'done', finishedAt: '2026-12-19T09:00:00.000Z' });
  const multiId = lead.boardAction({ action: 'convert', conversation: w1.id });
  lead.boardAction({ action: 'link', id: multiId, conversation: w2.id });
  lead.boardAction({ action: 'link', id: multiId, conversation: w3.id });

  const multiRes = await lead.finishTask(multiId, true);
  assert.equal(multiRes.commitPrompt.project, 'app');
  assert.equal(multiRes.commitPrompt.conversation, w2.id);
  assert.deepEqual(multiRes.commitPrompt.candidates.map(c => c.id), [w2.id, w1.id]);
  assert.deepEqual(multiRes.commitPrompt.moreProjects, ['web']);
  await assert.rejects(() => lead.commitTask(multiId, ''), /明确指定/);
});

test('verifyTask holds automaticDelivery when a non-branch task has uncommitted workspace changes', async t => {
  const r = await rig(); t.after(r.close);
  r.host.workspaceChanges = async () => ({ branch: 'main', hasHead: true, tracked: ['src/fix.ts'], untracked: [], total: 1 });
  const lead = r.lead();
  lead.setEnabled(true);
  // Dispatch a direct (branch: false) code task with explicit outcome (normally eligible for automaticDelivery).
  r.w.script = ({ results }) => results ? '好了' : [['start_work', { project: 'app', text: '直接修复 bug', branch: false, outcome: '修复 bug 并通过测试', confirm: false }]];
  lead.say('直接修复 app 的 bug，修好直接交付');
  await r.settle(lead);
  const conv = r.w.conversations[0];
  assert.ok(conv);
  // Complete the worker turn and run scans so automatic overall check runs.
  const turn = r.w.turns[conv.id].at(-1);
  turn.status = conv.status = 'done';
  turn.answer = '已在项目目录改好并通过测试';
  turn.finishedAt = conv.last.finishedAt = later();
  r.w.script = ({ prompt, results }) => results || !prompt.includes(CHECKING) ? '' : [['assess_task', { verdict: 'ready', summary: '已修复', evidence: '测试通过' }]];
  await r.scans(lead, 15);

  const task = r.lead().view().board.tasks[0];
  assert.equal(task.state, 'active', 'dirty non-branch task must not auto-finish before user decides on commit');
  assert.equal(task.confirm, true);
  assert.match(task.history.map(h => h.text).join('\n'), /存在 1 处未提交改动，已暂停自动完成/);
});

test('POST lead/board wires workspaceChanges end-to-end for done(checkCommit) and commit actions', { timeout: 60_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex PROXY=off\n',
    projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' },
    bins: { codex: fakeCodex },
  });
  try {
    git(env.project, 'init', '-q', '-b', 'main');
    writeFileSync(join(env.project, 'app.txt'), 'v1\n');
    git(env.project, 'add', 'app.txt');
    git(env.project, 'commit', '-q', '-m', 'init');

    const conv = (await env.post('conversations', { projectId: 'web', name: '直接改配置' })).body.id;
    await env.post('conversations/' + conv + '/turns', { prompt: '改一下 app.txt' });
    await until(async () => (await env.get('conversations/' + conv + '/turns')).body,
      turns => turns.length === 1 && turns[0].status === 'done', 'first turn done');

    // Simulate direct edit left uncommitted in project root.
    writeFileSync(join(env.project, 'app.txt'), 'v2\n');
    writeFileSync(join(env.project, 'extra.txt'), 'untracked\n');

    const created = await env.post('lead/board', { action: 'convert', conversation: conv });
    assert.equal(created.status, 200);
    const taskId = created.body.id;

    // 1. done with checkCommit: true returns commitPrompt without finishing.
    const checked = await env.post('lead/board', { action: 'done', id: taskId, checkCommit: true });
    assert.equal(checked.status, 200);
    assert.equal(checked.body.commitPrompt.project, 'web');
    assert.equal(checked.body.commitPrompt.branch, 'main');
    assert.deepEqual(checked.body.commitPrompt.tracked, ['app.txt']);
    assert.deepEqual(checked.body.commitPrompt.untracked, ['extra.txt']);
    assert.equal(checked.body.board.tasks.find(t => t.id === taskId).state, 'active');

    // 2. action: 'commit' dispatches a local-only commit turn to the conversation.
    const committed = await env.post('lead/board', { action: 'commit', id: taskId, conversation: conv, note: '保留格式' });
    assert.equal(committed.status, 200);
    const turns = await until(async () => (await env.get('conversations/' + conv + '/turns')).body,
      list => list.length === 2 && list[1].status === 'done', 'commit turn done');
    assert.match(turns[1].prompt, /只做本地 `git commit`/);
    assert.match(turns[1].prompt, /保留格式/);

    // 3. done without checkCommit finishes the task even if changes remain uncommitted.
    const finished = await env.post('lead/board', { action: 'done', id: taskId });
    assert.equal(finished.status, 200);
    assert.equal(finished.body.commitPrompt, undefined);
    assert.equal(finished.body.board.tasks.find(t => t.id === taskId).state, 'done');
  } finally {
    await env.close();
  }
});
