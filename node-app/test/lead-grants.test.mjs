// 授权格子: what 领航 may settle by itself after a finished turn, cell by cell (kind of thing × project or every project). The two
// it settled before (接着做, 先不做) are every project's L2 from the start and can be taken back; 回答它的问题 is the user's to give.
// Only the user raises a cell, on a card; 领航 offers one when the numbers say so and goes back to asking when taken back too often.
// The backend is the in-memory stand-in (lead-world.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { later, rig } from './lead-world.mjs';

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const ago = ms => new Date(Date.now() - ms).toISOString();
const ended = (w, c, extra = {}) => w.turn(c, { status: 'done', answer: '要我接着查吗？', createdAt: ago(2000), finishedAt: ago(1000), ...extra });
const dids = lead => lead.view().items.filter(item => item.type === 'did');
const asks = lead => lead.view().items.filter(item => item.type === 'ask');
const cell = (lead, project, type) => lead.view().grantCells.find(row => row.project === project).cells.find(item => item.type === type);
const offers = lead => asks(lead).filter(item => item.kind === 'grant');
const tools = r => r.llm.requests.at(-1).body.tools.map(item => item.name);

test('the cells at the start: every project may 接着做 and 先不做 by itself, 回答它的问题 asks; taken back, a reply becomes a card', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const view = lead.view();
    assert.deepEqual(Object.keys(view.grantTypes), ['answer', 'continue', 'skip', 'dispatch']);
    assert.deepEqual(view.grantCells.map(row => row.project), ['', 'app']);
    assert.deepEqual(['answer', 'continue', 'skip', 'dispatch'].map(type => cell(lead, '', type).level), ['L1', 'L2', 'L2', 'L1']);
    assert.deepEqual([cell(lead, 'app', 'continue').level, cell(lead, 'app', 'continue').from, cell(lead, 'app', 'continue').source], ['L2', 'all', 'default']);
    // As before: it goes on by itself, the record says which cell it went by.
    const c = r.w.conv('TestFlight 核查');
    ended(r.w, c);
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['reply', { text: '接着查', reason: '只读' }]] : '没事';
    await r.settle(lead);
    assert.ok(['ask_user', 'nothing', 'reply', 'skip'].every(name => tools(r).includes(name)));
    assert.equal(tools(r).includes('answer'), false, '回答它的问题 is not given yet');
    let [did] = dids(lead);
    assert.deepEqual([did.action, did.act, did.ruleId], ['reply', 'continue', 'g-continue']);
    assert.deepEqual(did.basis?.map(item => [item.kind, item.ref]), [['grant', 'g-continue']]);
    assert.ok(cell(lead, 'app', 'continue').lastUsed, '上次用到');
    // Taken back for every project: no reply tool, and what it would have said is a card with its kind.
    lead.setGrant({ action: 'revoke', project: '', type: 'continue' });
    assert.equal(cell(lead, 'app', 'continue').level, 'L1');
    assert.match(lead.view().items.at(-1).text, /收回了：所有项目 ×「让它接着做」/);
    r.w.turns[c.id].at(-1).status = 'done';
    const d = r.w.conv('列表改版');
    ended(r.w, d);
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['ask_user', { question: '要不要接着查', lean: '接着查', act: 'continue' }]] : '没事';
    await r.settle(lead);
    assert.equal(tools(r).includes('reply'), false);
    assert.match(r.llm.requests.at(-1).prompt, /只有这些/);
    const [card] = asks(lead);
    assert.deepEqual([card.kind, card.act, card.lean], ['finished', 'continue', '接着查']);
    [did] = dids(lead);
    assert.equal(dids(lead).length, 1);
    // Everything taken back: the model is told so.
    lead.setGrant({ action: 'revoke', project: '', type: 'skip' });
    r.w.turns[d.id].at(-1).status = 'done';
    const e = r.w.conv('第三个');
    ended(r.w, e);
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['nothing', {}]] : '没事';
    await r.settle(lead);
    assert.deepEqual(tools(r).filter(name => ['reply', 'answer', 'skip'].includes(name)), []);
    assert.match(r.llm.requests.at(-1).prompt, /用户还没授权你在这个项目里自己回它/);
    // A restart reads the cells as left.
    assert.equal(cell(r.lead(), 'app', 'skip').level, 'L1');
  } finally { await r.close(); }
});

test('setGrant: a project held back where every project may, given back, an expiry, and what it refuses', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    // A project held back while every project may.
    lead.setGrant({ action: 'revoke', project: 'app', type: 'continue' });
    assert.deepEqual([cell(lead, 'app', 'continue').level, cell(lead, '', 'continue').level], ['L1', 'L2']);
    assert.match(lead.view().items.at(-1).text, /app ×「让它接着做」，之后这类事先问你/);
    // Following every project again.
    lead.setGrant({ action: 'reset', project: 'app', type: 'continue' });
    assert.deepEqual([cell(lead, 'app', 'continue').level, cell(lead, 'app', 'continue').from], ['L2', 'all']);
    assert.throws(() => lead.setGrant({ action: 'reset', project: 'app', type: 'continue' }), /没有单独设过/);
    // Given for a week: L2 until then, the line says so.
    lead.setGrant({ action: 'grant', project: 'app', type: 'answer', days: 7 });
    const given = cell(lead, 'app', 'answer');
    assert.deepEqual([given.level, given.from, given.source], ['L2', 'own', 'grid']);
    assert.ok(Math.abs(Date.parse(given.expires) - Date.now() - 7 * 24 * 3600_000) < 60_000);
    assert.match(lead.view().items.at(-1).text, /授权了：app ×「回答它的问题」 我可以直接办，到 /);
    // Expired: asks again, and the grid shows when it ran out.
    const state = r.state();
    state.grants = state.grants.map(item => item.type === 'answer' ? { ...item, expires: ago(1000) } : item);
    r.seed(null, state);
    const again = r.lead();
    assert.equal(cell(again, 'app', 'answer').level, 'L1');
    assert.ok(cell(again, 'app', 'answer').expired);
    // Refused.
    assert.throws(() => lead.setGrant({ action: 'grant', project: 'app', type: 'merge' }), /没有这类事/);
    assert.throws(() => lead.setGrant({ action: 'grant', project: 'nope', type: 'answer' }), /没有这个项目/);
    assert.throws(() => lead.setGrant({ action: 'grant', project: 'app', type: 'answer', days: 0.5 }), /1 到 365 天/);
    assert.throws(() => lead.setGrant({ action: 'grant', project: 'app', type: 'answer', days: 400 }), /1 到 365 天/);
    assert.throws(() => lead.setGrant({ action: 'drop', project: 'app', type: 'answer' }), /action 只能是/);
  } finally { await r.close(); }
});

test('回答它的问题 given for a project: the answer tool after a finished turn, and a question tool answered by citing the cell', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    lead.setGrant({ action: 'grant', project: 'app', type: 'answer' });
    const id = cell(lead, 'app', 'answer').grant;
    const c = r.w.conv('接口');
    ended(r.w, c, { answer: '分页用 offset 还是 cursor？' });
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['answer', { text: '用 cursor', reason: '项目里别的接口都是 cursor' }]] : '没事';
    await r.settle(lead);
    assert.ok(tools(r).includes('answer'));
    assert.match(r.llm.requests.at(-1).prompt, /answer 替用户回答它/);
    assert.match(r.llm.requests.at(-1).prompt, new RegExp('\\(' + id + '\\) app ×「回答它的问题」：可以直接办'));
    const [did] = dids(lead);
    assert.deepEqual([did.action, did.said, did.act, did.ruleId, did.amend], ['reply', '用 cursor', 'answer', id, true]);
    assert.deepEqual(did.basis?.map(item => [item.kind, item.ref, item.gone]), [['grant', id, undefined]]);
    // A question tool in a running turn: answered when it cites the cell.
    r.w.turns[c.id].at(-1).status = 'done';
    const d = r.w.conv('选项');
    const running = r.w.turn(d, { status: 'running', permission: { id: 'p1', title: '选一个', details: '', questions: [{ question: '用哪个库', options: [{ label: 'zod' }, { label: 'yup' }] }] } });
    r.w.script = ({ event }) => /选择题|等批准|要做一个操作/.test(event) ? [['answer_question', { answers: { 用哪个库: 'zod' }, rule: id, reason: '项目里已经用 zod' }]] : '没事';
    await r.settle(lead);
    assert.deepEqual(running.decided, { id: 'p1', answers: { 用哪个库: 'zod' } });
    const answered = dids(lead).find(item => item.conversationId === d.id);
    assert.deepEqual([answered.action, answered.act, answered.ruleId], ['answer', 'answer', id]);
    // Another project's cell is not cited for this one.
    lead.setGrant({ action: 'revoke', project: 'app', type: 'answer' });
    running.status = 'done';
    const e = r.w.conv('选项二');
    const second = r.w.turn(e, { status: 'running', permission: { id: 'p2', title: '选一个', details: '', questions: [{ question: '用哪个库', options: [{ label: 'zod' }, { label: 'yup' }] }] } });
    await r.settle(lead);
    assert.equal(second.decided, undefined);
    assert.equal(asks(lead).some(item => item.conversationId === e.id), true, 'the user\'s card');
  } finally { await r.close(); }
});

/** `n` finished-turn cards of a kind in `app`, settled by the user: as advised, except `against` of them. */
function history(n, against, type = 'answer') {
  const lines = [];
  for (let index = 0; index < n; index += 1) {
    const at = ago((n - index) * 60_000 + 10_000);
    const id = 'a' + index;
    lines.push({ id, at, type: 'ask', kind: 'finished', key: 'k' + index, conversationId: 'old', conversation: '旧对话', projectId: 'app', turnId: 'old-t' + index,
      asked: '它问第 ' + index + ' 个问题', title: '第 ' + index + ' 个问题', why: '', lean: '用 A', options: ['我去看'], free: true, evidence: [], act: type });
    lines.push({ id: 'z' + index, at, type: 'resolved', ask: id, answer: index < against ? '用 B' : '按这个建议办：用 A', by: 'user' });
  }
  return lines;
}

test('an upgrade is offered once the user went with the advice 9 times in 10 over 20 decisions; only the user says 授权, 再看看 waits 30 days, 这类别提 for good', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    // 18 settled (one of them otherwise), the 19th open: still short of 20.
    const c = r.w.conv('接口');
    const turn = ended(r.w, c, { answer: '用 offset 还是 cursor？' });
    const open = (key, turnId) => ({ id: key, at: ago(5000), type: 'ask', kind: 'finished', key, conversationId: c.id, conversation: c.name, projectId: 'app', turnId,
      asked: '用 offset 还是 cursor', title: '分页用哪种', why: '', lean: '用 cursor', options: ['我去看'], free: true, evidence: [], act: 'answer' });
    r.seed([...history(18, 1), open('o1', turn.id)], on);
    let lead = r.lead();
    await lead.answerAsk('o1', { follow: true });
    assert.equal(asks(lead).filter(item => item.kind === 'grant').length, 0, '19 decisions');
    assert.deepEqual([cell(lead, 'app', 'answer').agree, cell(lead, 'app', 'answer').total], [18, 19]);
    // The 20th, as advised: 19 of 20.
    const next = ended(r.w, c, { answer: '错误码用数字还是字符串？' });
    r.seed([...r.lines(), open('o2', next.id)]);
    lead = r.lead();
    await lead.answerAsk('o2', { follow: true });
    let [card] = asks(lead).filter(item => item.kind === 'grant');
    assert.ok(card, 'offered');
    assert.deepEqual([card.grant.project, card.grant.type, card.grant.offer, card.grant.agree, card.grant.total], ['app', 'answer', 'upgrade', 19, 20]);
    assert.deepEqual(card.options, ['授权', '再看看', '这类别提']);
    assert.match(card.asked, /20 次里，19 次和我的建议一样；不一样的一次是「第 0 个问题」/);
    assert.equal(cell(lead, 'app', 'answer').offered, card.id);
    // 领航 cannot say 授权, also when the user tells it to; another answer is refused.
    await assert.rejects(lead.answerAsk(card.id, { answer: '授权' }, 'lead'), /用户本人/);
    await assert.rejects(lead.answerAsk(card.id, { answer: '好' }), /只能选/);
    // 再看看: waved off for 30 days, not offered again on the next card.
    await lead.answerAsk(card.id, { answer: '再看看' });
    assert.equal(cell(lead, 'app', 'answer').level, 'L1');
    assert.ok(Date.parse(cell(lead, 'app', 'answer').declined) > Date.now() + 29 * 24 * 3600_000);
    const third = ended(r.w, c, { answer: '日志打几级？' });
    r.seed([...r.lines(), open('o3', third.id)]);
    lead = r.lead();
    await lead.answerAsk('o3', { follow: true });
    assert.equal(offers(lead).length, 1, 'only the one waved off');
    // Once the wait is over it is offered again; 授权 makes the cell L2 for app, from the card.
    const state = r.state();
    state.declined['app|answer'] = ago(1000);
    const fourth = ended(r.w, c, { answer: '缓存多久？' });
    r.seed([...r.lines(), open('o4', fourth.id)], state);
    lead = r.lead();
    await lead.answerAsk('o4', { follow: true });
    assert.equal(offers(lead).length, 2);
    card = offers(lead).at(-1);
    await lead.answerAsk(card.id, { answer: '授权' });
    assert.deepEqual([cell(lead, 'app', 'answer').level, cell(lead, 'app', 'answer').source, cell(lead, 'app', 'answer').declined], ['L2', 'card', undefined]);
    // 这类别提: never offered again for that cell.
    lead.setGrant({ action: 'revoke', project: 'app', type: 'answer' });
    lead.setGrant({ action: 'reset', project: 'app', type: 'answer' });
    const fifth = ended(r.w, c, { answer: '超时设多少？' });
    r.seed([...r.lines(), open('o5', fifth.id)]);
    lead = r.lead();
    await lead.answerAsk('o5', { follow: true });
    assert.equal(offers(lead).length, 3);
    card = offers(lead).at(-1);
    await lead.answerAsk(card.id, { answer: '这类别提' });
    assert.equal(r.state().declined['app|answer'], 'never');
  } finally { await r.close(); }
});

test('too few as advised, or something it did taken back lately: no offer', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    const c = r.w.conv('接口');
    const turn = ended(r.w, c, { answer: '用 offset 还是 cursor？' });
    const open = { id: 'o1', at: ago(5000), type: 'ask', kind: 'finished', key: 'o1', conversationId: c.id, conversation: c.name, projectId: 'app', turnId: turn.id,
      asked: '用哪个', title: '用哪个', why: '', lean: '用 cursor', options: ['我去看'], free: true, evidence: [], act: 'answer' };
    // 17 of 20 as advised.
    r.seed([...history(19, 3), open], on);
    const lead = r.lead();
    await lead.answerAsk('o1', { follow: true });
    assert.deepEqual([cell(lead, 'app', 'answer').agree, cell(lead, 'app', 'answer').total], [17, 20]);
    assert.equal(asks(lead).filter(item => item.kind === 'grant').length, 0);
  } finally { await r.close(); }
});

test('taken back twice in the latest ten it did in a cell: that project goes back to asking, said in the thread', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('TestFlight 核查');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['reply', { text: '接着查', reason: '只读' }]] : '没事';
    const reply = async () => {
      ended(r.w, c, { createdAt: later(), finishedAt: later() });
      await r.settle(lead);
      const did = dids(lead).at(-1);
      await lead.amend(did.id, '不用查了');
      for (const turn of r.w.turns[c.id]) turn.status = 'done';
    };
    await reply();
    assert.equal(cell(lead, 'app', 'continue').level, 'L2', 'once is not enough');
    await reply();
    const after = cell(lead, 'app', 'continue');
    assert.deepEqual([after.level, after.from, after.source, after.reason], ['L1', 'own', 'downgrade', '近 2 次里你改口了 2 次']);
    assert.equal(cell(lead, '', 'continue').level, 'L2', 'every other project as it was');
    assert.match(lead.view().items.filter(item => item.type === 'note').at(-1).text, /app ×「让它接着做」 我降回先问你了：近 2 次里你改口了 2 次/);
    // Given again: what was taken back before it does not count against it.
    lead.setGrant({ action: 'reset', project: 'app', type: 'continue' });
    assert.equal(cell(lead, 'app', 'continue').level, 'L2');
  } finally { await r.close(); }
});

test('propose_grant: the user asks 领航 to answer by itself, a card they say 授权 or 取消 on', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    r.w.script = ({ said, results }) => /以后/.test(said) && !results ? [['propose_grant', { project: 'app', type: 'answer', days: 14 }]] : '出了一张卡片，你点授权就生效。';
    lead.say('以后 app 里它问技术问题你直接答吧，两周');
    await r.settle(lead);
    const [card] = asks(lead).filter(item => item.kind === 'grant');
    assert.deepEqual([card.grant.project, card.grant.type, card.grant.offer, card.options], ['app', 'answer', 'asked', ['授权', '取消']]);
    assert.equal(cell(lead, 'app', 'answer').level, 'L1', 'nothing until the user says so');
    // 领航 passing on "授权" is refused.
    r.w.script = ({ said, results }) => /授权/.test(said) && !results ? [['answer_card', { card: card.id, answer: '授权' }]] : '要你本人点。';
    lead.say('授权');
    await r.settle(lead);
    assert.equal(cell(lead, 'app', 'answer').level, 'L1');
    await lead.answerAsk(card.id, { answer: '授权' });
    const given = cell(lead, 'app', 'answer');
    assert.deepEqual([given.level, given.source], ['L2', 'card']);
    assert.ok(Math.abs(Date.parse(given.expires) - Date.now() - 14 * 24 * 3600_000) < 120_000);
    // Already L2 with no end: nothing to propose.
    r.w.script = ({ said, results }) => /以后/.test(said) && !results ? [['propose_grant', { type: 'continue' }]] : (results ?? []).join('');
    lead.say('以后都让它接着做');
    await r.settle(lead);
    assert.match(r.llm.requests.at(-1).results?.[0] ?? '', /已经可以直接办了/);
  } finally { await r.close(); }
});

test('a cell taken back while the model thinks is not used; a rule of the user\'s still lets it reply, recorded as the rule', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, { ...on, rules: [{ id: 'r9', text: '它问要不要跑测试，就回「跑」' }] });
    const lead = r.lead();
    const c = r.w.conv('TestFlight 核查');
    ended(r.w, c);
    let refused = '';
    r.w.script = ({ event, results }) => {
      if (!/这一轮结束了/.test(event)) return '没事';
      if (!results) { lead.setGrant({ action: 'revoke', project: 'app', type: 'continue' }); return [['reply', { text: '接着查', reason: '只读' }]]; }
      refused = results[0];
      return [['ask_user', { question: '要不要接着查', lean: '接着查', act: 'continue' }]];
    };
    await r.settle(lead);
    assert.match(refused, /刚收回了/);
    assert.equal(r.w.counts.send, 0);
    assert.equal(dids(lead).length, 0);
    assert.equal(asks(lead).at(-1).act, 'continue');
    // Revoked, a rule still says how to answer: reply is offered with a rule to cite, and goes by it.
    for (const turn of r.w.turns[c.id]) turn.status = 'done';
    const d = r.w.conv('测试');
    ended(r.w, d, { answer: '要我跑一下测试吗？' });
    r.w.script = ({ event, results }) => !/这一轮结束了/.test(event) ? '没事'
      : !results ? [['reply', { text: '跑', rule: 'r8', reason: '规矩' }]] : [['reply', { text: '跑', rule: 'r9', reason: '规矩 r9' }]];
    await r.settle(lead);
    const request = r.llm.requests.at(-1).body.tools.find(item => item.name === 'reply');
    assert.deepEqual(request.input_schema.required, ['text', 'rule', 'reason']);
    assert.match(r.llm.requests.at(-1).results?.[0] ?? '', /没有这条能照着回的规矩：r8/);
    const [did] = dids(lead);
    assert.deepEqual([did.said, did.ruleId, did.act], ['跑', 'r9', undefined]);
    assert.deepEqual(did.basis?.map(item => [item.kind, item.ref]), [['rule', 'r9']]);
  } finally { await r.close(); }
});

test('a question answered in the cell can be taken back and counts toward going back; another project\'s or kind\'s cell is not cited for it', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    r.host.projects = () => [{ id: 'app', accounts: [{ name: 'a', type: 'claude', used: 0 }], defaultAccount: 'a' }, { id: 'web', accounts: [{ name: 'a', type: 'claude', used: 0 }], defaultAccount: 'a' }];
    const lead = r.lead();
    lead.setGrant({ action: 'grant', project: 'web', type: 'answer' });
    const webCell = cell(lead, 'web', 'answer').grant;
    const question = (c, id) => r.w.turn(c, { status: 'running', permission: { id, title: '选一个', details: '', questions: [{ question: '用哪个库', options: [{ label: 'zod' }, { label: 'yup' }] }] } });
    // app has no answer cell: web's, or the every-project continue, is refused, and the user gets a card that counts as 回答它的问题.
    let cite = webCell;
    r.w.script = ({ event, results }) => !/选择题/.test(event) ? '没事' : !results ? [['answer_question', { answers: { 用哪个库: 'zod' }, rule: cite, reason: '已经用 zod' }]] : [['ask_user', { question: '用哪个库', lean: 'zod' }]];
    const a = r.w.conv('app 选项');
    const first = question(a, 'p1');
    await r.settle(lead);
    assert.equal(first.decided, undefined);
    assert.deepEqual([asks(lead).at(-1).kind, asks(lead).at(-1).act], ['question', 'answer']);
    first.status = 'done';
    cite = 'g-continue';
    const b = r.w.conv('app 选项二');
    const second = question(b, 'p2');
    await r.settle(lead);
    assert.equal(second.decided, undefined);
    second.status = 'done';
    // In web: answered, can be taken back; taken back twice, web goes back to asking.
    cite = webCell;
    const w = r.w.conv('web 选项', { projectId: 'web' });
    for (const id of ['p3', 'p4']) {
      const turn = question(w, id);
      await r.settle(lead);
      assert.deepEqual(turn.decided, { id, answers: { 用哪个库: 'zod' } });
      const did = dids(lead).at(-1);
      assert.deepEqual([did.action, did.act, did.amend], ['answer', 'answer', true]);
      await lead.amend(did.id, '用 yup');
      for (const item of r.w.turns[w.id]) item.status = 'done';
    }
    assert.deepEqual([cell(lead, 'web', 'answer').level, cell(lead, 'web', 'answer').source], ['L1', 'downgrade']);
  } finally { await r.close(); }
});

test('following every project again after going back: what was taken back before does not count again; 0 days is refused; a card about a cell the user just set closes', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('TestFlight 核查');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['reply', { text: '接着查', reason: '只读' }]] : '没事';
    const reply = async () => {
      ended(r.w, c, { createdAt: later(), finishedAt: later() });
      await r.settle(lead);
      await lead.amend(dids(lead).at(-1).id, '不用查了');
      for (const turn of r.w.turns[c.id]) turn.status = 'done';
    };
    await reply();
    await reply();
    assert.equal(cell(lead, 'app', 'continue').level, 'L1');
    lead.setGrant({ action: 'reset', project: 'app', type: 'continue' });
    await reply();
    assert.equal(cell(lead, 'app', 'continue').level, 'L2', 'one taken back since following again');
    // 0 days is not "for good".
    assert.throws(() => lead.setGrant({ action: 'grant', project: 'app', type: 'answer', days: 0 }), /1 到 365 天/);
    // A card from the user's words, then the same cell set in the grid: the card is moot.
    r.w.script = ({ said, results }) => /以后/.test(said) && !results ? [['propose_grant', { project: 'app', type: 'answer', days: 3 }]] : '好。';
    lead.say('以后 app 里的问题你直接答');
    await r.settle(lead);
    const card = offers(lead).at(-1);
    assert.equal(card.grant.days, 3);
    lead.setGrant({ action: 'grant', project: 'app', type: 'answer' });
    assert.equal(lead.view().items.some(item => item.type === 'resolved' && item.ask === card.id), false, 'resolved lines fold into the card');
    await assert.rejects(lead.answerAsk(card.id, { answer: '授权' }), /已经处理过了/);
    assert.equal(cell(lead, 'app', 'answer').expires, '', 'the grid\'s setting stands');
  } finally { await r.close(); }
});

test('propose_grant from a model that fills every field: 0 days is no term, the same card again is refused, another term replaces the one waiting', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    let calls = [];
    r.w.script = ({ said, results }) => {
      if (!/以后/.test(said)) return '好。';
      const step = results ? results.length : 0;
      if (results) calls.push(results.at(-1));
      return step === 0 ? [['propose_grant', { project: 'app', type: 'answer', days: 0 }]]
        : calls.length === 1 ? [['propose_grant', { project: 'app', type: 'answer', days: 0 }]]
        : calls.length === 2 ? [['propose_grant', { project: 'app', type: 'answer', days: 7 }]] : '出了卡片，你去点。';
    };
    lead.say('以后 app 里的问题你直接答');
    await r.settle(lead);
    assert.deepEqual(calls.slice(0, 2), ['做了', '没做成：这张卡片已经在等用户点了，不要再出；告诉用户去点就行']);
    const waiting = asks(lead).filter(item => item.kind === 'grant' && !item.resolved);
    assert.equal(waiting.length, 1, 'one card waits');
    assert.deepEqual([waiting[0].grant.days, waiting[0].grant.expires !== ''], [7, true]);
    assert.equal(offers(lead).length, 2, 'the first, no-term one was replaced');
    assert.match(waiting[0].asked, /到 \d\d-\d\d 为止/);
  } finally { await r.close(); }
});
