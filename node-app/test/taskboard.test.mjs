import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { installPlaybooks, playbookOf, playbooks, playbookSource } from '../dist/playbooks.js';
import { deviceAllowed } from '../dist/server.js';
import { blockersOf, briefFor, copyTaskFiles, snapshot, briefIsGoal, CHANNEL, checklist, ensureChannel, readBoard, writeBoard, dispatchOfPrompt, projectSummary, readReports, setBox, standOf, jobStand, TaskBoard, tickMatching, turnOf, writeChannel } from '../dist/taskboard.js';
import { environment, lastTurn, systemModel, until } from './helpers.mjs';
import { fakeAcpAgent, fakeClaude, fakeCodex, jobCodex } from './fakes.mjs';

const run = promisify(execFile);
const withBoard = async fn => {
  const dir = mkdtempSync(join(tmpdir(), 'taskboard-'));
  try { return await fn(new TaskBoard(dir), dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test('验收标准 is free Markdown; its `- [ ]` lines are the checklist', () => {
  const standard = '先说明一句\n\n- [x] 桌面端\n- [ ] 手机端\n  * [X] 嵌套的也算\n- 普通列表不算\n```\n- [ ] 代码里的也按行算\n```';
  assert.deepEqual(checklist(standard).items.map(item => [item.text, item.done]), [['桌面端', true], ['手机端', false], ['嵌套的也算', true], ['代码里的也按行算', false]]);
  assert.deepEqual([checklist(standard).done, checklist(standard).all], [2, 4]);
  assert.equal(setBox('- [ ] a\n- [ ] b', 1, true), '- [ ] a\n- [x] b');
  assert.equal(setBox('- [x] a', 0, false), '- [ ] a');
  assert.equal(setBox('- [ ] a', 3, true), undefined);
});

test('a brief that only repeats the goal is marked: the goal itself, or the title in bold and then the goal', () => {
  const goal = '只读排查 Issues：\n\n- 按作者筛选\n- 给证据';
  assert.equal(briefIsGoal(goal, goal), true, '领航 hands the goal over as it is');
  assert.equal(briefIsGoal(goal, '  只读排查 Issues： - 按作者筛选\n\n- 给证据 '), true, 'whitespace does not count');
  assert.equal(briefIsGoal(goal, '**只读排查 Issues**\n\n' + goal), true, 'what the Apps fill in');
  assert.equal(briefIsGoal(goal, '**主题里有 * 号**\n' + goal), true);
  assert.equal(briefIsGoal(goal, goal + '\n\n另外：先别提交'), false, 'something added');
  assert.equal(briefIsGoal(goal, '**只读排查 Issues**\n\n只看昨天的'), false);
  assert.equal(briefIsGoal(goal, '**只读排查 Issues**'), false);
  assert.equal(briefIsGoal('', ''), false, 'no goal, nothing repeated');
  assert.equal(briefIsGoal(' ', '**标题**'), false);
});

test('a task: created alone, edited, ticked; ticking or editing never moves the status', () => withBoard(board => {
  const task = board.create({ title: '  修复双端消息时间 ', project: 'coderfleet' });
  assert.equal(task.title, '修复双端消息时间');
  assert.equal(task.status, 'todo');
  assert.match(task.standard, /- \[ \] 相关测试都跑过/);
  assert.deepEqual(task.log.map(item => [item.by, item.what]), [['你', '建了任务']]);
  assert.throws(() => board.create({ title: ' ' }), /主题要写/);

  board.setText(task.id, 'goal', '## 目标\n**发送时的本地时间**\n\n');
  board.setText(task.id, 'standard', '- [ ] 桌面端\n- [ ] 手机端');
  board.check(task.id, 1, true);
  let now = board.get(task.id);
  assert.equal(now.goal, '## 目标\n**发送时的本地时间**');
  assert.equal(now.standard, '- [ ] 桌面端\n- [x] 手机端');
  assert.equal(now.status, 'todo', 'ticking never sets a status');
  assert.throws(() => board.check(task.id, 5, true), /没有第 6 条/);

  // Nothing changed: no 记录 line.
  const lines = now.log.length;
  board.setTitle(task.id, '修复双端消息时间');
  assert.equal(board.get(task.id).log.length, lines);

  assert.throws(() => board.remove(task.id), /先把状态改成「结束」再删除/);
  board.setStatus(task.id, 'done');
  assert.equal(board.get(task.id).status, 'done', '结束 although a box is open: the user decides');
  // Sent out again while 结束, waiting in a queue: still 结束 until it starts, but not deleted from under it.
  const queued = board.dispatch(task.id, { kind: 'account', project: 'web', account: 'codex-a' }, 'codex-a', '再看一遍', 'web').dispatch;
  assert.equal(board.get(task.id).status, 'done');
  assert.throws(() => board.remove(task.id), /还有派发在做/);
  board.recall(task.id, queued.id);
  board.remove(task.id);
  assert.equal(board.get(task.id), undefined);
  assert.throws(() => board.setTitle('zzzzzzzzzzzz', 'x'), /没有这个任务/);
}));

test('a dispatch: reports are signed by the executor; a hand-back of started work ends the task once nothing else runs', () => withBoard(board => {
  const task = board.create({ title: 'README 截图' });
  const { dispatch } = board.dispatch(task.id, { kind: 'account', project: 'web', account: 'codex-a' }, 'codex-a', '截两张图', 'web');
  board.started(task.id, dispatch.id);
  board.report(task.id, dispatch.id, '桌面端截好了');
  board.check(task.id, 0, true, 'codex-a');
  assert.equal(board.get(task.id).status, 'doing', 'reports and ticks leave it 进行中');
  board.handBack(task.id, dispatch.id, '都换好了');
  const now = board.get(task.id);
  assert.equal(now.status, 'done', 'handed back, nothing else running: 结束');
  assert.deepEqual(now.progress.map(item => [item.by, item.text]), [['codex-a', '桌面端截好了']]);
  assert.deepEqual(now.dispatches.map(item => [item.state, item.result]), [['returned', '都换好了']]);
  assert.deepEqual(now.log.slice(1).map(item => item.by), ['你', 'codex-a', 'codex-a', 'codex-a', 'codex-a']);
  assert.throws(() => board.report(task.id, dispatch.id, '还有'), /已经结束/);

  // Handed out again, started: 进行中 again. Ending it by hand takes back what is still being worked on.
  const second = board.dispatch(task.id, { kind: 'lead' }, '领航', '再看一遍').dispatch;
  assert.equal(board.started(task.id, second.id).status, 'doing');
  board.setStatus(task.id, 'done');
  assert.equal(board.get(task.id).dispatches.find(item => item.id === second.id).state, 'recalled');
}));

test('a dispatch that has started turns a task still 待开始 into 进行中, and nothing else', () => withBoard(board => {
  const task = board.create({ title: '换截图' });
  const { dispatch } = board.dispatch(task.id, { kind: 'account', project: 'web', account: 'codex-a' }, 'codex-a', '截两张图', { project: 'web' });
  assert.equal(board.get(task.id).status, 'todo', 'recorded is not started');
  assert.equal(dispatchOfPrompt(briefFor(board.get(task.id), dispatch)), dispatch.id, 'the brief names its dispatch');
  assert.equal(dispatchOfPrompt('随便说一句'), '');
  const started = board.started(task.id, dispatch.id);
  assert.equal(started.status, 'doing');
  assert.deepEqual(started.log.at(-1).by, 'codex-a');
  assert.match(started.log.at(-1).what, /进行中/);
  // Once: a second start writes nothing.
  assert.equal(board.started(task.id, dispatch.id).log.length, started.log.length);

  // Already 进行中: nothing to write.
  const going = board.create({ title: '进行中的' });
  board.setStatus(going.id, 'doing');
  const other = board.dispatch(going.id, { kind: 'lead' }, '领航', '看看').dispatch;
  const lines = board.get(going.id).log.length;
  assert.equal(board.started(going.id, other.id).log.length, lines);

  // A dispatch already recalled, or one that is gone, starts nothing.
  const quiet = board.create({ title: '收回了的' });
  const recalled = board.dispatch(quiet.id, { kind: 'lead' }, '领航', '看看').dispatch;
  board.recall(quiet.id, recalled.id);
  assert.equal(board.started(quiet.id, recalled.id).status, 'todo');
  const undone = board.dispatch(quiet.id, { kind: 'lead' }, '领航', '再看').dispatch;
  board.undispatch(quiet.id, undone.id, '没起来');
  assert.equal(board.started(quiet.id, undone.id).status, 'todo');
}));

test('the file channel: the script appends, the backend reads complete lines once', async () => withBoard(async (board, dir) => {
  const task = board.create({ title: '换图标', standard: '- [ ] 亮色\n- [ ] 暗色' });
  const { task: saved, dispatch } = board.dispatch(task.id, { kind: 'account', project: 'web', account: 'codex-a' }, 'codex-a', '换图标', 'web');
  writeChannel(dir, saved, dispatch);
  assert.match(briefFor(saved, dispatch), new RegExp('node /workspace/' + CHANNEL + '/cf-task.mjs ' + dispatch.id + ' progress'));
  // How the work is done is not in the brief: it points at the 打法 files, and the checklist is read from the task (show).
  assert.match(briefFor(saved, dispatch), /^换图标\n\n---\n这是任务面板派来的活（任务「换图标」）。动手之前先读 \/workspace\/\.coderfleet-tasks\/taskboard\/skill\/SKILL\.md，照它做。\n/);
  assert.doesNotMatch(briefFor(saved, dispatch), /亮色/);
  assert.match(briefFor(saved, { ...dispatch, playbook: { id: 'bug', name: '修 bug' } }), /照它做；这件活的打法是 \/workspace\/\.coderfleet-tasks\/taskboard\/skill\/playbooks\/bug\.md（修 bug）。/);
  const script = join(dir, CHANNEL, 'cf-task.mjs');
  assert.match((await run(process.execPath, [script, dispatch.id, 'show'])).stdout, /# 换图标[\s\S]*- \[ \] 暗色[\s\S]*## 交代/);
  await run(process.execPath, [script, dispatch.id, 'progress', '亮色', '做完了']);
  await run(process.execPath, [script, dispatch.id, 'check', '1']);
  await assert.rejects(run(process.execPath, [script, dispatch.id, 'check', 'x']));
  await assert.rejects(run(process.execPath, [script, '../etc', 'show']));
  const first = readReports(dir, dispatch.id, 0);
  assert.deepEqual(first.lines, [{ kind: 'progress', text: '亮色 做完了' }, { kind: 'check', item: 1 }]);
  assert.deepEqual(readReports(dir, dispatch.id, first.next).lines, [], 'read once');
  assert.equal(readFileSync(join(dir, CHANNEL, dispatch.id + '.jsonl'), 'utf8').split('\n').length, 3);
}));

test('the project filter: projects with tasks first by count, the rest by name, and the tasks without one', () => {
  const tasks = [{ project: 'web' }, { project: 'api' }, { project: 'web' }, { project: '' }, { project: 'gone' }];
  assert.deepEqual(projectSummary(tasks, ['zeta', 'api', 'web', 'alpha']), {
    projects: [{ id: 'web', tasks: 2 }, { id: 'api', tasks: 1 }, { id: 'gone', tasks: 1 }, { id: 'alpha', tasks: 0 }, { id: 'zeta', tasks: 0 }], none: 1,
  });
  assert.deepEqual(projectSummary([], []), { projects: [], none: 0 });
});

test('the phone may use the whole task board', () => {
  for (const [method, path] of [['GET', 'taskboard'], ['POST', 'taskboard'], ['GET', 'taskboard/0123456789ab'], ['PUT', 'taskboard/0123456789ab'],
    ['POST', 'taskboard/0123456789ab/check'], ['POST', 'taskboard/0123456789ab/dispatch'], ['POST', 'taskboard/0123456789ab/dispatches/0123456789ab/recall'],
    ['DELETE', 'taskboard/0123456789ab'], ['POST', 'taskboard/uploads'], ['GET', 'taskboard/uploads/0123456789abcdef-a.png']]) assert.ok(deviceAllowed(method, path), method + ' ' + path);
  assert.ok(!deviceAllowed('POST', 'taskboard/0123456789ab/other'));
});

test('files of 目标 and 验收标准: kept per part, only uploaded ones, logged; a task without any reads as before; deleting takes them along', () => withBoard((board, dir) => {
  const uploads = join(dir, 'taskboard', 'uploads');
  mkdirSync(uploads, { recursive: true });
  const put = name => { writeFileSync(join(uploads, name), 'x ' + name); return '/taskboard/uploads/' + name; };
  const spec = put('0123456789abcdef-spec.md');
  const shot = put('1123456789abcdef-shot.png');
  const old = board.create({ title: '没有附件的老任务', goal: '- [ ] 不是勾选', standard: '- [ ] a' });
  assert.equal('goalFiles' in old || 'standardFiles' in old, false, 'nothing new on a task without files');
  assert.throws(() => board.create({ title: 'x', goalFiles: ['/taskboard/uploads/2123456789abcdef-never.txt'] }), /没有传上去/);
  assert.throws(() => board.create({ title: 'x', goalFiles: ['/lead/uploads/0123456789abcdef-spec.md'] }), /任务面板上传的文件/);
  assert.equal(board.list().length, 1, 'a refused create leaves nothing');
  const task = board.create({ title: '有附件', goalFiles: [spec], standardFiles: [shot] });
  assert.deepEqual([board.get(task.id).goalFiles, board.get(task.id).standardFiles], [[spec], [shot]]);
  // A file that did not upload: refused, and what was saved stays.
  assert.throws(() => board.setFiles(task.id, 'standardFiles', [shot, '/taskboard/uploads/2123456789abcdef-lost.png']), /「lost\.png」没有传上去/);
  assert.deepEqual(board.get(task.id).standardFiles, [shot]);
  assert.throws(() => board.setFiles(task.id, 'goalFiles', Array.from({ length: 21 }, (_, i) => spec.replace('spec', 'spec' + i))), /最多 20 个/);
  board.setFiles(task.id, 'goalFiles', [spec, shot]);
  board.setFiles(task.id, 'standardFiles', []);
  const now = board.get(task.id);
  assert.deepEqual([now.goalFiles, now.standardFiles], [[spec, shot], undefined]);
  assert.deepEqual(now.log.slice(-2).map(item => item.what), ['目标的附件：加了 shot.png', '验收标准的附件：去掉了 shot.png']);
  const lines = now.log.length;
  board.setFiles(task.id, 'goalFiles', [spec, shot]);
  assert.equal(board.get(task.id).log.length, lines, 'the same list is no change');
  // Text and ticking leave the files alone.
  board.setText(task.id, 'standard', '- [ ] 截图对得上');
  board.check(task.id, 0, true);
  assert.deepEqual(board.get(task.id).goalFiles, [spec, shot]);
  // What an executor reads: each part's files under its text, where it finds them in the project.
  const page = snapshot(board.get(task.id), { id: 'd', target: { kind: 'lead' }, name: '', brief: 'b', state: 'running', at: '' });
  assert.match(page, /## 目标\n\n（没写）\n\n附件（[^\n]*\n- \/workspace\/\.coderfleet-uploads\/0123456789abcdef-spec\.md（spec\.md）\n- \/workspace\/\.coderfleet-uploads\/1123456789abcdef-shot\.png（shot\.png）\n\n## 验收标准\n\n- \[x\] 截图对得上\n\n## 交代/);
  const project = join(dir, 'project');
  assert.deepEqual(copyTaskFiles(project, board.get(task.id), uploads), ['/workspace/.coderfleet-uploads/0123456789abcdef-spec.md', '/workspace/.coderfleet-uploads/1123456789abcdef-shot.png']);
  assert.equal(readFileSync(join(project, '.coderfleet-uploads', '0123456789abcdef-spec.md'), 'utf8'), 'x 0123456789abcdef-spec.md');
  // Deleted: its files go too, unless another task names one.
  const other = board.create({ title: '也用 spec', standardFiles: [spec] });
  board.setStatus(task.id, 'done');
  board.remove(task.id);
  assert.deepEqual([existsSync(join(uploads, '0123456789abcdef-spec.md')), existsSync(join(uploads, '1123456789abcdef-shot.png'))], [true, false]);
  assert.deepEqual(board.get(other.id).standardFiles, [spec]);
}));

test('files of a task over HTTP: uploaded, saved per part, refused when missing, handed to the conversation a dispatch opens', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const spec = await env.post('taskboard/uploads', { name: '需求 说明.md', data: Buffer.from('# 需求\n只换一张').toString('base64') });
    assert.match(spec.body.path, /^\/taskboard\/uploads\/[a-f0-9]{16}-需求_说明\.md$/);
    const shot = (await env.post('taskboard/uploads', { name: 'shot.png', data: Buffer.from('png').toString('base64') })).body.path;
    assert.equal((await env.post('taskboard/uploads', { name: 'empty.txt', data: '' })).status, 400, 'an empty file is no upload');
    const read = await env.get('taskboard/uploads/' + encodeURIComponent(spec.body.path.split('/').pop()));
    assert.equal(Buffer.from(read.body.data, 'base64').toString(), '# 需求\n只换一张');
    assert.equal((await env.get('taskboard/uploads/' + encodeURIComponent(spec.body.path.split('/').pop()) + '?preview=1')).body.kind, 'text');

    const created = await env.post('taskboard', { title: '换截图', project: 'web', goal: '照**说明**换', goalFiles: [spec.body.path] });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.deepEqual(created.body.goalFiles, [spec.body.path]);
    assert.equal(created.body.standardFiles, undefined);
    // Upload failed (never reached the backend): the save is refused, not taken as done.
    const lost = await env.put('taskboard/' + id, { standardFiles: [shot, '/taskboard/uploads/0000000000000000-lost.png'] });
    assert.equal(lost.status, 409);
    assert.match(lost.body.error, /没有传上去/);
    assert.equal((await env.put('taskboard/' + id, { standardFiles: [shot] })).body.standardFiles[0], shot);
    // Reopened: each file with its own part; the text and the checklist as they were.
    const again = (await env.get('taskboard/' + id)).body;
    assert.deepEqual([again.goalFiles, again.standardFiles, again.goal, again.checked], [[spec.body.path], [shot], '照**说明**换', { done: 0, all: 2 }]);
    assert.equal((await env.post('taskboard/' + id + '/check', { index: 1, done: true })).body.standardFiles[0], shot);

    const sent = await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: '换截图' });
    assert.equal(sent.status, 200);
    const dispatch = sent.body.dispatches[0];
    const inProject = path => '/workspace/.coderfleet-uploads/' + path.split('/').pop();
    const first = await until(() => lastTurn(env, dispatch.conversationId), turn => turn?.prompt, 'the dispatched turn');
    assert.deepEqual(first.images, [inProject(spec.body.path), inProject(shot)], 'the files go with the brief');
    for (const path of [spec.body.path, shot]) assert.ok(existsSync(join(env.project, '.coderfleet-uploads', path.split('/').pop())), path);
    const page = readFileSync(join(env.project, CHANNEL, dispatch.id + '.md'), 'utf8');
    assert.ok(page.includes('- ' + inProject(spec.body.path) + '（需求_说明.md）'), page);
    // A name with two dots in it uploads and saves like any other.
    const dotted = (await env.post('taskboard/uploads', { name: 'a..b.pdf', data: Buffer.from('%PDF').toString('base64') })).body.path;
    assert.equal((await env.put('taskboard/' + id, { goalFiles: [spec.body.path, dotted] })).status, 200);
    // A file gone from the backend since it was saved: the dispatch is refused by its name, nothing is sent or recorded.
    rmSync(join(env.root, 'state', 'taskboard', 'uploads', dotted.split('/').pop()));
    const refused = await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: '再来' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /附件已不在了：a\.\.b\.pdf/);
    assert.equal((await env.get('taskboard/' + id)).body.dispatches.length, 1);
    await env.put('taskboard/' + id, { goalFiles: [spec.body.path] });
    // A file added while it runs is copied too, and `show` names it.
    const later = (await env.post('taskboard/uploads', { name: 'later.txt', data: Buffer.from('later').toString('base64') })).body.path;
    await env.put('taskboard/' + id, { standardFiles: [shot, later] });
    assert.ok(existsSync(join(env.project, '.coderfleet-uploads', later.split('/').pop())));
    assert.ok(readFileSync(join(env.project, CHANNEL, dispatch.id + '.md'), 'utf8').includes(inProject(later)));
  } finally { await env.close(); }
});

test('the task board over HTTP: create, edit, dispatch to an account, reports come back from the container', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const empty = (await env.get('taskboard')).body;
    assert.deepEqual(empty.tasks, []);
    assert.deepEqual(empty.targets.projects, [{ id: 'web', accounts: ['codex-a'] }]);
    assert.deepEqual([empty.projects, empty.noProject], [[{ id: 'web', tasks: 0 }], 0]);
    assert.equal(empty.targets.lead, false);
    assert.equal((await env.post('taskboard', { title: '' })).status, 409);
    const created = await env.post('taskboard', { title: '整理 README 截图', project: 'web' });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.deepEqual(created.body.checked, { done: 0, all: 2 });
    await env.post('taskboard', { title: '没项目的' });
    assert.deepEqual(((({ projects, noProject }) => [projects, noProject])((await env.get('taskboard')).body)), [[{ id: 'web', tasks: 1 }], 1]);
    assert.equal((await env.put('taskboard/' + id, { goal: 'README 截图换成**新界面**' })).body.goal, 'README 截图换成**新界面**');
    assert.equal((await env.put('taskboard/' + id, { standard: '- [ ] 桌面端\n- [ ] 手机端' })).status, 200);
    assert.deepEqual((await env.post('taskboard/' + id + '/check', { index: 0, done: true })).body.checked, { done: 1, all: 2 });
    assert.equal((await env.put('taskboard/' + id, { status: 'nope' })).status, 400);
    assert.equal((await env.put('taskboard/' + id, { status: 'doing' })).body.status, 'doing');

    // 领航 is off: a dispatch to it is refused and nothing is recorded.
    assert.equal((await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'lead' }, brief: 'x' })).status, 409);
    assert.equal((await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'nobody' }, brief: 'x' })).status, 404);
    assert.equal((await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: ' ' })).status, 409);
    assert.equal((await env.get('taskboard/' + id)).body.dispatches.length, 0);

    const sent = await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: '把两张截图换掉' });
    assert.equal(sent.status, 200);
    const dispatch = sent.body.dispatches[0];
    assert.equal(dispatch.state, 'running');
    assert.equal(dispatch.name, 'codex-a');
    assert.equal(dispatch.briefIsGoal, false);
    assert.ok(dispatch.conversationId);
    assert.equal(sent.body.status, 'doing', 'a dispatch does not move the status');
    const first = await until(() => lastTurn(env, dispatch.conversationId), turn => turn?.prompt, 'the dispatched turn');
    assert.match(first.prompt, /把两张截图换掉[\s\S]*cf-task\.mjs [a-f0-9]{12} progress/);

    // The executor in the container runs the script; the backend picks it up.
    const script = join(env.project, CHANNEL, 'cf-task.mjs');
    await run(process.execPath, [script, dispatch.id, 'progress', '桌面端截好了']);
    await run(process.execPath, [script, dispatch.id, 'check', '2']);
    await run(process.execPath, [script, dispatch.id, 'done', '两张都换好了']);
    const done = await until(async () => (await env.get('taskboard/' + id)).body, task => task.dispatches[0].state === 'returned', 'reports applied', 300);
    assert.deepEqual(done.progress.map(item => [item.by, item.text]), [['codex-a', '桌面端截好了']]);
    assert.deepEqual(done.checked, { done: 2, all: 2 });
    assert.equal(done.dispatches[0].result, '两张都换好了');
    assert.equal(done.status, 'done', 'handed back with nothing else running: 结束');
    assert.equal(done.dispatches[0].read, undefined, 'offsets stay in the backend');

    // A second dispatch recalled; then dropped and deleted.
    const again = await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'conversation', conversationId: dispatch.conversationId }, brief: '再核对一遍' });
    const second = again.body.dispatches[1];
    assert.equal(second.conversationId, dispatch.conversationId);
    // A brief that only repeats the goal comes marked, worked out against the goal as it is now.
    const goal = (await env.get('taskboard/' + id)).body.goal;
    const repeated = await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'conversation', conversationId: dispatch.conversationId }, brief: '**README 截图**\n\n' + goal });
    assert.equal(repeated.body.dispatches[2].briefIsGoal, true);
    assert.equal((await env.put('taskboard/' + id, { goal: '只换一张' })).body.dispatches[2].briefIsGoal, false);
    await env.post('taskboard/' + id + '/dispatches/' + repeated.body.dispatches[2].id + '/recall');
    assert.equal((await env.post('taskboard/' + id + '/dispatches/' + second.id + '/recall')).body.dispatches[1].state, 'recalled');
    assert.equal((await env.del('taskboard/' + id)).status, 409);
    await env.put('taskboard/' + id, { status: 'dropped' });
    assert.equal((await env.del('taskboard/' + id)).status, 200);
    assert.equal((await env.get('taskboard/' + id)).status, 404);
    assert.equal((await env.get('taskboard/xyz')).status, 404);
  } finally { await env.close(); }
});

test('a recall says whether its turn stopped, once; reports that were not taken are said on the task', () => withBoard((board, dir) => {
  const task = board.create({ title: '换截图' });
  const { dispatch } = board.dispatch(task.id, { kind: 'account', project: 'web', account: 'codex-a' }, 'codex-a', '截两张图', { project: 'web' });
  const recalled = board.recall(task.id, dispatch.id, 'turn00000001');
  assert.equal(recalled.dispatches[0].stopping, 'turn00000001');
  assert.match(recalled.log.at(-1).what, /^收回了派出去的活，正在让它停下$/);
  const settled = board.stopSettled(task.id, dispatch.id, true);
  assert.equal(settled.dispatches[0].stopping, undefined);
  assert.deepEqual([settled.log.at(-1).by, settled.log.at(-1).what], ['codex-a', '已经停下了']);
  assert.equal(board.stopSettled(task.id, dispatch.id, true).log.length, settled.log.length, 'said once');
  // Read back from its file, the mark is still there until it is settled.
  const other = board.dispatch(task.id, { kind: 'account', project: 'web', account: 'codex-a' }, 'codex-a', '再截', { project: 'web' }).dispatch;
  board.recall(task.id, other.id, 'turn00000002');
  assert.equal(new TaskBoard(dir).get(task.id).dispatches[1].stopping, 'turn00000002');
  assert.match(board.stopSettled(task.id, other.id, false).log.at(-1).what, /没能确认停下/);
  // Nothing to stop (领航, or no turn running): the plain line, no mark.
  const lead = board.dispatch(task.id, { kind: 'lead' }, '领航', '看看').dispatch;
  const plain = board.recall(task.id, lead.id);
  assert.equal(plain.dispatches[2].stopping, undefined);
  assert.equal(plain.log.at(-1).what, '收回了派出去的活');

  const before = board.get(task.id);
  const said = board.unapplied(task.id, dispatch.id, 2, '进展：迟到了', '这次派发已经结束了');
  assert.deepEqual([said.log.at(-1).by, said.log.at(-1).what], ['codex-a', '有 2 条回报没有采用（这次派发已经结束了）：进展：迟到了']);
  assert.deepEqual([said.progress, said.standard, said.dispatches], [before.progress, before.standard, before.dispatches], 'nothing but the 记录 line');
}));

test('recalling a dispatch stops the turn started for it, not one that ran before; late reports are said, once', { timeout: 120_000 }, async () => {
  const env = await environment({
    // Kimi takes no message mid-turn, so a brief sent while a turn runs waits behind it.
    accounts: 'NAME=kimi-a TYPE=kimi\n', projects: project => `NAME=web ACCOUNT=kimi-a PATH=${project}\n`,
    containers: { 'kimi-web': 'running' }, bins: { kimi: fakeAcpAgent },
  });
  const task = async id => (await env.get('taskboard/' + id)).body;
  const whats = value => value.log.map(item => item.what);
  try {
    const id = (await env.post('taskboard', { title: '慢活', project: 'web' })).body.id;
    const account = { kind: 'account', project: 'web', account: 'kimi-a' };
    const dispatch = (await env.post('taskboard/' + id + '/dispatch', { target: account, brief: 'slow' })).body.dispatches[0];
    let turn = await until(() => lastTurn(env, dispatch.conversationId), value => value?.answer === 'working' && value.controlReady, 'the dispatched turn runs');
    const recalled = (await env.post('taskboard/' + id + '/dispatches/' + dispatch.id + '/recall')).body;
    assert.equal(recalled.dispatches[0].state, 'recalled');
    assert.equal(recalled.dispatches[0].stopping, undefined, 'the mark stays in the backend');
    assert.equal(whats(recalled).at(-1), '收回了派出去的活，正在让它停下');
    turn = await until(() => lastTurn(env, dispatch.conversationId), value => value.status === 'cancelled', 'the recalled turn stops');
    const settled = await until(() => task(id), value => whats(value).includes('已经停下了'), 'the task says it stopped', 300);
    assert.equal(whats(settled).filter(what => what === '已经停下了').length, 1);

    // The executor writes on after the recall: nothing changes, the task says so once.
    const script = join(env.project, CHANNEL, 'cf-task.mjs');
    await run(process.execPath, [script, dispatch.id, 'progress', '迟到了']);
    await run(process.execPath, [script, dispatch.id, 'done', '其实做完了']);
    const late = await until(() => task(id), value => whats(value).some(what => /没有采用/.test(what)), 'late reports said', 300);
    assert.ok(whats(late).includes('有 2 条回报没有采用（这次派发已经结束了）：进展：迟到了'), JSON.stringify(whats(late)));
    assert.deepEqual([late.progress, late.dispatches[0].state, late.dispatches[0].result], [[], 'recalled', undefined]);
    await new Promise(resolve => setTimeout(resolve, 4_500));
    assert.equal(whats(await task(id)).filter(what => /没有采用/.test(what)).length, 1, 'read once');

    // A turn of the user's own was running before the dispatch: the brief waits behind it. The recall withdraws the brief and leaves the turn.
    await env.post('conversations/' + dispatch.conversationId + '/turns', { prompt: 'slow' });
    const own = await until(() => lastTurn(env, dispatch.conversationId), value => value.status === 'running' && value.controlReady && value.id !== turn.id, 'the user\'s own turn');
    const queued = (await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'conversation', conversationId: dispatch.conversationId }, brief: 'slow' })).body.dispatches[1];
    assert.equal((await env.get('conversations/' + dispatch.conversationId + '/follow-ups')).body.length, 1);
    const back = (await env.post('taskboard/' + id + '/dispatches/' + queued.id + '/recall')).body;
    assert.equal(whats(back).at(-1), '收回了派出去的活');
    assert.deepEqual((await env.get('conversations/' + dispatch.conversationId + '/follow-ups')).body, [], 'the queued brief is withdrawn');
    await new Promise(resolve => setTimeout(resolve, 1_000));
    assert.deepEqual((({ id: turnId, status }) => [turnId, status])(await lastTurn(env, dispatch.conversationId)), [own.id, 'running'], 'the earlier turn runs on');
    await env.post('turns/' + own.id + '/cancel');
    await until(() => lastTurn(env, dispatch.conversationId), value => value.status === 'cancelled', 'own turn stopped');

    // Dropping the task takes the same way.
    const third = (await env.post('taskboard/' + id + '/dispatch', { target: account, brief: 'slow' })).body.dispatches[2];
    await until(() => lastTurn(env, third.conversationId), value => value?.answer === 'working' && value.controlReady, 'third turn runs');
    const dropped = (await env.put('taskboard/' + id, { status: 'dropped' })).body;
    assert.deepEqual([dropped.status, dropped.dispatches[2].state], ['done', 'recalled'], 'an older App\'s 已放弃 is 结束 now');
    await until(() => lastTurn(env, third.conversationId), value => value.status === 'cancelled', 'dropped work stops');
  } finally { await env.close(); }
});

test('a reviewed item ticks the task by its text, Markdown marks and spacing aside', () => {
  assert.equal(tickMatching('- [ ] `npm test` 通过\n- [ ] 手机端\n- [x] 早就好了', ['npm test  通过', '早就好了']), '- [x] `npm test` 通过\n- [ ] 手机端\n- [x] 早就好了');
});

test('a dispatch in its own branch: worked and reviewed as 做完为止 was, reported on the task, accepted from the task', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex },
  });
  const git = (...args) => execFileSync('git', ['-C', env.project, ...args], { encoding: 'utf8' }).trim();
  const task = async id => (await env.get('taskboard/' + id)).body;
  try {
    const id = (await env.post('taskboard', { title: '加问候', project: 'web', standard: '- [ ] 写好了\n- [ ] 别的' })).body.id;
    // Not a git repository: the work still goes out, in the project's directory, and the dispatch says why.
    const plain = (await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: 'write plain.txt x', branch: true })).body.dispatches[0];
    assert.equal(plain.branch, undefined);
    assert.match(plain.branchNote, /不能开独立分支（项目不是 git 仓库.*），直接在项目目录里做/);
    assert.equal(plain.job, undefined);
    await env.post('taskboard/' + id + '/dispatches/' + plain.id + '/recall');

    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    writeFileSync(join(env.project, 'readme.md'), 'one\n'); git('add', 'readme.md'); git('commit', '-q', '-m', 'first');
    const sent = await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: 'write hello.txt hi', branch: true });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const dispatch = sent.body.dispatches[1];
    assert.equal(dispatch.branch, true);
    // Worked in the branch, held to the task's own checklist: the author ticks it on the task, checks its own work the
    // way its 打法 says and reports that; no reviewer's turn follows, and nothing is written into the conversation twice.
    const reviewed = await until(() => task(id), value => value.dispatches[1].job?.state === 'review', 'reviewed', 400);
    // 轮到谁, said by the backend for the dispatch and for the task.
    assert.deepEqual([reviewed.dispatches[1].stand, reviewed.turn], [{ who: 'you', says: '自查通过，等你收下' }, { who: 'you', says: '自查通过，等你收下', label: '等你' }]);
    assert.equal(reviewed.dispatches[0].stand, undefined, 'none for a dispatch that has ended');
    // The conversation says the same in its own list: the user's move, and why. One reading for the sidebar and 领航's count.
    const listed = (await env.get('conversations')).body.find(item => item.id === dispatch.conversationId);
    assert.deepEqual([listed.turn, listed.says], ['you', reviewed.dispatches[1].stand.says]);
    assert.equal(listed.says, '自查通过，等你收下');
    assert.equal(reviewed.dispatches[1].job.review, 'pass');
    assert.equal(reviewed.standard, '- [x] 写好了\n- [x] 别的');
    const review = reviewed.progress.filter(item => /^自查：/.test(item.text));
    assert.deepEqual(review.map(item => [item.by, item.text]), [['codex-a', '自查：自查过了：没发现问题']], 'its own word, signed by it, said once');
    assert.ok(!reviewed.progress.some(item => /复审/.test(item.text)));
    const turns = (await env.get('conversations/' + dispatch.conversationId + '/turns')).body;
    assert.deepEqual(turns.map(turn => [turn.role ?? 'author', turn.task?.id, turn.task?.title]), [['author', id, '加问候']], 'no reviewer\'s turn');
    assert.ok(turns.every(turn => !/```标准/.test(turn.answer)), 'no criteria block in the conversation');
    assert.deepEqual(JSON.parse(turns[0].answer.split('\n')[0]).held, true, 'told the task\'s checklist is the only one');
    const job = (await env.get('conversations/' + dispatch.conversationId + '/job')).body.job;
    assert.deepEqual(job.task, { id, title: '加问候' });
    assert.deepEqual(job.criteria.map(item => [item.text, item.state]), [['写好了', 'done'], ['别的', 'done']]);
    assert.equal(reviewed.status, 'doing', 'started work made it 进行中; the review leaves it there, the rest is the user\'s');
    assert.equal(existsSync(join(env.project, 'hello.txt')), false, 'nothing in the project before it is accepted');
    const changes = (await env.get('taskboard/' + id + '/dispatches/' + dispatch.id + '/changes')).body;
    assert.deepEqual(changes.files.map(file => file.path), ['hello.txt']);
    // 收下 from the task: merged, and the dispatch ends handed back.
    assert.equal((await env.post('taskboard/' + id + '/dispatches/' + plain.id + '/accept')).status, 409);
    assert.equal((await env.post('taskboard/' + id + '/dispatches/' + dispatch.id + '/accept')).status, 200);
    const accepted = await until(() => task(id), value => value.dispatches[1].state === 'returned', 'accepted', 400);
    assert.equal(accepted.dispatches[1].result, '已收下：改动合并回去了');
    assert.equal(readFileSync(join(env.project, 'hello.txt'), 'utf8'), 'hi\n');
    assert.equal(accepted.status, 'done', 'accepted (merged) with nothing else running: 结束');
    // Work the user opens later in the same conversation is not this dispatch's: the ended task is left alone.
    assert.equal((await env.post('conversations/' + dispatch.conversationId + '/turns', { prompt: 'write later.txt x', job: true })).status, 200);
    await until(() => env.get('conversations/' + dispatch.conversationId + '/job').then(value => value.body.job), value => value?.state === 'review', 'the unrelated work reviewed', 600);
    await new Promise(resolve => setTimeout(resolve, 2500));
    const untouched = await task(id);
    assert.deepEqual([untouched.status, untouched.dispatches[1].state, untouched.standard, untouched.progress.length, untouched.log.length],
      ['done', 'returned', accepted.standard, accepted.progress.length, accepted.log.length], 'not picked up again');
    assert.equal((await env.post('conversations/' + dispatch.conversationId + '/job/discard')).status, 200);

    // A second one, discarded from the task.
    const again = (await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: 'write other.txt x', branch: true })).body.dispatches[2];
    await until(() => task(id), value => value.dispatches[2].job?.state === 'review', 'second reviewed', 400);
    assert.equal((await env.post('taskboard/' + id + '/dispatches/' + again.id + '/discard')).status, 200);
    const discarded = await until(() => task(id), value => value.dispatches[2].state === 'recalled', 'discarded', 400);
    assert.equal(discarded.dispatches[2].result, '改动已丢弃，分支删掉了');
    assert.equal(existsSync(join(env.project, 'other.txt')), false);
  } finally { await env.close(); }
});

test('a dispatch over HTTP: 进行中 only once its work runs; a new Claude or Codex conversation runs in auto mode, a given one keeps its own', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\nNAME=claude-a TYPE=claude\nNAME=kimi-a TYPE=kimi\n',
    projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\nNAME=app ACCOUNT=claude-a PATH=${project}\nNAME=km ACCOUNT=kimi-a PATH=${project}\n`,
    containers: { 'codex-web': 'running', 'claude-app': 'running', 'kimi-km': 'running' }, bins: { codex: fakeCodex, claude: fakeClaude, kimi: fakeAcpAgent },
  });
  const containers = join(env.root, 'containers.json');
  const setContainer = state => writeFileSync(containers, JSON.stringify({ 'codex-web': state, 'claude-app': 'running', 'kimi-km': 'running' }));
  const account = { kind: 'account', project: 'web', account: 'codex-a' };
  try {
    // The container is down: nothing starts, the task stays 待开始 and keeps no dispatch.
    const id = (await env.post('taskboard', { title: '派发实测', project: 'web' })).body.id;
    setContainer('exited');
    const failed = await env.post('taskboard/' + id + '/dispatch', { target: account, brief: '跑一下' });
    assert.notEqual(failed.status, 200);
    let task = (await env.get('taskboard/' + id)).body;
    assert.deepEqual([task.status, task.dispatches.length], ['todo', 0]);
    setContainer('running');

    // Started in a new conversation: 进行中 right away, in auto mode: Codex holds the fixed rules through its hook (guard.ts).
    const sent = await env.post('taskboard/' + id + '/dispatch', { target: account, brief: '跑一下' });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.status, 'doing');
    const fresh = sent.body.dispatches[0].conversationId;
    const first = await until(() => lastTurn(env, fresh), turn => turn?.prompt, 'the dispatched turn');
    assert.equal(first.auto, true, 'an account whose auto mode keeps the fixed rules gets it unasked');

    // A new Claude conversation runs in auto mode (claude-fixed-rules.test.mjs: it still asks before what the fixed rules name).
    const claudeTask = (await env.post('taskboard', { title: '派给 Claude', project: 'app' })).body.id;
    const toClaude = await env.post('taskboard/' + claudeTask + '/dispatch', { target: { kind: 'account', project: 'app', account: 'claude-a' }, brief: 'hello' });
    assert.equal(toClaude.status, 200, JSON.stringify(toClaude.body));
    assert.equal(toClaude.body.status, 'doing');
    const claudeTurn = await until(() => lastTurn(env, toClaude.body.dispatches[0].conversationId), turn => turn?.prompt, 'the Claude turn');
    assert.equal(claudeTurn.auto, true, 'a Claude conversation opened by a dispatch runs in auto mode');

    // Handed to a conversation the user keeps without auto mode: it stays so. While its turn
    // runs the brief waits (Kimi takes no message mid-turn), and so does the status.
    const own = (await env.post('conversations', { projectId: 'km' })).body.id;
    await env.post('conversations/' + own + '/turns', { prompt: 'slow', auto: false });
    const slow = await until(() => lastTurn(env, own), turn => turn?.answer === 'working', 'slow');
    assert.equal(slow.auto, false);
    const waiting = (await env.post('taskboard', { title: '排队的', project: 'km' })).body.id;
    const queued = await env.post('taskboard/' + waiting + '/dispatch', { target: { kind: 'conversation', conversationId: own }, brief: '轮到再做' });
    assert.equal(queued.status, 200);
    assert.equal(queued.body.status, 'todo', 'queued behind a running turn is not started');
    await env.post('turns/' + slow.id + '/cancel');
    const next = await until(() => lastTurn(env, own), turn => turn?.id !== slow.id && /轮到再做/.test(turn?.prompt ?? ''), 'the queued brief started', 400);
    assert.equal(next.auto, false, 'a given conversation keeps its own mode');
    task = await until(async () => (await env.get('taskboard/' + waiting)).body, value => value.status === 'doing', 'started when it ran', 300);
    assert.equal(task.status, 'doing');
  } finally { await env.close(); }
});

test('task-held branch work: it reads as passed only once it reported its own check; asks go to the user; a task without a checklist gets one from its executor', { timeout: 180_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex },
  });
  const git = (...args) => execFileSync('git', ['-C', env.project, ...args], { encoding: 'utf8' }).trim();
  const task = async id => (await env.get('taskboard/' + id)).body;
  const send = (id, brief) => env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief, branch: true });
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    writeFileSync(join(env.project, 'readme.md'), 'one\n'); git('add', 'readme.md'); git('commit', '-q', '-m', 'first');

    // It stopped without having checked its own work: it is the user's to look at, and does not read as passed
    // (so neither 领航 nor a spec that goes on by itself takes it in). No reviewer's turn is started for it.
    const bare = (await env.post('taskboard', { title: '没自查', project: 'web', standard: '- [ ] 写好了' })).body.id;
    await send(bare, 'unchecked bare.txt x');
    const stopped = await until(() => task(bare), value => value.dispatches[0].job?.state === 'review', 'stopped for the user', 600);
    assert.deepEqual([stopped.dispatches[0].job.review, stopped.dispatches[0].stand, stopped.turn.label], ['', { who: 'you', says: '做完了，等你看' }, '等你']);
    const turns = (await env.get('conversations/' + stopped.dispatches[0].conversationId + '/turns')).body;
    assert.deepEqual(turns.map(turn => turn.role ?? 'author'), ['author']);
    assert.ok(turns.every(turn => !/```标准/.test(turn.answer) && turn.task?.id === bare));

    // The author asks the user: the work waits, the question is on the task.
    const asks = (await env.post('taskboard', { title: '端口', project: 'web', standard: '- [ ] 端口定好' })).body.id;
    await send(asks, 'ask');
    const waiting = await until(() => task(asks), value => value.dispatches[0].job?.state === 'waiting', 'waiting', 400);
    assert.equal(waiting.dispatches[0].job.reason, 'question');
    assert.ok(waiting.progress.some(item => item.text === '要你定：用哪个端口？8080 还是 8765' && item.by === 'codex-a'));

    // No checklist yet: the executor writes one on the task (the only list), then ticks it.
    const empty = (await env.post('taskboard', { title: '空的', project: 'web', standard: '' })).body.id;
    await send(empty, 'write empty.txt x');
    const listed = await until(() => task(empty), value => value.dispatches[0].job?.state === 'review', 'reviewed', 600);
    assert.equal(listed.standard, '- [x] 写好了');
    assert.ok(listed.log.some(item => item.what === '写了 1 条验收标准' && item.by === 'codex-a'));
  } finally { await env.close(); }
});

test('结束 only when the work is really wrapped up; a stop, an approval, a review or a merge not decided does not end it', () => withBoard(board => {
  const account = { kind: 'account', project: 'web', account: 'codex-a' };
  // Nothing handed back: a recall leaves 进行中 (the user decides).
  const taken = board.create({ title: '收回' });
  const one = board.dispatch(taken.id, account, 'codex-a', '做', { project: 'web' }).dispatch;
  board.started(taken.id, one.id);
  board.recall(taken.id, one.id);
  assert.equal(board.get(taken.id).status, 'doing');

  // Two at once: the first handed back while the second still runs stays 进行中; the second handed back ends it.
  // Each hand-back that ends a dispatch is announced once (领航 says it); branch work only when it ends, not at its hand-back.
  const announced = [];
  board.onReturned = (task, dispatch) => announced.push(task.title + '/' + dispatch.name + '/' + dispatch.result);
  const two = board.create({ title: '两个' });
  const a = board.dispatch(two.id, account, 'codex-a', 'a', { project: 'web' }).dispatch;
  const b = board.dispatch(two.id, { kind: 'lead' }, '领航', 'b').dispatch;
  board.started(two.id, a.id);
  board.handBack(two.id, a.id, 'a 好了');
  assert.equal(board.get(two.id).status, 'doing');
  board.handBack(two.id, b.id, 'b 好了');
  assert.equal(board.get(two.id).status, 'done');
  assert.match(board.get(two.id).log.at(-1).what, /交回：b 好了/);
  assert.deepEqual(announced, ['两个/codex-a/a 好了', '两个/领航/b 好了']);
  announced.length = 0;

  // Branch work handed back keeps going (review, merge undecided) until accepted or discarded.
  const branch = board.create({ title: '分支' });
  const work = board.dispatch(branch.id, account, 'codex-a', '调研', { project: 'web', branch: true }).dispatch;
  board.started(branch.id, work.id);
  board.handBack(branch.id, work.id, '调研完成');
  let now = board.get(branch.id);
  assert.deepEqual([now.status, now.dispatches[0].state, now.dispatches[0].result], ['doing', 'running', '调研完成']);
  assert.ok(now.dispatches[0].handedBack);
  board.branchEvent(branch.id, work.id, { seen: 'review', by: 'codex-a', report: '等你收下' });
  assert.equal(board.get(branch.id).status, 'doing', 'waiting for the merge decision is not an end');
  // Ended without a merge after it was handed back: the result stays, the task ends.
  board.branchEvent(branch.id, work.id, { seen: 'discarded', by: 'codex-a', report: '', end: { state: 'recalled', result: '改动已丢弃，分支删掉了' } });
  now = board.get(branch.id);
  assert.deepEqual([now.status, now.dispatches[0].state], ['done', 'returned']);
  assert.equal(now.dispatches[0].result, '调研完成\n\n没有合并：改动已丢弃，分支删掉了');
  assert.deepEqual(announced, ['分支/codex-a/调研完成\n\n没有合并：改动已丢弃，分支删掉了'], 'announced when it ended, once');
  // A long result gives way to how it ended, which is never cut off.
  const long = board.create({ title: '长' });
  const big = board.dispatch(long.id, account, 'codex-a', '调研', { project: 'web', branch: true }).dispatch;
  board.started(long.id, big.id);
  board.handBack(long.id, big.id, '字'.repeat(5000));
  board.branchEvent(long.id, big.id, { seen: 'done', by: 'codex-a', report: '', end: { state: 'returned', result: '没有改动，不用合并：分支已删掉' } });
  const result = board.get(long.id).dispatches[0].result;
  assert.equal(result.length, 4000);
  assert.match(result, /^字+\n\n没有改动，不用合并：分支已删掉$/);
  board.onReturned = () => {};

  // Discarded with nothing handed back: taken back, not an end.
  const thrown = board.create({ title: '丢了' });
  const gone = board.dispatch(thrown.id, account, 'codex-a', '试', { project: 'web', branch: true }).dispatch;
  board.started(thrown.id, gone.id);
  board.branchEvent(thrown.id, gone.id, { seen: 'discarded', by: 'codex-a', report: '', end: { state: 'recalled', result: '改动已丢弃，分支删掉了' } });
  assert.deepEqual([board.get(thrown.id).status, board.get(thrown.id).dispatches[0].state], ['doing', 'recalled']);

  // Accepted (merged): an end.
  const merged = board.create({ title: '合并' });
  const kept = board.dispatch(merged.id, account, 'codex-a', '改', { project: 'web', branch: true }).dispatch;
  board.started(merged.id, kept.id);
  board.branchEvent(merged.id, kept.id, { seen: 'accepted', by: 'codex-a', report: '', end: { state: 'returned', result: '已收下：改动合并回去了' } });
  assert.equal(board.get(merged.id).status, 'done');
}));

test('older tasks: statuses read as the three, and work wrapped up before this rule ends unless the user picked the status since', () => withBoard((board, dir) => {
  const path = id => join(dir, 'taskboard', id + '.json');
  const write = task => writeFileSync(path(task.id), JSON.stringify(task));
  const at = minutes => new Date(Date.UTC(2026, 10, 30, 9, minutes)).toISOString();
  const base = (id, status, extra = {}) => ({ id, title: id, project: '', status, goal: '', standard: '', dispatches: [], progress: [], createdAt: at(0), updatedAt: at(0), log: [], ...extra });
  const returned = { id: 'dddddddddd01', target: { kind: 'lead' }, name: '领航', brief: 'x', state: 'returned', at: at(1), back: at(5), result: '好了' };
  write(base('aaaaaaaaaa01', 'decide'));
  write(base('aaaaaaaaaa02', 'stuck'));
  write(base('aaaaaaaaaa03', 'dropped'));
  write(base('aaaaaaaaaa04', 'doing', { dispatches: [returned] }));
  // Handed back, but the user put it back to 进行中 after that: theirs.
  write(base('aaaaaaaaaa05', 'doing', { dispatches: [returned], log: [{ at: at(9), by: '你', what: '状态改成「进行中」' }] }));
  // Still running: never ended.
  write(base('aaaaaaaaaa06', 'doing', { dispatches: [{ ...returned, state: 'running', back: undefined }] }));
  assert.deepEqual(['aaaaaaaaaa01', 'aaaaaaaaaa02', 'aaaaaaaaaa03'].map(id => board.get(id).status), ['doing', 'doing', 'done']);
  assert.equal(JSON.parse(readFileSync(path('aaaaaaaaaa01'), 'utf8')).status, 'decide', 'not rewritten until it changes');
  assert.deepEqual(['aaaaaaaaaa04', 'aaaaaaaaaa05', 'aaaaaaaaaa06'].map(id => board.settleLeftOver(id)), [true, false, false]);
  assert.equal(board.get('aaaaaaaaaa04').status, 'done');
  assert.match(board.get('aaaaaaaaaa04').log.at(-1).what, /已经交回、没有在做的了，状态改成「结束」/);
  assert.equal(board.settleLeftOver('aaaaaaaaaa04'), false, 'once');
}));

test('the screenshot case: branch work hands its report back, stays followed while the merge is undecided, and 丢弃 ends the task with the report kept', { timeout: 180_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex },
  });
  const git = (...args) => execFileSync('git', ['-C', env.project, ...args], { encoding: 'utf8' }).trim();
  const task = async id => (await env.get('taskboard/' + id)).body;
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    writeFileSync(join(env.project, 'readme.md'), 'one\n'); git('add', 'readme.md'); git('commit', '-q', '-m', 'first');
    const id = (await env.post('taskboard', { title: '只读调研 Orca', project: 'web', standard: '- [ ] 结论写清' })).body.id;
    await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: 'report', branch: true });
    const waiting = await until(() => task(id), value => value.dispatches[0].job?.state === 'review', 'reviewed', 600);
    // Handed back, but the branch is still open (the merge is undecided): 进行中, the dispatch still followed, its report kept.
    assert.equal(waiting.status, 'doing');
    assert.equal(waiting.dispatches[0].state, 'running');
    assert.equal(waiting.dispatches[0].result, '调研完成（只读，未改代码）');
    assert.ok(waiting.progress.some(item => /^自查：/.test(item.text)), 'its own check is on the task');
    // 丢弃, no merge: the task ends; the report stays.
    assert.equal((await env.post('taskboard/' + id + '/dispatches/' + waiting.dispatches[0].id + '/discard')).status, 200);
    const ended = await until(() => task(id), value => value.status === 'done', 'ended', 400);
    assert.equal(ended.dispatches[0].state, 'returned');
    assert.match(ended.dispatches[0].result, /^调研完成（只读，未改代码）\n\n没有合并：改动已丢弃/);
  } finally { await env.close(); }
});

test('task-held branch work whose dispatch ended stops for the user instead of chasing a checklist it can no longer tick', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex },
  });
  const git = (...args) => execFileSync('git', ['-C', env.project, ...args], { encoding: 'utf8' }).trim();
  const task = async id => (await env.get('taskboard/' + id)).body;
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    writeFileSync(join(env.project, 'readme.md'), 'one\n'); git('add', 'readme.md'); git('commit', '-q', '-m', 'first');
    const id = (await env.post('taskboard', { title: '加问候', project: 'web', standard: '- [ ] 写好了' })).body.id;
    await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: 'write hello.txt hi', branch: true });
    const reviewed = await until(() => task(id), value => value.dispatches[0].job?.state === 'review', 'reviewed', 600);
    const conversation = reviewed.dispatches[0].conversationId;
    // The user ends the task (its dispatch is recalled), then asks the branch for more.
    assert.equal((await env.put('taskboard/' + id, { status: 'done' })).body.dispatches[0].state, 'recalled');
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'write more.txt z' })).status, 200);
    const job = await until(() => env.get('conversations/' + conversation + '/job').then(value => value.body.job), value => value?.state === 'waiting', 'stopped for the user', 600);
    assert.equal(job.reason, 'unheld');
    const turns = (await env.get('conversations/' + conversation + '/turns')).body;
    assert.ok(!turns.some(turn => turn.checkRound), 'not sent back to tick a checklist it cannot reach');
    assert.equal((await task(id)).status, 'done');
  } finally { await env.close(); }
});

test('branch work that changed nothing hands its report to the task instead of asking for a merge, and 领航 says so', { timeout: 180_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex },
  });
  const git = (...args) => execFileSync('git', ['-C', env.project, ...args], { encoding: 'utf8' }).trim();
  const task = async id => (await env.get('taskboard/' + id)).body;
  const send = async (title, brief) => {
    const id = (await env.post('taskboard', { title, project: 'web', standard: '- [ ] 结论写清' })).body.id;
    const dispatch = (await env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief, branch: true })).body.dispatches[0];
    assert.equal(dispatch.branch, true);
    return { id, dispatch };
  };
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    writeFileSync(join(env.project, 'readme.md'), 'one\n'); git('add', 'readme.md'); git('commit', '-q', '-m', 'first');

    // Handed its report back through cf-task: reviewed, then the report is the result, the empty branch goes, the task ends.
    const looked = await send('只读调研 A', 'look');
    const ended = await until(() => task(looked.id), value => value.status === 'done', 'delivered and ended', 600);
    assert.equal(ended.dispatches[0].state, 'returned');
    assert.equal(ended.dispatches[0].result, '只读调研：没发现问题\n\n没有改动，不用合并：分支已删掉');
    assert.ok(ended.progress.some(item => /^自查：/.test(item.text)), 'it said it checked its own work first');
    assert.equal(ended.standard, '- [x] 结论写清');
    const job = (await env.get('conversations/' + looked.dispatch.conversationId + '/job')).body;
    assert.deepEqual([job.job.state, job.job.delivered, job.job.mergedInto], ['accepted', '只读调研：没发现问题', ''], 'closed: nothing left to accept or discard');
    assert.equal(job.job.review.verdict, 'pass', 'its own check, as it reported it, is what is kept');
    assert.equal(git('branch', '--list', 'cf/*'), '', 'no empty branch left to merge');
    assert.equal(git('status', '--porcelain'), '', 'nothing written into the project');

    // Said only in its answer (no cf-task done): that answer is the result.
    const quiet = await send('只读调研 B', 'quiet');
    const said = await until(() => task(quiet.id), value => value.status === 'done', 'delivered from the answer', 600);
    assert.match(said.dispatches[0].result, /做好了。\n\n没有改动，不用合并：分支已删掉$/);

    // Nothing changed and nothing said: not marked delivered; it waits for the user, the task stays 进行中.
    const mute = await send('只读调研 C', 'mute');
    const waiting = await until(() => env.get('conversations/' + mute.dispatch.conversationId + '/job').then(value => value.body.job), value => value?.state === 'waiting', 'waits', 600);
    assert.equal(waiting.reason, 'noresult');
    const open = await task(mute.id);
    assert.deepEqual([open.status, open.dispatches[0].state, open.dispatches[0].result], ['doing', 'running', undefined]);

    // 领航's thread: one line per hand-back, with the task to open; none for the one that came back with nothing.
    const lines = (await env.get('lead')).body.items.filter(item => item.type === 'delivered');
    assert.deepEqual(lines.map(item => [item.taskId, item.task, item.by]), [[looked.id, '只读调研 A', 'codex-a'], [quiet.id, '只读调研 B', 'codex-a']]);
    assert.match(lines[0].text, /^只读调研：没发现问题/);
  } finally { await env.close(); }
});

test('打法 files: a header names a playbook and says branch and review; the workspace\'s own directory replaces the App\'s whole', () => {
  const dir = mkdtempSync(join(tmpdir(), 'playbooks-'));
  try {
    const shipped = fileURLToPath(new URL('../template/', import.meta.url));
    const source = playbookSource(join(dir, 'workspace'), shipped);
    assert.equal(source, join(shipped, 'playbooks'));
    assert.deepEqual(playbooks(source), [
      { id: 'bug', name: '修 bug', when: '东西坏了、报错、变慢', branch: true, review: true },
      { id: 'feature', name: '做功能', when: '新做或改一个行为', branch: true, review: true },
      { id: 'investigate', name: '只查不改', when: '只要结论，不改文件', branch: false, review: false },
      { id: 'quick', name: '小改动', when: '一两处的小改动，用户说直接改、不用开分支', branch: false, review: false },
    ], 'the reviewer\'s own file has no header and is not offered');
    assert.equal(playbookOf('x', '# no header'), undefined);
    assert.equal(playbookOf('x', '---\nwhen: 没名字\n---\n'), undefined);
    // An independent check reads the branch's changes: without a branch there is none.
    assert.deepEqual(playbookOf('x', '---\nname: 文档\nreview: yes\n---\n正文'), { id: 'x', name: '文档', when: '', branch: false, review: false });
    assert.deepEqual(playbookOf('x', '---\nname: 小改\nbranch: yes\nreview: no\n---\n'), { id: 'x', name: '小改', when: '', branch: true, review: false });
    const own = join(dir, 'workspace', 'playbooks');
    mkdirSync(join(own, 'playbooks'), { recursive: true });
    writeFileSync(join(own, 'playbooks', 'small.md'), '---\nname: 小改\nbranch: yes\nreview: no\n---\n');
    assert.equal(playbookSource(join(dir, 'workspace'), shipped), join(shipped, 'playbooks'), 'not without its own SKILL.md');
    writeFileSync(join(own, 'SKILL.md'), '# 我的规矩\n');
    assert.equal(playbookSource(join(dir, 'workspace'), shipped), own);
    assert.deepEqual(playbooks(own).map(item => item.id), ['small']);
    installPlaybooks(own, join(dir, 'channel'));
    assert.equal(readFileSync(join(dir, 'channel', 'skill', 'SKILL.md'), 'utf8'), '# 我的规矩\n');
    assert.ok(existsSync(join(dir, 'channel', 'skill', 'playbooks', 'small.md')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a dispatch picks a 打法: it decides the branch and the independent check, its files are in the project, and unticked items are not chased', { timeout: 180_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex },
  });
  const git = (...args) => execFileSync('git', ['-C', env.project, ...args], { encoding: 'utf8' }).trim();
  const task = async id => (await env.get('taskboard/' + id)).body;
  const send = (id, brief, playbook) => env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief, playbook });
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    writeFileSync(join(env.project, 'readme.md'), 'one\n'); git('add', 'readme.md'); git('commit', '-q', '-m', 'first');
    assert.deepEqual((await env.get('taskboard/playbooks')).body.playbooks.map(item => [item.id, item.name, item.branch, item.review]),
      [['bug', '修 bug', true, true], ['feature', '做功能', true, true], ['investigate', '只查不改', false, false], ['quick', '小改动', false, false]]);
    assert.deepEqual((await env.get('taskboard')).body.playbooks.map(item => item.says), ['在独立分支上做，交回前自查一遍，你收下才合并', '在独立分支上做，交回前自查一遍，你收下才合并', '直接在项目目录里做，做完交回结果', '直接在项目目录里做，做完交回结果']);

    const id = (await env.post('taskboard', { title: '看看', project: 'web', standard: '- [ ] 结论写清' })).body.id;
    const unknown = await send(id, 'look', 'nope');
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error, /没有这种打法：nope/);
    assert.equal((await task(id)).dispatches.length, 0);

    // 只查不改: in the project's directory, no branch, no check; the brief names the playbook's file, which is there to read.
    const looked = (await send(id, 'look', 'investigate')).body.dispatches[0];
    assert.deepEqual([looked.playbook, looked.branch, looked.job], [{ id: 'investigate', name: '只查不改' }, undefined, undefined]);
    assert.ok((await task(id)).log.some(item => item.what === '派给 codex-a，打法「只查不改」'));
    const turn = (await env.get('conversations/' + looked.conversationId + '/turns')).body[0];
    assert.match(turn.prompt, /^look\n\n---\n[^\n]*先读 \/workspace\/\.coderfleet-tasks\/taskboard\/skill\/SKILL\.md，照它做；这件活的打法是 \/workspace\/\.coderfleet-tasks\/taskboard\/skill\/playbooks\/investigate\.md（只查不改）。/);
    const skill = join(env.project, CHANNEL, 'skill');
    assert.match(readFileSync(join(skill, 'SKILL.md'), 'utf8'), /^---\nname: coderfleet-task\n/);
    for (const name of ['bug', 'feature', 'investigate', 'quick', 'review']) assert.ok(existsSync(join(skill, 'playbooks', name + '.md')), name);

    // 做功能: its own branch. It stops with one of two items unticked: nothing is sent back to it, and no reviewer's turn follows.
    const made = (await env.post('taskboard', { title: '两条', project: 'web', standard: '- [ ] 写好了\n- [ ] 别的' })).body.id;
    const branch = (await send(made, 'stall half.txt x', 'feature')).body.dispatches[0];
    assert.equal(branch.branch, true);
    // (The fake changes nothing for `stall`: with nothing to merge, its answer is handed to the task and the task ends.)
    const reviewed = await until(() => task(made), value => value.status === 'done', 'reviewed', 600);
    const turns = (await env.get('conversations/' + branch.conversationId + '/turns')).body;
    assert.deepEqual(turns.map(item => item.role ?? 'author'), ['author']);
    assert.ok(turns.every(item => !item.checkRound), 'no round of “接着做”');
    // The skills shipped with the App are in the account's own directory before its turn runs; the brief says how to report its own check.
    const skills = join(env.workspace, 'accounts', 'codex-a', 'skills');
    assert.ok(existsSync(join(skills, 'tdd', 'SKILL.md')) && existsSync(join(skills, 'code-review', '.coderfleet')));
    assert.match(turns[0].prompt, /自查完说一声（查出了什么、改了什么）：`node \S+cf-task\.mjs [a-f0-9]{12} reviewed "自查结果"`/);
    // Switched off: the next turn of the account takes them out again.
    assert.equal((await env.put('settings', { BUNDLED_SKILLS: 'off' })).status, 200);
    const off = (await env.post('taskboard', { title: '关掉以后', project: 'web', standard: '' })).body.id;
    await send(off, 'look', 'investigate');
    assert.ok(!existsSync(join(skills, 'tdd')));
    await env.put('settings', { BUNDLED_SKILLS: 'on' });
    assert.ok(!reviewed.progress.some(item => /自动让它接着做/.test(item.text)));

    // The workspace's own playbook asks for a branch and no check: whatever it reports, the work does not read as checked.
    const own = join(env.workspace, 'playbooks');
    mkdirSync(join(own, 'playbooks'), { recursive: true });
    writeFileSync(join(own, 'SKILL.md'), '# 我的规矩\n');
    writeFileSync(join(own, 'playbooks', 'small.md'), '---\nname: 小改\nbranch: yes\nreview: no\n---\n');
    assert.deepEqual((await env.get('taskboard/playbooks')).body.playbooks.map(item => item.id), ['small']);
    const small = (await env.post('taskboard', { title: '小改', project: 'web', standard: '- [ ] 写好了' })).body.id;
    const unchecked = (await send(small, 'write small.txt x', 'small')).body.dispatches[0];
    const stopped = await until(() => task(small), value => value.dispatches[0].job?.state === 'review', 'stopped for the user', 600);
    assert.equal(stopped.dispatches[0].job.review, '');
    assert.deepEqual((await env.get('conversations/' + unchecked.conversationId + '/turns')).body.map(item => item.role ?? 'author'), ['author']);
    assert.equal(readFileSync(join(skill, 'SKILL.md'), 'utf8'), '# 我的规矩\n', 'the project has the files as they are now');
  } finally { await env.close(); }
});

test('轮到谁: read from the task\'s own dispatches and their branch work; the user\'s move comes first, then the check, then the work', () => {
  const account = { state: 'running', target: { kind: 'account', project: 'web', account: 'codex-a' } };
  const stand = (job, dispatch = account, leadOn = true) => standOf(dispatch, job, leadOn);
  assert.equal(stand(undefined, { ...account, state: 'returned' }), undefined);
  assert.deepEqual(stand(undefined), { who: 'ai', says: '在做' });
  assert.deepEqual(stand({ state: 'accepted' }), { who: 'ai', says: '在做' });
  assert.deepEqual(stand({ state: 'working' }), { who: 'ai', says: '在分支里做' });
  assert.deepEqual(stand({ state: 'working', accepting: true }), { who: 'ai', says: '正在合并' });
  assert.deepEqual(stand({ state: 'working', phase: 'reviewing' }), { who: 'check', says: '领航在核对' });
  assert.deepEqual(stand({ state: 'working', phase: 'reviewing' }, account, false), { who: 'check', says: '在核对' }, '领航 is off: not said to be its doing');
  assert.deepEqual(stand({ state: 'waiting', reason: 'question' }), { who: 'you', says: '停下来要你定一件事' });
  assert.deepEqual(stand({ state: 'waiting', reason: 'failed' }), { who: 'you', says: '停下来等你' });
  assert.deepEqual(stand({ state: 'review', review: 'pass' }), { who: 'you', says: '自查通过，等你收下' });
  assert.deepEqual(stand({ state: 'review', review: '' }), { who: 'you', says: '做完了，等你看' });
  assert.deepEqual(stand(undefined, { state: 'running', target: { kind: 'lead' } }), { who: 'check', says: '领航在安排', label: '领航在安排' });
  assert.equal(turnOf([undefined, undefined], true), undefined);
  assert.deepEqual(turnOf([stand({ state: 'working' }), stand({ state: 'working', phase: 'reviewing' })], true), { who: 'check', says: '领航在核对', label: '领航在核对' });
  assert.deepEqual(turnOf([stand({ state: 'working' }), stand({ state: 'review', review: 'pass' }), stand({ state: 'working', phase: 'reviewing' })], true), { who: 'you', says: '自查通过，等你收下', label: '等你' });
  assert.deepEqual(turnOf([stand(undefined)], true), { who: 'ai', says: '在做', label: 'AI 在做' });
});

test('a task\'s parent and blockers: each must exist, nothing goes in a circle, and a task that is gone blocks nothing', () => withBoard(board => {
  const spec = board.create({ title: '规格' });
  const one = board.create({ title: '第一张', parent: spec.id });
  const two = board.create({ title: '第二张', parent: spec.id, blockedBy: [one.id] });
  assert.deepEqual([board.get(two.id).parent, board.get(two.id).blockedBy], [spec.id, [one.id]]);
  const all = () => new Map(board.list().map(task => [task.id, task]));
  assert.deepEqual(blockersOf(board.get(two.id), all()), [{ id: one.id, title: '第一张' }]);
  board.setStatus(one.id, 'done');
  assert.deepEqual(blockersOf(board.get(two.id), all()), [], 'its blocker ended');

  assert.throws(() => board.create({ title: 'x', parent: 'ffffffffffff' }), /没有任务 ffffffffffff/);
  assert.throws(() => board.setLinks(one.id, { blockedBy: [one.id] }), /任务不能挡着自己/);
  assert.throws(() => board.setLinks(one.id, { blockedBy: [two.id] }), /这样会转圈/);
  assert.throws(() => board.setLinks(spec.id, { parent: two.id }), /父任务不能是它自己下面的任务/);
  assert.throws(() => board.create({ title: 'x', id: one.id }), /不能用/);
  assert.throws(() => board.create({ title: 'x', id: 'nope' }), /不能用/);
  assert.equal(board.create({ title: '带号的', id: 'abcdef012345' }).id, 'abcdef012345');

  // Said in the 记录 with the tasks' names; setting the same again writes nothing.
  const three = board.create({ title: '第三张' });
  const linked = board.setLinks(three.id, { parent: spec.id, blockedBy: [two.id] });
  assert.equal(linked.log.at(-1).what, '放到「规格」下面；要等「第二张」结束');
  assert.equal(board.setLinks(three.id, { parent: spec.id }).log.length, linked.log.length);
  assert.equal(board.setLinks(three.id, { parent: '' }).parent, undefined);
  assert.equal(board.get(three.id).log.at(-1).what, '不再属于别的任务');

  // A task with tasks under it cannot be deleted; deleting a blocker frees what waited for it.
  board.setStatus(spec.id, 'done');
  assert.throws(() => board.remove(spec.id), /它下面还有任务/);
  board.remove(one.id);
  assert.equal(board.get(two.id).blockedBy, undefined);
  assert.equal(board.get(two.id).log.at(-1).by, '任务面板');
}));

test('board commands: a conversation creates tasks that name each other, the backend applies each line once and writes the board back', async () => withBoard(async (board, dir) => {
  const project = join(dir, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  const channel = ensureChannel(project);
  assert.equal(readFileSync(join(project, '.git', 'info', 'exclude'), 'utf8'), '/.coderfleet-tasks/\n');
  ensureChannel(project);
  assert.equal(readFileSync(join(project, '.git', 'info', 'exclude'), 'utf8'), '/.coderfleet-tasks/\n', 'said once');
  const script = join(channel, 'cf-task.mjs');
  const cf = async (...args) => (await run(process.execPath, [script, 'board', ...args])).stdout;
  assert.match(await cf('list'), /还没有任务/);
  const number = out => /任务号 ([a-f0-9]{12})/.exec(out)[1];
  writeFileSync(join(dir, 'spec.md'), '## Problem Statement\n\n太慢');
  const spec = number(await cf('create', '提速', '--goal-file', join(dir, 'spec.md'), '--standard', ''));
  const one = number(await cf('create', '加缓存', '--goal', '读路径加缓存', '--standard', '- [ ] 命中率有数\\n- [ ] 有测试', '--parent', spec));
  const two = number(await cf('create', '删旧路径', '--parent', spec, '--blocked-by', one));
  await assert.rejects(cf('create'), /用法/);
  await assert.rejects(cf('create', '缺值', '--parent'), /用法/);

  const { lines, next } = readBoard(project, 0);
  assert.deepEqual(lines.map(line => [line.id, line.title, line.parent, line.blockedBy, line.standard]),
    [[spec, '提速', '', [], ''], [one, '加缓存', spec, [], '- [ ] 命中率有数\n- [ ] 有测试'], [two, '删旧路径', spec, [one], undefined]]);
  assert.deepEqual(readBoard(project, next), { lines: [], next });
  for (const line of lines) board.create({ id: line.id, title: line.title, project: 'web', goal: line.goal, ...(line.standard === undefined ? {} : { standard: line.standard }), by: '对话', ...(line.parent ? { parent: line.parent } : {}), blockedBy: line.blockedBy });
  assert.deepEqual([board.get(spec).goal, board.get(spec).standard, board.get(spec).source, board.get(spec).log[0].what], ['## Problem Statement\n\n太慢', '', 'conversation', '建了任务（项目里的一个对话建的）']);
  assert.equal(board.get(two).standard, '- [ ] 相关测试都跑过\n- [ ] 桌面端、手机端都看过', 'none given: the default');
  board.create({ title: '别的项目的', project: 'other' });

  writeBoard(project, 'web', new Map(board.list().map(task => [task.id, task])));
  assert.equal(await cf('list'), `- ${spec}「提速」待开始\n- ${one}「加缓存」待开始，属于 ${spec}\n- ${two}「删旧路径」待开始，属于 ${spec}，被挡着：${one}\n`);
  assert.match(await cf('show', two), new RegExp('^# 删旧路径\\n\\n任务号：' + two + '\\n状态：待开始，验收标准 0/2\\n属于：' + spec + '「提速」\\n要等这些任务结束：' + one + '「加缓存」（待开始）\\n'));
  assert.match(await cf('show', spec), new RegExp('它下面的任务：' + one + '「加缓存」（待开始）、' + two + '「删旧路径」（待开始）[\\s\\S]*## 目标\\n\\n## Problem Statement'));
  assert.match(await cf('show', 'ffffffffffff'), /没有这个任务/);
  // Projects that share the directory (one per account type): the board there lists the tasks of all of them.
  writeBoard(project, ['web', 'other'], new Map(board.list().map(task => [task.id, task])));
  const listed = await cf('list');
  assert.ok(['「提速」待开始', '「删旧路径」待开始', '「别的项目的」待开始'].every(line => listed.includes(line)), listed);
  // A project without the channel gets nothing written into it.
  writeBoard(join(dir, 'untouched'), 'web', new Map());
  assert.ok(!existsSync(join(dir, 'untouched')));
}));

test('a spec and its tickets over HTTP: tasks made in a conversation show on the board; a spec is not dispatched itself and a blocked ticket waits unless told to go', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  const byTitle = async title => (await env.get('taskboard')).body.tasks.find(item => item.title === title);
  const send = (id, extra = {}) => env.post('taskboard/' + id + '/dispatch', { target: { kind: 'account', project: 'web', account: 'codex-a' }, brief: 'hello', ...extra });
  try {
    // Any turn of the project sets the channel up, so a plain conversation can reach the board.
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'hello' });
    const script = join(env.project, CHANNEL, 'cf-task.mjs');
    await until(async () => existsSync(script), Boolean, 'channel');
    const cf = async (...args) => /任务号 ([a-f0-9]{12})/.exec((await run(process.execPath, [script, 'board', ...args])).stdout)[1];
    const spec = await cf('create', '提速', '--goal', '整体提速');
    const one = await cf('create', '加缓存', '--parent', spec);
    const two = await cf('create', '删旧路径', '--parent', spec, '--blocked-by', one);
    await cf('create', '坏的', '--parent', 'ffffffffffff');
    const made = await until(() => byTitle('删旧路径'), Boolean, 'tasks on the board', 200);
    assert.deepEqual([made.id, made.project, made.source, made.parent, made.parentTitle, made.blocked, made.blockers], [two, 'web', 'conversation', spec, '提速', true, [{ id: one, title: '加缓存', status: 'todo' }]]);
    assert.equal(await byTitle('坏的'), undefined, 'a parent that is not there: not made');
    const top = await byTitle('提速');
    assert.deepEqual(top.children.map(item => [item.id, item.title, item.status, item.blocked]), [[one, '加缓存', 'todo', false], [two, '删旧路径', 'todo', true]]);
    await until(async () => (await run(process.execPath, [script, 'board', 'list'])).stdout, value => value.includes(two), 'board written back', 200);

    // Dispatching: not the spec; not the blocked ticket, until its blocker ends or the user insists.
    assert.deepEqual([(await send(spec)).status, (await send(spec)).body.error], [409, '它下面有子任务：派它下面的任务，不派它自己']);
    assert.deepEqual([(await send(two)).status, (await send(two)).body.error], [409, '它还被挡着，要等这些任务结束：「加缓存」']);
    assert.equal((await send(two, { force: true })).status, 200);
    // Links are edited over HTTP too, with the same rules.
    const loose = (await env.post('taskboard', { title: '单独的' })).body;
    assert.equal((await env.put('taskboard/' + loose.id, { blockedBy: [one] })).body.blocked, true);
    assert.deepEqual([(await env.put('taskboard/' + one, { blockedBy: [loose.id] })).status, (await env.put('taskboard/' + loose.id, { parent: spec })).body.parentTitle], [409, '提速']);
    await env.put('taskboard/' + one, { status: 'done' });
    assert.equal((await env.get('taskboard/' + loose.id)).body.blocked, false);
    assert.deepEqual((await env.put('taskboard/' + loose.id, { parent: '', blockedBy: [] })).body.blockers, undefined);
  } finally { await env.close(); }
});

test('自动往下做: tickets go out as they become free, each is merged into the spec\'s integration branch once checked, and the user takes the spec in once', { timeout: 240_000 }, async () => {
  const llm = await systemModel((prompt, results) => {
    if (results) return '好。';
    const said = prompt.split('## 用户刚对你说\n')[1] ?? '';
    const id = /任务 ([a-f0-9]{12})/.exec(said)?.[1];
    if (id && /任务面板交给你安排的活/.test(said)) return [['assign_task', { task: id, project: 'web', playbook: 'feature' }]];
    return [['nothing', {}]];
  });
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex },
  });
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  const git = (...args) => execFileSync('git', ['-C', env.project, ...args], { encoding: 'utf8' }).trim();
  const task = async id => (await env.get('taskboard/' + id)).body;
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    writeFileSync(join(env.project, 'readme.md'), 'one\n'); git('add', 'readme.md'); git('commit', '-q', '-m', 'first');
    const spec = (await env.post('taskboard', { title: '提速', project: 'web', standard: '' })).body.id;
    const one = (await env.post('taskboard', { title: '加缓存', project: 'web', goal: 'write a.txt x', standard: '- [ ] 写好了', parent: spec })).body.id;
    const two = (await env.post('taskboard', { title: '删旧路径', project: 'web', goal: 'write b.txt y', standard: '- [ ] 写好了', parent: spec, blockedBy: [one] })).body.id;

    // It needs tickets, and 领航 to arrange them.
    assert.match((await env.put('taskboard/' + one, { auto: true })).body.error, /它下面还没有任务/);
    assert.match((await env.put('taskboard/' + spec, { auto: true })).body.error, /先在领航页打开它/);
    await env.put('lead/settings', { enabled: true });
    assert.equal((await env.put('taskboard/' + spec, { auto: true })).body.auto, true);

    // The first ticket goes out by itself (the second waits for it), from an integration branch made for the spec.
    const started = await until(() => task(spec), value => value.integration && value.status === 'doing', 'integration branch', 300);
    assert.deepEqual([started.integration.branch, started.integration.baseBranch, started.status], ['cf/spec-' + spec, 'main', 'doing']);
    assert.equal((await task(two)).dispatches.length, 0);
    // Checked and passed: merged into the integration branch without the user, and the task ends; then the second goes out.
    const first = await until(() => task(one), value => value.status === 'done', 'first ticket merged', 600);
    assert.deepEqual(first.dispatches.map(item => [item.target.kind, item.state]), [['lead', 'returned'], ['account', 'returned']]);
    assert.match(first.dispatches[1].result, /已收下：核对通过，合进了集成分支 cf\/spec-[a-f0-9]{12}$/);
    assert.ok(!first.progress.some(item => /你收下了/.test(item.text)), 'the merge is not said to be the user\'s doing');
    assert.equal(git('show', 'cf/spec-' + spec + ':a.txt'), 'x');
    assert.throws(() => git('show', 'main:a.txt'), 'nothing reaches the project\'s own branch yet');
    await until(() => task(two), value => value.status === 'done', 'second ticket merged', 600);
    assert.equal(git('show', 'cf/spec-' + spec + ':b.txt'), 'y');

    // All tickets ended: the spec is the user's move, once. 领航 asked nothing about the two merges.
    const ready = await task(spec);
    assert.deepEqual([ready.landing, ready.turn], [true, { who: 'you', says: '都做完了，等你收下', label: '等你' }]);
    assert.ok(!(await env.get('lead')).body.items.some(item => item.type === 'ask' && item.kind === 'job'), 'no merge card for a ticket');
    const changes = (await env.get('taskboard/' + spec + '/integration/changes')).body;
    assert.deepEqual([changes.files.map(file => file.path).sort(), changes.added], [['a.txt', 'b.txt'], 2]);

    // 收下: refused while the project has uncommitted changes to tracked files; then merged where it started, and the branch goes.
    writeFileSync(join(env.project, 'readme.md'), 'two\n');
    assert.match((await env.post('taskboard/' + spec + '/integration/accept')).body.error, /有没提交的改动/);
    git('checkout', '--', 'readme.md');
    const landed = (await env.post('taskboard/' + spec + '/integration/accept')).body;
    assert.deepEqual([landed.status, landed.integration, landed.landing, landed.turn], ['done', undefined, undefined, undefined]);
    assert.deepEqual([git('show', 'main:a.txt'), git('show', 'main:b.txt'), git('branch', '--list', 'cf/spec-*')], ['x', 'y', '']);
    assert.match(landed.log.at(-2).what, /收下了：集成分支 cf\/spec-[a-f0-9]{12} 合并回 main 了/);
  } finally { await env.close(); await llm.close(); }
});

test('轮到谁 for work told to merge that stopped without it merged: the user\'s move, not a merge going on', () => {
  const account = { state: 'running', target: { kind: 'account', project: 'web', account: 'codex-a' } };
  assert.deepEqual(standOf(account, { state: 'waiting', reason: 'merge', accepting: true }, true), { who: 'you', says: '收下了，还没合并好，等你看' });
  assert.deepEqual(standOf(account, { state: 'working', accepting: true }, true), { who: 'ai', says: '正在合并' });
});

test('branch work is worded once for its task and for its conversation: the same stand, also when the user stopped it', () => {
  const account = { state: 'running', target: { kind: 'account', project: 'web', account: 'codex-a' } };
  for (const job of [{ state: 'waiting', reason: 'stopped' }, { state: 'waiting', reason: 'merge', accepting: true }, { state: 'review', review: 'pass' }, { state: 'review' }, { state: 'working' }]) {
    assert.deepEqual(standOf(account, job, true), jobStand(job, true));
  }
  assert.deepEqual(jobStand({ state: 'waiting', reason: 'stopped' }, true), { who: 'you', says: '你把它停下了' });
  assert.equal(jobStand({ state: 'accepted' }, true), undefined);
  assert.equal(jobStand(undefined, true), undefined);
});
