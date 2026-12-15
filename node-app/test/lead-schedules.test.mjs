// 定时 through 领航: what it proposes (a new 定时, a change of what one does or may do, a delete) waits on a card only the user
// confirms; a new time, on/off and 立即跑一次 are done at once, with what the 定时 was confirmed for. A run that does not start
// becomes a card; a 定时 that does not let 领航 merge keeps every run's branch for the user.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CANCEL, CONFIRM, MINE } from '../dist/lead.js';
import { fakeCodex, jobCodex } from './fakes.mjs';
import { environment, lastTurn, systemModel, until } from './helpers.mjs';
import { CHECKING } from './lead-world.mjs';

const said = prompt => (prompt.split('## 用户刚对你说\n')[1] ?? '').split('\n')[0];
const RULE = { kind: 'daily', time: '12:00' };

test('领航 proposes 定时 on cards only the user confirms; time, on/off and 立即跑一次 it does itself', { timeout: 120_000 }, async () => {
  let id = '';
  const llm = await systemModel((prompt, results) => {
    const words = said(prompt);
    if (results) return /没做成/.test(results.join()) ? '没办成：' + results.join() : '好了：' + results.join();
    if (/列出/.test(words)) return [['list_schedules', {}]];
    if (/替我点/.test(words)) return [['answer_card', { card: words.split(' ').at(-1).trim(), answer: CONFIRM }]];
    if (/新建/.test(words)) return [['schedule', { action: 'create', project: 'web', title: '每日 PR 审查', text: '审查打开的 PR，列出问题', rule: RULE, job: true }]];
    if (/改到一点/.test(words)) return [['schedule', { action: 'change', id, rule: { kind: 'daily', time: '13:00' } }]];
    if (/关掉/.test(words)) return [['schedule', { action: 'change', id, enabled: false }]];
    if (/让它自己合并/.test(words)) return [['schedule', { action: 'change', id, merge: true }]];
    if (/跑一次/.test(words)) return [['run_schedule', { id }]];
    if (/删掉/.test(words)) return [['schedule', { action: 'remove', id }]];
    return '好了。';
  });
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  const items = async () => (await env.get('lead')).body.items;
  const say = async text => {
    const before = (await items()).filter(item => item.type === 'lead').length;
    assert.equal((await env.post('lead/messages', { text })).status, 200);
    return (await until(items, value => value.filter(item => item.type === 'lead').length > before, 'reply to ' + text)).filter(item => item.type === 'lead').at(-1).text;
  };
  const cards = async () => (await items()).filter(item => item.type === 'ask' && item.kind === 'schedule');
  const list = async () => (await env.get('schedules')).body;
  try {
    await env.put('lead/settings', { enabled: true });
    // A new one: a card with when, what, where and as whom, how it is taken in, what its tools may do, and that it repeats.
    await say('新建一个每天 12 点审查 PR 的定时');
    const [card] = await cards();
    assert.deepEqual(card.options, [CONFIRM, CANCEL]);
    assert.match(card.asked, /你点「确认」才会生效/);
    assert.match(card.asked, /什么时候：每天 12:00，下次 /);
    assert.match(card.asked, /要做的事：审查打开的 PR，列出问题/);
    assert.match(card.asked, /项目 web，账号 codex-a（Codex CLI）/);
    assert.match(card.asked, /独立分支[\s\S]*领航不自己合并，每次都等你定[\s\S]*固定规矩点名的操作[\s\S]*反复触发/);
    assert.equal((await env.get('lead')).body.waiting, 1);
    assert.deepEqual(await list(), []);

    // 领航 told to confirm it: refused, the card waits, nothing made.
    assert.match(await say('替我点 ' + card.id), /没办成：.*本人/);
    assert.equal((await cards())[0].resolved, null);
    assert.deepEqual(await list(), []);
    // A phone's answer is the user's own: confirmed there.
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com' }] });
    const phone = new URL((await env.post('devices', { name: 'iPhone', backendName: '本机' })).body.link).searchParams.get('token');
    assert.equal((await env.as(phone, 'POST', 'lead/asks/' + card.id, { answer: CONFIRM })).status, 200);
    const [made] = await list();
    id = made.id;
    assert.deepEqual([made.projectId, made.account, made.job, made.merge, made.label, made.title, made.prompt], ['web', 'codex-a', true, false, '每天 12:00', '每日 PR 审查', '审查打开的 PR，列出问题']);
    assert.ok((await items()).some(item => item.type === 'note' && /建好了定时「每日 PR 审查」：每天 12:00/.test(item.text)));
    assert.equal((await env.post('lead/asks/' + card.id, { answer: CONFIRM })).status, 409);

    // It sees them; a new time and on/off are done without a card.
    assert.match(await say('列出定时'), new RegExp('好了：- ' + id + '「每日 PR 审查」【web · codex-a】每天 12:00，下次 .*独立分支，不自己合并：审查打开的 PR'));
    await say('改到一点');
    assert.equal((await list())[0].label, '每天 13:00');
    await say('关掉它');
    assert.equal((await list())[0].enabled, false);
    assert.equal((await cards()).length, 1);

    // Letting it merge by itself is part of what it may do: a card, 取消 changes nothing.
    await say('让它自己合并');
    const merge = (await cards()).at(-1);
    assert.match(merge.asked, /改了领航自己合并/);
    assert.match(merge.asked, /领航可以自己收下并合并/);
    assert.equal((await env.post('lead/asks/' + merge.id, { answer: CANCEL })).status, 200);
    assert.equal((await list())[0].merge, false);

    // 立即跑一次 with what it was confirmed for: its account, its own branch (this project has none: it does not start, and says so).
    assert.match(await say('跑一次'), /没办成：.*没有跑起来/);
    assert.equal((await list())[0].last.result, 'failed');

    // Deleting: a card; confirmed by the user, gone.
    await say('删掉它');
    const remove = (await cards()).at(-1);
    assert.match(remove.asked, /要删除这个定时/);
    assert.equal((await env.post('lead/asks/' + remove.id, { answer: CONFIRM })).status, 200);
    assert.deepEqual(await list(), []);
  } finally { await env.close(); await llm.close(); }
});

test('a 定时 run that does not start is a card while 领航 is on; 我去看 closes it', { timeout: 120_000 }, async () => {
  const llm = await systemModel(() => '好了。');
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  try {
    // 领航 off: only the 定时 page says so.
    const off = (await env.post('schedules', { projectId: 'web', prompt: 'x', rule: RULE, job: true, confirmed: true })).body;
    assert.equal((await env.post('schedules/' + off.id + '/run')).status, 409);
    assert.equal((await env.get('lead')).body.items.filter(item => item.type === 'ask').length, 0);
    assert.match((await env.get('schedules/' + off.id)).body.last.outcome.text, /^没开始：/);

    await env.put('lead/settings', { enabled: true });
    // Its account gone from the project: not started on another one.
    const path = join(env.root, 'state', 'schedules.json');
    const file = JSON.parse(readFileSync(path, 'utf8'));
    file.schedules[0].account = 'ghost';
    writeFileSync(path, JSON.stringify(file));
    assert.equal((await env.post('schedules/' + off.id + '/run')).status, 409);
    const card = await until(async () => (await env.get('lead')).body.items.find(item => item.type === 'ask' && item.kind === 'schedule'), Boolean, 'failed card');
    assert.match(card.asked, /这次没开始：账号 ghost 已经不在项目 web 里/);
    assert.deepEqual(card.options, [MINE]);
    assert.equal((await env.get('lead')).body.waiting, 1);
    assert.equal((await env.post('lead/asks/' + card.id, { answer: CONFIRM })).status, 409);
    assert.equal((await env.post('lead/asks/' + card.id, { answer: MINE })).status, 200);
    assert.equal((await env.get('lead')).body.waiting, 0);

    // By the clock: the change feed both Apps watch lists it, so each notifies once (a run started by hand says why where it was asked).
    assert.deepEqual((await env.get('conversations/changes')).body.scheduleFailures, []);
    const late = JSON.parse(readFileSync(path, 'utf8'));
    late.schedules[0].nextAt = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(path, JSON.stringify(late));
    await env.restart();
    const feed = await until(async () => (await env.get('conversations/changes')).body, value => value.scheduleFailures?.length === 1, 'feed');
    assert.deepEqual([feed.scheduleFailures[0].id, feed.scheduleFailures[0].label], [off.id, '每天 12:00']);
    assert.match(feed.scheduleFailures[0].note, /账号 ghost/);
  } finally { await env.close(); await llm.close(); }
});

test('a 定时 run 领航 follows: its finished first turn is 领航\'s at once, and the conversation says which 定时 opened it', { timeout: 120_000 }, async () => {
  const llm = await systemModel(() => [['nothing', {}]]);
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  try {
    await env.put('lead/settings', { enabled: true });
    const item = (await env.post('schedules', { projectId: 'web', prompt: 'look around', rule: RULE, confirmed: true })).body;
    const run = (await env.post('schedules/' + item.id + '/run')).body;
    await until(() => lastTurn(env, run.conversationId), value => value?.status === 'done', 'run');
    const conversation = (await env.get('conversations')).body.find(entry => entry.id === run.conversationId);
    assert.equal(conversation.schedule, '每天 12:00');
    assert.equal(conversation.lead,false);
    await env.put('conversations/'+run.conversationId+'/lead',{follow:true});
    await until(() => llm.requests.filter(request => request.prompt.includes('（ID ' + run.conversationId + '）') && /这一轮结束了/.test(request.prompt)).length, count => count === 1, 'lead read the run');
  } finally { await env.close(); await llm.close(); }
});

test('a 定时 that does not let 领航 merge: a run\'s branch that passed its review waits for the user; one that does: 领航 takes it in', { timeout: 180_000 }, async () => {
  const llm = await systemModel((prompt, results) => {
    const about = prompt.split('## 现在要你处理的事\n')[1] ?? '';
    const conversation = /对话「[^」]*」（ID ([\w-]+)）/.exec(about)?.[1];
    // A branch done and reviewed: a look at it, then (where merging is the task's to do) accept_job, then the run ends.
    if (/独立分支上做的活[\s\S]*做完了/.test(about)) return !results ? [['job_status', { conversation }]] : /"state":"review"/.test(results.join()) ? [['accept_job', { conversation, reason: '复审通过' }]] : '';
    if (prompt.includes(CHECKING)) return results ? '核对完了' : [['assess_task', { verdict: 'ready', summary: '核对过了', evidence: '读过交回的结果' }]];
    return results ? '' : [['nothing', {}]];
  });
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\nNAME=codex-b TYPE=codex\n',
    projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\nNAME=web-review ACCOUNT=codex-b PATH=${project}\n`,
    containers: { 'codex-web': 'running', 'codex-web-review': 'running' }, bins: { codex: jobCodex },
  });
  const git = (...args) => execFileSync('git', ['-C', env.project, ...args], { encoding: 'utf8' }).trim();
  try {
    writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    writeFileSync(join(env.project, 'readme.md'), 'one\n');
    git('add', 'readme.md'); git('commit', '-q', '-m', 'first');
    await env.put('lead/settings', { enabled: true });
    const kept = (await env.post('schedules', { projectId: 'web', prompt: 'write port.txt 8080', rule: RULE, job: true, confirmed: true })).body;
    const first = (await env.post('schedules/' + kept.id + '/run')).body.conversationId;
    await env.put('conversations/'+first+'/lead',{follow:true});
    const card = await until(async () => (await env.get('lead')).body.items.find(item => item.type === 'ask' && item.kind === 'job' && item.conversationId === first), Boolean, 'job card', 600);
    assert.match(card.why, /定时开的，那个定时没让我自己合并/);
    assert.equal(card.limits, undefined);
    assert.equal((await env.get('lead')).body.items.filter(item => item.type === 'did' && item.action === 'accept').length, 0);
    assert.equal((await env.get('conversations/' + first + '/job')).body.job.state, 'review');
    // Confirmed to let 领航 merge: the next run's branch is taken in by 领航 after its look.
    assert.equal((await env.put('schedules/' + kept.id, { merge: true, confirmed: true })).body.merge, true);
    const second = (await env.post('schedules/' + kept.id + '/run')).body.conversationId;
    await until(async () => (await env.get('lead')).body.items.filter(item => item.type === 'did' && item.action === 'accept' && item.conversationId === second), value => value.length === 1, 'accepted', 600);
  } finally { await env.close(); await llm.close(); }
});

test('领航 proposes a 定时 with a 先检查 on a card that shows it; its 立即跑一次 checks first and opens nothing when the check says no', { timeout: 120_000 }, async () => {
  let id = '';
  const llm = await systemModel((prompt, results) => {
    const words = said(prompt);
    if (results) return /没做成/.test(results.join()) ? '没办成：' + results.join() : '好了：' + results.join();
    if (/列出/.test(words)) return [['list_schedules', {}]];
    if (/推送/.test(words)) return [['schedule', { action: 'create', project: 'web', text: 'x', check: 'git push origin main', rule: RULE }]];
    if (/新建/.test(words)) return [['schedule', { action: 'create', project: 'web', text: '审查昨天的提交', check: 'test -f go', rule: RULE }]];
    if (/跑一次/.test(words)) return [['run_schedule', { id }]];
    return '好了。';
  });
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  const items = async () => (await env.get('lead')).body.items;
  const say = async text => {
    const before = (await items()).filter(item => item.type === 'lead').length;
    assert.equal((await env.post('lead/messages', { text })).status, 200);
    return (await until(items, value => value.filter(item => item.type === 'lead').length > before, 'reply to ' + text)).filter(item => item.type === 'lead').at(-1).text;
  };
  try {
    await env.put('lead/settings', { enabled: true });
    // A check the fixed rules name is not even proposed.
    assert.match(await say('新建一个推送的定时'), /没办成：.*推送/);
    await say('新建一个有提交才审查的定时');
    const card = (await items()).find(item => item.type === 'ask' && item.kind === 'schedule');
    assert.match(card.asked, /先检查：test -f go（在只读的临时容器里运行/);
    assert.deepEqual((await env.get('schedules')).body, []);
    assert.equal((await env.post('lead/asks/' + card.id, { answer: CONFIRM })).status, 200);
    const [item] = (await env.get('schedules')).body;
    assert.equal(item.check, 'test -f go');
    id = item.id;
    assert.match(await say('列出定时'), /先检查：test -f go/);

    const before = (await env.get('conversations')).body.length;
    assert.match(await say('跑一次'), /没办成：.*条件没满足/);
    assert.equal((await env.get('conversations')).body.length, before);
    assert.equal((await env.get('schedules/' + id)).body.runs[0].result, 'held');
  } finally { await env.close(); await llm.close(); }
});
