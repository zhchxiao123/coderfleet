// 领航 as the user's stand-in, where it keeps out and where it acts: a finished turn is taken up by its task's session as soon as it
// ends, never a turn still running nor a conversation the user keeps, once per turn; what it says by itself after a finished turn is
// narrow and carries how far the conversation may go on it; a project's merge limits are raised on the card; several cards are
// answered as advised at once. The backend is the in-memory stand-in (lead-world.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACCEPT, ALLOW, MINE, outward, REPLY_BOUNDARY } from '../dist/lead.js';
import { offeredGrant } from '../dist/lead-work.js';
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
/** The conversation a task session's event is about, as the facts name it. */
const about = event => /对话「[^」]*」（ID ([\w-]+)）/.exec(event)?.[1] ?? '';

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

test('not while a turn runs, not in a conversation the user keeps, not before it was switched on; a fixed approval is the user\'s card at once, a failed turn the task session\'s', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    r.w.script = ({ event, results }) => results ? '' : /这一轮结束了/.test(event) ? [['reply', { conversation: about(event), text: '接着做', reason: '交代过' }]] : '没事';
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
    // A failed turn goes to its task's session (a transient one may be retried there); left alone there, it is the user's card.
    assert.equal(r.llm.requests.some(request => request.prompt.includes('（ID ' + broken.id + '）的这一轮失败了')), true);
    assert.deepEqual(asks(lead).filter(item => item.conversationId === broken.id).map(item => item.kind), ['failed']);
    assert.equal(row(lead, broken).status, 'waiting');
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
    let refused = '';
    // The model decides to go on; meanwhile the user has typed the next message there and its turn runs.
    r.w.script = ({ event, results }) => {
      if (!/这一轮结束了/.test(event)) return '没事';
      if (results) { refused = results[0]; return ''; }
      theirs ??= r.w.turn(c, { status: 'running', prompt: '先别查了，我看到原因了' });
      return [['reply', { conversation: c.id, text: '接着查', reason: '只读，接着查' }]];
    };
    await r.settle(lead);
    assert.ok(theirs, 'the model was asked');
    assert.match(refused, /它还在跑，不往里插话/, 'the model hears why');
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

test('what 领航 says by itself after a finished turn: with how far to go on it, never what cannot be taken back; that goes to the user on a card, and the work goes on', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('TestFlight 核查');
    const t = ended(r.w, c, 0);
    let refused = '';
    r.w.script = ({ event, results }) => {
      if (!/这一轮结束了/.test(event)) return '没事';
      // First it tries to settle a release by itself: refused, and told to hand it over.
      if (/发布吗/.test(event)) {
        if (!results) return [['reply', { conversation: about(event), text: '发布吧', reason: '看着没问题' }]];
        if (!refused) { refused = results[0]; return [['ask_user', { question: '要不要发布', lean: '先别发', conversation: about(event) }]]; }
        return '';
      }
      return results ? '' : [['reply', { conversation: about(event), text: '接着查', reason: '只读的核对' }]];
    };
    await r.settle(lead);
    const sent = r.w.turns[c.id].at(-1);
    assert.equal(sent.prompt, '接着查\n' + REPLY_BOUNDARY, 'the conversation is told how far it may go');
    const [did] = dids(lead);
    assert.deepEqual([did.action, did.said, did.undo, did.sentAs], ['reply', '接着查', 'stop', '接着查\n' + REPLY_BOUNDARY], 'the record keeps 领航\'s words, and the turn it started can be stopped');
    assert.equal(did.amend, undefined, '改口 is gone');
    assert.equal(lead.marks(sent.id).prompt, true);
    // A reply about publishing is not sent: the model hears why, and the user gets the card.
    Object.assign(sent, { status: 'done', answer: '查完了。那现在可以发布吗', finishedAt: later() });
    c.status = 'done'; c.last = { id: sent.id, finishedAt: sent.finishedAt };
    await r.settle(lead);
    assert.match(refused, /回不了头的事，不能替用户说/);
    assert.equal(r.w.counts.send, 1);
    assert.deepEqual(asks(lead).map(item => [item.kind, item.conversationId, item.asked, item.lean]), [['decide', c.id, '要不要发布', '先别发']]);
    assert.equal(t.id !== sent.id, true);
  } finally { await r.close(); }
});

// Every change past the limits is risky (jobs.ts `risky`): the rule has it reviewed first (复审), and only once that passed for
// the version handed back is it held back by its size alone.
test('a job too big for the project\'s merge rule: once its review passed, the card offers to raise its limits with 收下并合并, and what fits them later is 领航\'s', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const sized = (files, lines) => ({ files: Array.from({ length: files }, (_, index) => ({ path: 'src/f' + index + '.ts', status: 'modified', added: 1, removed: 0 })), added: lines, removed: 0 });
    const job = (name, id, changes) => {
      const c = r.w.conv(name);
      r.w.branch(c, { id });
      (r.w.changes ??= {})[c.id] = changes;
      ended(r.w, c, 0, { answer: '做完了' });
      return c;
    };
    r.w.script = () => '没事';
    // (Each review the rule arranged passes: its turn ends with the verdict line.)
    const reviewed = async () => {
      await r.scans(lead, 10);
      for (const review of r.w.reviews.filter(item => item.turn.status === 'running')) {
        Object.assign(review.turn, { status: 'done', answer: '看过了。\n结论：通过\n- 对得上\n测试：npm test 3 passed', finishedAt: later() });
        review.conversation.last = { id: review.turn.id, finishedAt: review.turn.finishedAt };
      }
      await r.settle(lead);
      await r.scans(lead, 10);
    };
    const big = job('统一时区', 'j1', sized(13, 556));
    await reviewed();
    assert.equal(r.w.counts.review, 1, 'the rule had it reviewed, once');
    // Over the limits: the card is written by code at once, nothing merged.
    assert.equal(r.w.counts.accept, 0);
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
    assert.deepEqual(r.state().grants, { app: { files: 20, lines: 800 } });
    assert.deepEqual(lead.view().limits, [{ projectId: 'app', files: 20, lines: 800 }]);
    assert.match(r.lines().at(-1).text, /项目 app 以后复审通过、不删文件、不超过 20 个文件和 800 行的，我直接合。/);
    // The next one that size is 领航's to accept; one past the raised limits asks again, offering the next step.
    job('再来一个', 'j2', sized(15, 600));
    await reviewed();
    assert.match(r.llm.requests.findLast(entry => !entry.results).prompt, /项目 app 的合并规矩：复审通过、不删文件、20 个文件和 800 行以内的，你直接合/);
    assert.equal(r.w.counts.accept, 2);
    job('更大的', 'j3', sized(30, 900));
    await reviewed();
    assert.equal(r.w.counts.accept, 2);
    assert.deepEqual(asks(lead).at(-1).limits, { files: 40, lines: 1600 });
    // Taken back: said in the thread, gone from the view; every merge there is the user's again.
    lead.resetLimits('app');
    assert.deepEqual([r.state().grants, lead.view().limits], [{}, []]);
    assert.match(r.lines().at(-1).text, /项目 app 的合并改回了都先问你/);
    assert.throws(() => lead.resetLimits('app'), /没有让我直接合/);
    assert.equal(big.id.length > 0, true);
  } finally { await r.close(); }
});

test('这几件都按建议办: the cards whose view names an answer are answered with it, one by one, and each answer goes back to its task; an approval is never among them', { timeout: 60_000 }, async () => {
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
    r.w.script = ({ event, results }) => results ? ''
      // The user's answer comes back to the session that asked: it passes it on.
      : /用户回了你出的卡片/.test(event) ? [['reply', { conversation: /对话 ID ([\w-]+)/.exec(event)[1], text: /<用户的回答>\n([\s\S]*)\n<\/用户的回答>/.exec(event)[1], reason: '用户定的' }]]
      : !/这一轮结束了/.test(event) ? '没事'
      : /手机端/.test(event) ? [['ask_user', { conversation: about(event), question: '手机端要不要也修', lean: '另开任务修，两端要一起改' }]]
        : /两处/.test(event) ? [['ask_user', { conversation: about(event), question: '两处要你定', questions: [{ question: '缓存', options: [{ label: '换新的' }, { label: '留着' }], lean: '换新的' }, { question: '日志', options: [{ label: '保留 7 天' }, { label: '保留 30 天' }], lean: '7 天够了' }] }]]
          : [['ask_user', { conversation: about(event), question: '你想怎么做' }]];
    await r.settle(lead);
    const cards = asks(lead);
    const of = c => cards.find(item => item.conversationId === c.id);
    assert.deepEqual([of(a).advised, of(b).advised, of(d).advised, of(e).advised], [true, true, undefined, undefined]);
    assert.equal(of(e).kind, 'approval');
    const result = await lead.followAll([of(a).id, of(b).id, of(d).id, of(e).id, 'gone']);
    assert.deepEqual(result.done, [of(a).id, of(b).id]);
    assert.deepEqual(result.left.map(item => [item.id, item.error]), [[of(d).id, '这张卡片没有可以直接照办的建议'], [of(e).id, '这张卡片没有可以直接照办的建议'], ['gone', '这张卡片已经处理过了']]);
    const after = asks(lead);
    assert.deepEqual([after.find(item => item.id === of(a).id).resolved.follow, after.find(item => item.id === of(b).id).resolved.answer], [true, '缓存：换新的\n日志：保留 7 天']);
    // Each answer is put to its task's session, which passes it on word for word: the user's answer, not 领航's words.
    await r.settle(lead);
    assert.equal(r.w.turns[a.id].at(-1).prompt, '按这个建议办：另开任务修，两端要一起改');
    assert.equal(r.w.turns[b.id].at(-1).prompt, '缓存：换新的\n日志：保留 7 天');
    assert.equal(pushing.permission.id, 'perm1', 'the approval still waits');
    assert.equal(asks(lead).find(item => item.id === of(e).id).resolved, null);
    await lead.answerAsk(of(e).id, { answer: ALLOW });
  } finally { await r.close(); }
});

test('where the user did not do as advised is what the model reads next, and is offered to keep in 记忆, kept only with their say', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    r.w.script = ({ event, results }) => results || !/这一轮结束了/.test(event) ? ''
      : /第四次/.test(event) ? [['ask_user', { conversation: about(event), question: '旧问题要不要修', lean: '修，你前三次有两次这么定' }]]
        : /推送/.test(event) ? [['ask_user', { conversation: about(event), question: '要不要推', lean: '建议推，好上真机看', questions: [{ question: '7 个提交要推到 main 吗？', options: [{ label: '推送到 main（建议）' }, { label: '先不推' }] }] }]]
        : [['ask_user', { conversation: about(event), question: '旧问题要不要修', lean: '先不修，不影响这次改动' }]];
    // Three times it advised 先不修: twice the user answered otherwise on the card, once as advised.
    const a = r.w.conv('列表改版'); ended(r.w, a, 0, { answer: '发现一个旧问题，修吗' });
    const b = r.w.conv('详情页'); ended(r.w, b, 0, { answer: '有个旧问题，修吗' });
    const c = r.w.conv('设置页'); ended(r.w, c, 0, { answer: '还有个旧问题，修吗' });
    // A card split into questions with its view on the whole card only: the first option of each is the advice.
    const e = r.w.conv('推送'); ended(r.w, e, 0, { answer: '推送吗' });
    await r.settle(lead);
    const pushed = asks(lead).find(item => item.conversationId === e.id);
    assert.equal(pushed.advised, true);
    await lead.answerAsk(pushed.id, { answers: { '7 个提交要推到 main 吗？': '推送到 main（建议）' } });
    // (Each conversation works for a task of its own, so the three are looked at at once: their cards come in any order.)
    const [first, second, third] = [a, b, c].map(conversation => asks(lead).find(item => item.conversationId === conversation.id));
    await lead.answerAsk(first.id, { answer: '要修复的' });
    await lead.answerAsk(second.id, { answer: '修吧，顺手的事' });
    await lead.answerAsk(third.id, { follow: true });
    await r.settle(lead);
    // Each answer against its advice is offered as a line of 记忆; nothing is written until the user keeps it.
    const offered = lead.view().remembering;
    assert.deepEqual(offered.map(item => item.from).sort(), [first.id, second.id].sort());
    assert.match(offered[0].text, /像「旧问题要不要修」这类事，照「(要修复的|修吧，顺手的事)」来/);
    assert.equal(r.home('memory.md').includes('旧问题要不要修'), false);
    // The model is shown the two times they went the other way (not the one done as advised).
    const d = r.w.conv('第四次'); ended(r.w, d, 0, { answer: '第四次：又一个旧问题，修吗' });
    await r.settle(lead);
    assert.doesNotMatch(r.llm.requests.at(-1).prompt, /【列表改版】旧问题/, 'another task\'s are not in this task\'s session');
    lead.say('全局回顾'); await r.settle(lead);
    const prompt = r.llm.requests.at(-1).prompt;
    assert.match(prompt, /## 用户最近没照你的建议办的事/);
    assert.match(prompt, /【列表改版】旧问题要不要修｜你建议：先不修，不影响这次改动｜用户说：要修复的/);
    assert.match(prompt, /【详情页】旧问题要不要修｜你建议：先不修，不影响这次改动｜用户说：修吧，顺手的事/);
    assert.doesNotMatch(prompt.split('## 用户最近没照你的建议办的事')[1].split('## 所有对话现在的状态')[0], /【设置页】/);
    // Kept only with the user's say.
    lead.settleRemember(offered[0].id, { action: 'save' });
    assert.match(r.home('memory.md'), /旧问题要不要修/);
  } finally { await r.close(); }
});

test('accepted but not merged: the merge is the user\'s card again, never pushed again by 领航', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('冷启动空白');
    ended(r.w, c, 0, { answer: '合并前发现有没提交的文件', role: 'accept' });
    r.w.branch(c, { id: 'j1', approved: { target: 'main', head: 'h1', key: 'k1' }, mergeError: '工作目录里还有没提交的东西：a.png' });
    let seen = '';
    r.w.script = ({ event, results }) => {
      if (results || !/确认了合并但没合进去/.test(event)) return '没事';
      seen = event;
      return '没事';
    };
    await r.settle(lead);
    assert.match(seen, /工作目录里还有没提交的东西：a\.png/);
    assert.match(seen, /合并由用户定/, 'the session is told it is the user\'s');
    assert.equal(r.w.counts.accept, 0);
    assert.deepEqual(dids(lead), []);
    const [card] = asks(lead);
    assert.deepEqual([card.kind, card.options], ['job', [MINE]]);
    assert.match(card.why, /确认了合并但没合进去/);
  } finally { await r.close(); }
});

test('what was sent from 领航\'s page or its sessions is taken up as any turn: a reply on the user\'s card answer (按建议办) and a queued message are read once they end', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const done = (c, answer = '查完了，还有别的吗？') => { const turn = r.w.turns[c.id].at(-1); Object.assign(turn, { status: 'done', answer, finishedAt: later() }); c.status = 'done'; c.last = { id: turn.id, finishedAt: turn.finishedAt }; return turn; };
    const read = c => r.llm.requests.filter(request => !request.results && request.prompt.includes('（ID ' + c.id + '）') && /这一轮结束了/.test(request.prompt)).length;
    r.w.script = ({ event, results }) => results ? ''
      : /用户回了你出的卡片/.test(event) ? [['reply', { conversation: /对话 ID ([\w-]+)/.exec(event)[1], text: '另开任务修', reason: '用户定的' }]]
      : /这一轮结束了/.test(event) ? (/手机端/.test(event) ? [['ask_user', { conversation: about(event), question: '手机端要不要也修', lean: '另开任务修' }]] : [['nothing', {}]]) : '没事';
    // A card answered on 领航's page: the session passes it on, and the turn that starts is read once it ends.
    const c = r.w.conv('冷启动');
    ended(r.w, c, 0, { answer: '手机端要不要也修？' });
    await r.settle(lead);
    const [card] = asks(lead);
    await lead.answerAsk(card.id, { follow: true });
    await r.settle(lead);
    assert.equal(r.w.turns[c.id].at(-1).prompt, '另开任务修\n' + REPLY_BOUNDARY);
    done(c);
    await r.settle(lead);
    assert.equal(read(c), 2, 'the turn the answer started is read at once');
    // Words passed on while a turn ran were queued: the turn that starts with them is 领航's when it comes.
    const d = r.w.conv('队列');
    r.w.sendMode = 'queued';
    r.w.script = ({ said, results }) => !said.startsWith('告诉队列') || results ? '好了' : [['send', { conversation: d.id, text: '先别动迁移' }]];
    lead.say('告诉队列');
    await r.settle(lead);
    r.w.sendMode = 'turn';
    r.w.turn(d, { status: 'running', prompt: '先别动迁移', instruction: {source:'relay', queueId:r.w.queued.at(-1).followUp.id} });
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
    const c = r.w.conv('依赖');
    // An approval 领航 is unsure of: it hands it to the user on that turn's own card, with a rule to keep.
    const turn = r.w.turn(c, { status: 'running', permission: { id: 'perm1', title: 'Bash', details: JSON.stringify({ command: 'npm install left-pad' }), allow: true, toolId: 'tool1' } });
    r.w.script = ({ event, results }) => results || !/等批准/.test(event) ? '' : [['ask_user', { conversation: c.id, question: '要装一个新依赖', lean: '可以装', rule: '装开发依赖：直接批' }]];
    await r.settle(lead);
    const [card] = asks(lead);
    assert.deepEqual([card.kind, card.rule], ['approval', '装开发依赖：直接批']);
    // The backend's loop looks while the answer is being delivered: the card is no longer waiting before the answer returns.
    const answer = r.host.answer;
    r.host.answer = async (...args) => { const done = await answer(...args); lead.scan(); return done; };
    await lead.answerAsk(card.id, { answer: ALLOW, rule: true });
    r.host.answer = answer;
    assert.deepEqual(turn.decided, { id: 'perm1', decision: 'allow' });
    const [after] = asks(lead);
    assert.deepEqual([after.resolved.by, after.resolved.answer], ['user', ALLOW]);
    assert.equal(r.rules().at(-1), '装开发依赖：直接批');
  } finally { await r.close(); }
});

test('what cannot be taken back is read widely; a project named like an object\'s own property keeps the default limits; raised limits never go down; an answer is advised only as a whole word', { timeout: 60_000 }, async () => {
  for (const words of ['合到 main，推吧', '发吧', '把旧目录移除，rm -rf build 也行', '回滚到上个版本并重启服务', '提个 PR 给上游', '发邮件告诉客户', '打个 tag v1.0', 'git push', 'merged it', '删掉缓存'])
    assert.equal(outward(words), true, words);
  for (const words of ['接着查', '接着查 dropdown 的样式', '先不整理', '看一下崩溃报告', '接着做手机端', '查一下 tagline 的文案'])
    assert.equal(outward(words), false, words);
  const sized = (files, lines) => ({ files: Array.from({ length: files }, (_, index) => ({ path: 'f' + index, status: 'modified', added: 0, removed: 0 })), added: lines, removed: 0 });
  assert.deepEqual(offeredGrant({ files: 30, lines: 500 }, '', sized(25, 700)), { files: 30, lines: 800 });
  const r = await rig({delegated:true});
  try {
    r.seed(null, { ...on, grants: { other: { files: 99, lines: 9999 } } });
    const lead = r.lead();
    r.host.projects=()=>[{id:'app',accounts:[],defaultAccount:''},{id:'constructor',accounts:[{name:'reviewer',type:'codex',used:0}],defaultAccount:'reviewer'}];
    r.w.verdict = '结论：通过\n测试：通过';
    const c = r.w.conv('大活', { projectId: 'constructor' });
    r.w.branch(c);
    (r.w.changes ??= {})[c.id] = sized(300, 90000);
    ended(r.w, c, 0, { answer: '做完了' });
    r.w.script = () => '没事';
    await r.scans(lead, 20);
    assert.equal(r.w.counts.accept, 0);
    assert.equal(asks(lead)[0].kind, 'job');
    // (Granted by this rig in its project with the default limits, never another project's: taken back once, then there is none.)
    assert.match(asks(lead)[0].why, /改了 300 个文件，超过 10 个/);
    lead.resetLimits('constructor');
    assert.throws(() => lead.resetLimits('constructor'), /没有让我直接合/);
    // An answer named at the start of a longer thought is not that answer.
    // An explicitly skipped review of a sensitive change still cannot authorize a merge.
    const d = r.w.conv('另一件');
    r.w.branch(d,{owner:{taskId:'task',reviewPolicy:'skip'}});
    (r.w.changes ??= {})[d.id] = { files: [{ path: 'src/auth.ts', status: 'modified', added: 1, removed: 0 }], added: 1, removed: 0 };
    ended(r.w, d, 0, { answer: '做完了' });
    await r.scans(lead, 20);
    const card = asks(lead).find(item => item.conversationId === d.id);
    assert.equal(card.advised, undefined, 'no view: nothing to answer at once');
  } finally { await r.close(); }
});

test('the user\'s own answer on a card reaches the conversation, also when it names what 领航 may not say by itself', { timeout: 60_000 }, async () => {
  const r = await rig({delegated:true});
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('缓存');
    ended(r.w, c, 0, { answer: '旧缓存要清掉吗？' });
    const results = [];
    r.w.script = ({ event, results: got }) => {
      if (got) { results.push(got[0]); return ''; }
      if (/用户回了你出的卡片/.test(event)) return [['reply', { conversation: c.id, text: /<用户的回答>\n([\s\S]*)\n<\/用户的回答>/.exec(event)[1], reason: '用户定的' }]];
      return /这一轮结束了/.test(event) ? [['ask_user', { conversation: c.id, question: '旧缓存要不要清掉', lean: '清掉' }]] : '';
    };
    await r.settle(lead);
    const [card] = asks(lead);
    await lead.answerAsk(card.id, { answer: '清掉吧' });
    await r.settle(lead);
    // 领航 by itself never says 清掉 there (`outward`); the user did, on the card: it is theirs to have said.
    assert.equal(r.w.counts.send, 1, 'the user\'s answer was passed on: ' + results.at(-1));
    assert.match(r.w.turns[c.id].at(-1).prompt, /^清掉吧/);
  } finally { await r.close(); }
});
