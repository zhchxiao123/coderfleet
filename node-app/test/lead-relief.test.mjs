// 领航 as the user's stand-in, where it keeps out and where it acts: a finished turn is taken up as soon as it ends, never a turn
// still running nor a conversation the user keeps, once per turn; what it says by itself after a finished turn is narrow, carries how far the conversation may go on it, and can be
// taken back (改口); an offer it does not take up costs no turn; a project's merge limits are raised on the card; several cards are
// answered as advised at once. The backend is the in-memory stand-in (lead-world.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACCEPT, ALLOW, MINE, outward, raisedLimits, REPLY_BOUNDARY } from '../dist/lead.js';
import { until } from './helpers.mjs';
import { later, rig, sleep } from './lead-world.mjs';

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const ago = ms => new Date(Date.now() - ms).toISOString();
/** A turn that ended `ms` ago, as the conversation's last. */
const ended = (w, c, ms, extra = {}) => { const turn = w.turn(c, { status: 'done', answer: '要我接着查吗？', ...extra, createdAt: ago(ms + 1000), finishedAt: ago(ms) }); return turn; };
const row = (lead, c) => lead.view().watching.find(item => item.id === c.id);
const dids = lead => lead.view().items.filter(item => item.type === 'did');
const asks = lead => lead.view().items.filter(item => item.type === 'ask');

test('a finished turn is taken up as soon as it ends, the user\'s own included: going on where the rules allow it, a card where it needs the user; once per turn', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    // The user typed both turns there themselves, and both just ended.
    const read = r.w.conv('TestFlight 核查');
    const first = ended(r.w, read, 0, { prompt: '帮我查下 TestFlight 为什么没出包' });
    const choose = r.w.conv('列表改版');
    const second = ended(r.w, choose, 0, { prompt: '列表怎么改好', answer: '有两个方案：A 分页，B 无限滚动，选哪个？' });
    r.w.script = ({ event, results }) => results ? '' : !/这一轮结束了/.test(event) ? '没事'
      : /选哪个/.test(event) ? [['ask_user', { question: '列表用分页还是无限滚动', lean: 'A 分页', conversation: choose.id }]] : [['reply', { conversation: read.id, text: '接着查', reason: '只读，接着查' }]];
    await r.settle(lead);
    // No wait: the first scan after the turns ended queued both.
    const [did] = dids(lead);
    assert.deepEqual([did.action, did.conversationId, did.asked, did.said], ['reply', read.id, first.answer, '接着查']);
    assert.equal(did.turnId, r.w.turns[read.id].at(-1).id, 'the turn it started is the conversation\'s newest');
    assert.equal(r.w.counts.send, 1, 'the reply went to the conversation');
    const [card] = asks(lead);
    assert.deepEqual([card.kind, card.conversationId, card.turnId, card.lean], ['decide', choose.id, second.id, 'A 分页']);
    assert.equal(lead.view().waiting, 1);
    // The row: the card's words; the one going on says what 领航 did there, not 在跑 again, and nothing promises a later look.
    assert.deepEqual([row(lead, choose).status, row(lead, choose).note], ['waiting', '等你 · 列表用分页还是无限滚动']);
    assert.deepEqual([row(lead, read).status, row(lead, read).note], ['running', '我回了它']);
    assert.equal(lead.view().watching.some(item => /你在聊|再接|在跑/.test(item.note)), false);
    // The same events seen again (the loop looks every second; a restart reads them from the state): nothing more.
    // (Each run: the model acts, then is shown what came of it and ends.)
    const requests = r.llm.requests.length;
    assert.equal(r.llm.requests.filter(entry => !entry.results).length, 2, 'one run for each task');
    await r.scans(lead, 20);
    const again = r.lead();
    await r.scans(again, 20);
    assert.equal(r.llm.requests.length, requests, 'each event went to the model once');
    assert.equal(asks(again).length, 1, 'one card');
    assert.equal(r.w.counts.send, 1, 'one reply');
  } finally { await r.close(); }
});

test('not while a turn runs, not in a conversation the user keeps, not before it was switched on; a fixed approval and a failed turn are the user\'s cards at once', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['reply', { text: '接着做', reason: '交代过' }]] : '没事';
    // A turn still running: nothing to take up, its row says it runs (the mark) with no words of its own.
    const busy = r.w.conv('还在跑');
    const live = r.w.turn(busy, { status: 'running', prompt: '修一下' });
    // A conversation the user keeps: what ends there is theirs, also after they hand it back.
    const kept = r.w.conv('我自己来');
    lead.setFollow(kept.id, false);
    const mine = ended(r.w, kept, 0);
    // A fixed approval: always the user's card, whatever the rules say.
    const push = r.w.conv('发版');
    const asking = r.w.turn(push, { status: 'running', permission: { id: 'perm1', title: 'Bash', details: JSON.stringify({ command: 'git push --force origin main' }), allow: true, toolId: 'tool1' } });
    // A failed turn: the user's card as soon as it ends.
    const broken = r.w.conv('构建');
    ended(r.w, broken, 0, { status: 'failed', answer: '', error: 'boom' });
    await r.scans(lead, 20);
    assert.equal(r.state().handled.includes('t:' + mine.id), false, 'handled as the user\'s for good');
    assert.equal(r.llm.requests.some(request => request.prompt.includes('（ID ' + kept.id + '）') || request.prompt.includes('（ID ' + busy.id + '）')), false);
    assert.equal(asks(lead).some(item => item.conversationId === busy.id || item.conversationId === kept.id), false);
    assert.deepEqual([row(lead, busy).status, row(lead, busy).note, row(lead, busy).turn], ['running', '', live.id]);
    assert.equal(row(lead, kept), undefined);
    assert.deepEqual(asks(lead).filter(item => item.conversationId === push.id).map(item => item.kind), ['approval']);
    assert.equal(asking.decided, undefined, 'nothing approved on the user\'s behalf');
    assert.deepEqual(asks(lead).filter(item => item.conversationId === broken.id).map(item => item.kind), ['failed']);
    // Handed back: an old turn stays theirs; the running one, once it ends, is taken up at once.
    lead.setFollow(kept.id, true);
    Object.assign(live, { status: 'done', answer: '修好了，要我接着把测试补上吗？', finishedAt: later() });
    busy.status = 'done'; busy.last = { id: live.id, finishedAt: live.finishedAt };
    await r.scans(lead, 5);
    assert.equal(dids(lead).some(item => item.conversationId === busy.id && item.asked === live.answer && item.action === 'reply'), true);
    assert.equal(r.llm.requests.some(request => request.prompt.includes('（ID ' + kept.id + '）')), false);
    // Before 领航 was switched on: not taken up, no row for it.
    const early = r.w.conv('早先的');
    const old = r.w.turn(early, { status: 'done', answer: '要我接着查吗？', createdAt: ago(7_200_000), finishedAt: ago(7_100_000) });
    await r.scans(lead, 5);
    assert.equal(r.state().handled.includes('t:' + old.id), false);
    assert.equal(row(lead, early), undefined);
  } finally { await r.close(); }
});

test('the user typing there while 领航 thinks wins: its reply is not put into the turn they started, and no card is left about the old one', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('TestFlight 核查');
    ended(r.w, c, 0, { prompt: '帮我查下 TestFlight 为什么没出包' });
    let theirs;
    // The model decides to go on; meanwhile the user has typed the next message there and its turn runs.
    r.w.script = ({ event }) => {
      if (!/这一轮结束了/.test(event)) return '没事';
      theirs ??= r.w.turn(c, { status: 'running', prompt: '先别查了，我看到原因了' });
      return [['reply', { text: '接着查', reason: '只读，接着查' }]];
    };
    await r.settle(lead);
    assert.ok(theirs, 'the model was asked');
    assert.equal(r.w.counts.send, 0, 'nothing sent into the conversation');
    assert.deepEqual(theirs.blocks, []);
    assert.equal(dids(lead).some(item => item.action === 'reply'), false);
    assert.deepEqual(asks(lead), []);
    assert.equal(r.w.turns[c.id].length, 2);
    // Their turn ends: taken up as any other, once.
    Object.assign(theirs, { status: 'done', answer: '好的，不查了。还要我做什么吗？', finishedAt: later() });
    c.status = 'done'; c.last = { id: theirs.id, finishedAt: theirs.finishedAt };
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['nothing', {}]] : '没事';
    await r.scans(lead, 10);
    assert.equal(r.lines().filter(line => line.type === 'seen' && line.turnId === theirs.id).length, 1);
  } finally { await r.close(); }
});

test('what 领航 says by itself after a finished turn: with how far to go on it, never what cannot be taken back; 改口 takes it back once, while it is the last move', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('TestFlight 核查');
    const t = ended(r.w, c, 0);
    let refused = '';
    r.w.script = ({ event, results }) => {
      if (!/这一轮结束了/.test(event)) return '没事';
      // First it tries to settle a merge by itself: refused, and told to hand it over.
      if (/发布吗/.test(event)) { if (!results) return [['reply', { text: '发布吧', reason: '看着没问题' }]]; refused = results[0]; return [['ask_user', { question: '要不要发布', lean: '先别发' }]]; }
      return [['reply', { text: '接着查', reason: '只读的核对' }]];
    };
    await r.settle(lead);
    const sent = r.w.turns[c.id].at(-1);
    assert.equal(sent.prompt, '接着查\n' + REPLY_BOUNDARY, 'the conversation is told how far it may go');
    let [did] = dids(lead);
    assert.deepEqual([did.action, did.said, did.undo, did.amend], ['reply', '接着查', 'stop', true], 'the record keeps 领航\'s words alone, and can be taken back');
    assert.equal(lead.marks(sent.id).prompt, true);
    // 改口 needs the user's words; then the turn it started is stopped and their words go there as their own.
    await assert.rejects(lead.amend(did.id, '  '), /写上你本来想说的/);
    await lead.amend(did.id, '不用查了，收尾吧');
    assert.equal(sent.cancelRequested, true);
    const own = r.w.turns[c.id].at(-1);
    assert.equal(own.prompt, '刚才那句「接着查」是领航替我回的，不算。我的意思是：不用查了，收尾吧');
    assert.equal(lead.marks(own.id), undefined, 'what the user said instead is theirs, not 领航\'s');
    [did] = dids(lead);
    assert.deepEqual([did.amended, did.amend], ['不用查了，收尾吧', undefined]);
    await assert.rejects(lead.amend(did.id, '再改一次'), /已经改过口了/);
    assert.equal(r.w.counts.send, 2);
    // What it was corrected on is in what the model reads from then on.
    Object.assign(own, { status: 'done', answer: '好。那现在可以发布吗', finishedAt: later() });
    c.status = 'done'; c.last = { id: own.id, finishedAt: own.finishedAt };
    await r.settle(lead);
    assert.match(r.llm.requests.at(-1).prompt, /用户改口【TestFlight 核查】：你替他回的「接着查」不算，他说的是「不用查了，收尾吧」/);
    // A reply about publishing is not sent: the model hears why, and the user gets the card.
    assert.match(refused, /回不了头的事，不能替用户回/);
    assert.equal(r.w.counts.send, 2);
    assert.deepEqual(asks(lead).map(item => [item.asked, item.lean]), [['要不要发布', '先别发']]);
    // Once the conversation has gone on, an old line is no longer taken back from here.
    const d = r.w.conv('旧的');
    ended(r.w, d, 0);
    await r.settle(lead);
    const old = dids(lead).find(item => item.conversationId === d.id);
    assert.equal(old.amend, true);
    r.w.turns[d.id].at(-1).status = 'done';
    r.w.turn(d, { status: 'done', prompt: '我自己说', answer: '好' });
    assert.equal(dids(lead).find(item => item.id === old.id).amend, undefined);
    await assert.rejects(lead.amend(old.id, '晚了'), /已经往下走了/);
    assert.equal(t.id !== sent.id, true);
  } finally { await r.close(); }
});

test('an offer 领航 does not take up costs no turn: nothing is sent, the line says what was offered, and 还是要做 sends it on', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('改动审查');
    const t = ended(r.w, c, 0, { answer: '审查做完了。要不要把结论整理成评审意见？' });
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['skip', { offer: '把结论整理成评审意见', reason: '现在没人等着看' }]] : '没事';
    await r.settle(lead);
    assert.equal(r.w.counts.send, 0);
    assert.equal(r.w.turns[c.id].length, 1);
    let [did] = dids(lead);
    assert.deepEqual([did.action, did.asked, did.said, did.turnId, did.amend], ['skip', '把结论整理成评审意见', '', t.id, true]);
    assert.equal(lead.marks(t.id), undefined, 'the turn it read is not one it started');
    assert.equal(row(lead, c), undefined, 'the conversation is at rest');
    // 还是要做: the conversation is told to go ahead, as the user's own words.
    await lead.amend(did.id, '');
    const go = r.w.turns[c.id].at(-1);
    assert.equal(go.prompt, '你刚才提议的这件事，做吧：把结论整理成评审意见');
    assert.equal(lead.marks(go.id), undefined);
    [did] = dids(lead);
    assert.deepEqual([did.amended, did.amend], ['还是要做', undefined]);
  } finally { await r.close(); }
});

test('a job too big for 领航 alone: the card offers to raise this project\'s limits with 收下并合并, and what fits them later is 领航\'s', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const sized = (files, lines) => ({ files: Array.from({ length: files }, (_, index) => ({ path: 'src/f' + index + '.ts', status: 'modified', added: 1, removed: 0 })), added: lines, removed: 0 });
    const job = (name, id, changes) => {
      const c = r.w.conv(name, { job: 'review' });
      ended(r.w, c, 0, { answer: '做完了' });
      r.w.jobs[c.id] = { job: { id, conversationId: c.id, state: 'review', title: name, review: { verdict: 'pass' }, directory: '/w/' + id } };
      (r.w.changes ??= {})[c.id] = changes;
      return c;
    };
    let accepted = 0;
    r.w.script = ({ event }) => { if (!/等用户收下并合并/.test(event)) return '没事'; accepted += 1; return [['accept_job', { reason: '在门槛内' }]]; };
    const big = job('统一时区', 'j1', sized(13, 556));
    await r.settle(lead);
    assert.equal(accepted, 0, 'over the limits: the model is not asked');
    const [card] = asks(lead);
    assert.deepEqual([card.kind, card.limits, card.options], ['job', { files: 20, lines: 800 }, [ACCEPT, MINE]]);
    assert.match(card.why, /改了 13 个文件，超过 10 个；改了 556 行，超过 400 行/);
    assert.match(card.lean, /^收下并合并。/);
    assert.equal(card.advised, true, 'its view names an answer the card takes');
    // The limits go only with 收下并合并 itself, and only the user's.
    await assert.rejects(lead.answerAsk(card.id, { answer: MINE, rule: true }), /只有收下并合并的时候/);
    await assert.rejects(lead.answerAsk(card.id, { answer: ACCEPT, rule: true }, 'lead'), /只有收下并合并的时候/);
    await lead.answerAsk(card.id, { answer: ACCEPT, rule: true });
    assert.equal(r.w.counts.accept, 1);
    assert.deepEqual(r.state().limits, { app: { files: 20, lines: 800 } });
    assert.deepEqual(lead.view().limits, [{ projectId: 'app', files: 20, lines: 800 }]);
    assert.match(r.lines().at(-1).text, /项目 app 的合并门槛调到了 20 个文件、800 行/);
    // The next one that size is 领航's to accept; one past the raised limits asks again, offering the next step.
    job('再来一个', 'j2', sized(15, 600));
    await r.settle(lead);
    assert.equal(accepted, 1);
    assert.match(r.llm.requests.at(-1).prompt, /项目 app 的合并门槛，用户调到了 20 个文件、800 行/);
    assert.equal(r.w.counts.accept, 2);
    job('更大的', 'j3', sized(30, 900));
    await r.settle(lead);
    assert.deepEqual(asks(lead).at(-1).limits, { files: 40, lines: 1600 });
    // Back to the default: said in the thread, and gone from the view.
    lead.resetLimits('app');
    assert.deepEqual([r.state().limits, lead.view().limits], [{}, []]);
    assert.throws(() => lead.resetLimits('app'), /没有调过/);
    assert.equal(big.id.length > 0, true);
  } finally { await r.close(); }
});

test('这几件都按建议办: the cards whose view names an answer are answered with it, one by one; an approval is never among them', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    // A finished turn 领航 has a view on, in words only.
    const a = r.w.conv('冷启动');
    ended(r.w, a, 0, { answer: '手机端要不要也修？' });
    // One it split into questions, each with its view first.
    const b = r.w.conv('方案');
    ended(r.w, b, 0, { answer: '两处要你定' });
    // One it has no view on, and an approval a fixed rule sends to the user.
    const d = r.w.conv('没主意');
    ended(r.w, d, 0, { answer: '你想怎么做？' });
    const e = r.w.conv('推送');
    const pushing = r.w.turn(e, { status: 'running', permission: { id: 'perm1', title: 'Bash', details: JSON.stringify({ command: 'git push origin main' }), allow: true, toolId: 'tool1' } });
    r.w.script = ({ event }) => !/这一轮结束了/.test(event) ? '没事'
      : /手机端/.test(event) ? [['ask_user', { question: '手机端要不要也修', lean: '另开任务修，两端要一起改' }]]
        : /两处/.test(event) ? [['ask_user', { question: '两处要你定', questions: [{ question: '缓存', options: [{ label: '清掉' }, { label: '留着' }], lean: '清掉' }, { question: '日志', options: [{ label: '保留 7 天' }, { label: '保留 30 天' }], lean: '7 天够了' }] }]]
          : [['ask_user', { question: '你想怎么做' }]];
    await r.settle(lead);
    const cards = asks(lead);
    const of = c => cards.find(item => item.conversationId === c.id);
    assert.deepEqual([of(a).advised, of(b).advised, of(d).advised, of(e).advised], [true, true, undefined, undefined]);
    assert.equal(of(e).kind, 'approval');
    const result = await lead.followAll([of(a).id, of(b).id, of(d).id, of(e).id, 'gone']);
    assert.deepEqual(result.done, [of(a).id, of(b).id]);
    assert.deepEqual(result.left.map(item => [item.id, item.error]), [[of(d).id, '这张卡片没有可以直接照办的建议'], [of(e).id, '这张卡片没有可以直接照办的建议'], ['gone', '这张卡片已经处理过了']]);
    assert.equal(r.w.turns[a.id].at(-1).prompt, '按这个建议办：另开任务修，两端要一起改');
    assert.equal(r.w.turns[b.id].at(-1).prompt, '缓存：清掉\n日志：保留 7 天');
    const after = asks(lead);
    assert.deepEqual([after.find(item => item.id === of(a).id).resolved.follow, after.find(item => item.id === of(b).id).resolved.answer], [true, '清掉；保留 7 天']);
    assert.equal(pushing.permission.id, 'perm1', 'the approval still waits');
    assert.equal(after.find(item => item.id === of(e).id).resolved, null);
    await lead.answerAsk(of(e).id, { answer: ALLOW });
  } finally { await r.close(); }
});

test('where the user did not do as advised is what the model reads next; a kind of thing settled the same way often is offered as a rule, kept only with their answer', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    r.w.script = ({ event }) => !/这一轮结束了/.test(event) ? '没事'
      : /第四次/.test(event) ? [['ask_user', { question: '旧问题要不要修', lean: '修，你前三次都这么定', rule: '干活时顺手发现的小问题：直接让它修' }]]
        : /可以发布了吗/.test(event) ? [['ask_user', { question: '要不要发', lean: '先别发', rule: '以后直接发布' }]]
          : [['ask_user', { question: '旧问题要不要修', lean: '先不修，不影响这次改动' }]];
    // Three times it advised 先不修: once the user answered on the card, once in the conversation, once as advised.
    const a = r.w.conv('列表改版'); ended(r.w, a, 0, { answer: '发现一个旧问题，修吗' });
    const b = r.w.conv('详情页'); const asked = ended(r.w, b, 0, { answer: '有个旧问题，修吗' });
    const c = r.w.conv('设置页'); ended(r.w, c, 0, { answer: '还有个旧问题，修吗' });
    await r.settle(lead);
    // (Each conversation works for a task of its own, so the three are looked at at once: their cards come in any order.)
    const [first, second, third] = [a, b, c].map(conversation => asks(lead).find(item => item.conversationId === conversation.id));
    await lead.answerAsk(first.id, { answer: '要修复的' });
    r.w.turns[a.id].at(-1).status = 'done';
    const typed = r.w.turn(b, { status: 'running', prompt: '修吧，顺手的事' });
    await lead.answerAsk(third.id, { follow: true });
    r.w.turns[c.id].at(-1).status = 'done';
    await r.scans(lead, 5);
    assert.deepEqual([asks(lead).find(item => item.id === second.id).resolved.by, asks(lead).find(item => item.id === second.id).resolved.answer], ['elsewhere', ''], 'answered in the conversation: closed without words');
    assert.equal(asked.id !== typed.id, true);
    // The fourth time, the model is shown the two times they went the other way (not the one done as advised), and offers the rule.
    const d = r.w.conv('第四次'); ended(r.w, d, 0, { answer: '第四次：又一个旧问题，修吗' });
    await r.settle(lead);
    assert.doesNotMatch(r.llm.requests.at(-1).prompt,/【列表改版】旧问题/);
    lead.say('全局回顾'); await r.settle(lead);
    const prompt = r.llm.requests.at(-1).prompt;
    assert.match(prompt, /## 用户最近没照你的建议办的事/);
    assert.match(prompt, /【列表改版】旧问题要不要修｜你建议：先不修，不影响这次改动｜用户说：要修复的/);
    assert.match(prompt, /【详情页】旧问题要不要修｜你建议：先不修，不影响这次改动｜用户说：修吧，顺手的事/);
    assert.doesNotMatch(prompt.split('## 用户最近没照你的建议办的事')[1].split('## 所有对话现在的状态')[0], /【设置页】/);
    const card = asks(lead).at(-1);
    assert.equal(card.rule, '干活时顺手发现的小问题：直接让它修');
    // Kept only by the user, with an answer of theirs.
    await assert.rejects(lead.answerAsk(card.id, { answer: MINE, rule: true }), /回答这件事的时候/);
    await assert.rejects(lead.answerAsk(card.id, { answer: '修', rule: true }, 'lead'), /回答这件事的时候/);
    await lead.answerAsk(card.id, { answer: '修', rule: true });
    assert.equal(r.rules().at(-1), '干活时顺手发现的小问题：直接让它修');
    assert.match(r.lines().at(-1).text, /记下了一条规矩：干活时顺手发现的小问题：直接让它修/);
    // A rule about what cannot be taken back is not offered on such a card.
    const e = r.w.conv('版本'); ended(r.w, e, 0, { answer: '可以发布了吗' });
    r.w.turns[d.id].at(-1).status = 'done';
    await r.settle(lead);
    assert.equal(asks(lead).at(-1).rule, undefined);
  } finally { await r.close(); }
});

test('accepted but not merged: the conversation is told once to finish what is in its way; the second time, or when the model is unsure, the user gets the card', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('冷启动空白', { job: 'waiting' });
    const stuck = (answer) => {
      const turn = ended(r.w, c, 0, { answer, role: 'accept' });
      r.w.jobs[c.id] = { job: { id: 'j1', conversationId: c.id, state: 'waiting', reason: 'merge', mergeError: '工作目录里还有没提交的东西：a.png', title: '冷启动空白', review: { verdict: 'pass' }, directory: '/w/j1' } };
      c.job = 'waiting';
      return turn;
    };
    stuck('合并前发现有没提交的文件');
    let seen = '';
    r.w.script = ({ event }) => { if (!/已经收下了，但没合进去/.test(event)) return '没事'; seen = event; return [['accept_job', { reason: '没提交的改动它自己能处理' }]]; };
    await r.settle(lead);
    assert.match(seen, /工作目录里还有没提交的东西：a\.png/);
    assert.equal(r.w.counts.accept, 1);
    assert.deepEqual(asks(lead), []);
    const [did] = dids(lead);
    assert.deepEqual([did.action, did.reason], ['accept', '没提交的改动它自己能处理']);
    // Still not merged after that: no second try, the user decides.
    r.w.turns[c.id].at(-1).status = 'done';
    c.status = 'done';
    stuck('还是合不进去：有冲突');
    const requests = r.llm.requests.length;
    await r.settle(lead);
    assert.equal(r.llm.requests.length, requests);
    assert.equal(r.w.counts.accept, 1);
    const [card] = asks(lead);
    assert.deepEqual([card.kind, card.options], ['job', [MINE]]);
    assert.match(card.why, /收下了但没合进去/);
  } finally { await r.close(); }
});

test('what was sent from 领航\'s page is taken up as any turn: an answer on a card (按建议办) and a queued reply are read once they end', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const done = (c, answer = '查完了，还有别的吗？') => { const turn = r.w.turns[c.id].at(-1); Object.assign(turn, { status: 'done', answer, finishedAt: later() }); c.status = 'done'; c.last = { id: turn.id, finishedAt: turn.finishedAt }; return turn; };
    const read = c => r.llm.requests.filter(request => request.prompt.includes('（ID ' + c.id + '）') && /这一轮结束了/.test(request.prompt)).length;
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? (/手机端/.test(event) ? [['ask_user', { question: '手机端要不要也修', lean: '另开任务修' }]] : [['nothing', {}]]) : '没事';
    // A card answered on 领航's page.
    const c = r.w.conv('冷启动');
    ended(r.w, c, 0, { answer: '手机端要不要也修？' });
    await r.settle(lead);
    const [card] = asks(lead);
    await lead.answerAsk(card.id, { follow: true });
    done(c);
    await r.settle(lead);
    assert.equal(read(c), 2, 'the turn 按建议办 started is read at once');
    // Words passed on while a turn ran were queued: the turn that starts with them is 领航's when it comes.
    const d = r.w.conv('队列');
    r.w.sendMode = 'queued';
    r.w.script = ({ said, results }) => !said.startsWith('告诉队列') || results ? '好了' : [['send', { conversation: d.id, text: '先别动迁移' }]];
    lead.say('告诉队列');
    await r.settle(lead);
    r.w.sendMode = 'turn';
    r.w.turn(d, { status: 'running', prompt: '先别动迁移' });
    done(d, '好的，先不动。还有别的吗？');
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['nothing', {}]] : '没事';
    await r.settle(lead);
    assert.equal(read(d), 1);
  } finally { await r.close(); }
});

test('a card answered while 领航 looks the other way is not closed under the answer: its tick is kept, and nothing false is said of the user', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('列表改版');
    ended(r.w, c, 0, { answer: '有个旧问题，修吗' });
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['ask_user', { question: '旧问题要不要修', lean: '先不修', rule: '顺手发现的小问题：先不修' }]] : '没事';
    await r.settle(lead);
    const [card] = asks(lead);
    // The backend's loop looks while the turn the answer starts is being made (createTurn, then docker exec).
    const send = r.host.send;
    r.host.send = async (...args) => { const turn = await send(...args); lead.scan(); return turn; };
    await lead.answerAsk(card.id, { follow: true, rule: true });
    r.host.send = send;
    const [after] = asks(lead);
    assert.deepEqual([after.resolved.by, after.resolved.follow], ['user', true]);
    assert.equal(r.rules().at(-1), '顺手发现的小问题：先不修');
    // Done as advised: not among what the user did otherwise.
    r.w.turns[c.id].at(-1).status = 'done';
    ended(r.w, c, 0, { answer: '修好了，还有吗' });
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['nothing', {}]] : '没事';
    await r.settle(lead);
    assert.doesNotMatch(r.llm.requests.at(-1).prompt, /用户最近没照你的建议办的事/);
  } finally { await r.close(); }
});

test('改口 once, also when asked twice at the same moment; stopped but not sent, the thread says so and it can be tried again', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('核查');
    ended(r.w, c, 0);
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['reply', { text: '接着查', reason: '只读' }]] : '没事';
    await r.settle(lead);
    const [did] = dids(lead);
    r.w.throws.send = 'docker exec failed';
    await assert.rejects(lead.amend(did.id, '收尾吧'), /docker exec failed/);
    assert.match(r.lines().at(-1).text, /改口时我先让「核查」停下了那一轮，但你的话没发出去：docker exec failed/);
    assert.equal(dids(lead)[0].amend, true);
    delete r.w.throws.send;
    const sends = r.w.counts.send;
    const results = await Promise.allSettled([lead.amend(did.id, '收尾吧'), lead.amend(did.id, '收尾吧')]);
    assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(r.w.counts.send, sends + 1);
  } finally { await r.close(); }
});

test('what cannot be taken back is read widely; a project named like an object\'s own property keeps the default limits; raised limits never go down; an answer is advised only as a whole word', { timeout: 60_000 }, async () => {
  for (const words of ['合到 main，推吧', '发吧', '把旧目录移除，rm -rf build 也行', '回滚到上个版本并重启服务', '提个 PR 给上游', '发邮件告诉客户', '打个 tag v1.0', 'git push', 'merged it', '删掉缓存'])
    assert.equal(outward(words), true, words);
  for (const words of ['接着查', '接着查 dropdown 的样式', '先不整理', '看一下崩溃报告', '接着做手机端', '查一下 tagline 的文案'])
    assert.equal(outward(words), false, words);
  const pass = { review: { verdict: 'pass' } };
  const sized = (files, lines) => ({ files: Array.from({ length: files }, (_, index) => ({ path: 'f' + index, status: 'modified', added: 0, removed: 0 })), added: lines, removed: 0 });
  assert.deepEqual(raisedLimits(pass, sized(25, 700), { files: 30, lines: 500 }), { files: 30, lines: 800 });
  const r = await rig({delegated:true});
  try {
    r.seed(null, { ...on, limits: { other: { files: 99, lines: 9999 } } });
    const lead = r.lead();
    r.host.projects=()=>[{id:'app',accounts:[],defaultAccount:''},{id:'constructor',accounts:[],defaultAccount:''}];
    const c = r.w.conv('大活', { job: 'review', projectId: 'constructor' });
    ended(r.w, c, 0, { answer: '做完了' });
    r.w.jobs[c.id] = { job: { id: 'j1', conversationId: c.id, state: 'review', title: '大活', review: { verdict: 'pass' }, directory: '/w/j1' } };
    (r.w.changes ??= {})[c.id] = sized(300, 90000);
    r.w.script = ({ event }) => /等用户收下并合并/.test(event) ? [['accept_job', { reason: '在门槛内' }]] : '没事';
    await r.settle(lead);
    assert.equal(r.w.counts.accept, 0);
    assert.equal(asks(lead)[0].kind, 'job');
    assert.throws(() => lead.resetLimits('constructor'), /没有调过/);
    // An answer named at the start of a longer thought is not that answer.
    const d = r.w.conv('另一件', { job: 'review' });
    ended(r.w, d, 0, { answer: '做完了' });
    r.w.jobs[d.id] = { job: { id: 'j2', conversationId: d.id, state: 'review', title: '另一件', review: { verdict: 'unclear' }, directory: '/w/j2' } };
    await r.settle(lead);
    const card = asks(lead).find(item => item.conversationId === d.id);
    assert.equal(card.advised, undefined, 'no view: nothing to answer at once');
  } finally { await r.close(); }
});

test('what the user took back (改口) stays in what the model reads, with what was said for them and what they said', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('核查');
    ended(r.w, c, 0, { answer: '要我接着查吗？' });
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['reply', { text: '接着查', reason: '只读' }]] : '没事';
    await r.settle(lead);
    await lead.amend(dids(lead)[0].id, '不用查了');
    // Many lines later the model still reads it.
    for (let index = 0; index < 40; index += 1) lead.say('第 ' + index + ' 句');
    r.w.script = ({ said, results }) => said ? '好' : '没事';
    await r.settle(lead);
    const d = r.w.conv('另一个');
    ended(r.w, d, 0, { answer: '要我接着查吗？' });
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['nothing', {}]] : '好';
    await r.settle(lead);
    assert.doesNotMatch(r.llm.requests.at(-1).prompt,/【核查】要我接着查/);
    lead.say('全局回顾'); await r.settle(lead);
    const prompt = r.llm.requests.at(-1).prompt;
    assert.match(prompt.split('## 用户最近没照你的建议办的事')[1] ?? '', /【核查】要我接着查吗？｜你建议：替他回了「接着查」｜用户说：不用查了/);
  } finally { await r.close(); }
});

