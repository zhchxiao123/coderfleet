// 领航 after a crash, or an action whose outcome is not known: what it set out to do is written first (an intent), and what has no
// recorded end goes to the user as a recheck card; its conversation is paused until they look, and nothing is done twice.
// The backend is a stand-in kept in memory: a crash is an action that never returns, before or after it took effect, and a restart
// is a new Lead on the same state directory. The model is the scripted one the other 领航 tests use.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lead, MINE } from '../dist/lead.js';
import { systemModel, until } from './helpers.mjs';

const UNCONFIRMED = 'The reply was delivered but not confirmed yet. It will not be resent.';
const HELPER_DOWN = '机器助手没有在运行，到设置里启动它';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** After the moment 领航 was switched on: what it handles. */
const later = () => new Date(Date.now() + 2000).toISOString();

/** The conversations, turns and jobs 领航 sees, and what it did to them; `crash` makes an action never return, before or after it took effect. */
function world() {
  let n = 0;
  const w = {
    conversations: [], turns: {}, jobs: {}, queued: [], frozen: [],
    counts: { answer: 0, send: 0, stop: 0, accept: 0, start: 0 },
    crash: {}, throws: {}, sendMode: 'turn',
  };
  w.id = prefix => prefix + (++n);
  w.conv = (name, extra = {}) => {
    const conversation = { id: w.id('c'), projectId: 'app', name, status: 'done', attention: false, job: '', account: 'a', ...extra };
    w.conversations.push(conversation);
    w.turns[conversation.id] = [];
    return conversation;
  };
  w.turn = (conversation, extra = {}) => {
    const running = extra.status === 'running';
    const turn = { id: w.id('t'), origin: 'node', conversationId: conversation.id, projectId: 'app', prompt: 'p', status: 'done', answer: '', tools: [], blocks: [],
      requestedModel: '', createdAt: later(), resumeId: '', ...(running ? {} : { finishedAt: later() }), ...extra };
    w.turns[conversation.id].push(turn);
    conversation.last = { id: turn.id, finishedAt: turn.finishedAt ?? '' };
    conversation.status = running ? 'running' : turn.status;
    return turn;
  };
  w.find = id => Object.values(w.turns).flat().find(turn => turn.id === id);
  w.byId = id => w.conversations.find(item => item.id === id);
  // An action: refused (`throws`), or done and counted; `crash` 'before' or 'after' it took effect leaves it hanging for good.
  w.gate = async (name, effect) => {
    if (w.crash[name] === 'before') return new Promise((_, reject) => w.frozen.push(reject));
    if (w.throws[name]) throw new Error(w.throws[name]);
    const result = effect();
    w.counts[name] += 1;
    if (w.crash[name] === 'after') return new Promise((_, reject) => w.frozen.push(reject));
    return result;
  };
  return w;
}

function hostOf(w, port) {
  return {
    llm: () => ({ name: 'm', provider: 'anthropic', apiKey: 'sk-ant-test', model: 'm', baseUrl: 'http://127.0.0.1:' + port, proxy: '', problem: '' }),
    models: () => ({ names: ['m'], chosen: '' }),
    conversations: () => w.conversations.map(item => ({ ...item })),
    turns: id => [...w.turns[id] ?? []],
    liveTurns: () => Object.values(w.turns).flat().filter(turn => turn.status === 'running' || turn.status === 'starting'),
    job: id => w.jobs[id],
    changes: async () => ({ files: [{ path: 'src/a.ts', status: 'modified', added: 1, removed: 0 }], added: 1, removed: 0 }),
    answer: (turnId, input) => w.gate('answer', () => { const turn = w.find(turnId); delete turn.permission; turn.decided = input; }),
    send: (id, text) => w.gate('send', () => {
      const conversation = w.byId(id);
      if (w.sendMode === 'message') { const turn = w.turns[id].findLast(item => item.status === 'running'); turn.blocks.push({ kind: 'user', text }); return turn.id; }
      if (w.sendMode === 'queued') { w.queued.push({ id, text }); return ''; }
      return w.turn(conversation, { prompt: text, status: 'running' }).id;
    }),
    accept: id => w.gate('accept', () => {
      const turn = w.turn(w.byId(id), { role: 'accept', status: 'running' });
      w.jobs[id] = { ...w.jobs[id], job: { ...w.jobs[id].job, state: 'working' } };
      w.byId(id).job = 'working';
      return turn.id;
    }),
    stop: turnId => w.gate('stop', () => { w.find(turnId).cancelRequested = true; }),
    exec: async () => '',
    file: () => { throw new Error('no files here'); },
    projects: () => [{ id: 'app', accounts: [{ name: 'a', type: 'claude', used: 0 }], defaultAccount: 'a' }],
    start: (projectId, account, text) => w.gate('start', () => {
      const conversation = w.conv(text.slice(0, 12));
      const turn = w.turn(conversation, { prompt: text, status: 'running' });
      return { conversationId: conversation.id, turnId: turn.id, job: false, reason: '' };
    }),
  };
}

/** A state directory, a world, a scripted model; `lead()` is the backend (re)started on them. */
async function rig() {
  const w = world();
  const event = prompt => prompt.split('## 现在要你处理的事\n')[1] ?? '';
  const said = prompt => prompt.split('## 用户刚对你说\n')[1] ?? '';
  w.script = () => '没事';
  const llm = await systemModel((prompt, results) => w.script({ prompt, event: event(prompt), said: said(prompt), results }));
  const directory = mkdtempSync(join(tmpdir(), 'cf-lead-recheck-'));
  const host = hostOf(w, llm.port);
  const file = name => join(directory, 'lead', name);
  const r = {
    w, llm, directory, host,
    lead: () => new Lead(directory, host),
    /** The thread as written, every line. */
    lines: () => { try { return readFileSync(file('thread.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch { return []; } },
    state: () => JSON.parse(readFileSync(file('state.json'), 'utf8')),
    rechecks: () => r.lines().filter(line => line.type === 'ask' && line.kind === 'recheck'),
    /** Lines written before the Lead is built: a card, an intent, the state. */
    seed: (lines, state) => {
      mkdirSync(join(directory, 'lead'), { recursive: true });
      if (lines) writeFileSync(file('thread.jsonl'), lines.map(line => JSON.stringify(line)).join('\n') + '\n');
      if (state) writeFileSync(file('state.json'), JSON.stringify(state));
    },
    /** Runs what waits until 领航 is idle. */
    settle: async lead => { lead.scan(); await sleep(20); await until(() => lead.view().working, value => value === null, 'idle'); },
    /** Scans `times` times and waits for 领航 to be idle. */
    scans: async (lead, times = 60) => { for (let index = 0; index < times; index += 1) { lead.scan(); await sleep(5); } await until(() => lead.view().working, value => value === null, 'idle'); },
    close: async () => { for (const reject of r.w.frozen) reject(new Error('the old process is gone')); await sleep(50); await llm.close(); },
  };
  return r;
}

const askLine = (id, conversation, turn, extra = {}) => ({ id, at: new Date(Date.now() - 60_000).toISOString(), type: 'ask', kind: 'finished', key: 't:' + turn.id,
  conversationId: conversation.id, conversation: conversation.name, projectId: 'app', turnId: turn.id, asked: '选 A 还是 B', why: '', lean: '', options: [MINE], free: true, evidence: [], ...extra });
const past = new Date(Date.now() - 3_600_000).toISOString();

// The eight actions: how each comes about, what the model does, which of the backend's actions it is, where a crash hangs it.
const ACTIONS = {
  approve: {
    action: 'answer', event: true,
    setup(w) {
      const c = w.conv('登录页重构');
      const t = w.turn(c, { status: 'running', permission: { id: 'perm1', title: 'Bash', details: JSON.stringify({ command: 'ls' }), allow: true, toolId: 'tool1' } });
      return { c, origin: 'p:' + t.id + ':perm1' };
    },
    script: ({ event }) => /等批准/.test(event) ? [['approve', { reason: '只是列目录' }]] : '没事',
  },
  answer_question: {
    action: 'answer', event: true,
    setup(w) {
      const c = w.conv('选方案');
      const t = w.turn(c, { status: 'running', permission: { id: 'perm2', title: 'AskUserQuestion', details: '', questions: [{ question: '选哪个', header: '', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] }] } });
      return { c, origin: 'p:' + t.id + ':perm2' };
    },
    script: ({ event }) => /选择题/.test(event) ? [['answer_question', { answers: { 选哪个: 'A' }, reason: '规矩说选 A' }]] : '没事',
  },
  reply: {
    action: 'send', event: true,
    setup(w) {
      const c = w.conv('测试也改');
      const t = w.turn(c, { status: 'done', answer: '要不要顺手把测试也改了？' });
      return { c, origin: 't:' + t.id };
    },
    script: ({ event }) => /这一轮结束了/.test(event) ? [['reply', { text: '改吧，测试一起改', reason: '你说过要改' }]] : '没事',
  },
  accept_job: {
    action: 'accept', event: true,
    setup(w) {
      const c = w.conv('首页改版', { job: 'review' });
      const t = w.turn(c, { status: 'done', answer: '做完了' });
      w.jobs[c.id] = { job: { id: 'j1', conversationId: c.id, state: 'review', title: '首页改版', review: { verdict: 'pass' }, directory: '/w/j1' }, criteria: [{ text: '首页能打开', state: 'done' }] };
      return { c, origin: ['j', c.id, 'j1', 'review', '', t.id].join(':') };
    },
    script: ({ event }) => /等用户收下并合并/.test(event) ? [['accept_job', { reason: '复审过了，改动小' }]] : '没事',
  },
  send: {
    action: 'send', event: false, words: '告诉它先别动数据库迁移',
    setup(w) { return { c: w.conv('支付回调') }; },
    call: ({ c }) => ['send', { conversation: c.id, text: '先别动数据库迁移' }],
  },
  stop: {
    action: 'stop', event: false, words: '让它停下',
    setup(w) { const c = w.conv('跑偏了'); w.turn(c, { status: 'running' }); return { c }; },
    call: ({ c }) => ['stop', { conversation: c.id }],
  },
  start_work: {
    action: 'start', event: false, words: '在 app 里开个对话，看看首页文案有什么问题',
    setup() { return { c: undefined }; },
    call: () => ['start_work', { project: 'app', text: '看看首页文案有什么问题', playbook: 'investigate' }],
  },
  answer_card: {
    action: 'send', event: false, words: '回它：选 A',
    setup(w, r) {
      const c = w.conv('选 A 还是 B');
      const t = w.turn(c, { status: 'done', answer: '选 A 还是 B？', finishedAt: past });
      r.seed([askLine('a1', c, t)], { enabled: true, since: new Date(Date.now() - 7_200_000).toISOString(), handled: ['t:' + t.id], rules: [], manual: [], dismissed: {}, pending: [] });
      return { c };
    },
    call: () => ['answer_card', { card: 'a1', answer: 'A' }],
  },
};

/** Sets an action up, lets it take place up to `crash` ('before' or 'after' it took effect) and leaves the old process hanging. */
async function crashed(r, name, crash) {
  const spec = ACTIONS[name];
  const target = spec.setup(r.w, r);
  if (spec.event) r.w.script = spec.script;
  else {
    let done = false;
    r.w.script = ({ said, results }) => {
      if (!said.startsWith(spec.words) || done) return '好了';
      if (results) { done = true; return '好了'; }
      return [spec.call(target)];
    };
  }
  const lead = r.lead();
  if (!r.lines().length) lead.setEnabled(true);
  // What happens after 领航 was switched on is its to handle.
  if (spec.event) for (const turn of Object.values(r.w.turns).flat()) if (turn.finishedAt) { turn.finishedAt = later(); r.w.byId(turn.conversationId).last.finishedAt = turn.finishedAt; }
  r.w.crash = { [spec.action]: crash };
  if (spec.event) lead.scan(); else lead.say(spec.words);
  await until(() => r.w.frozen.length, value => value === 1, name + ' hanging ' + crash);
  r.w.crash = {};
  return { ...target, old: lead, origin: target.origin ?? 'u:' + r.lines().find(line => line.type === 'user')?.id };
}

for (const [name, spec] of Object.entries(ACTIONS)) for (const crash of ['before', 'after']) {
  test(`after a restart, ${name} that hung ${crash} it took effect is the user's to look at: once, nothing done again`, { timeout: 60_000 }, async () => {
    const r = await rig();
    try {
      const { c, origin } = await crashed(r, name, crash);
      const counts = { ...r.w.counts };
      const conversations = r.w.conversations.length;
      const requests = r.llm.requests.length;
      assert.equal(counts[spec.action], crash === 'after' ? 1 : 0);

      const lead = r.lead();
      // One card, about what it set out to do, standing for its intent; nothing else was decided or done.
      const [card, ...more] = r.rechecks();
      assert.equal(more.length, 0);
      assert.ok(card.intent.startsWith(origin + '#'), card.intent);
      assert.match(card.asked, /^我重启前要做的这件：.+，没能确认办成没有，请到/);
      assert.deepEqual(card.options, [MINE]);
      assert.equal(card.conversationId, c?.id ?? '');
      assert.equal(card.projectId, 'app');
      if (!c) assert.equal(card.conversation, '项目 app');
      const intent = r.lines().find(line => line.type === 'intent' && line.key === card.intent);
      assert.equal(r.lines().some(line => (line.type === 'did' && line.intent === intent.key) || line.type === 'failed'), false);
      if (spec.event) assert.ok(r.state().handled.includes(origin));

      await r.scans(lead);
      assert.deepEqual(r.w.counts, counts);
      assert.equal(r.llm.requests.length, requests);
      assert.equal(r.w.conversations.length, conversations);
      // Still open after a minute of scans: nothing in the conversation closes it.
      const shown = lead.view().items.find(item => item.id === card.id);
      assert.equal(shown.resolved, null);
      if (c) {
        // Paused: the row says so, and what comes up there goes to the user without the model.
        assert.equal(lead.view().watching.find(row => row.id === c.id).note, '等你 · 有件事要你看一眼');
        const next = r.w.turn(c, { status: 'running', permission: { id: 'permN', title: 'Bash', details: JSON.stringify({ command: 'ls' }), allow: true } });
        await r.settle(lead);
        const handed = r.lines().find(line => line.type === 'ask' && line.key === 'p:' + next.id + ':permN');
        assert.match(handed.why, /有件事要你先看一眼/);
        if (name === 'accept_job' && crash === 'before') {
          // The job comes back for review: that too is the user's.
          next.status = 'done'; next.finishedAt = later();
          const again = r.w.turn(c, { status: 'done', answer: '又改了一版' });
          await r.settle(lead);
          const review = r.lines().find(line => line.type === 'ask' && line.kind === 'job' && line.turnId === again.id);
          assert.match(review.why, /有件事要你先看一眼/);
        }
        assert.equal(r.llm.requests.length, requests);
      }
      // The thread shown and the model's material carry no intents.
      assert.equal(lead.view().items.some(item => ['intent', 'failed', 'unsettled'].includes(item.type)), false);
    } finally { await r.close(); }
  });
}

test('a card is handed over once, also when the restart came between marking the event handled and writing the card', { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    const c = r.w.conv('测试也改');
    const t = r.w.turn(c, { status: 'done', answer: '要改测试吗？' });
    const intent = { id: 'i1', at: past, type: 'intent', key: 't:' + t.id + '#reply#1', action: 'reply', origin: 't:' + t.id, conversationId: c.id, conversation: c.name, projectId: 'app', turnId: t.id, said: '改吧' };
    // The event is handled already, the card not written: the step between.
    r.seed([intent], { enabled: true, since: past, handled: ['t:' + t.id], rules: [], manual: [], dismissed: {}, pending: [] });
    r.lead();
    assert.equal(r.rechecks().length, 1);
    r.lead();
    assert.equal(r.rechecks().length, 1);
    assert.equal(r.state().handled.filter(key => key === 't:' + t.id).length, 1);
  } finally { await r.close(); }
});

test('a paused conversation is the user\'s until every recheck card there is looked at; only the user closes one, and what happens there does not', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const c = r.w.conv('测试也改');
    const t = r.w.turn(c, { status: 'done', answer: '要改测试吗？' });
    const intent = key => ({ id: 'i' + key, at: past, type: 'intent', key: 't:' + t.id + '#reply#' + key, action: 'reply', origin: 't:' + t.id, conversationId: c.id, conversation: c.name, projectId: 'app', turnId: t.id, said: '改吧 ' + key });
    r.seed([intent(1), intent(2)], { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] });
    let lead = r.lead();
    const [first, second] = r.rechecks();
    // 领航 cannot close it, neither on its own nor passing on what the user said.
    await assert.rejects(lead.answerAsk(first.id, { answer: MINE }, 'lead'), /要你自己去对话里看一眼/);
    await assert.rejects(lead.answerAsk(first.id, { answer: '好的' }, 'user'), /要你自己去对话里看一眼/);
    let told = '';
    r.w.script = ({ said, results }) => {
      if (!said.startsWith('那张卡片我看过了')) return '没事';
      if (results) { told = results[0]; return '好的'; }
      return [['answer_card', { card: first.id, answer: MINE }]];
    };
    lead.say('那张卡片我看过了');
    await r.settle(lead);
    assert.match(told, /要你自己去对话里看一眼/);
    // A turn that starts there (a queued message, say) changes nothing.
    r.w.turn(c, { status: 'running' });
    await r.scans(lead, 10);
    assert.equal(lead.view().watching.find(row => row.id === c.id).note, '等你 · 有件事要你看一眼');
    // One of two looked at: still paused. The restart before the second is closed keeps it paused.
    await lead.answerAsk(first.id, { answer: MINE });
    assert.equal(lead.view().watching.find(row => row.id === c.id).note, '等你 · 有件事要你看一眼');
    lead = r.lead();
    assert.equal(lead.view().watching.find(row => row.id === c.id).note, '等你 · 有件事要你看一眼');
    await lead.answerAsk(second.id, { answer: MINE });
    // Both closed, also after a restart: 领航 works there again, and the row no longer waits.
    lead = r.lead();
    r.w.turns[c.id].at(-1).status = 'done';
    const next = r.w.turn(c, { status: 'done', answer: '接下来呢？' });
    const requests = r.llm.requests.length;
    r.w.script = ({ event }) => /这一轮结束了/.test(event) ? [['nothing', {}]] : '没事';
    await r.settle(lead);
    assert.equal(r.llm.requests.length, requests + 1);
    assert.equal(r.lines().some(line => line.type === 'seen' && line.turnId === next.id), true);
    assert.notEqual(lead.view().watching.find(row => row.id === c.id)?.note, '等你 · 有件事要你看一眼');
    // Closed with 我去看, a recheck card does not linger as one the user went to see.
    assert.equal(lead.asking().has(c.id), false);
  } finally { await r.close(); }
});

test('stopping 领航, or keeping the conversation to oneself, leaves a recheck card open and the conversation paused', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const c = r.w.conv('测试也改');
    const t = r.w.turn(c, { status: 'done', answer: '要改测试吗？' });
    r.seed([{ id: 'i1', at: past, type: 'intent', key: 't:' + t.id + '#reply#1', action: 'reply', origin: 't:' + t.id, conversationId: c.id, conversation: c.name, projectId: 'app', turnId: t.id, said: '改吧' }],
      { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] });
    const lead = r.lead();
    const [card] = r.rechecks();
    const open = () => lead.view().items.find(item => item.id === card.id).resolved === null;
    lead.setFollow(c.id, false);
    assert.equal(open(), true);
    lead.setFollow(c.id, true);
    lead.setEnabled(false);
    assert.equal(open(), true);
    lead.setEnabled(true);
    assert.equal(open(), true);
    const requests = r.llm.requests.length;
    const next = r.w.turn(c, { status: 'done', answer: '还有吗？' });
    await r.settle(lead);
    assert.match(r.lines().find(line => line.type === 'ask' && line.key === 't:' + next.id).why, /有件事要你先看一眼/);
    assert.equal(r.llm.requests.length, requests);
    await lead.answerAsk(card.id, { answer: MINE });
    assert.equal(open(), false);
  } finally { await r.close(); }
});

test('while paused, the row stands for the recheck card: no 我知道了, also with a failed turn there, and the row stays until it is looked at', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const c = r.w.conv('测试也改');
    const t = r.w.turn(c, { status: 'done', answer: '要改测试吗？' });
    r.seed([{ id: 'i1', at: past, type: 'intent', key: 't:' + t.id + '#reply#1', action: 'reply', origin: 't:' + t.id, conversationId: c.id, conversation: c.name, projectId: 'app', turnId: t.id, said: '改吧' }],
      { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] });
    const lead = r.lead();
    const failed = r.w.turn(c, { status: 'failed', error: '容器没起来' });
    await r.settle(lead);
    const card = r.lines().find(line => line.type === 'ask' && line.kind === 'failed');
    assert.equal(card.key, 't:' + failed.id);
    const row = lead.view().watching.find(item => item.id === c.id);
    assert.equal(row.note, '等你 · 有件事要你看一眼');
    assert.equal(row.reminder, undefined);
    assert.equal(lead.reminders().has(c.id), false);
    // Neither card offers 我知道了 while paused: the recheck one must be looked at.
    assert.deepEqual(lead.view().items.filter(item => item.type === 'ask').map(item => item.reminder), [undefined, undefined]);
    assert.throws(() => lead.dismiss(c.id, card.key), /先处理那张「要你看一眼」的卡片/);
    await r.scans(lead, 10);
    assert.ok(lead.view().watching.some(item => item.id === c.id));
    // Looked at: the failed turn's card is the row's again, and 我知道了 works on it.
    await lead.answerAsk(r.rechecks()[0].id, { answer: MINE });
    assert.equal(lead.view().watching.find(item => item.id === c.id).reminder, card.key);
    lead.dismiss(c.id, card.key);
  } finally { await r.close(); }
});

test('an approval delivered but not confirmed is neither a failure nor tried again: an unsettled line, one recheck card, the conversation paused', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const { c, origin } = ACTIONS.approve.setup(r.w);
    r.w.script = ACTIONS.approve.script;
    const lead = r.lead();
    lead.setEnabled(true);
    r.w.throws.answer = UNCONFIRMED;
    await r.settle(lead);
    const lines = r.lines();
    const intent = lines.find(line => line.type === 'intent');
    assert.equal(lines.some(line => line.type === 'unsettled' && line.key === intent.key), true);
    assert.equal(lines.some(line => line.type === 'failed'), false);
    const [card] = r.rechecks();
    assert.match(card.asked, /^我刚才要做的这件：批准它要做的操作/);
    assert.equal(card.why, '提交了，但没收到确认');
    // The run ended there: one request, and no card of the model's own about it.
    assert.equal(r.llm.requests.length, 1);
    assert.match(r.llm.requests.at(-1).prompt, /等批准/);
    assert.equal(lines.filter(line => line.type === 'ask').length, 1);
    assert.ok(r.state().handled.includes(origin));
    assert.equal(lead.view().watching.find(row => row.id === c.id).note, '等你 · 有件事要你看一眼');
    // It got through after all: the request no longer waits; 领航 does not approve again, and the card stays.
    delete r.w.find(card.turnId).permission;
    r.w.throws = {};
    await r.scans(lead, 20);
    assert.equal(r.w.counts.answer, 0);
    assert.equal(r.llm.requests.length, 1);
    assert.equal(lead.view().items.find(item => item.id === card.id).resolved, null);
  } finally { await r.close(); }
});

for (const [kind, error, permission] of [['approval', UNCONFIRMED, 'perm9'], ['question', HELPER_DOWN, 'helper-9']]) {
  test(`passing on the user's answer to ${kind === 'approval' ? 'an approval' : 'the machine helper\'s card'} with no confirmation: no error to the model, one recheck card, the card left as it was`, { timeout: 60_000 }, async () => {
    const r = await rig();
    try {
      const c = r.w.conv('跑命令');
      const t = r.w.turn(c, { status: 'running', permission: { id: permission, title: 'Bash', details: JSON.stringify({ command: 'ls' }), allow: true } });
      const questions = kind === 'question' ? { questions: [{ question: '允许在你的电脑上跑 ls 吗？', header: '', multiSelect: false, options: [{ label: '允许', description: '' }, { label: '拒绝', description: '' }] }] } : {};
      r.seed([askLine('a1', c, t, { kind, key: 'p:' + t.id + ':' + permission, permissionId: permission, options: kind === 'approval' ? ['批准', '拒绝', MINE] : [], free: kind === 'question', asked: 'ls', ...questions })],
        { enabled: true, since: past, handled: ['p:' + t.id + ':' + permission], rules: [], manual: [], dismissed: {}, pending: [] });
      r.w.script = ({ said, results }) => {
        if (!said.startsWith('批了吧')) return '没事';
        if (results) return '好';
        return [['answer_card', { card: 'a1', answer: kind === 'approval' ? '批准' : '允许' }]];
      };
      r.w.throws.answer = error;
      const lead = r.lead();
      lead.say('批了吧');
      await r.settle(lead);
      // The run ended on it: the model was not asked again (no error of the action reached it), and 领航 says so itself.
      assert.equal(r.llm.requests.length, 1);
      const lines = r.lines();
      assert.equal(lines.filter(line => line.type === 'unsettled').length, 1);
      assert.equal(lines.some(line => line.type === 'failed'), false);
      assert.equal(r.rechecks().length, 1);
      assert.match(r.rechecks()[0].asked, /按你的话回「跑命令」的卡片/);
      assert.equal(lines.some(line => line.type === 'resolved' && line.ask === 'a1'), false);
      assert.match(lines.filter(line => line.type === 'lead').at(-1).text, /没收到确认/);
    } finally { await r.close(); }
  });
}

test('a card closed by the scan while 领航 was passing on the answer settles its intent: no recheck card after the restart', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const { old } = await crashed(r, 'answer_card', 'after');
    // The answer reached the conversation (a new turn there), so the card no longer waits: the old process's scan closes it.
    old.scan();
    assert.equal(r.lines().some(line => line.type === 'resolved' && line.ask === 'a1' && line.by === 'elsewhere'), true);
    r.lead();
    assert.equal(r.rechecks().length, 0);
  } finally { await r.close(); }
});

test('without a crash each action ends in one record and no recheck card; what the user had passed on stays theirs', { timeout: 120_000 }, async () => {
  for (const name of Object.keys(ACTIONS)) {
    const r = await rig();
    try {
      const spec = ACTIONS[name];
      const target = spec.setup(r.w, r);
      if (spec.event) r.w.script = spec.script;
      else r.w.script = ({ said, results }) => !said.startsWith(spec.words) || results ? '好了' : [spec.call(target)];
      const lead = r.lead();
      if (!r.lines().length) lead.setEnabled(true);
      if (spec.event) for (const turn of Object.values(r.w.turns).flat()) if (turn.finishedAt) { turn.finishedAt = later(); r.w.byId(turn.conversationId).last.finishedAt = turn.finishedAt; }
      if (spec.event) lead.scan(); else lead.say(spec.words);
      await until(() => r.w.counts[spec.action], value => value === 1, name);
      await until(() => lead.view().working, value => value === null, 'idle');
      const lines = r.lines();
      const intents = lines.filter(line => line.type === 'intent');
      assert.equal(intents.length, 1, name);
      const ends = lines.filter(line => (line.type === 'did' && line.intent === intents[0].key) || (line.type === 'resolved' && line.ask === intents[0].card));
      assert.equal(ends.length, 1, name);
      assert.equal(r.rechecks().length, 0, name);
      if (name === 'reply') {
        const did = lines.find(line => line.type === 'did');
        assert.deepEqual(lead.marks(did.turnId), { prompt: true });
      }
    } finally { await r.close(); }
  }
  // send, in each of the three places it can land: a did on 领航's thread, and the conversation shows nothing of 领航's.
  for (const mode of ['turn', 'message', 'queued']) {
    const r = await rig();
    try {
      const c = r.w.conv('支付回调');
      if (mode === 'message') r.w.turn(c, { status: 'running' });
      r.w.sendMode = mode;
      r.w.script = ({ said, results }) => !said.startsWith('告诉它') || results ? '好了' : [['send', { conversation: c.id, text: '先别动迁移' }]];
      const lead = r.lead();
      lead.setEnabled(true);
      const before = lead.view().watching.find(row => row.id === c.id)?.note;
      lead.say('告诉它先别动迁移');
      await until(() => r.w.counts.send, value => value === 1, 'sent');
      await until(() => lead.view().working, value => value === null, 'idle');
      const did = r.lines().find(line => line.type === 'did');
      assert.equal(did.action, 'send', mode);
      assert.equal(did.said, '先别动迁移');
      assert.equal(did.toolId, mode === 'message' ? 'message' : undefined, mode);
      assert.equal(did.turnId === '', mode === 'queued', mode);
      if (did.turnId) assert.equal(lead.marks(did.turnId), undefined, mode);
      const row = lead.view().watching.find(item => item.id === c.id);
      if (mode === 'message') assert.equal(row.note, before);
      if (mode === 'turn') assert.equal(row.note, '在跑');
      assert.equal(lead.view().items.find(item => item.id === did.id).action, 'send');
    } finally { await r.close(); }
  }
});

test('the bookkeeping lines take no room: twenty actions on, the model still gets the last thirty lines, and the thread shown has none of them', { timeout: 120_000 }, async () => {
  const r = await rig();
  try {
    const c = r.w.conv('支付回调');
    r.w.script = ({ said, results }) => {
      const words = /^第 (\d+) 句/.exec(said)?.[1];
      if (!words || results) return '好了';
      return [['send', { conversation: c.id, text: '第 ' + words + ' 句' }]];
    };
    const lead = r.lead();
    lead.setEnabled(true);
    for (let index = 1; index <= 20; index += 1) {
      lead.say('第 ' + index + ' 句');
      await until(() => r.w.counts.send, value => value === index, 'send ' + index);
      await until(() => lead.view().working, value => value === null, 'idle');
    }
    assert.equal(r.lines().filter(line => line.type === 'intent').length, 20);
    const prompt = r.llm.requests.at(-1).prompt;
    const recent = prompt.split('## 领航对话最近的记录\n')[1].split('\n\n')[0].split('\n');
    assert.equal(recent.length, 30);
    assert.equal(recent.some(line => line.trim() === '' || /#send#/.test(line)), false);
    assert.equal(lead.view().items.some(item => ['intent', 'failed', 'unsettled'].includes(item.type)), false);
  } finally { await r.close(); }
});

test('a user\'s words cut off by a restart: the note comes first and points to the cards only when there are some; an event\'s alone is handed over too', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    await crashed(r, 'send', 'after');
    r.lead();
    const lines = r.lines();
    const note = lines.findIndex(line => line.type === 'note');
    const card = lines.findIndex(line => line.type === 'ask' && line.kind === 'recheck');
    assert.ok(note >= 0 && card > note);
    assert.match(lines[note].text, /我当时要做的动作见下面的卡片/);
  } finally { await r.close(); }
  // Cut off before it did anything: no card, and the note says so as it always did.
  const quiet = await rig();
  try {
    quiet.seed([{ id: 'u1', at: past, type: 'user', text: '帮我看看' }], { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [{ id: 'u1', started: true }] });
    quiet.lead();
    const notes = quiet.lines().filter(line => line.type === 'note');
    assert.equal(notes.length, 1);
    assert.match(notes[0].text, /已经做了的看上面；要接着办，再说一次/);
    assert.equal(quiet.rechecks().length, 0);
  } finally { await quiet.close(); }
});
