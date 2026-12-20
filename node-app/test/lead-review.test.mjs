// 复审归任务: the independent review of a branch 领航 dispatched is a step of its task, arranged by the backend's rule when the
// branch is handed back (the user asked for one, or the change is risky), done by a new read-only conversation, on an account
// other than the author's where there is one; once per version (start_work `review_of` is the only other way, and is refused
// for a version reviewed or under review); its verdict bound to the version it looked at, void when the reviewer changed the
// branch; 要改 goes back to the author through the task's session, 通过 lets the merge rule take a risky change in. The backend
// is the in-memory stand-in (lead-world.mjs).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { handBack, reviewRefusal, reviewStep, reviewVerdict } from '../dist/lead-review.js';
import { reviewerPick } from '../dist/lead-work.js';
import { later, rig } from './lead-world.mjs';

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const asks = lead => lead.view().items.filter(item => item.type === 'ask' && !item.resolved);
const sized = (files, lines) => ({ files: Array.from({ length: files }, (_, index) => ({ path: 'src/f' + index + '.ts', status: 'modified', added: 1, removed: 0 })), added: lines, removed: 0 });

/** A rig with 领航 on, and a branch of its own handed back with `changes` (`owner` overrides what start_work was told). */
async function branchRig({ changes = sized(6, 60), owner = {}, accounts } = {}) {
  const r = await rig({ delegated: true });
  r.seed(null, on);
  if (accounts) r.w.accounts = accounts;
  const lead = r.lead();
  const c = r.w.conv('统一时区');
  r.w.branch(c, { owner: { taskId: 'task', ...owner } });
  (r.w.changes ??= {})[c.id] = changes;
  r.w.turn(c, { status: 'done', answer: '做完了', createdAt: new Date(Date.now() - 5000).toISOString(), finishedAt: later() });
  const reviews = () => JSON.parse(readFileSync(join(r.directory, 'lead', 'board.json'), 'utf8')).tasks.find(t => t.conversations.includes(c.id))?.branchReviews?.[c.id] ?? [];
  /** Ends the running review turns with `answer` (and before that, `before` runs: a test changes the branch as the reviewer). */
  const finish = async (answer, before = () => {}) => {
    before();
    for (const review of r.w.reviews.filter(item => item.turn.status === 'running')) {
      Object.assign(review.turn, { status: 'done', answer, finishedAt: later() });
      review.conversation.last = { id: review.turn.id, finishedAt: review.turn.finishedAt };
    }
    await r.scans(lead, 15);
  };
  return { r, lead, c, reviews, finish };
}

test('a risky branch handed back is reviewed by the rule: a new read-only conversation of its own, on another account, bound to the version', { timeout: 60_000 }, async () => {
  const accounts = [{ name: 'a', type: 'claude', used: 0 }, { name: 'b', type: 'codex', used: 10 }];
  const { r, lead, c, reviews, finish } = await branchRig({ accounts });
  try {
    r.w.script = () => [['nothing', {}]];
    await r.scans(lead, 15);
    assert.equal(r.w.counts.review, 1, 'arranged once by the rule');
    const [opened] = r.w.reviews;
    assert.equal(opened.author, c.id);
    assert.equal(opened.account, 'b', 'not the author\'s account where the project has another');
    assert.match(opened.prompt, /^请复审另一个 AI 在这个目录里做的改动：\/w\/jc\d+（git 分支 cf\/jc\d+）/);
    assert.match(opened.prompt, /`git diff b0`/);
    assert.match(opened.prompt, /结论：通过/);
    const [kept] = reviews();
    assert.deepEqual([kept.state, kept.by, kept.account, kept.conversation, kept.tree], ['running', 'rule', 'b', opened.conversation.id, 'tree']);
    // The reviewer's conversation is no conversation of the task, and the task is at work meanwhile.
    const task = lead.view().board.tasks.find(t => t.conversations.includes(c.id));
    assert.equal(task.conversations.includes(opened.conversation.id), false);
    assert.equal(task.phase, 'work');
    // Nothing to merge before its verdict.
    assert.equal(asks(lead).filter(ask => ask.delivery).length, 0);
    // Seen again (the loop looks every second, or after a restart): still one review.
    await r.scans(r.lead(), 15);
    assert.equal(r.w.counts.review, 1);

    // Its verdict: passed, for that version; a line of the task's record.
    await finish('看过了。\n结论：通过\n- 对得上\n测试：npm test 3 passed');
    assert.deepEqual(reviews().map(item => [item.state, item.tests]), [['pass', 'npm test 3 passed']]);
    const after = lead.view().board.tasks.find(t => t.conversations.includes(c.id));
    assert.ok(after.history.some(note => /^复审通过（版本 hk/.test(note.text)));
  } finally { await r.close(); }
});

test('none for a small change, none when the user said no review: the merge card says 未复审 and why; a risky one said so stays the user\'s', { timeout: 60_000 }, async () => {
  const small = await branchRig({ changes: sized(1, 5) });
  try {
    small.r.w.script = () => [['nothing', {}]];
    await small.r.scans(small.lead, 20);
    assert.equal(small.r.w.counts.review, 0);
    assert.deepEqual(small.reviews(), []);
  } finally { await small.r.close(); }

  const skip = await branchRig({ owner: { reviewPolicy: 'skip' } });
  try {
    skip.r.w.script = () => [['nothing', {}]];
    await skip.r.scans(skip.lead, 25);
    assert.equal(skip.r.w.counts.review, 0, 'the user said no review: none');
    const [card] = asks(skip.lead).filter(ask => ask.delivery);
    assert.equal(card.delivery.review, '未复审（你说这次不用复审）');
    assert.match(card.why, /你说这次不用复审，可改动较大/);
    assert.equal(skip.r.w.counts.accept, 0, 'a risky change nobody reviewed is the user\'s to let in');
  } finally { await skip.r.close(); }
});

test('one review per version: review_of is refused while it runs and once it gave its verdict; a new version is reviewed again by the rule', { timeout: 60_000 }, async () => {
  const { r, lead, c, reviews, finish } = await branchRig();
  try {
    const results = [];
    let ask = false;
    r.w.script = ({ event, results: back }) => {
      if (back) { results.push(back[0]); return ''; }
      return ask && /在独立分支上做的活/.test(event) ? [['start_work', { text: '再复审一次', review_of: c.id }]] : [['nothing', {}]];
    };
    await r.scans(lead, 15);
    assert.equal(r.w.counts.review, 1);
    // Asked for while it runs: refused.
    ask = true;
    await finish('结论：要改\n- src/f1.ts 少了时区\n测试：npm test 1 failed', () => {});
    assert.deepEqual(reviews().map(item => item.state), ['changes']);
    assert.ok(results.some(text => /已经复审过了（结论：复审要改）/.test(text)), JSON.stringify(results));
    assert.equal(r.w.counts.review, 1);
    // The refusal itself, as both the rule and review_of read it.
    assert.match(reviewRefusal(reviews(), { head: reviews()[0].head, tree: 'tree' }), /同一个版本只复审一次/);
    assert.match(reviewRefusal([{ ...reviews()[0], state: 'running' }], { head: reviews()[0].head, tree: 'tree' }), /正在复审/);
    assert.equal(reviewRefusal([{ ...reviews()[0], state: 'failed' }], { head: reviews()[0].head, tree: 'tree' }), '');

    // The author hands back a new version: the rule reviews it again.
    ask = false;
    r.w.changes[c.id] = sized(7, 70);
    r.w.turn(c, { status: 'done', answer: '改好了', finishedAt: later() });
    await r.scans(lead, 20);
    assert.equal(r.w.counts.review, 2);
    assert.deepEqual(reviews().map(item => item.state), ['changes', 'running']);
    const followUp = r.w.reviews[1].prompt;
    assert.ok(followUp.includes('git diff ' + reviews()[0].tree));
    assert.match(followUp, /src\/f1.ts 少了时区/);
    assert.match(followUp, /上轮.*回归/);
  } finally { await r.close(); }
});

test('要改: the task\'s session is told to hand the reasons back to the author; no merge decision for that version', { timeout: 60_000 }, async () => {
  const { r, lead, c, finish } = await branchRig();
  try {
    const told = [];
    r.w.script = ({ event, results }) => {
      if (results) return '';
      if (/结论是要改/.test(event)) { told.push(event); return [['reply', { conversation: c.id, text: '复审说：src/f1.ts 少了时区，补上', reason: '复审要改' }]]; }
      return [['nothing', {}]];
    };
    await r.scans(lead, 15);
    await finish('看了 diff。\n结论：要改\n- src/f1.ts 少了时区\n测试：npm test 1 failed');
    assert.equal(told.length, 1);
    assert.match(told[0], /复审的理由：结论：要改\n- src\/f1\.ts 少了时区/);
    assert.equal(r.w.counts.send, 1, 'the reasons went back to the author');
    assert.equal(asks(lead).filter(ask => ask.delivery).length, 0);
  } finally { await r.close(); }
});

test('handing back the same rejected version stops even at the budget limit; a moved branch voids the repair card', async () => {
  const { r, lead, c, finish } = await branchRig();
  try {
    const task = lead.view().board.tasks.find(t => t.conversations.includes(c.id));
    lead.boardAction({ action: 'budget', id: task.id, budget: 1 });
    r.w.script = ({ event, results }) => results ? '' : /结论是要改/.test(event)
      ? [['reply', { conversation: c.id, text: '核实跨日刷新', reason: '复审要改' }]] : [['nothing', {}]];
    await r.scans(lead, 15);
    await finish('结论：要改\n- 跨日刷新有问题');
    const turn = r.w.turns[c.id].at(-1);
    Object.assign(turn, { status: 'done', answer: '没改', finishedAt: later() });
    c.last = { id: turn.id, finishedAt: turn.finishedAt };
    c.status = 'done';
    await r.scans(lead, 15);
    assert.deepEqual(asks(lead).map(card => card.kind), ['job']);
    const [card] = asks(lead);
    assert.match(card.asked, /版本没有变/);
    assert.equal(r.w.counts.review, 1);
    r.w.changes[c.id] = sized(7, 70);
    await assert.rejects(lead.answerAsk(card.id, { answer: card.options[0] }), /失效/);
    assert.equal(r.w.counts.send, 1);
  } finally { await r.close(); }
});

test('a fallback review card never accepts a merge and carries the findings even with a short typed reply', async () => {
  const { r, lead, c, finish } = await branchRig();
  try {
    r.w.script = () => [['nothing', {}]];
    await r.scans(lead, 15);
    await finish('结论：要改\n- 窄屏点击穿透');
    const [card] = asks(lead);
    await assert.rejects(lead.answerAsk(card.id, { answer: '收下并合并' }), /未通过/);
    assert.equal(r.w.counts.accept, 0);
    await lead.answerAsk(card.id, { answer: '按照推荐的来' });
    assert.match(r.w.turns[c.id].at(-1).prompt, /按照推荐的来[\s\S]*窄屏点击穿透/);
  } finally { await r.close(); }
});

test('a review needing a scope decision asks once, without a second fallback card for the same hand-back', async () => {
  const { r, lead, c, finish } = await branchRig();
  try {
    r.w.script = ({ event, results }) => results ? '' : /结论是要改/.test(event)
      ? [['ask_user', { conversation: c.id, question: '要修改接口吗？', lean: '先保留兼容性' }]] : [['nothing', {}]];
    await r.scans(lead, 15);
    await finish('结论：要改\n- 需要决定接口范围');
    assert.deepEqual(asks(lead).map(card => card.kind), ['decide']);
  } finally { await r.close(); }
});

test('two distinct blockers still advance within budget without asking the user to manage review rounds', async () => {
  const { r, lead, c, finish } = await branchRig();
  try {
    r.w.script = ({ event, results }) => results ? '' : /结论是要改/.test(event)
      ? [['reply', { conversation: c.id, text: '补上时区', reason: '复审要改' }]] : [['nothing', {}]];
    await r.scans(lead, 15);
    await finish('结论：要改\n- 缺时区');
    const author = r.w.turns[c.id].at(-1);
    assert.equal(author.status, 'running');
    r.w.changes[c.id] = sized(7, 70);
    Object.assign(author, { status: 'done', answer: '已改', finishedAt: later() });
    c.last = { id: author.id, finishedAt: author.finishedAt };
    c.status = 'done';
    await r.scans(lead, 15);
    await finish('结论：要改\n- 跨日刷新仍有问题');
    assert.equal(r.w.counts.send, 2);
    assert.equal(r.w.counts.accept, 0);
    assert.equal(asks(lead).length, 0);
    await r.scans(r.lead(), 10);
    assert.equal(r.w.counts.send, 2);
  } finally { await r.close(); }
});

test('a verdict is void when the reviewer\'s turn changed the branch: recorded with why, and the merge stays the user\'s', { timeout: 60_000 }, async () => {
  const { r, lead, c, reviews, finish } = await branchRig();
  try {
    r.w.script = () => [['nothing', {}]];
    await r.scans(lead, 15);
    await finish('结论：通过\n- 顺手修了一处', () => { r.w.trees = { [c.id]: 'tree-after-review' }; });
    const [review] = reviews();
    assert.equal(review.state, 'void');
    assert.match(review.why, /复审对话改了分支里的东西（工作目录变了）/);
    // Not arranged again by itself for the same hand-back; the one card says the review is void, and nothing merged.
    await r.scans(lead, 15);
    assert.equal(r.w.counts.review, 1);
    const [card] = asks(lead).filter(ask => ask.delivery);
    assert.match(card.delivery.review, /^复审作废/);
    assert.equal(r.w.counts.accept, 0);
  } finally { await r.close(); }
});

test('passed for the same version: by the merge rule of its project 领航 merges a risky change within the limits itself; before the verdict it cannot', { timeout: 60_000 }, async () => {
  const { r, lead, finish } = await branchRig({ changes: sized(6, 60) });
  try {
    r.w.script = () => [['nothing', {}]];
    await r.scans(lead, 15);
    assert.equal(r.w.counts.accept, 0, 'no merge while the review runs');
    await finish('结论：通过\n- 对\n测试：ok');
    assert.equal(r.w.counts.accept, 1, 'merged after the review passed');
  } finally { await r.close(); }
});

test('the review rule, read alone: wanted by risk or by asking, once per hand-back, its verdict bound to the version', () => {
  const risky = sized(6, 60), small = sized(1, 5);
  const v = { head: 'h1', tree: 't1', landing: risky };
  assert.deepEqual([reviewStep('auto', v, [], 'a1').next, reviewStep('auto', { ...v, landing: small }, [], 'a1').next, reviewStep('required', { ...v, landing: small }, [], 'a1').next, reviewStep('skip', v, [], 'a1').next],
    ['arrange', 'go', 'arrange', 'go']);
  const review = { id: 'r', conversation: 'c', turn: 't', account: 'b', head: 'h1', tree: 't1', after: 'a1', by: 'rule', at: '' };
  assert.equal(reviewStep('auto', v, [{ ...review, state: 'running' }], 'a1').next, 'wait');
  assert.equal(reviewStep('auto', v, [{ ...review, state: 'changes' }], 'a1').next, 'changes');
  assert.deepEqual(reviewStep('auto', v, [{ ...review, state: 'pass' }], 'a1'), { next: 'go', wanted: true, review: { ...review, state: 'pass' }, label: '复审通过（账号 b）', held: '' });
  // Void (or moved since) for this hand-back: not arranged again by itself; held for the user.
  const moved = reviewStep('auto', { ...v, tree: 't2' }, [{ ...review, state: 'void', why: '复审对话改了' }], 'a1');
  assert.deepEqual([moved.next, moved.held !== ''], ['go', true]);
  // A new hand-back of a new version: arranged again.
  assert.equal(reviewStep('auto', { ...v, head: 'h2' }, [{ ...review, state: 'changes' }], 'a2').next, 'arrange');
  assert.deepEqual([reviewVerdict('结论：通过'), reviewVerdict('结论：**要改**'), reviewVerdict('说不好')], ['pass', 'changes', 'unclear']);
  // The hand-back: the author's last turn, not a merge or an older version's review run in it; an older version's
  // review-feedback turn was the author's own work on the findings, and counts.
  assert.equal(handBack([{ id: 'a1' }, { id: 'f1', role: 'review-feedback' }, { id: 'r1', role: 'review' }, { id: 'm1', role: 'accept' }]), 'f1');
  // Nobody reviewed it: held, whatever its size; only a pass of this very version lets it through.
  assert.match(reviewStep('auto', { ...v, landing: small }, [], 'a1').held, /^未复审（小范围改动）：没复审过的改动不由我直接合$/);
  // The reviewer's account: another one than the author's, not one billed by use; none such: the author's own.
  const project = { id: 'p', defaultAccount: 'a', accounts: [{ name: 'a', type: 'claude', used: 0 }, { name: 'k', type: 'codex', used: 0, paid: true }, { name: 'b', type: 'codex', used: 0 }] };
  assert.equal(reviewerPick(project, 'a').account, 'b');
  assert.equal(reviewerPick({ ...project, accounts: project.accounts.slice(0, 2) }, 'a').account, 'a');
});

test('an older 领航 branch that started without a branch checked out (no target) stays the task\'s: its one card only archives and closes it, nothing reviewed or merged', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('旧的活');
    r.w.branch(c, { target: undefined, targetFrom: undefined, baseBranch: '' });
    r.w.turn(c, { status: 'done', answer: '做完了', createdAt: new Date(Date.now() - 5000).toISOString(), finishedAt: later() });
    r.w.script = () => [['nothing', {}]];
    await r.scans(lead, 15);
    const [card] = asks(lead).filter(ask => ask.conversationId === c.id);
    assert.deepEqual([card.kind, card.options, card.delivery.only, card.delivery.binding.key], ['job', ['归档成果并关闭分支', '我去看'], true, 'nowhere:j' + c.id]);
    assert.match(card.asked, /是旧版派的活，开分支时没有检出分支，认不出该合进哪里：归档成果后关掉分支 cf\/j\S+？/);
    assert.deepEqual([r.w.counts.review ?? 0, r.w.counts.accept ?? 0], [0, 0]);
  } finally { await r.close(); }
});

test('stop cancels the independent review and ignores its late verdict, including after restart', async () => {
  const {r, lead, c, reviews, finish} = await branchRig();
  try {
    r.w.script = () => [['nothing', {}]];
    await r.scans(lead, 12);
    const id = lead.view().board.tasks.find(t => t.conversations.includes(c.id)).id;
    await lead.stopTask(id);
    assert.equal(r.w.reviews[0].turn.cancelRequested, true);
    await finish('结论：通过');
    await r.scans(r.lead(), 10);
    assert.equal(reviews()[0].state, 'void');
    assert.equal(r.w.counts.accept, 0);
    assert.equal(r.w.counts.review, 1);
  } finally { await r.close(); }
});

test('unchanged blocking issues get a diagnostic attempt, then a visible hold without a retry approval', async () => {
  const {r, lead, c, finish} = await branchRig();
  try {
    const events = [];
    r.w.script = ({event,results}) => {
      if (results) return '';
      if (!event.includes('结论是要改')) return [['nothing',{}]];
      events.push(event);
      return [['reply',{conversation:c.id, text:'检查跨日刷新', reason:'原条件未满足'}]];
    };
    await r.scans(lead, 12);
    for(let n=0; n<3; n++) {
      if(n) {
        // Distinct fixes with the same blocker. A new commit on an identical
        // tree is tested separately and must stop before this diagnostic pass.
        r.w.changes[c.id] = sized(6+n, 70);
        (r.w.trees ??= {})[c.id]='fix-tree-'+n;
        const author=r.w.turns[c.id].at(-1);
        Object.assign(author,{status:'done',answer:'已调整',finishedAt:later()});
        c.last={id:author.id, finishedAt:author.finishedAt};
        c.status='done';
        await r.scans(lead,12);
      }
      await finish('结论：要改\n- [day-refresh] 第'+n+'版跨日仍有问题');
    }
    assert.match(events[1], /最小复现/);
    assert.match(r.w.turns[c.id].at(-1).prompt,/最小复现/);
    assert.deepEqual([r.w.counts.send,r.w.counts.accept,asks(lead).length],[2,0,0]);
    const restarted=r.lead();
    await r.scans(restarted,12);
    const task=restarted.view().board.tasks.find(t=>t.conversations.includes(c.id));
    assert.equal(task.phase,'held');
    assert.match(task.line,/day-refresh/);
    assert.equal(r.w.counts.send,2);
  } finally { await r.close(); }
});

test('an inconclusive required review blocks delivery without offering a merge decision',async()=>{
  const {r,lead,finish}=await branchRig();
  try {
    r.w.script=()=>[['nothing',{}]];
    await r.scans(lead,12);
    await finish('环境不可用，无法判断');
    assert.deepEqual(asks(lead).map(card=>card.kind),[]);
    assert.equal(r.w.counts.accept,0);
    assert.equal(lead.view().board.tasks[0].phase,'held');
    assert.match(lead.view().board.tasks[0].line,/复审没给出结论/);
  } finally {await r.close();}
});

test('a sequence of different blockers calls for a cross-scenario regression check, not a retry vote',()=>{
  const reviews=['首帧穿透','焦点误切','关闭快捷键失效'].map((reason,i)=>({
    state:'changes',head:'h'+i,tree:'t'+i,after:'a'+i,reasons:'结论：要改\n- '+reason
  }));
  const step=reviewStep('required',{head:'h2',tree:'t2',landing:sized(7,90)},reviews,'a2');
  assert.equal(step.next,'changes');
  assert.equal(step.broaden,true);
  assert.equal(step.stopRepair,'');
});

test('stop withdraws a pending branch decision and resume offers a fresh card for the current candidate', async () => {
  const { r, lead, c } = await branchRig({ owner: { reviewPolicy: 'skip' } });
  try {
    r.w.script = () => [['nothing', {}]];
    await r.scans(lead, 20);
    const id = lead.view().board.tasks.find(t => t.conversations.includes(c.id)).id;
    const original = asks(lead).find(a => a.delivery);
    assert.ok(original);
    await lead.stopTask(id);
    assert.equal(asks(lead).length, 0);
    const restart = r.lead();
    await r.scans(restart, 10);
    assert.equal(asks(restart).length, 0);
    restart.boardAction({ action: 'pause', id, paused: false });
    await r.scans(restart, 20);
    const fresh = asks(restart).filter(a => a.delivery);
    assert.equal(fresh.length, 1);
    assert.notEqual(fresh[0].id, original.id);
    assert.equal(r.w.counts.accept, 0);
  } finally { await r.close(); }
});

test('a vague automatic repair reply carries the exact findings and changing blockers have a hard stop', async () => {
  const { r, lead, c, finish } = await branchRig();
  try {
    r.w.script = ({event,results}) => results ? '' : event.includes('结论是要改')
      ? [['reply',{conversation:c.id,text:'继续做上次说的修改',reason:'阻断项'}]] : [['nothing',{}]];
    await r.scans(lead,12);
    for(let n=1;n<=4;n++) {
      await finish('结论：要改\n- [focus-'+n+'] 点击第'+n+'项后发送快捷键仍生效\n测试：node --test focus');
      if(n===4) break;
      const author=r.w.turns[c.id].at(-1);
      assert.ok(author.prompt.includes('[focus-'+n+'] 点击第'+n+'项后发送快捷键仍生效'),author.prompt);
      assert.match(author.prompt,/node --test focus/);
      r.w.changes[c.id]=sized(6+n,70);
      Object.assign(author,{status:'done',answer:'已改',finishedAt:later()});
      c.last={id:author.id,finishedAt:author.finishedAt};
      c.status='done';
      await r.scans(lead,12);
    }
    assert.equal(r.w.counts.send,3);
    assert.equal(r.w.counts.accept,0);
    const [card]=asks(lead);
    assert.ok(card.repairReview);
    assert.match(card.asked,/自动返工/);
    await r.scans(r.lead(),15);
    assert.equal(r.w.counts.send,3);
    assert.equal(r.w.counts.review,4);
  } finally { await r.close(); }
});

test('an intervening task clarification cannot reset the repair cap or make a stale verdict apply',()=>{
  const v={key:'k',head:'h',landing:sized(6,75)};
  const reviews=Array.from({length:4},(_,i)=>({...v,revision:i<2?0:1,state:'changes',reasons:'问题'+i,after:'a'}));
  assert.match(reviewStep('required',v,reviews.slice(2),'a',reviews).stopRepair||'',/已连续 4 次/);
  assert.equal(reviewStep('required',v,[],'a',reviews).next,'arrange');
});

test('repeating the same disallowed automatic instruction stops at the card without sending',async()=>{
  const {r,c,lead,finish}=await branchRig();
  try {
    let tries=0;
    r.w.script=({event})=>{
      if(!event.includes('结论是要改')||tries>=5)return '';
      tries++;
      return [['reply',{conversation:c.id,text:'推送分支',reason:'复审'}]];
    };
    await r.scans(lead,12);
    await finish('结论：要改\n输入状态不对');
    assert.equal(tries,2);
    assert.equal(r.w.counts.send,0);
    assert.ok(asks(lead).some(a=>a.repairReview));
  } finally {await r.close();}
});

test('a named Droid account performs the requested branch review without becoming an automatic reviewer', async () => {
  const accounts = [{ name: 'a', type: 'claude', used: 0 }, { name: 'fd', type: 'droid', paid: true, used: null }];
  const { r, lead, reviews } = await branchRig({ accounts, changes: sized(1, 1), owner: { reviewPolicy: 'required', reviewer: 'fd' } });
  try {
    r.w.script = () => [['nothing', {}]];
    await r.scans(lead, 15);
    assert.deepEqual(reviews().map(item => [item.account, item.by]), [['fd','rule']]);
    assert.equal(r.w.reviews[0].account, 'fd');
  } finally { await r.close(); }
});

test('a cancelled review still holds the branch across revisions until its own turn exits', async t => {
  const { r, lead, c, reviews } = await branchRig();
  t.after(r.close);
  r.w.script = () => [['nothing', {}]];
  await r.scans(lead, 12);
  const { conversation, turn } = r.w.reviews[0];
  const task = () => lead.view().board.tasks.find(t => t.conversations.includes(c.id));
  const { id, revision } = task();
  await lead.stopTask(id);
  assert.equal(turn.cancelRequested, true);
  assert.equal(reviews()[0].state, 'void');
  assert.equal(lead.runningReview(c.id), conversation.id);
  lead.boardAction({ action: 'depends', id, conversation: c.id, dependency: '' });
  assert.notEqual(task().revision, revision);
  assert.equal(lead.runningReview(c.id), conversation.id);
  const restart = r.lead();
  assert.equal(restart.runningReview(c.id), conversation.id);
  turn.status = 'cancelled';
  r.w.turn(conversation, { status: 'running' });
  assert.equal(restart.runningReview(c.id), '');
});
