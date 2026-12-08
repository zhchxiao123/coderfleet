// 打法: ways of doing a kind of work the user keeps. Only the user saves one (a 存成打法？ row); a change is a new version; work started
// along one gets the whole playbook first and step 1, then one step at a time: by itself only where 「按打法往下派」 is L2, the step
// before is no stop point and the account has room, else a card whose 按建议办 sends that step. The backend is the in-memory stand-in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rig } from './lead-world.mjs';

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const ago = ms => new Date(Date.now() - ms).toISOString();
const dids = lead => lead.view().items.filter(item => item.type === 'did');
const asks = lead => lead.view().items.filter(item => item.type === 'ask');
const tools = r => r.llm.requests.at(-1).body.tools.map(item => item.name);
const STEPS = [
  { text: '先写一个能复现的失败测试', check: '测试跑起来是红的' },
  { text: '修好它', check: '那个测试变绿，别的测试不变红', stop: true },
  { text: '整理成提交说明', check: '说明里写了原因和改法' },
];
const fixBug = { name: '修 bug', when: '用户报了一个 bug', steps: STEPS, source: 'user' };

/** A playbook kept: 领航 offers it on the user's words, the user saves the row. */
async function kept(r, lead, draft = fixBug) {
  r.w.script = ({ said, results }) => /存成打法/.test(said) && !results ? [['propose_playbook', draft]] : '出了一条，你点存下就存。';
  lead.say('把这套存成打法：' + draft.name);
  await r.settle(lead);
  const row = lead.view().remembering.find(item => item.kind === 'playbook' && item.text === draft.name);
  assert.ok(row, 'a 存成打法？ row');
  lead.settleRemember(row.id, { action: 'save' });
  return lead.view().playbooks.find(item => item.name === draft.name);
}

/** Work started along a playbook; the conversation it opened. */
async function started(r, lead, input = { project: 'app', text: '登录页点两次会报错', playbook: '修 bug', deliverable: 'change' }) {
  r.w.script = ({ said, results }) => /开活/.test(said) && !results ? [['start_work', input]] : (results ?? []).join('') || '开了。';
  lead.say('开活：' + input.text);
  await r.settle(lead);
  return r.w.conversations.at(-1);
}

/** The conversation's running turn ends with this answer. */
const finish = (r, conversation, answer) => {
  const turn = r.w.turns[conversation.id].at(-1);
  Object.assign(turn, { status: 'done', answer, createdAt: ago(2000), finishedAt: new Date().toISOString() });
  conversation.status = 'done';
  conversation.last = { id: turn.id, finishedAt: turn.finishedAt };
  return turn;
};

test('存成打法？: nothing is kept until the user saves it; a change is a new version, an old one comes back as the newest', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    r.w.script = ({ said, results }) => /存成打法/.test(said) && !results ? [['propose_playbook', fixBug]] : '好。';
    lead.say('把这套存成打法：修 bug');
    await r.settle(lead);
    assert.deepEqual(lead.view().playbooks, [], 'only a row');
    const [row] = lead.view().remembering;
    assert.deepEqual([row.kind, row.text, row.playbook.steps.length, row.playbook.steps[1].stop, row.source], ['playbook', '修 bug', 3, true, 'user']);
    assert.ok(tools(r).includes('propose_playbook'));
    // Waved off: still nothing.
    lead.settleRemember(row.id, { action: 'skip' });
    assert.deepEqual(lead.view().playbooks, []);
    const book = await kept(r, lead);
    assert.deepEqual([book.version, book.maxOpen, book.uses, book.open, book.steps.length, book.source], [1, 3, 0, 0, 3, 'user']);
    assert.match(lead.view().items.at(-1).text, /存下了打法〔修 bug v1〕：让我开活时说「按「修 bug」做」/);
    // The same name again is refused; a change names the one it replaces.
    r.w.script = ({ said, results }) => /再存/.test(said) && !results ? [['propose_playbook', fixBug]] : (results ?? []).join('');
    lead.say('再存一次');
    await r.settle(lead);
    assert.match(r.llm.requests.at(-1).results?.[0] ?? '', /已经有同名的打法了/);
    assert.match(r.llm.requests.at(-1).prompt, new RegExp('\\[' + book.id + '\\] 修 bug v1'), 'the model sees the playbooks');
    const changed = { ...fixBug, steps: [...STEPS, { text: '发到群里' }], replaces: book.id, note: '加了一步发群' };
    await kept(r, lead, changed);
    let now = lead.view().playbooks[0];
    assert.deepEqual([lead.view().playbooks.length, now.version, now.steps.length, now.versions.map(item => item.note)], [1, 2, 4, ['', '加了一步发群']]);
    // Back to v1: a v3 with v1's steps.
    lead.changePlaybook({ action: 'rollback', id: book.id, version: 1 });
    now = lead.view().playbooks[0];
    assert.deepEqual([now.version, now.steps.length, now.versions.at(-1).note], [3, 3, '回到 v1']);
    assert.throws(() => lead.changePlaybook({ action: 'rollback', id: book.id, version: 3 }), /现在用的就是 v3/);
    assert.throws(() => lead.changePlaybook({ action: 'rollback', id: book.id, version: 9 }), /没有这个版本/);
    // A draft written against v3 is not saved once the playbook moved on: nothing newer is overwritten.
    r.w.script = ({ said, results }) => /改一下/.test(said) && !results ? [['propose_playbook', { ...fixBug, replaces: book.id }]] : '好。';
    lead.say('改一下修 bug');
    await r.settle(lead);
    const stale = lead.view().remembering.at(-1);
    assert.equal(stale.playbook.base, 3);
    assert.equal(stale.why, '', 'what changed is shown once, as the note');
    lead.changePlaybook({ action: 'rollback', id: book.id, version: 2 });
    assert.equal(lead.view().playbooks[0].version, 4);
    // Written against v3: closed when the playbook moved on, and refused if saved anyway.
    assert.equal(lead.view().remembering.some(item => item.id === stale.id), false);
    assert.throws(() => lead.settleRemember(stale.id, { action: 'save' }), /已经定过了/);
    lead.changePlaybook({ action: 'limit', id: book.id, maxOpen: 5 });
    assert.equal(lead.view().playbooks[0].maxOpen, 5);
    assert.throws(() => lead.changePlaybook({ action: 'limit', id: book.id, maxOpen: 0 }), /1 到 10/);
    assert.throws(() => lead.changePlaybook({ action: 'push', id: book.id }), /action 只能是/);
    // Bad drafts are refused before any row.
    r.w.script = ({ said, results }) => /坏的/.test(said) && !results ? [['propose_playbook', { name: '空', steps: [], source: 'user' }]] : (results ?? []).join('');
    lead.say('存个坏的打法');
    await r.settle(lead);
    assert.match(r.llm.requests.at(-1).results?.[0] ?? '', /1 到 20 步/);
    lead.changePlaybook({ action: 'delete', id: book.id });
    assert.deepEqual(lead.view().playbooks, []);
    assert.throws(() => lead.changePlaybook({ action: 'delete', id: book.id }), /没有这套打法/);
  } finally { await r.close(); }
});

test('start_work along a playbook: the first message carries it whole and step 1; a cap on how many at once; a name it does not have is refused', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const book = await kept(r, lead);
    const c = await started(r, lead);
    const first = r.w.turns[c.id][0].prompt;
    assert.match(first, /^按〔修 bug v1〕做：登录页点两次会报错/);
    assert.match(first, /<打法 修 bug v1>[\s\S]*2\. 修好它\n   验收：那个测试变绿[\s\S]*停点[\s\S]*<\/打法>/);
    assert.match(first, /现在只做第 1 步：先写一个能复现的失败测试\n验收：测试跑起来是红的/);
    const [did] = dids(lead);
    assert.deepEqual([did.action, did.play], ['start', { id: book.id, name: '修 bug', version: 1, step: 1 }]);
    assert.deepEqual(did.basis?.map(item => [item.kind, item.ref, item.text]), [['playbook', book.id, '〔修 bug v1〕 第 1 步']]);
    assert.deepEqual(r.state().playing[c.id], { playbook: book.id, version: 1, step: 1 });
    assert.deepEqual([lead.view().playbooks[0].uses, lead.view().playbooks[0].open], [1, 1]);
    // At the cap: refused, the model is told why.
    lead.changePlaybook({ action: 'limit', id: book.id, maxOpen: 1 });
    await started(r, lead, { project: 'app', text: '第二个 bug', playbook: '修 bug', deliverable: 'change' });
    assert.match(r.llm.requests.at(-1).results?.[0] ?? '', /已经有 1 个对话在做（上限 1）/);
    assert.equal(dids(lead).length, 1);
    await started(r, lead, { project: 'app', text: '第三个', playbook: '没有的', deliverable: 'change' });
    assert.match(r.llm.requests.at(-1).results?.[0] ?? '', /没有叫「没有的」的打法/);
    // A playbook named like a built-in skill is the user's, and the line says so.
    await kept(r, lead, { ...fixBug, name: 'grilling' });
    const d = await started(r, lead, { project: 'app', text: '想想新功能', skill: 'grilling', deliverable: 'answer' });
    assert.match(r.w.turns[d.id][0].prompt, /^按〔grilling v1〕做/);
    assert.match(dids(lead).at(-1).reason, /和内置的 grilling 同名，按你的打法做/);
  } finally { await r.close(); }
});

test('the next step: a card by default whose 按建议办 sends it; by itself once 按打法往下派 is L2, held at a stop point, taken back with 改口', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    await kept(r, lead);
    const c = await started(r, lead);
    // 按打法往下派 is L1 at first: no dispatch tool, the step goes on a card.
    assert.equal(lead.view().grantCells[0].cells.find(item => item.type === 'dispatch').level, 'L1');
    finish(r, c, '写好了失败测试，跑起来是红的。');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['ask_user', { question: '第 1 步做完了，派第 2 步吗', lean: '派第 2 步', act: 'dispatch' }]] : '没事';
    await r.settle(lead);
    assert.equal(tools(r).includes('dispatch'), false);
    assert.match(r.llm.requests.at(-1).prompt, /按打法〔修 bug v1〕开的，已经派到第 1 步（共 3 步）/);
    const card = asks(lead).at(-1);
    assert.deepEqual([card.act, card.play?.step], ['dispatch', 2]);
    assert.match(card.lean, /^按〔修 bug v1〕做第 2 步：修好它\n验收：/);
    assert.equal(card.advised, true);
    await lead.answerAsk(card.id, { follow: true });
    assert.match(r.w.turns[c.id].at(-1).prompt, /^按这个建议办：按〔修 bug v1〕做第 2 步/);
    assert.equal(r.state().playing[c.id].step, 2);
    // Step 2 is a stop point: even with the cell L2 it is a card, saying why.
    lead.setGrant({ action: 'grant', project: 'app', type: 'dispatch' });
    finish(r, c, '修好了，测试全绿。');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['ask_user', { question: '派第 3 步吗', lean: '派', act: 'dispatch' }]] : '没事';
    await r.settle(lead);
    assert.equal(tools(r).includes('dispatch'), false);
    const held = asks(lead).at(-1);
    assert.match(held.why, /第 2 步是打法里的停点/);
    assert.equal(held.play.step, 3);
    assert.equal(held.act, undefined, 'a held step says nothing about whether 按打法往下派 could be given');
    assert.equal(tools(r).includes('reply'), false, '让它接着做 would let it run past the stop point');
    // The user sends something else: the step did not go out, the pointer stays.
    await lead.answerAsk(held.id, { answer: '先别整理，再跑一遍全量测试' });
    assert.equal(r.state().playing[c.id].step, 2);
    // A playbook with no stop point: the next step goes out by itself, citing the cell and the playbook.
    const free = await kept(r, lead, { name: '查问题', when: '', steps: [{ text: '看日志' }, { text: '写结论' }], source: 'user' });
    const d = await started(r, lead, { project: 'app', text: '为什么慢', playbook: '查问题', deliverable: 'answer' });
    finish(r, d, '日志看完了：慢在数据库。');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['dispatch', { reason: '第 1 步做完了' }]] : '没事';
    await r.settle(lead);
    assert.ok(tools(r).includes('dispatch'));
    const sent = dids(lead).at(-1);
    assert.deepEqual([sent.action, sent.act, sent.play?.step, sent.amend], ['reply', 'dispatch', 2, true]);
    assert.deepEqual(sent.basis?.map(item => item.kind), ['grant', 'playbook']);
    assert.match(r.w.turns[d.id].at(-1).prompt, /^按〔查问题 v1〕做第 2 步：写结论\n做完说明验收结果，然后停下。完整打法见第一条消息。/);
    assert.equal(r.state().playing[d.id].step, 2);
    assert.ok(free.id);
    // 改口 on it: the conversation is at step 1 again.
    await lead.amend(sent.id, '先别写结论，再看一下慢查询日志');
    assert.deepEqual(r.state().playing[d.id], { playbook: free.id, version: 1, step: 1, held: true });
    // The step taken back does not go out again by itself: a card, saying why; sent from the card, it is by itself again.
    finish(r, d, '慢查询日志也看了。');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['ask_user', { question: '派第 2 步吗', lean: '派', act: 'dispatch' }]] : '没事';
    await r.settle(lead);
    assert.equal(tools(r).includes('dispatch'), false);
    const again = asks(lead).at(-1);
    assert.match(again.why, /改口/);
    await lead.answerAsk(again.id, { follow: true });
    assert.deepEqual(r.state().playing[d.id], { playbook: free.id, version: 1, step: 2 });
    // A reply that carries a step is refused: steps go out only as themselves.
    const e = await started(r, lead, { project: 'app', text: '再查一个', playbook: '查问题', deliverable: 'answer' });
    lead.setGrant({ action: 'grant', project: 'app', type: 'answer' });
    finish(r, e, '要我直接写结论吗？');
    r.w.script = ({ event, results }) => /这一轮结束了/.test(event) && !results ? [['answer', { text: '好，做第 2 步', reason: '' }]] : [['nothing', {}]];
    await r.settle(lead);
    assert.match(r.llm.requests.at(-1).results?.[0] ?? '', /步骤只能用 dispatch 派/);
    assert.equal(r.state().playing[e.id].step, 1);
  } finally { await r.close(); }
});

test('an account nearly full or billed by use takes no step by itself: a card says why', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    await kept(r, lead, { name: '查问题', when: '', steps: [{ text: '看日志' }, { text: '写结论' }], source: 'user' });
    lead.setGrant({ action: 'grant', project: 'app', type: 'dispatch' });
    const c = await started(r, lead, { project: 'app', text: '为什么慢', playbook: '查问题', deliverable: 'answer' });
    r.host.projects = () => [{ id: 'app', accounts: [{ name: 'a', type: 'claude', used: 95 }], defaultAccount: 'a' }];
    finish(r, c, '日志看完了。');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['ask_user', { question: '派第 2 步吗', lean: '派', act: 'dispatch' }]] : '没事';
    await r.settle(lead);
    assert.equal(tools(r).includes('dispatch'), false);
    assert.match(asks(lead).at(-1).why, /账号 a 额度用到 95%/);
    // Billed by use, or not known: the same.
    for (const [account, why] of [[{ name: 'a', type: 'claude', used: 0, paid: true }, /按用量计费/], [{ name: 'a', type: 'claude', used: null }, /不知道账号 a 的额度/], [{ name: 'b', type: 'claude', used: 0 }, /账号 a 已经不在项目里/]]) {
      r.host.projects = () => [{ id: 'app', accounts: [account], defaultAccount: account.name }];
      await lead.answerAsk(asks(lead).at(-1).id, { answer: '我去看' });
      r.w.turn(c, { status: 'running' });
      finish(r, c, '日志看完了。');
      await r.settle(lead);
      assert.equal(tools(r).includes('dispatch'), false);
      assert.match(asks(lead).at(-1).why, why);
    }
    // Deleted meanwhile: the conversation is along nothing any more, no step is offered.
    lead.changePlaybook({ action: 'delete', id: lead.view().playbooks[0].id });
    r.host.projects = () => [{ id: 'app', accounts: [{ name: 'a', type: 'claude', used: 0 }], defaultAccount: 'a' }];
    await lead.answerAsk(asks(lead).at(-1).id, { answer: '我去看' });
    r.w.turn(c, { status: 'running' });
    finish(r, c, '结论：慢在数据库。');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['nothing', {}]] : '没事';
    await r.settle(lead);
    assert.doesNotMatch(r.llm.requests.at(-1).prompt, /已经派到第/);
  } finally { await r.close(); }
});
