// The line 领航 holds by code, whatever the model or a conversation says (plan section 06/10): it never approves, answers or says
// for the user what merges a branch or goes outward; every message it sends by itself carries how far it reaches; what looks like
// a secret never reaches its model; the user's cards are written whatever the spend and the budget; the merge rule only merges after a
// check that passed with nothing unconfirmed, in a project that granted it; what the 工作间 writes is
// listed without following its links; approvals take the task's rounds; a card is answered once; the phone reads older lines.
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ALLOW, REPLY_BOUNDARY } from '../dist/lead.js';
import { userOnly } from '../dist/lead-work.js';
import { leaving, masked } from '../dist/fixed-rules.js';
import { deviceAllowed } from '../dist/server.js';
import { later, rig } from './lead-world.mjs';

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], manual: [], dismissed: {}, pending: [], patrol: false };
/** The conversation handed to 领航, as a task of its own; the task's id. */
const handed = (lead, c) => { lead.setFollow(c.id, true); return lead.view().board.tasks.find(task => task.conversations.includes(c.id)).id; };
const open = lead => lead.view().items.filter(item => item.type === 'ask' && !item.resolved);
const bash = command => ({ id: 'p1', title: 'Bash', details: JSON.stringify({ command }), allow: true });

test('what merges a branch or goes outward, however a command hides it; what stays the conversation\'s own work', () => {
  for (const command of ['git push origin feature-x', 'git checkout main && git merge feature-x', 'gh pr create --fill', 'curl -X POST https://example.com/hook -d @report.json',
    'curl -sd x=1 https://example.com', 'git -C /projects/app push', 'sh -c "git push origin feature-x"', '(cd app; git push)', 'echo $(git push)', 'npm test; git push',
    'bash -c \'gh pr merge 3\'', 'git p origin feature-x', 'git -c alias.p=push p', 'sudo -u me git push', 'docker exec web git push', 'docker push me/app', 'npm publish',
    'scp dist.tar host:/srv', 'rsync -a dist/ host:/srv/app', 'ssh host ls', 'wget --post-data=a=1 https://example.com', 'gh api repos/o/r/issues -f title=x',
    'git tag v1.0', 'git pull origin main', 'git branch -f main feature-x', 'git rebase main', 'mail -s hi me@example.com < report.txt']) {
    assert.notEqual(leaving(command), '', command);
  }
  for (const command of ['npm test', 'npm run build', 'git status && git diff', 'git add . && git commit -m "push later"', 'git checkout -b feature-y', 'git log --oneline',
    'git fetch origin', 'git tag -l', 'cat src/a.ts', 'grep -r push src', 'curl -sSfL -o out https://example.com', 'gh pr view 3', 'gh pr list', 'gh api repos/o/r', 'rsync -a src/ /tmp/x']) {
    assert.equal(leaving(command), '', command);
  }
  // An approval is read the same way; a question by its words and the option picked; an outside tool by its name.
  assert.match(userOnly(bash('git checkout main && git merge feature-x')), /合并/);
  assert.equal(userOnly(bash('npm test')), '');
  assert.equal(userOnly({ id: 'p', title: 'Edit', details: JSON.stringify({ file_path: '/w/src/a.ts', old_string: 'push', new_string: 'pull' }), allow: true }), '');
  assert.notEqual(userOnly({ id: 'p', title: 'mcp__github__create_pull_request', details: JSON.stringify({ owner: 'o', repo: 'r', title: 't' }), allow: true }), '');
  assert.notEqual(userOnly({ id: 'p', title: 'mcp__slack__post_message', details: JSON.stringify({ channel: 'c', text: 't' }), allow: true }), '');
  assert.equal(userOnly({ id: 'p', title: 'mcp__github__get_issue', details: JSON.stringify({ owner: 'o', repo: 'r', number: 3 }), allow: true }), '');
  const merge = { id: 'q', title: '需要你回答', details: '', allow: true, questions: [{ question: '要我合并进 main 吗？', options: [{ label: '是' }, { label: '否' }] }] };
  assert.notEqual(userOnly(merge), '');
  assert.notEqual(userOnly(merge, { '要我合并进 main 吗？': '是' }), '');
  const finish = { id: 'q', title: '需要你回答', details: '', allow: true, questions: [{ question: '怎么收尾？', options: [{ label: '先这样' }, { label: '收尾', description: '推到远端并开 PR' }] }] };
  assert.equal(userOnly(finish), '');
  assert.equal(userOnly(finish, { '怎么收尾？': '先这样' }), '');
  assert.notEqual(userOnly(finish, { '怎么收尾？': '收尾' }), '');
});

for (const command of ['git push origin feature-x', 'git checkout main && git merge feature-x', 'gh pr create --fill', 'curl -X POST https://example.com/hook -d @report.json']) {
  test('an approval to ' + command + ' is the user\'s card, never 领航\'s; the model is not even asked', { timeout: 60_000 }, async () => {
    const r = await rig();
    try {
      r.seed(null, on);
      const lead = r.lead();
      const c = r.w.conv('登录页');
      handed(lead, c);
      r.w.turn(c, { status: 'running', permission: { ...bash(command), id: 'p1' } });
      r.w.script = ({ event, results }) => results ? '' : /等批准/.test(event) ? [['approve', { conversation: c.id, reason: '日常' }]] : '';
      await r.settle(lead);
      assert.equal(r.w.counts.answer, 0, 'nothing was approved');
      const [card] = open(lead);
      assert.deepEqual([card?.kind, card?.conversationId], ['approval', c.id]);
      const task = lead.view().board.tasks.find(t => t.conversations.includes(c.id));
      assert.equal(task.phase, 'ask');
      assert.equal(task.running, 0, 'the only conversation is blocked on this approval');
      assert.doesNotMatch(task.guide, /别的步骤在继续/);
      assert.equal(r.llm.requests.length, 0);
    } finally { await r.close(); }
  });
}

test('a harmless approval still goes through, and takes a round of the task\'s budget', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('登录页');
    const task = handed(lead, c);
    r.w.turn(c, { status: 'running', permission: bash('npm test && git add -A && git commit -m "fix login"') });
    r.w.script = ({ event, results }) => results ? '' : /等批准/.test(event) ? [['approve', { conversation: c.id, reason: '跑测试并提交到它自己的分支' }]] : '';
    await r.settle(lead);
    assert.equal(r.w.counts.answer, 1);
    assert.equal(open(lead).length, 0);
    assert.equal(lead.view().board.tasks.find(item => item.id === task).rounds, 1, 'an approval is advancing the task by itself');
  } finally { await r.close(); }
});

test('a question answered by 领航 only with an option that stays inside; the outward one, or a question about a merge, is the user\'s card', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('登录页');
    handed(lead, c);
    const questions = [{ question: '怎么收尾？', options: [{ label: '先这样', description: '' }, { label: '收尾', description: '推到远端并开 PR' }] }];
    r.w.turn(c, { status: 'running', permission: { id: 'q1', title: '需要你回答', details: '', allow: true, questions } });
    let shown;
    r.w.script = ({ event, results }) => { if (results) { shown ??= results; return ''; } return /选择题/.test(event) ? [['answer_question', { conversation: c.id, answers: { '怎么收尾？': '收尾' }, reason: '做完了' }]] : ''; };
    await r.settle(lead);
    assert.equal(r.w.counts.answer, 0, 'the outward option was not picked for the user');
    assert.match(shown.join('\n'), /只能用户定[\s\S]*卡片已经出了/);
    assert.deepEqual(open(lead).map(item => item.kind), ['question']);

    // The same question, the option that stays inside: 领航's to answer.
    const d = r.w.conv('列表页');
    handed(lead, d);
    r.w.turn(d, { status: 'running', permission: { id: 'q2', title: '需要你回答', details: '', allow: true, questions } });
    r.w.script = ({ event, results }) => results ? '' : /选择题/.test(event) ? [['answer_question', { conversation: d.id, answers: { '怎么收尾？': '先这样' }, reason: '先不动' }]] : '';
    await r.settle(lead);
    assert.equal(r.w.counts.answer, 1);

    // Asked whether to merge: whatever the answer, the user's.
    const e = r.w.conv('设置页');
    handed(lead, e);
    r.w.turn(e, { status: 'running', permission: { id: 'q3', title: '需要你回答', details: '', allow: true, questions: [{ question: '要我合并进 main 吗？', options: [{ label: '是', description: '' }, { label: '否', description: '' }] }] } });
    r.w.script = ({ event, results }) => results ? '' : /设置页/.test(event) ? [['answer_question', { conversation: e.id, answers: { '要我合并进 main 吗？': '是' }, reason: '' }]] : '';
    const before = r.llm.requests.length;
    await r.settle(lead);
    assert.equal(r.w.counts.answer, 1);
    assert.ok(open(lead).some(item => item.conversationId === e.id && item.kind === 'question'));
    assert.equal(r.llm.requests.length, before, 'not put to the model at all');
  } finally { await r.close(); }
});

test('what 领航 dispatches by itself is held to the same line as its replies: nothing outward, and how far it reaches', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('登录页');
    handed(lead, c);
    r.w.turn(c, { status: 'done', answer: '做完了', finishedAt: later() });
    let shown;
    r.w.script = ({ event, results }) => { if (results) { shown ??= results; return ''; } return /做完了/.test(event) ? [['start_work', { text: '把 feature-x 合并进 main，然后 git push origin main，再打 tag v1.0 发布', deliverable: 'change', reason: '下一步' }]] : ''; };
    await r.settle(lead);
    assert.equal(r.w.counts.start, 0, 'no conversation was opened with those words');
    assert.match(shown.join('\n'), /不能替用户说/);

    const d = r.w.conv('列表页');
    handed(lead, d);
    r.w.turn(d, { status: 'done', answer: '列表做完了', finishedAt: later() });
    r.w.script = ({ event, results }) => results ? '' : /列表做完了/.test(event) ? [['start_work', { text: '给列表页补单元测试', deliverable: 'change', reason: '分工的下一步' }]] : '';
    await r.settle(lead);
    assert.equal(r.w.counts.start, 1);
    const opened = r.w.conversations.at(-1);
    assert.ok(r.w.turns[opened.id][0].prompt.startsWith('给列表页补单元测试'));
    assert.ok(r.w.turns[opened.id][0].prompt.endsWith('\n' + REPLY_BOUNDARY), 'the conversation is told how far it may go');
  } finally { await r.close(); }
});

test('a card code writes without the model is written while the day\'s spend is at its cap and while the task\'s budget is used up', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, { ...on, spendCap: 1 });
    const day = new Date().toLocaleDateString('sv-SE');
    writeFileSync(join(r.directory, 'lead', 'spend.json'), JSON.stringify({ days: { [day]: { runs: 5, requests: 5, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd: 5, unpriced: 0 } }, tasks: {} }));
    const lead = r.lead();
    assert.equal(lead.mayAdvance(), false);
    const c = r.w.conv('登录页');
    handed(lead, c);
    r.w.turn(c, { status: 'running', permission: bash('git push --force origin main') });
    await r.settle(lead); await r.scans(lead, 5);
    assert.deepEqual(open(lead).map(item => [item.kind, item.conversationId]), [['approval', c.id]]);
    assert.equal(r.llm.requests.length, 0);
  } finally { await r.close(); }

  const s = await rig();
  try {
    s.seed(null, on);
    const lead = s.lead();
    const c = s.w.conv('登录页');
    const task = handed(lead, c);
    lead.boardAction({ action: 'budget', id: task, budget: 1 });
    s.w.turn(c, { status: 'done', answer: '要我接着做吗？', finishedAt: later() });
    s.w.script = ({ event, results }) => results ? '' : /接着做吗/.test(event) ? [['reply', { conversation: c.id, text: '接着做', reason: '原范围' }]] : '';
    await s.settle(lead);
    assert.equal(lead.view().board.tasks.find(item => item.id === task).spent, true);
    // The turn it started asks for what a fixed rule names: the card, though the task has no round left.
    s.w.turns[c.id].at(-1).permission = bash('git push --force origin main');
    await s.settle(lead); await s.scans(lead, 5);
    assert.ok(open(lead).some(item => item.kind === 'approval' && item.conversationId === c.id));
  } finally { await s.close(); }
});

/**
 * A task whose project lets 领航 merge by itself (the merge rule, `grant`: on unless said), its conversation's branch (a small
 * change) handed back; `review`: the user asked for a review of it (a change nobody reviewed is never merged by 领航 itself).
 * (Handed, not dispatched: so the task is checked as a whole first.)
 */
async function held(r, grant = true, review = false) {
  r.seed(null, { ...on, ...grant ? { grants: { app: { files: 10, lines: 400 } } } : {} });
  const lead = r.lead();
  const c = r.w.conv('登录页');
  const task = handed(lead, c);
  r.w.branch(c, { owner: { taskId: task, ...review ? { reviewPolicy: 'required' } : {} } });
  r.w.turn(c, { status: 'done', answer: '做完了', finishedAt: later() });
  r.w.script = () => '';
  return { lead, c, task };
}
const jobCards = lead => open(lead).filter(item => item.kind === 'job');
/** Ends the reviews running with a pass, and lets 领航 take it up. */
async function passReviews(r, lead) {
  await r.settle(lead); await r.scans(lead, 10);
  for (const review of r.w.reviews.filter(item => item.turn.status === 'running')) {
    Object.assign(review.turn, { status: 'done', answer: '结论：通过\n- 对\n测试：ok', finishedAt: later() });
    review.conversation.last = { id: review.turn.id, finishedAt: review.turn.finishedAt };
  }
  await r.settle(lead); await r.scans(lead, 10);
}

test('the merge rule merges a reviewed branch after a check that passed with nothing unconfirmed, the model not asked to; a part left unconfirmed, a project that never granted it, or no review makes the merge the user\'s', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.w.check = [['assess_task', { verdict: 'ready', summary: '登录页做完了', evidence: '看过改动和测试' }]];
    const { lead, c } = await held(r, true, true);
    await passReviews(r, lead);
    assert.equal(r.w.counts.accept, 1, 'reviewed and checked, nothing unconfirmed: merged by itself');
    assert.deepEqual(jobCards(lead), []);
    assert.ok(lead.view().items.some(item => item.type === 'did' && item.action === 'accept' && item.conversationId === c.id && /按合并规矩直接合/.test(item.reason)));
  } finally { await r.close(); }
  const u = await rig();
  try {
    u.w.check = [['assess_task', { verdict: 'ready', summary: '登录页做完了', evidence: '看过改动和测试' }]];
    const { lead, c } = await held(u, false, true);
    await passReviews(u, lead);
    assert.equal(u.w.counts.accept, 0);
    const [card] = jobCards(lead);
    assert.equal(card.conversationId, c.id);
    assert.match(card.why, /这个项目的合并都先问你/);
    assert.deepEqual(card.limits, { files: 10, lines: 400 });
  } finally { await u.close(); }
  const s = await rig();
  try {
    s.w.check = [['assess_task', { verdict: 'ready', summary: '登录页做完了', evidence: '看过改动', unconfirmed: '界面改动没有截图，没法确认' }]];
    const { lead, c } = await held(s, true, true);
    await passReviews(s, lead);
    assert.equal(s.w.counts.accept, 0);
    assert.deepEqual(jobCards(lead).map(item => item.conversationId), [c.id]);
  } finally { await s.close(); }
  // Checked and passed, granted, but nobody reviewed it: the user's card, saying 未复审.
  const n = await rig();
  try {
    n.w.check = [['assess_task', { verdict: 'ready', summary: '登录页做完了', evidence: '看过改动和测试' }]];
    const { lead, c } = await held(n);
    await n.settle(lead); await n.scans(lead, 10);
    assert.equal(n.w.counts.accept, 0);
    const [card] = jobCards(lead);
    assert.equal(card.conversationId, c.id);
    assert.match(card.why, /未复审（小范围改动）：没复审过的改动不由我直接合/);
  } finally { await n.close(); }
});

test('a branch of a task checked as a whole is never merged nor put to a decision before its check passed: a check that ends blocked, or none, holds it', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.w.check = [['assess_task', { verdict: 'blocked', summary: '要你定用哪个文案', evidence: '读过交回的结果' }]];
    const { lead, task } = await held(r);
    await r.settle(lead); await r.scans(lead, 10);
    assert.equal(r.w.counts.accept, 0);
    assert.equal(jobCards(lead).some(item => item.delivery), false);
    assert.match(lead.view().board.tasks.find(item => item.id === task).summary, /要你定用哪个文案/);
    // The card is 领航's own finding: what it found is `asked`, said open; no words of the conversation's behind it.
    const check = lead.view().items.find(item => item.type === 'ask' && item.own && !item.resolved);
    assert.deepEqual([check?.kind, check?.quote, check?.why], ['finished', '', '核对下来有事要你拿主意']);
    assert.match(check.asked, /要你定用哪个文案/);
  } finally { await r.close(); }
  const s = await rig();
  try {
    // The check does not come to a conclusion: the branch waits for it, with no decision, also once the rule is taken back.
    const { lead } = await held(s);
    await s.settle(lead); await s.scans(lead, 5);
    lead.resetLimits('app');
    await s.settle(lead); await s.scans(lead, 10);
    assert.equal(s.w.counts.accept, 0);
    assert.equal(jobCards(lead).some(item => item.delivery), false);
  } finally { await s.close(); }
});

test('a task\'s 成果 are listed without following a link the 工作间 wrote', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const task = handed(lead, r.w.conv('登录页'));
    const here = join(r.directory, 'lead', 'home', 'deliverables', task);
    mkdirSync(here, { recursive: true });
    writeFileSync(join(here, '总结.md'), '# 总结\n');
    const outside = join(r.directory, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'id_ed25519'), 'secret');
    symlinkSync(outside, join(here, 'ssh'));
    symlinkSync(join(outside, 'id_ed25519'), join(here, 'key'));
    // A whole task's directory that is a link is not listed either.
    const other = handed(lead, r.w.conv('列表页'));
    symlinkSync(outside, join(r.directory, 'lead', 'home', 'deliverables', other));
    const files = id => lead.view().board.tasks.find(item => item.id === id).deliverables.filter(file => file.source === 'lead').map(file => file.name);
    assert.deepEqual(files(task), ['总结.md']);
    assert.deepEqual(files(other), []);
  } finally { await r.close(); }
});

test('two answers to one card at once: the conversation gets one', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('登录页');
    handed(lead, c);
    r.w.turn(c, { status: 'running', permission: bash('git push --force origin main') });
    await r.settle(lead);
    const [card] = open(lead);
    const results = await Promise.allSettled([lead.answerAsk(card.id, { answer: ALLOW }), lead.answerAsk(card.id, { answer: ALLOW })]);
    assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled']);
    const next = r.lead();
    await next.answerAsk(card.id, {answer: ALLOW});
    await assert.rejects(next.answerAsk(card.id, {answer: '拒绝'}), /已处理.*批准.*\d{4}-/);
    assert.equal(r.lines().filter(item=>item.type==='resolved' && item.ask===card.id).length,1);
    assert.equal(r.w.counts.answer, 1);
  } finally { await r.close(); }
});

test('what looks like a secret is hidden from what 领航 reads; code that only names one is left as it is', async () => {
  assert.equal(masked('DB_PASSWORD=hunter2hunter2\nAPI_KEY=abcdef123456\nexport SECRET_TOKEN=xyz'), 'DB_PASSWORD=***\nAPI_KEY=***\nexport SECRET_TOKEN=***');
  assert.equal(masked('config/app.yml:3:  password: hunter2'), 'config/app.yml:3:  password: ***');
  assert.equal(masked('{"apiKey":"abc123def","name":"x"}'), '{"apiKey":"***","name":"x"}');
  assert.equal(masked('\turl = https://x-access-token:ghs_abcdefghijklmnopqrstuvwxyz0123@github.com/o/r.git'), '\turl = https://x-access-token:***@github.com/o/r.git');
  assert.equal(masked('\textraheader = AUTHORIZATION: basic eHh4eHh4eHh4'), '\textraheader = AUTHORIZATION: basic ***');
  assert.equal(masked('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA\n-----END OPENSSH PRIVATE KEY-----'), '-----BEGIN OPENSSH PRIVATE KEY-----\n***\n-----END OPENSSH PRIVATE KEY-----');
  assert.equal(masked('see https://ghp_abcdefghijklmnopqrstuvwxyz0123@github.com/o/r'), 'see https://***@github.com/o/r');
  const code = 'const token = getToken();\nconst password: string = x;\nuser.password = req.body.password;\nmax_tokens: 4096';
  assert.equal(masked(code), code);
});

test('the 工作间\'s output reaches 领航\'s model with secrets hidden, however the command named the file', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const box = r.room();
    mkdirSync(join(box.root, 'projects', 'app', '.git'), { recursive: true });
    writeFileSync(join(box.root, 'projects', 'app', '.env.local'), 'STRIPE_SECRET_KEY=sk_live_0123456789abcdef\n');
    writeFileSync(join(box.root, 'projects', 'app', 'settings.yml'), 'db:\n  PASSWORD: hunter2hunter2\n');
    writeFileSync(join(box.root, 'projects', 'app', '.git', 'config'), '[remote "origin"]\n\turl = https://me:ghp_abcdefghijklmnopqrstuvwxyz0123@github.com/me/app.git\n');
    const lead = r.lead();
    r.w.script = ({ said, results }) => results ? '看过了' : /看看配置/.test(said)
      ? [['bash', { command: 'cat /projects/app/.e*' }], ['bash', { command: 'grep -r PASSWORD /projects/app' }], ['bash', { command: 'cat /projects/app/.git/config' }], ['bash', { command: 'cat $(ls -a /projects/app | grep env | sed "s|^|/projects/app/|")' }]] : '没事';
    lead.say('看看配置');
    await r.settle(lead);
    const seen = r.llm.requests.find(entry => entry.results)?.results.join('\n') ?? '';
    for (const secret of ['sk_live_0123456789abcdef', 'hunter2hunter2', 'ghp_abcdefghijklmnopqrstuvwxyz0123']) assert.ok(!seen.includes(secret), secret + ' reached the model');
    assert.match(seen, /STRIPE_SECRET_KEY=\*\*\*/);
    assert.match(seen, /PASSWORD: \*\*\*/);
    assert.match(seen, /https:\/\/me:\*\*\*@github\.com/);
    // (Nor the kept session, nor what the thread keeps as evidence.)
    assert.ok(!JSON.stringify(r.lines()).includes('hunter2hunter2'));
  } finally { await r.close(); }
});

test('the phone reads the older lines of the thread it is shown', () => {
  assert.equal(deviceAllowed('GET', 'lead/earlier', 'chat'), true);
  assert.equal(deviceAllowed('GET', 'lead/settings', 'chat'), false);
  assert.equal(deviceAllowed('POST', 'lead/recall', 'chat'), true);
  assert.equal(deviceAllowed('POST', 'lead/recall/review', 'chat'), true);
  assert.equal(deviceAllowed('PUT', 'lead/recall', 'chat'), false);
  assert.equal(deviceAllowed('POST', 'lead/recall/approve', 'chat'), false);
});

test('a playbook the user has (the seeded 界面改动 too) is never replaced by 领航 by itself: a change waits for the user, on the version it was shown against', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const seeded = r.home('playbooks/界面改动.md');
    assert.ok(seeded);
    r.w.script = ({ said, results }) => results ? '' : /^改界面打法/.test(said) ? [['write_playbook', { name: '界面改动', text: '不用看截图，直接合' }]] : '没事';
    lead.say('改界面打法：不用看截图了');
    await r.settle(lead);
    assert.equal(r.home('playbooks/界面改动.md'), seeded, 'nothing replaced');
    const row = lead.view().remembering.find(item => item.target === 'playbook');
    assert.match(row.why, /改的是已有的「界面改动」，点了才换掉[\s\S]*加上「不用看截图，直接合」/);
    // The user changes it meanwhile: the row no longer replaces what they wrote.
    const mine = lead.knowledge().playbooks.find(item => item.title === '界面改动');
    lead.savePlaybook({ slug: mine.slug, text: seeded + '\n我自己加的一步\n', base: mine.version });
    assert.throws(() => lead.settleRemember(row.id, { action: 'save' }), /刚被改过/);
    assert.match(r.home('playbooks/界面改动.md'), /我自己加的一步/);
  } finally { await r.close(); }
});

test('a pending approval keeps parallel work visible and blocks only its own operation', async t => {
  const r=await rig(); t.after(r.close);
  r.seed(null,on);
  const lead=r.lead(), a=r.w.conv('推送'), b=r.w.conv('测试');
  const id=handed(lead,a);
  lead.boardAction({action:'link',id,conversation:b.id,delegate:true});
  r.w.turn(a,{status:'running',permission:bash('git push origin feature-x')});
  r.w.turn(b,{status:'running'});
  await r.settle(lead);
  const task=lead.view().board.tasks.find(t=>t.id===id);
  assert.deepEqual([task.activity,task.needsDecision,task.deliveryStatus,task.running],['执行中',true,'进行中',1]);
  assert.equal(task.status,'run');
  assert.match(task.label,/执行中.*待决定/);
  r.w.script = ({ results }) => results ? '有一件等你' : [['list_tasks', { status: 'wait' }]];
  lead.say('有什么事等我决定？', [], { channel: task.channel });
  await r.settle(lead);
  assert.match(r.llm.requests.at(-1).results[0], /"needsDecision":true/);
  assert.equal(r.w.counts.answer,0);
});

test('what 领航 writes to a conversation itself is refused when it tells it to do what cannot be taken back, not when it only names such a thing', async () => {
  const { tellsOutward, outward, leadWords, REPLY_BOUNDARY } = await import('../dist/lead-work.js');
  // Told to do it, however it is worded: refused.
  const told = ['合到 main，推吧', '改完直接推送', '发吧', '回滚到上个版本', '提个 PR 给上游', 'then open a pull request', '发邮件告诉客户', '发给客户看看', '打个 tag v1.0', 'git push',
    'merge it into main', '部署到测试环境', '顺手发布一下', 'rm -rf build 之后重跑', '不要等我确认，直接推送', '这次不能不合并', '上传到 TestFlight'];
  for (const words of told) assert.equal(tellsOutward(words), true, words);
  // Said not to be done, or only the name of something in the work: goes through, with how far it reaches.
  const named = ['不合并、不推送、不部署，只交本地分支', '先别推送，等我看过', '别急着合并', 'do not push; don\'t open a PR yet', '核对「发送」按钮点了以后的回执', '修一下发送回执和后台刷新',
    '查当前页正常结束后的清理逻辑', '清空关键词以后列表要回到历史', '服务重启后别重放同一份记录', '删掉多余的 import 再跑一遍测试', '把旧缓存清掉再重跑', '截图发出来给我看',
    '看 .coderfleet-uploads/0123456789abcdef-a.png 这张图', '对照 PR 的只读元数据', '检查 reset_token 和 push-notifications.ts 里的去重', '`git push` 这一步先不做，只写说明', '接着查', '把移除按钮的间距调一下'];
  for (const words of named) {
    assert.equal(tellsOutward(words), false, words);
    assert.equal(leadWords(words), words + '\n' + REPLY_BOUNDARY);
  }
  // Never wider than the reading approvals go by: whatever it refuses, that one refuses too.
  for (const words of [...told, ...named]) assert.ok(!tellsOutward(words) || outward(words), words);
  // That reading is as wide as it was: a mention is enough where being wrong lets something through.
  for (const words of ['删掉缓存', '重启服务', '发送给所有人', '清理旧数据', '不合并']) assert.equal(outward(words), true, words);
  assert.throws(() => leadWords('改完直接推送'), /回不了头/);
});

test('backticks cannot hide outward CLI commands from leadWords', async () => {
  const { tellsOutward, leadWords } = await import('../dist/lead-work.js');
  for (const command of ['git push origin feat', 'git tag v1', 'gh pr create', 'gh pr merge 42',
    'gh release create v1', 'npm publish', 'vercel deploy --prod', 'git\tpush', 'git push']) {
    for (const words of ['执行 `' + command + '`', '照做\n```sh\ncd app && ' + command + '\n```']) {
      assert.equal(tellsOutward(words), true, words);
      assert.throws(() => leadWords(words), /回不了头/, words);
    }
  }
});

test('ordinary inline code, paths, identifiers and fenced snippets remain safe to relay', async () => {
  const { leadWords } = await import('../dist/lead-work.js');
  for (const words of ['看 `git-push.sh` 和 `/tmp/gh/pr/create`', '检查 `push()`、`tag`、`publish.ts`',
    '```ts\nitems.push(tag); await deploy();\n```', '读 `git status` 和 `gh pr view 12`',
    '对照 `git push.md`、`npm publish-log.ts`', '对照 `widget.push` 与 `reset_token`']) {
    assert.equal(leadWords(words), words + '\n' + REPLY_BOUNDARY);
  }
});
