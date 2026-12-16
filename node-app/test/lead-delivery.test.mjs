// 统一交付 end to end: the real backend and 领航 on a scripted model, a fake Codex on a real temporary repository whose
// research branch is checked out. What 领航 dispatches in its own branch delivers to a target recorded at the start; the
// order is the executor's hand-back, the review where the rule wants one, the task's one check (the review itself for a task
// of one code branch, the overall check for several conversations or what is not code), then one decision bound to the target,
// the candidate and the range that lands, merged by 领航 under the project's merge rule or the user's card; only landing in the target counts as merged; what the executor sent is archived
// before its worktree goes, and the task is done only when the user says so.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment, systemModel, until } from './helpers.mjs';
import { deliveryCodex } from './fakes.mjs';

const CHECKING = '## 现在要你做的事：整体核对';
const WORK = 'do commit src/p1.ts 1;commit src/p2.ts 2;commit src/p3.ts 3;commit src/p4.ts 4;commit src/p5.ts 5;commit src/p6.ts 6;'
  + 'shot shots/project-page.png;note verify.log 7 passed;loose scratch.sh echo';

// `checks[0]` answers every overall check until the test empties `checks`: under load the check may run once more before
// the candidate is recorded, and that run must not change the verdict the test is waiting for.
async function rig({ checks, branchCheckMs = undefined }) {
  let checked = 0;
  const llm = await systemModel((prompt, results) => {
    if (prompt.includes(CHECKING)) { if (!results) checked += 1; return results ? '核对完了' : [['assess_task', checks[0] ?? { verdict: 'ready', summary: '核对通过', evidence: '读过交回的结果和截图' }]]; }
    const said = prompt.split('## 用户刚对你说\n')[1] ?? '';
    if (!said) return [['nothing', {}]];
    if (results) return 'R:' + results.join(' | ');
    const target = said.match(/合到 (\S+?)(?:\s|$|，)/)?.[1];
    // (Two conversations of one task, each a small change of its own.)
    if (/两边/.test(said)) return ['x1', 'x2'].map(name => ['start_work', { project: 'web', text: 'do commit src/' + name + '.ts 1', branch: true, ...(target ? { target } : {}) }]);
    const many = /大改/.test(said) ? 'do ' + Array.from({ length: 11 }, (_, index) => 'commit src/b' + index + '.ts 1').join(';') : '';
    const text = many || (/慢复审/.test(said) ? 'do commit src/slow.ts 1;state slow' : /要修/.test(said) ? 'do commit src/q.ts 1;shot shots/r.png;state bad' : /小改/.test(said) ? 'do commit src/tiny' + (said.match(/第(\d)处/)?.[1] ?? '') + '.ts 1' : /只要截图/.test(said) ? 'do shot shots/only.png;note only.log seen' : WORK);
    // (A small change is reviewed only when the user asks for it, 要复审.)
    return [['start_work', { project: 'web', text, branch: true, ...(/只交分支/.test(said) ? { outcome: '验证分支后保留，不合并', resultOnly: true } : {}), ...(/小改/.test(said) && !/要复审/.test(said) ? {} : { review: true }), ...(target ? { target } : {}) }]];
  });
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: deliveryCodex }, branchCheckMs,
  });
  const git = (...args) => execFileSync('git', ['-C', env.project, '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(env.project, 'readme.md'), 'one\n');
  git('add', 'readme.md'); git('commit', '-q', '-m', 'first');
  git('checkout', '-q', '-b', 'research');
  writeFileSync(join(env.project, 'research.md'), 'research only\n');
  git('add', 'research.md'); git('commit', '-q', '-m', 'research');
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  await env.put('lead/settings', { enabled: true });
  const lead = async () => (await env.get('lead')).body;
  const items = async type => (await lead()).items.filter(item => item.type === type);
  const say = async words => {
    const before = (await items('lead')).length;
    assert.equal((await env.post('lead/messages', { text: words })).status, 200);
    return (await until(() => items('lead'), value => value.length > before, 'reply to ' + words, 400)).at(-1).text;
  };
  const task = async conversation => (await lead()).board.tasks.find(t => t.conversations.includes(conversation));
  const jobOf = async conversation => (await env.get('conversations/' + conversation + '/job')).body.job;
  const open = async () => (await items('ask')).filter(ask => !(ask.resolved));
  const close = async () => { await env.close(); await llm.close(); };
  return { env, llm, git, lead, items, say, task, jobOf, open, close, checks: () => checked };
}

test('统一交付: target recorded at the start, check before the one decision, stale decisions void, merged only into the target, evidence archived, done is the user\'s', { timeout: 240_000 }, async () => {
  const checks = [{ verdict: 'ready', summary: '功能都在', evidence: '读过代码', unconfirmed: '界面没人看过截图' }];
  const r = await rig({ checks });
  const { env, git } = r;
  try {
    // The research branch is checked out, main is the main line, nothing configured: 领航 asks, nothing starts.
    assert.match(await r.say('把项目页去重做了'), /交付目标不明：项目现在检出的是 research，已知主线是 main/);
    assert.equal((await r.items('did')).length, 0);
    assert.equal((await env.get('conversations')).body.length, 0);

    // Named: main. The receipt says where it starts and where it goes; the research branch is left alone.
    await r.say('把项目页去重做了，合到 main');
    const [started] = await until(() => r.items('did'), value => value.length === 1, 'the start');
    assert.match(started.reason, /分支 cf\/\S+ 从 main@[0-9a-f]{7} 起，交付到 main（你指定的），项目当前检出的 research 不受影响/);
    const id = started.conversationId;
    let job = await r.jobOf(id);
    assert.deepEqual([job.target, job.targetFrom, job.checkout, job.base], ['main', 'user', 'research', git('rev-parse', 'main')]);

    // Handed back: the branch stays open, with no review of its own: the task's review step reviews it (asked for).
    let t = await r.task(id);
    // Opt-in replay for mobile/test/delivery_test.dart. Only the isolated test backend is serialized.
    const dump = process.env.CF_DELIVERY_DUMP;
    const snapshot = async name => {
      if (!dump) return;
      writeFileSync(join(dump,name+'.lead.json'),JSON.stringify(await r.lead()));
      writeFileSync(join(dump,name+'.job.json'),JSON.stringify({job:await r.jobOf(id)}));
    };
    await snapshot('03-checking');
    assert.equal(t.target, 'main');
    assert.equal(t.workers[0].part.environment.target, 'main');
    // The task's one branch, and it changes code: its review is the task's check. Passed: one card at once, no overall check.
    let decisions = await until(async () => (await r.open()).filter(ask => ask.delivery), asks => asks.length === 1, 'the one decision', 600);
    let decision = decisions[0];
    assert.equal(r.checks(), 0, 'a task of one code branch is not checked again as a whole');
    assert.deepEqual((await env.get('conversations/' + id + '/turns')).body.map(turn => turn.role ?? ''), ['']);
    // The conversation has no 收下 of its own: no second way in.
    assert.equal((await env.post('conversations/' + id + '/job/accept')).status, 404);
    // Nothing granted in this project: the card offers to let such merges be 领航's from now on (以后直接合).
    assert.deepEqual(decision.limits, { files: 10, lines: 400 });
    job = await r.jobOf(id);
    assert.deepEqual([job.candidate.head, job.candidate.landing.files.length, job.candidate.loose], [decision.delivery.binding.head, 6, ['scratch.sh', 'shots/project-page.png', 'verify.log']]);
    assert.match(decision.asked, /合到 main？入库 6 个文件，\+6 −0；3 个文件不入库/);
    // (Six files, and the user asked for a review: a review conversation of its own ran first, read-only in the worktree, and
    // passed this very version; the card says so.)
    assert.match(decision.delivery.review, /^复审通过（账号 codex-a）；测试：npm test 12 passed/);
    t = await r.task(id);
    const [reviewed] = t.workers[0].delivery.reviews;
    assert.deepEqual([reviewed.state, reviewed.by, reviewed.version, reviewed.account], ['pass', 'rule', decision.delivery.binding.head.slice(0, 12), 'codex-a']);
    const reviewTurns = (await env.get('conversations/' + reviewed.conversation + '/turns')).body;
    assert.deepEqual(reviewTurns.map(turn => turn.role), ['review']);
    assert.match(reviewTurns[0].prompt, /^请复审另一个 AI 在这个目录里做的改动：\S+\.coderfleet-work\//);
    assert.equal(t.conversations.includes(reviewed.conversation), false, 'the reviewer is no conversation of the task');
    assert.deepEqual([decision.delivery.binding.target, decision.delivery.landing.files.length, decision.delivery.loose.length, decision.options], ['main', 6, 3, ['收下并合并', '我去看']]);
    t = await r.task(id);
    assert.equal(t.workers[0].delivery.stage, 'decide');
    assert.equal(t.phase, 'ask');

    // The candidate changes after the card (a seventh file committed in the worktree): the old card is void, checked again, a new one.
    const work = join(env.project, '.coderfleet-work', job.id);
    writeFileSync(join(work, 'src', 'p7.ts'), '7\n');
    execFileSync('git', ['-C', work, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'add', 'src']);
    execFileSync('git', ['-C', work, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', 'p7']);
    const stale = await env.post('lead/asks/' + decision.id, { answer: '收下并合并' });
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /候选版本变了[\s\S]*作废/);
    assert.equal((await env.get('conversations/' + id + '/turns')).body.filter(turn => turn.role === 'accept').length, 0);
    decisions = await until(async () => (await r.open()).filter(ask => ask.delivery), asks => asks.length === 1 && asks[0].id !== decision.id, 'the new decision', 600);
    decision = decisions[0];
    assert.match(decision.asked, /合到 main？入库 7 个文件/);
    // Only one decision at a time, ever, for the branch.
    assert.equal((await r.open()).filter(ask => ask.delivery).length, 1);

    if (dump) {
      await snapshot('04-decide');
      copyFileSync(join(work,'shots/project-page.png'),join(dump,'archive-project-page.png'));
      copyFileSync(join(work,'verify.log'),join(dump,'archive-verify.log'));
    }
    // Decided: exactly that commit goes into main (not the checked-out research branch); the real result is shown.
    assert.equal((await env.post('lead/asks/' + decision.id, { answer: '收下并合并' })).status, 200);
    job = await until(() => r.jobOf(id), value => value?.state === 'merged', 'merged', 600);
    assert.deepEqual([job.mergedInto, job.merge.target, job.merge.head, job.merge.commit], ['main', 'main', decision.delivery.binding.head, git('rev-parse', 'main')]);
    assert.equal(git('show', 'main:src/p7.ts'), '7');
    assert.throws(() => git('show', 'research:src/p1.ts'));
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'research');
    assert.throws(() => git('show', 'main:shots/project-page.png'));
    assert.equal(existsSync(work), false);

    // After the worktree is gone: the delivered screenshot and record open from the task's archive, with where they came from.
    t = await until(() => r.task(id), value => value?.workers[0]?.delivery?.stage === 'merged', 'merged on the board');
    const delivery = t.workers[0].delivery;
    assert.deepEqual([delivery.landing.count, delivery.merged.target, delivery.loose.length], [7, 'main', 3]);
    const archived = t.deliverables.filter(file => file.archive);
    assert.deepEqual(archived.map(file => file.name).sort(), ['project-page.png', 'verify.log']);
    assert.ok(archived.every(file => file.branch === job.branch && file.version === job.merge.head.slice(0, 12)));
    assert.equal(t.deliverables.some(file => file.name === 'scratch.sh'), false);
    const shot = archived.find(file => file.name === 'project-page.png');
    const opened = await env.get('lead/archive?path=' + encodeURIComponent(shot.archive) + '&raw=1');
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal((await env.get('lead/archive?path=' + encodeURIComponent(shot.archive.split('/')[0] + '/manifest.json'))).status, 404);
    assert.equal((await env.get('lead/archive?path=' + encodeURIComponent('../board.json'))).status, 404);
    assert.ok(t.history.some(note => /已合入 main：提交 [0-9a-f]{12}/.test(note.text)));
    assert.ok(t.history.some(note => /归档了.*2 个文件/.test(note.text)));
    // Merged is not done: the task waits for the user's own word.
    t = await until(() => r.task(id), value => value.phase === 'accept', '待验收');
    assert.equal(t.state, 'active');
    await snapshot('06-merged');
    assert.match(t.guide, /确认完成/);
    assert.equal(t.assessment.verdict, 'ready');
    assert.equal(r.checks(), 0);
    // The phone and the desktop are told it waits for acceptance, as after an overall check.
    const notices = (await env.get('conversations/changes')).body.taskNotices;
    assert.deepEqual(notices.filter(notice => notice.id === t.id).map(notice => notice.verdict), ['ready']);
    // When it came to be (its merge, after its turns ended): the phone tells it by this, not by comparing two lists.
    const notice = notices.find(item => item.id === t.id);
    assert.ok(Number.isFinite(Date.parse(notice.at)), 'at');
    const done = await env.post('lead/board', { action: 'done', id: t.id });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    t = await r.task(id) ?? (await r.lead()).board.tasks.find(item => item.id === t.id);
    assert.equal(t.state, 'done');
  } finally { await r.close(); }
});

test('统一交付: the explicitly named research branch is honoured; a small change goes unreviewed by the rule, and its card says so; a linked manual branch is not the task\'s to merge', { timeout: 240_000 }, async () => {
  const r = await rig({ checks: [] });
  const { env, git } = r;
  try {
    // Named the research branch: done as said, from its tip; handed back and reviewed (asked for): the review says 要改, so no
    // decision; the task's session is told to hand the reasons back, and left alone it is the user's card with them.
    await r.say('截图要修，合到 research');
    const [started] = await until(() => r.items('did'), value => value.length === 1, 'the start');
    assert.match(started.reason, /交付到 research（你指定的）/);
    const id = started.conversationId;
    const first = (await until(async () => (await r.open()).filter(ask => ask.conversationId === id), value => value.length === 1, 'the review card', 600))[0];
    assert.equal(first.delivery, undefined);
    assert.match(first.asked, /复审要改/);
    assert.match(first.review, /结论：要改[\s\S]*state\.txt 第 1 行应该是 good/);
    let job = await r.jobOf(id);
    assert.deepEqual([job.target, job.base, job.state], ['research', git('rev-parse', 'research'), 'open']);
    let t = await r.task(id);
    assert.equal(t.workers[0].delivery.stage, 'review-failed');
    assert.deepEqual(t.workers[0].delivery.reviews.map(review => review.state), ['changes']);

    // A small change of the task's own: no review by the rule; the card says it went unreviewed and why.
    await r.say('小改一下，合到 main');
    const second = await until(() => r.items('did'), value => value.length === 2, 'the second start');
    const other = second.at(-1).conversationId;
    const decision = (await until(async () => (await r.open()).filter(ask => ask.delivery && ask.conversationId === other), value => value.length === 1, 'the decision', 600))[0];
    assert.equal(decision.delivery.review, '未复审（小范围改动）');
    assert.equal((await env.get('conversations/' + other + '/turns')).body.some(turn => turn.role === 'review'), false);
    t = await r.task(other);

    // 仅关联: a branch the user started in a conversation of their own and only linked to the task keeps the manual flow:
    // no target, no 交付 on the task, no task decision: its own agent merges or drops it on the user's word.
    const own = (await env.post('conversations', { projectId: 'web' })).body.id;
    assert.ok((await env.post('conversations/' + own + '/turns', { prompt: 'do commit src/own.ts 1', job: true })).status < 300);
    assert.equal((await env.post('lead/board', { action: 'link', id: t.id, conversation: own })).status, 200);
    await until(() => env.get('conversations/' + own + '/turns'), result => result.body.at(-1)?.status === 'done', 'the linked job handed back', 600);
    const ownJob = await r.jobOf(own);
    assert.equal(ownJob.state, 'open');
    assert.deepEqual([ownJob.target, ownJob.owner, ownJob.candidate], [undefined, undefined, undefined]);
    const linkedWorker = (await r.task(own)).workers.find(w => w.id === own);
    assert.equal(linkedWorker.delegated, false);
    assert.equal(linkedWorker.delivery, undefined);
    assert.equal((await r.open()).some(ask => ask.delivery && ask.conversationId === own), false);

    // Results only (nothing lands): the one decision is to archive and close; the task keeps it as delivered, not merged.
    await r.say('只要截图，合到 main');
    const third = (await until(() => r.items('did'), value => value.length === 3, 'the third start')).at(-1).conversationId;
    const only = (await until(async () => (await r.open()).filter(ask => ask.delivery && ask.conversationId === third), value => value.length === 1, 'the results-only decision', 600))[0];
    assert.equal(only.delivery.only, true);
    assert.deepEqual(only.options, ['归档成果并关闭分支', '我去看']);
    assert.match(only.asked, /只交成果，不入库/);
    const mainBefore = git('rev-parse', 'main');
    assert.equal((await env.post('lead/asks/' + only.id, { answer: '归档成果并关闭分支' })).status, 200);
    const closedJob = await until(() => r.jobOf(third), value => value?.state === 'merged', 'closed', 600);
    assert.equal(closedJob.mergedInto, '');
    assert.equal(git('rev-parse', 'main'), mainBefore);
    t = await until(() => r.task(third), value => value?.workers.find(w => w.id === third)?.delivery?.stage === 'closed', 'closed with its results on the board');
    assert.ok(t.deliverables.some(file => file.name === 'only.png' && file.archive));
    assert.ok((await r.items('lead')).some(item => /只交成果，不入库：分支 \S+ 已关闭/.test(item.text)));

    // The research job, told what to fix, sends its screenshot again (changed) with the fix: a new version, reviewed again by
    // the rule (passed), then a decision for the new candidate; decided and merged into research.
    // Its task lists the screenshot once, opening the archived copy of the latest send (no second entry pointing into the
    // worktree that is gone).
    // (Its fix is a commit: what is not tracked, state.txt included, never lands and makes no new version to review.)
    assert.ok((await env.post('conversations/' + id + '/turns', { prompt: 'do state good;commit src/q.ts 2;shot shots/r.png' })).status < 300);
    const fixed = (await until(async () => (await r.open()).filter(ask => ask.delivery && ask.conversationId === id), value => value.length === 1, 'the decision after the fix', 900))[0];
    assert.match(fixed.delivery.review, /^复审通过/);
    assert.deepEqual((await r.task(id)).workers.find(w => w.id === id).delivery.reviews.map(review => review.state), ['changes', 'pass']);
    assert.equal(fixed.delivery.binding.target, 'research');
    assert.equal((await env.post('lead/asks/' + fixed.id, { answer: '收下并合并' })).status, 200);
    await until(() => r.jobOf(id), value => value?.state === 'merged', 'merged into research', 900);
    t = await until(() => r.task(id), value => value?.workers.find(w => w.id === id)?.delivery?.stage === 'merged', 'merged on the board');
    const shots = t.deliverables.filter(file => file.name === 'r.png');
    assert.equal(shots.length, 1, JSON.stringify(shots));
    assert.ok(shots[0].archive);
    assert.equal((await env.get('lead/archive?path=' + encodeURIComponent(shots[0].archive) + '&raw=1')).status, 200);
    const turnsOfId = (await env.get('conversations/' + id + '/turns')).body.filter(turn => turn.role !== 'review' && turn.role !== 'accept');
    assert.equal(shots[0].turn, turnsOfId.at(-1).id);

    // Handed over to a new conversation (nothing to take over: the branch is merged): the new branch keeps the task's target,
    // research, as the user named it, not the main line; the receipt says so.
    assert.equal((await env.post('lead/board', { action: 'handoff', id: t.id, conversation: id, account: 'codex-a' })).status, 200);
    const taskId = t.id;
    t = await until(async () => (await r.lead()).board.tasks.find(task => task.id === taskId), value => value?.workers.some(w => w.id !== id) || value?.history.some(note => /交接未完成/.test(note.text)), 'the handoff', 900);
    assert.equal(t.history.some(note => /交接未完成/.test(note.text)), false, JSON.stringify(t.history.slice(0, 3)));
    const next = t.workers.find(w => w.id !== id).id;
    const handed = await until(() => r.jobOf(next), value => Boolean(value), 'the new branch', 600);
    assert.deepEqual([handed.target, handed.targetFrom, handed.base], ['research', 'user', git('rev-parse', 'research')]);
    assert.ok((await r.items('did')).some(item => item.conversationId === next && /交付到 research（你指定的）/.test(item.reason)));
  } finally { await r.close(); }
});

test('统一交付: paused tasks wait; the one merge rule: the user grants it on a card, then 领航 merges a reviewed one itself after telling the session, never one nobody reviewed or past the limits; a merge into the checked-out branch is not delivered', { timeout: 300_000 }, async () => {
  const r = await rig({ checks: [] });
  const { env, git } = r;
  try {
    // The project names its default integration branch; the user names none: that one, said as the project's (not the user's).
    assert.equal((await env.put('projects/web/merge-branch', { branch: 'main' })).status, 200);
    // Paused before its hand-back: no decision while it is.
    await r.say('小改个功能，要复审');
    const [started] = await until(() => r.items('did'), value => value.length === 1, 'the start');
    assert.match(started.reason, /交付到 main（项目配置的默认集成分支）/);
    const id = started.conversationId;
    assert.deepEqual([(await r.jobOf(id)).target, (await r.jobOf(id)).targetFrom], ['main', 'project']);
    let t = await until(() => r.task(id), value => Boolean(value), 'the task');
    assert.equal((await env.post('lead/board', { action: 'pause', id: t.id, paused: true })).status, 200);
    await until(() => env.get('conversations/' + id + '/turns'), result => result.body[0]?.status === 'done', 'the author turn', 600);
    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.deepEqual([(await r.jobOf(id)).state, (await r.jobOf(id)).approved], ['open', undefined]);
    assert.equal((await r.open()).filter(ask => ask.delivery).length, 0);
    // There is no switch on the task any more.
    assert.notEqual((await env.post('lead/board', { action: 'autoMerge', id: t.id, on: true })).status, 200);

    // Resumed: reviewed as asked (passed), and the project never let 领航 merge: the user's card, offering the rule.
    assert.equal((await env.post('lead/board', { action: 'pause', id: t.id, paused: false })).status, 200);
    const card = (await until(async () => (await r.open()).filter(ask => ask.delivery && ask.conversationId === id), asks => asks.length === 1, 'the decision', 600))[0];
    assert.match(card.delivery.review, /^复审通过/);
    assert.match(card.why, /这个项目的合并都先问你/);
    assert.deepEqual(card.limits, { files: 10, lines: 400 });
    assert.equal((await r.jobOf(id)).approved, undefined);
    // Granted with the merge; the executor merges wrong (into the research branch it has checked out): not delivered, the user's again.
    writeFileSync(join(env.project, '.naive-merge'), '');
    assert.equal((await env.post('lead/asks/' + card.id, { answer: '收下并合并', rule: true })).status, 200);
    assert.deepEqual((await r.lead()).limits, [{ projectId: 'web', files: 10, lines: 400 }]);
    let job = await until(() => r.jobOf(id), value => Boolean(value?.mergeError), 'merged into the wrong branch', 900);
    assert.equal(job.state, 'open');
    assert.match(job.mergeError, /还没有合并进 main（合进别的分支不算交付）/);
    assert.equal(git('show', 'research:src/tiny.ts'), '1');
    assert.throws(() => git('show', 'main:src/tiny.ts'));
    t = await until(() => r.task(id), value => value.phase === 'ask' && value.workers[0].delivery.stage === 'stopped', 'the failed merge is the user\'s again');
    assert.equal(t.workers[0].delivery.stageLabel, '合并未完成');
    assert.ok((await r.open()).some(ask => ask.conversationId === id && !ask.delivery && /没合进去/.test(ask.why)));
    assert.match(t.workers[0].delivery.note, /还没合进 main/);
    const turns = (await env.get('conversations/' + id + '/turns')).body;
    assert.match(turns.find(turn => turn.role === 'accept').prompt, new RegExp('^合并已经确认：把分支 \\S+ 的提交 ' + job.approved.head + ' 合并进 main 分支'));
    execFileSync('rm', [join(env.project, '.naive-merge')]);

    // A second small change, reviewed (passed): by the rule 领航 merges it itself once its task's session was told, no card,
    // no overall check.
    await r.say('再小改第2处，要复审');
    const second = (await until(() => r.items('did'), value => value.filter(item => item.action === 'start').length === 2, 'the second start')).filter(item => item.action === 'start').at(-1).conversationId;
    const merged = await until(() => r.jobOf(second), value => value?.state === 'merged', 'merged by the rule', 900);
    assert.equal(merged.mergedInto, 'main');
    assert.ok((await r.items('did')).some(item => item.action === 'accept' && item.conversationId === second && /按合并规矩直接合：复审通过/.test(item.reason)));
    assert.equal((await r.items('ask')).some(ask => ask.delivery && ask.conversationId === second), false);
    assert.equal(r.checks(), 0);
    // (The session was told before the merge started: its run on the hand-back came first.)
    const told = r.llm.requests.findIndex(request => request.prompt.includes('按合并规矩') && request.prompt.includes(second));
    assert.ok(told >= 0, 'the task\'s session was told of the hand-back');
    t = await until(() => r.task(second), value => value?.phase === 'accept', '待验收 after the merge by the rule');
    assert.equal(t.workers[0].delivery.stage, 'merged');

    // A third small change nobody reviewed: never merged by 领航 itself, granted or not; its card says 未复审 and offers no rule.
    await r.say('小改第3处');
    const third0 = (await until(() => r.items('did'), value => value.filter(item => item.action === 'start').length === 3, 'the third start')).filter(item => item.action === 'start').at(-1).conversationId;
    const unreviewed = (await until(async () => (await r.open()).filter(ask => ask.delivery && ask.conversationId === third0), asks => asks.length === 1, 'the unreviewed decision', 900))[0];
    assert.equal(unreviewed.delivery.review, '未复审（小范围改动）');
    assert.match(unreviewed.why, /未复审（小范围改动）：没复审过的改动不由我直接合/);
    assert.equal(unreviewed.limits, undefined);
    assert.equal((await env.get('conversations/' + third0 + '/turns')).body.some(turn => turn.role === 'accept'), false);
    assert.equal((await r.jobOf(third0)).state, 'open');

    // Past the project's limits (eleven files): reviewed (passed), but the merge is the user's, with the next limits offered.
    await r.say('大改一版');
    const third = (await until(() => r.items('did'), value => value.filter(item => item.action === 'start').length === 4, 'the fourth start')).filter(item => item.action === 'start').at(-1).conversationId;
    const big = (await until(async () => (await r.open()).filter(ask => ask.delivery && ask.conversationId === third), asks => asks.length === 1, 'the big decision', 900))[0];
    assert.match(big.delivery.review, /^复审通过/);
    assert.match(big.why, /改了 11 个文件，超过 10 个/);
    assert.deepEqual(big.limits, { files: 20, lines: 800 });
    assert.equal((await env.get('conversations/' + third + '/turns')).body.some(turn => turn.role === 'accept'), false);
  } finally { await r.close(); }
});

test('统一交付: a task of two conversations is checked once as a whole, reading the reviews, before any merge decision', { timeout: 240_000 }, async () => {
  const checks = [{ verdict: 'ready', summary: '两边都改了', evidence: '读过交回的结果', unconfirmed: '两边连起来没人试过' }];
  const r = await rig({ checks });
  const { env } = r;
  try {
    await r.say('两边一起改，合到 main');
    const starts = await until(() => r.items('did'), value => value.length === 2, 'two starts');
    const ids = starts.map(item => item.conversationId);
    let t = await until(() => r.task(ids[0]), value => value?.conversations.length === 2, 'one task of both');
    assert.deepEqual([...t.conversations].sort(), [...ids].sort());
    // Both handed back: one overall check; it left a part unconfirmed, so no decision yet, and each branch says what it waits for.
    const waiting = await until(r.open, asks => asks.filter(ask => /没确认/.test(ask.asked)).length === 2, 'the unconfirmed cards', 900);
    assert.equal(waiting.filter(ask => ask.delivery).length, 0);
    assert.ok(r.checks() >= 1);
    const prompt = r.llm.requests.find(request => request.prompt.includes(CHECKING)).prompt;
    assert.match(prompt, /不要自己重新评判代码/);
    t = await r.task(ids[0]);
    assert.deepEqual(t.workers.map(w => w.delivery.stageLabel), ['整体核对待补证', '整体核对待补证']);
    assert.match(t.workers[0].delivery.note, /没确认/);
    for (const card of waiting.filter(ask => /没确认/.test(ask.asked))) assert.equal((await env.post('lead/asks/' + card.id, { answer: '我去看' })).status, 200);
    // Checked again, passing: a decision for each branch.
    checks.length = 0;
    assert.equal((await env.post('lead/board', { action: 'verify', id: t.id })).status, 200);
    const decisions = await until(async () => (await r.open()).filter(ask => ask.delivery), asks => asks.length === 2, 'two decisions', 900);
    assert.deepEqual(decisions.map(ask => ask.conversationId).sort(), [...ids].sort());
    t = await r.task(ids[0]);
    assert.deepEqual(t.workers.map(w => w.delivery.stage), ['decide', 'decide']);
    assert.equal(t.phase, 'ask');
  } finally { await r.close(); }
});

test('统一交付: while a review reads the branch\'s worktree nothing closes it under the reviewer, not even its commits found in the target', { timeout: 240_000 }, async () => {
  const r = await rig({ checks: [], branchCheckMs: 300 });
  const { env, git } = r;
  try {
    await r.say('慢复审，合到 main');
    const [started] = await until(() => r.items('did'), value => value.length === 1, 'the start');
    const id = started.conversationId;
    const review = await until(async () => (await r.task(id))?.workers[0]?.delivery?.reviews?.[0], value => value?.state === 'running' && Boolean(value.conversation), 'the review running', 600);
    const job = await r.jobOf(id);
    const work = join(env.project, '.coderfleet-work', job.id);
    // The user merges the branch into main by hand meanwhile: the once-a-minute look leaves it alone while the review runs.
    git('update-ref', 'refs/heads/main', git('rev-parse', job.branch));
    await new Promise(resolve => setTimeout(resolve, 2000));
    assert.equal((await r.jobOf(id)).state, 'open');
    assert.equal(existsSync(work), true);
    // The review stopped: now the facts close it, merged into main.
    const turn = (await env.get('conversations/' + review.conversation + '/turns')).body.at(-1);
    assert.equal((await env.post('turns/' + turn.id + '/cancel')).status, 200);
    const closed = await until(() => r.jobOf(id), value => value?.state === 'merged', 'merged once the review ended', 600);
    assert.equal(closed.mergedInto, 'main');
  } finally { await r.close(); }
});

test('a verified branch-only task finishes without offering a merge or deleting the checkout', {timeout:60000}, async()=>{
  const r=await rig({checks:[]});
  try {
    const before=r.git('rev-parse','main');
    await r.say('只交分支 小改 要复审，分支起点按合到 main 选');
    const [start]=await until(()=>r.items('did'), list=>list.length===1,'started');
    const id=start.conversationId;
    const task=await until(async()=> {
      const task=await r.task(id);
      return task?.state==='done'||(await r.open()).length ? task : null;
    },Boolean,'delivery or question',600);
    assert.equal(task.state,'done');
    assert.equal(r.checks(),1);
    assert.doesNotMatch(r.llm.requests.find(req=>req.prompt.includes(CHECKING)).prompt, /preloaded/);
    assert.deepEqual(await r.open(),[]);
    assert.match(task.workers[0].delivery.stageLabel,/保留分支/);
    assert.equal(r.git('rev-parse','main'),before);
    const job=await r.jobOf(id);
    assert.equal(job.state,'open');
    assert.equal(r.git('show',job.branch+':src/tiny.ts'),'1');
    assert.equal(task.workers[0].delivery.merged,undefined);
    assert.equal(job.owner,undefined,'the checkout is now under user control');
  } finally {await r.close();}
});

test('low-risk branch delivery distinguishes missing evidence from optional review, rechecking retires only the evidence request', {timeout:90000}, async()=>{
  const checks=[{verdict:'ready',summary:'改完',evidence:'读过差异',unconfirmed:'未见测试输出'}];
  const r=await rig({checks});
  try {
    await r.say('只交分支 小改，分支起点按合到 main 选');
    const [card]=await until(r.open,list=>list.length===1,'evidence request',600);
    const t=await r.task(card.conversationId);
    const prompt=r.llm.requests.find(req=>req.prompt.includes(CHECKING)).prompt;
    assert.match(prompt,/"reviewRequired":false/);
    assert.match(prompt,/scopeNote/);
    assert.doesNotMatch(prompt,/没复审到这个版本的/);
    assert.doesNotMatch(card.asked,/合并决定/);
    assert.equal(card.delivery,undefined);
    assert.equal(t.state,'active');
    assert.equal(t.workers[0].delivery.reviews.length,0);
    checks.length=0;
    assert.equal((await r.env.post('lead/board',{action:'verify',id:t.id})).status,200);
    await until(()=>r.task(card.conversationId),task=>task?.state==='done','retained branch',600);
    assert.deepEqual(await r.open(),[]);
    assert.equal(r.checks(),2);
    const recheck=r.llm.requests.filter(req=>req.prompt.includes(CHECKING)).at(-1);
    assert.match(recheck.prompt,/"prior":\{[^}]*未见测试输出/);
    assert.equal((await r.jobOf(card.conversationId)).state,'open');
  } finally {await r.close();}
});

test('我去看 on a missing-proof notice no longer blocks a verified branch after restart', {timeout:90000}, async()=>{
  const checks=[{verdict:'ready',summary:'交回了',evidence:'差异',unconfirmed:'没有测试结果'}];
  const r=await rig({checks});
  try {
    await r.say('只交分支 小改，分支起点按合到 main 选');
    const [card]=await until(r.open,list=>list.length===1,'missing proof',600);
    const t=await r.task(card.conversationId);
    assert.equal((await r.env.post('lead/asks/'+card.id,{answer:'我去看'})).status,200);
    await r.env.restart();
    assert.ok((await r.lead()).waitingList.some(w=>w.id===card.conversationId));
    checks.length=0;
    assert.equal((await r.env.post('lead/board',{action:'verify',id:t.id})).status,200);
    await until(()=>r.task(card.conversationId),task=>task?.state==='done','completed after recovery',300);
    assert.equal((await r.lead()).waitingList.some(w=>w.id===card.conversationId),false);
    assert.equal((await r.jobOf(card.conversationId)).state,'open');
  } finally {await r.close();}
});

test('automatic local delivery starts with evidence from the exact Git candidate, never the checkout or a second review', {timeout:60000},async()=>{
  const r=await rig({checks:[]});
  try {
    await r.say('只交分支 小改，分支起点按合到 main 选');
    const [start]=await until(()=>r.items('did'),list=>list.length===1,'started');
    const id=start.conversationId;
    const t=await until(()=>r.task(id),task=>task?.state==='done','local delivery',600);
    const request=r.llm.requests.find(req=>req.prompt.includes(CHECKING));
    const job=await r.jobOf(id);
    assert.equal(r.checks(),1);
    assert.match(request.prompt,/diff --git a\/src\/tiny.ts b\/src\/tiny.ts/);
    const head=r.git("rev-parse",job.branch);
    assert.ok(request.prompt.includes(head));
    assert.ok(request.prompt.includes(r.git("merge-base","main",head)));
    assert.doesNotMatch(request.prompt,/diff --git a\/research.md/);
    assert.match(t.assessment.evidence,/git diff/);
    assert.equal(t.workers[0].delivery.reviews.length,0);
    assert.equal(t.rounds,1);
    assert.deepEqual(await r.open(),[]);
  } finally { await r.close(); }
});
