// 定时 that go on an existing conversation (接着某个对话) and 定时 that fire once (rule `once`): how they are written and
// kept (a file older versions never read), what happens at their time (sent into the conversation, queued when it is busy or
// waiting on the user), what deleting the conversation does, and the move of the old one-shot 续聊 into them.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { label, localReading, nextAfter, ruleInput, Schedules, summary } from '../dist/schedules.js';
import { fakeClaude, fakeCodex } from './fakes.mjs';
import { environment, lastTurn, until } from './helpers.mjs';

const codex = () => environment({
  accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
  containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
});
/** Makes every 定时 on a conversation due now, as the clock moving on would. */
const due = env => {
  const path = join(env.root, 'state', 'schedules-continue.json');
  const file = JSON.parse(readFileSync(path, 'utf8'));
  const past = new Date(Date.now() - 1000).toISOString();
  for (const item of file.schedules) { item.nextAt = past; if (item.rule.kind === 'once') item.rule.at = past; }
  writeFileSync(path, JSON.stringify(file));
};

test('once: written as at (a clock reading or ISO), inMinutes or inHours, a minute to 30 days ahead; read and shown on the workspace clock', () => {
  const now = new Date('2026-12-10T08:00:00Z');
  assert.deepEqual(ruleInput({ kind: 'once', inMinutes: 30 }, 'UTC', now), { kind: 'once', at: '2026-12-10T08:30:00.000Z' });
  assert.deepEqual(ruleInput({ kind: 'once', inHours: 2 }, 'UTC', now), { kind: 'once', at: '2026-12-10T10:00:00.000Z' });
  // No offset: the workspace's clock (Shanghai is UTC+8); with one, the zone does not matter.
  assert.equal(ruleInput({ kind: 'once', at: '2026-12-11T09:00' }, 'Asia/Shanghai', now).at, '2026-12-11T01:00:00.000Z');
  assert.equal(ruleInput({ kind: 'once', at: '2026-12-11T09:00:00Z' }, 'Asia/Shanghai', now).at, '2026-12-11T09:00:00.000Z');
  for (const bad of [{ kind: 'once' }, { kind: 'once', inMinutes: 5, inHours: 1 }, { kind: 'once', inMinutes: 0 }, { kind: 'once', at: 'soon' },
    { kind: 'once', at: '2026-12-10T08:00:30Z' }, { kind: 'once', inHours: 24 * 31 }]) assert.throws(() => ruleInput(bad, 'UTC', now), JSON.stringify(bad));
  // Other rules are read as before.
  assert.deepEqual(ruleInput({ kind: 'daily', time: '9:05' }, 'UTC', now), { kind: 'daily', time: '09:05' });
  assert.equal(label({ kind: 'once', at: '2026-12-11T01:00:00.000Z' }, 'Asia/Shanghai'), '一次 12-11 09:00');
  assert.equal(localReading(new Date('2026-12-11T01:00:00Z'), 'Asia/Shanghai'), '2026-12-11T09:00');
  assert.equal(nextAfter({ kind: 'once', at: '2026-12-11T01:00:00.000Z' }, now, 'UTC').toISOString(), '2026-12-11T01:00:00.000Z');
  assert.throws(() => nextAfter({ kind: 'once', at: '2026-12-10T07:00:00.000Z' }, now, 'UTC'));
});

test('what the user confirms says where it goes on and how often', () => {
  const facts = { accountType: 'Codex', keepsFixedRules: true, fallbackAccount: '', next: '', zone: 'UTC', conversation: '修登录页' };
  const lines = summary({ projectId: 'web', account: 'codex-a', prompt: '看看 CI 过了没有', rule: { kind: 'once', at: '2026-12-11T01:00:00.000Z' }, job: false, merge: false, conversationId: 'c1' }, facts);
  assert.ok(lines.includes('到点发的话：看看 CI 过了没有'), lines.join('\n'));
  assert.ok(lines.some(line => line.startsWith('在哪做：接着对话「修登录页」')));
  assert.ok(lines.some(line => /排在它的队列里/.test(line)));
  assert.equal(lines.at(-1), '只触发这一次，发出后就关掉');
  assert.ok(!lines.some(line => line.startsWith('合并：')));
  const daily = summary({ projectId: 'web', account: 'codex-a', prompt: 'x', rule: { kind: 'daily', time: '09:00' }, job: false, merge: false, conversationId: 'c1' }, facts);
  assert.equal(daily.at(-1), '到点就往这个对话发一条，反复触发，直到关掉或删除');
  const fresh = summary({ projectId: 'web', account: 'codex-a', prompt: 'x', rule: { kind: 'once', at: '2026-12-11T01:00:00.000Z' }, job: false, merge: false }, facts);
  assert.equal(fresh.at(-1), '到点开一个新对话，只触发这一次');
});

test('kept apart from what older versions read; a once is switched off when it fires and leaves the list a week later', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-sched-'));
  const schedules = new Schedules(root, () => 'UTC');
  const now = new Date('2026-12-10T08:00:00Z');
  const base = { title: '', projectId: 'web', account: 'codex-a', prompt: '接着做', check: '', job: false, merge: false };
  const plain = schedules.create({ ...base, rule: { kind: 'daily', time: '09:00' } }, now);
  const on = schedules.create({ ...base, conversationId: 'c1', rule: { kind: 'daily', time: '09:00' }, job: true }, now);
  const once = schedules.create({ ...base, rule: { kind: 'once', at: '2026-12-10T09:00:00.000Z' } }, now);
  assert.equal(on.job, false, 'one on a conversation never works on a branch');
  const ids = file => JSON.parse(readFileSync(join(root, file), 'utf8')).schedules.map(item => item.id);
  assert.deepEqual(ids('schedules.json'), [plain.id]);
  assert.deepEqual(ids('schedules-continue.json').sort(), [on.id, once.id].sort());
  // Fixed at creation: a new rule keeps it in its file and on its conversation.
  const changed = schedules.change(once.id, { rule: { kind: 'daily', time: '10:00' } }, now);
  assert.equal(changed.extended, true);
  schedules.change(once.id, { rule: { kind: 'once', at: '2026-12-10T09:00:00.000Z' } }, now);
  assert.deepEqual(ids('schedules-continue.json').sort(), [on.id, once.id].sort());

  const fired = schedules.claimDue(new Date('2026-12-10T09:00:30Z'), () => false).map(item => item.id).sort();
  assert.deepEqual(fired, [plain.id, on.id, once.id].sort());
  const after = schedules.get(once.id);
  assert.equal(after.enabled, false);
  assert.equal(after.runs.length, 1);
  assert.equal(schedules.get(on.id).enabled, true);
  // A week on, the 一次 that fired is gone; the rest stay.
  schedules.claimDue(new Date('2026-12-17T10:00:00Z'), () => false);
  assert.equal(schedules.get(once.id), undefined);
  assert.ok(schedules.get(on.id) && schedules.get(plain.id));
  assert.equal(schedules.removeForConversation('c1'), 1);
  assert.equal(schedules.get(on.id), undefined);
});

test('on a conversation: confirmed with its lines, sent into it at its time and then off; an old 一次 cannot be turned on again', { timeout: 120_000 }, async () => {
  const env = await codex();
  try {
    const conversation = (await env.post('conversations', { projectId: 'web', name: '续聊目标' })).body;
    const fields = { conversation: conversation.id, prompt: '到点接着做', rule: { kind: 'once', inMinutes: 5 } };
    const preview = (await env.post('schedules/preview', fields)).body;
    assert.match(preview.label, /^一次 /);
    assert.ok(preview.summary.some(line => line.startsWith('在哪做：接着对话「续聊目标」')), preview.summary.join('\n'));
    assert.equal((await env.post('schedules', fields)).status, 409, 'needs 确认');
    const created = (await env.post('schedules', { ...fields, confirmed: true })).body;
    const item = (await env.get('schedules')).body.find(entry => entry.id === created.id);
    assert.equal(item.conversationId, conversation.id);
    assert.equal(item.conversationName, '续聊目标');
    assert.equal(item.projectId, 'web');
    assert.match(item.atLocal, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    // Its conversation is fixed; so are the project and the way of working.
    assert.equal((await env.put('schedules/' + item.id, { job: true, confirmed: true })).status, 400);

    due(env);
    await until(() => lastTurn(env, conversation.id), turn => turn?.prompt === '到点接着做' && turn.status === 'done', 'sent into its conversation');
    const after = (await env.get('schedules/' + item.id)).body;
    assert.equal(after.enabled, false);
    assert.equal(after.runs[0].result, 'started');
    assert.equal(after.runs[0].conversationId, conversation.id);
    // Not marked as a conversation the 定时 opened.
    assert.equal((await env.get('conversations')).body.find(entry => entry.id === conversation.id).schedule ?? '', '');
    const again = await env.put('schedules/' + item.id, { enabled: true });
    assert.equal(again.status, 400);
    assert.match(again.body.error, /已经过了/);
  } finally { await env.close(); }
});

test('at its time on a conversation still waiting on the user: queued there, sent once answered; deleting the conversation deletes it', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=web ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-web': 'running' }, bins: { claude: fakeClaude },
  });
  try {
    const conversation = (await env.post('conversations', { projectId: 'web', name: '等批准' })).body;
    await env.post('conversations/' + conversation.id + '/turns', { prompt: 'tool' });
    const waiting = await until(() => lastTurn(env, conversation.id), turn => turn.permission, 'permission');
    const item = (await env.post('schedules', { conversation: conversation.id, prompt: '批完接着做', rule: { kind: 'daily', time: '09:00' }, confirmed: true })).body;
    due(env);
    await until(() => env.get('conversations/' + conversation.id + '/follow-ups'), value => value.body.some(entry => entry.text === '批完接着做'), 'queued');
    const run = (await until(() => env.get('schedules/' + item.id), value => value.body.runs.length > 0, 'run')).body.runs[0];
    assert.equal(run.queued, true);
    assert.equal(run.outcome.text, '已排进对话的队列');
    // Recurring: still on, its next time ahead.
    const shown = (await env.get('schedules/' + item.id)).body;
    assert.equal(shown.enabled, true);
    assert.ok(Date.parse(shown.nextAt) > Date.now());

    await env.post('turns/' + waiting.id + '/permission', { id: waiting.permission.id, decision: 'allow' });
    await until(() => lastTurn(env, conversation.id), turn => turn?.prompt === '批完接着做' && turn.status === 'done', 'sent after the answer');
    assert.equal((await env.delete('conversations/' + conversation.id)).status, 200);
    assert.equal((await env.get('schedules')).body.some(entry => entry.id === item.id), false);
  } finally { await env.close(); }
});

test('the one-shot 续聊 an older version kept become 定时 that fire once on their conversation', { timeout: 120_000 }, async () => {
  const env = await codex();
  try {
    const conversation = (await env.post('conversations', { projectId: 'web', name: '旧续聊' })).body;
    // Written while it runs (this version never reads it then); taken in when the service starts again.
    const old = join(env.root, 'state', 'continuations.json');
    writeFileSync(old, JSON.stringify({ continuations: [
      { id: 'a1', conversationId: conversation.id, projectId: 'web', text: '接着查 CI', at: new Date(Date.now() + 3600_000).toISOString(), createdAt: new Date().toISOString(), createdBy: 'agent' },
    ] }));
    await env.restart();
    const item = (await env.get('schedules')).body.find(entry => entry.conversationId === conversation.id);
    assert.ok(item, 'moved');
    assert.equal(item.prompt, '接着查 CI');
    assert.equal(item.rule.kind, 'once');
    assert.equal(existsSync(old), false);
  } finally { await env.close(); }
});
