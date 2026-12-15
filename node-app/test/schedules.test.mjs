import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { label, nextAfter, parseRule, ruleFromWords, runOutcome, scheduleName, scopeChanges, summary } from '../dist/schedules.js';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeCodex } from './fakes.mjs';

// The service runs in this process: the command line must not block it.
const cli = async (...args) => (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' })).stdout;
const setup = () => environment({
  accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
  containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
});
/** Rewrites the saved schedules the way the clock moving on would. */
const rewrite = (env, change) => {
  const path = join(env.root, 'state', 'schedules.json');
  const file = JSON.parse(readFileSync(path, 'utf8'));
  change(file.schedules);
  writeFileSync(path, JSON.stringify(file));
};
const shown = async (env, id) => (await env.get('schedules/' + id)).body;

test('rules: how they read, how the command line writes them, when they next fall', () => {
  assert.equal(label({ kind: 'daily', time: '09:00' }), '每天 09:00');
  assert.equal(label({ kind: 'weekly', days: [0, 1, 3], time: '03:00' }), '每周一、三、日 03:00');
  assert.equal(label({ kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '03:00' }), '每天 03:00');
  assert.equal(label({ kind: 'every', hours: 6 }), '每隔 6 小时');
  assert.deepEqual(parseRule({ kind: 'daily', time: '9:05' }), { kind: 'daily', time: '09:05' });
  assert.deepEqual(parseRule({ kind: 'weekly', days: [3, 1, 3], time: '03:00' }), { kind: 'weekly', days: [1, 3], time: '03:00' });
  for (const bad of [{ kind: 'daily', time: '25:00' }, { kind: 'weekly', days: [], time: '03:00' }, { kind: 'weekly', days: [7], time: '03:00' },
    { kind: 'every', hours: 0 }, { kind: 'every', hours: 1.5 }, { kind: 'cron' }, null]) assert.throws(() => parseRule(bad));
  assert.deepEqual(ruleFromWords(['daily', '09:00', 'do', 'it']), { rule: { kind: 'daily', time: '09:00' }, used: 2 });
  // On the command line 1 is Monday and 7 is Sunday.
  assert.deepEqual(ruleFromWords(['weekly', '1,7', '03:00', 'x']), { rule: { kind: 'weekly', days: [0, 1], time: '03:00' }, used: 3 });
  assert.deepEqual(ruleFromWords(['every', '6h', 'x']), { rule: { kind: 'every', hours: 6 }, used: 2 });
  assert.throws(() => ruleFromWords(['weekly', '0', '03:00']));
  assert.throws(() => ruleFromWords(['hourly']));

  // Rules fall on the clock of the zone they are given (the workspace's), whatever the machine's own.
  const zone = 'Asia/Shanghai';
  const wednesday = new Date('2026-11-25T02:00:00Z'); // Wednesday 2026-11-25 10:00 in Shanghai
  assert.deepEqual(nextAfter({ kind: 'daily', time: '09:00' }, wednesday, zone), new Date('2026-11-26T01:00:00Z'));
  assert.deepEqual(nextAfter({ kind: 'daily', time: '10:30' }, wednesday, zone), new Date('2026-11-25T02:30:00Z'));
  assert.deepEqual(nextAfter({ kind: 'weekly', days: [1], time: '03:00' }, wednesday, zone), new Date('2026-11-29T19:00:00Z'));
  // The same weekday, time already past: a week later.
  assert.deepEqual(nextAfter({ kind: 'weekly', days: [3], time: '09:00' }, wednesday, zone), new Date('2026-12-02T01:00:00Z'));
  assert.deepEqual(nextAfter({ kind: 'every', hours: 6 }, wednesday, zone), new Date('2026-11-25T08:00:00Z'));
  // The same moment is still Tuesday evening in New York: Wednesday 09:00 there comes first.
  assert.deepEqual(nextAfter({ kind: 'weekly', days: [3], time: '09:00' }, wednesday, 'America/New_York'), new Date('2026-11-25T14:00:00Z'));
  // Across a clock change the wall time holds: 09:00 in New York is 13:00 UTC in summer, 14:00 after 2026-11-01.
  assert.deepEqual(nextAfter({ kind: 'daily', time: '09:00' }, new Date('2026-10-31T14:00:00Z'), 'America/New_York'), new Date('2026-11-01T14:00:00Z'));
  assert.deepEqual(nextAfter({ kind: 'daily', time: '09:00' }, new Date('2026-10-30T12:00:00Z'), 'America/New_York'), new Date('2026-10-30T13:00:00Z'));
  // A time the spring-forward gap skips comes an hour later; one the autumn fold repeats, the first time.
  assert.deepEqual(nextAfter({ kind: 'daily', time: '02:30' }, new Date('2026-03-08T05:00:00Z'), 'America/New_York'), new Date('2026-03-08T07:30:00Z'));
  assert.deepEqual(nextAfter({ kind: 'daily', time: '01:30' }, new Date('2026-11-01T04:00:00Z'), 'America/New_York'), new Date('2026-11-01T05:30:00Z'));
});

test('schedules run on the workspace\'s time zone; changing it counts every next time again, and it reaches the Apps', { timeout: 120_000 }, async () => {
  const env = await setup();
  try {
    const config = join(env.workspace, 'config.conf');
    const setZone = zone => writeFileSync(config, (existsSync(config) ? readFileSync(config, 'utf8') : '').replace(/^CONTAINER_TIMEZONE=.*\n?/m, '') + (zone === undefined ? '' : 'CONTAINER_TIMEZONE=' + zone + '\n'));
    // Not set: the backend machine's own.
    setZone(undefined);
    const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
    assert.deepEqual((await env.get('time-zone')).body, { zone: system, system, chosen: '' });
    assert.equal((await env.get('overview')).body.timeZone.zone, system);

    setZone('Asia/Shanghai');
    assert.equal((await env.get('time-zone')).body.zone, 'Asia/Shanghai');
    const item = (await env.post('schedules', { projectId: 'web', prompt: 'x', rule: { kind: 'daily', time: '09:00' } , confirmed: true })).body;
    const shanghai = new Date(item.nextAt);
    assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' }).format(shanghai), '09:00');
    const every = (await env.post('schedules', { projectId: 'web', prompt: 'y', rule: { kind: 'every', hours: 6 } , confirmed: true })).body;
    const preview = (await env.post('schedules/preview', { rule: { kind: 'daily', time: '09:00' } })).body;
    assert.equal(preview.nextAt, item.nextAt);

    // Another zone: 每天 09:00 is 09:00 there from now on; `every` keeps its own next time.
    setZone('America/New_York');
    const moved = await shown(env, item.id);
    assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }).format(new Date(moved.nextAt)), '09:00');
    assert.ok(Date.parse(moved.nextAt) > Date.now());
    assert.equal((await shown(env, every.id)).nextAt, every.nextAt);
    assert.equal(JSON.parse(readFileSync(join(env.root, 'state', 'schedules.json'), 'utf8')).zone, 'America/New_York');

    // The App sets it; a name nobody knows is refused, and one already in config.conf is reported, not replaced.
    assert.equal((await env.put('settings', { CONTAINER_TIMEZONE: 'Mars/Base' })).status, 400);
    assert.equal((await env.put('settings', { CONTAINER_TIMEZONE: 'Europe/London' })).body.CONTAINER_TIMEZONE, 'Europe/London');
    assert.equal((await env.get('time-zone')).body.zone, 'Europe/London');
    setZone('Mars/Base');
    const broken = (await env.get('time-zone')).body;
    assert.equal(broken.zone, '');
    assert.match(broken.problem, /Mars\/Base/);
    // Such a zone does not stop the backend: it starts, lists the schedules on the times they were counted in, reports the
    // problem to the Apps, and refuses a new item until the zone is fixed; the command line says which clock it shows.
    const kept = (await shown(env, item.id)).nextAt;
    await env.restart();
    assert.match((await env.get('overview')).body.timeZone.problem, /Mars\/Base/);
    assert.equal((await shown(env, item.id)).nextAt, kept);
    const refused = await env.post('schedules', { projectId: 'web', prompt: 'z', rule: { kind: 'daily', time: '09:00' } , confirmed: true });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /Mars\/Base/);
    const warned = await promisify(execFile)(process.execPath, ['dist/cli.js', 'schedule', 'list', '--config', join(env.root, 'config.json')], { encoding: 'utf8' });
    assert.match(warned.stderr, /Mars\/Base[\s\S]*这台电脑的时区/);
    assert.match(warned.stdout, new RegExp(item.id));

    // The command line shows times in the workspace's zone.
    setZone('Asia/Shanghai');
    const line = (await cli('schedule', 'list', '--config', join(env.root, 'config.json'))).split('\n').find(text => text.startsWith(item.id));
    assert.match(line, /下次 \d\d-\d\d 09:00/);
  } finally { await env.close(); }
});

test('a schedule starts a new conversation by itself, on request and by the clock', { timeout: 120_000 }, async () => {
  const env = await setup();
  try {
    assert.deepEqual((await env.get('schedules')).body, []);
    assert.equal((await env.post('schedules', { projectId: 'web', prompt: 'x' })).status, 400);
    assert.equal((await env.post('schedules', { projectId: 'nope', prompt: 'x', rule: { kind: 'daily', time: '09:00' } , confirmed: true })).status, 404);
    assert.equal((await env.post('schedules', { projectId: 'web', prompt: 'x', rule: { kind: 'daily', time: '9am' } , confirmed: true })).status, 400);
    const preview = (await env.post('schedules/preview', { rule: { kind: 'weekly', days: [1, 3], time: '03:00' } })).body;
    assert.equal(preview.label, '每周一、三 03:00');
    assert.ok(Date.parse(preview.nextAt) > Date.now());

    const created = (await env.post('schedules', { projectId: 'web', prompt: 'look around', rule: { kind: 'daily', time: '09:00' } , confirmed: true })).body;
    assert.equal(created.label, '每天 09:00');
    assert.equal(created.enabled, true);
    assert.equal(created.last, null);
    assert.ok(Date.parse(created.nextAt) > Date.now());

    // 立即跑一次: a new conversation whose turn uses its tools without asking; the next time stays.
    const run = (await env.post('schedules/' + created.id + '/run')).body;
    let turn = await until(() => lastTurn(env, run.conversationId), value => value?.status === 'done', 'manual run');
    assert.match(turn.answer, /^echo:look around:.*--sandbox danger-full-access/);
    let detail = await shown(env, created.id);
    assert.equal(detail.nextAt, created.nextAt);
    assert.deepEqual(detail.runs.map(item => [item.result, item.manual, item.conversationId, item.status]), [['started', true, run.conversationId, 'done']]);
    // The conversation says which schedule opened it.
    assert.equal((await env.get('conversations')).body.find(item => item.id === run.conversationId).schedule, '每天 09:00');

    // The clock reaches it (the service was off at the time: the latest one is made up).
    rewrite(env, list => { list[0].nextAt = new Date(Date.now() - 3 * 3600_000).toISOString(); });
    await env.restart();
    detail = await until(() => shown(env, created.id), value => value.runs.length === 2 && value.runs[0].result === 'started', 'clock run');
    assert.equal(detail.runs[0].manual, undefined);
    assert.notEqual(detail.runs[0].conversationId, run.conversationId);
    assert.ok(Date.parse(detail.nextAt) > Date.now());
    turn = await until(() => lastTurn(env, detail.runs[0].conversationId), value => value?.status === 'done', 'clock turn');
    assert.match(turn.answer, /^echo:look around:/);

    // Off: the clock passes it by. On again: counted from now, nothing made up.
    assert.equal((await env.put('schedules/' + created.id, { enabled: false })).body.enabled, false);
    rewrite(env, list => { list[0].nextAt = new Date(Date.now() - 3600_000).toISOString(); });
    await env.restart();
    await new Promise(done => setTimeout(done, 600));
    assert.equal((await shown(env, created.id)).runs.length, 2);
    const again = (await env.put('schedules/' + created.id, { enabled: true })).body;
    assert.ok(Date.parse(again.nextAt) > Date.now());
    await new Promise(done => setTimeout(done, 600));
    assert.equal((await shown(env, created.id)).runs.length, 2);

    // More than a day late: not made up.
    await env.put('schedules/' + created.id, { rule: { kind: 'every', hours: 168 } });
    rewrite(env, list => { list[0].nextAt = new Date(Date.now() - 48 * 3600_000).toISOString(); });
    await env.restart();
    detail = await until(() => shown(env, created.id), value => value.runs.length === 3, 'missed run');
    assert.equal(detail.runs[0].result, 'missed');
    assert.ok(Date.parse(detail.nextAt) > Date.now());

    // A run that cannot start says why and leaves no conversation behind.
    const before = (await env.get('conversations')).body.length;
    const broken = (await env.post('schedules', { projectId: 'web', prompt: 'x', rule: { kind: 'daily', time: '09:00' }, job: true , confirmed: true })).body;
    const failed = await env.post('schedules/' + broken.id + '/run');
    assert.equal(failed.status, 409);
    assert.match(failed.body.error, /没有跑起来：.*git/);
    assert.equal((await shown(env, broken.id)).runs[0].result, 'failed');
    assert.equal((await env.get('conversations')).body.length, before);

    assert.equal((await env.del('schedules/' + broken.id)).body.removed, true);
    assert.equal((await env.get('schedules/' + broken.id)).status, 404);
    // Deleting the schedule keeps the conversations it opened.
    await env.del('schedules/' + created.id);
    assert.equal((await env.get('conversations')).body.length, before);
  } finally { await env.close(); }
});

test('while the previous run is still going the next one is skipped', { timeout: 120_000 }, async () => {
  const env = await setup();
  try {
    const item = (await env.post('schedules', { projectId: 'web', prompt: 'slow', rule: { kind: 'every', hours: 1 } , confirmed: true })).body;
    const run = (await env.post('schedules/' + item.id + '/run')).body;
    await until(() => lastTurn(env, run.conversationId), value => value?.answer === 'working', 'slow run');
    assert.equal((await env.get('schedules')).body[0].busy, true);
    const second = await env.post('schedules/' + item.id + '/run');
    assert.equal(second.status, 409);
    assert.match(second.body.error, /上一次还在做/);

    rewrite(env, list => { list[0].nextAt = new Date(Date.now() - 60_000).toISOString(); });
    await env.restart();
    const detail = await until(() => shown(env, item.id), value => value.runs.length === 2, 'skipped run');
    assert.equal(detail.runs[0].result, 'skipped');
    assert.ok(Date.parse(detail.nextAt) > Date.now());

    const turn = await lastTurn(env, run.conversationId);
    await env.post('turns/' + turn.id + '/cancel');
    await until(() => env.get('schedules'), value => value.body[0].busy === false, 'idle again');
  } finally { await env.close(); }
});

test('the command line manages schedules like the App', { timeout: 120_000 }, async () => {
  const env = await setup();
  try {
    const config = ['--config', join(env.root, 'config.json')];
    assert.equal((await cli('schedule', 'list', ...config)).trim(), '没有定时');
    // Without --yes it only shows what would be confirmed.
    assert.match(await cli('schedule', 'add', 'web', 'weekly', '1,3', '03:00', 'tidy', 'up', ...config), /要新建这个定时：[\s\S]*要做的事：tidy up[\s\S]*--yes/);
    assert.equal((await env.get('schedules')).body.length, 0);
    const added = await cli('schedule', 'add', 'web', 'weekly', '1,3', '03:00', 'tidy', 'up', '--yes', ...config);
    assert.match(added, /^\w{8}  开  web · \S+  每周一、三 03:00  下次 \d\d-\d\d 03:00  tidy up\n$/);
    const id = added.split('  ')[0];
    assert.match(await cli('schedule', 'show', id, ...config), /要做的事：tidy up[\s\S]*\n还没有跑过\n$/);
    assert.match(await cli('schedule', 'off', id, ...config), /  关  web · \S+  .*已停用/);
    assert.match(await cli('schedule', 'on', id, ...config), /  开  web · \S+  /);
    assert.match(await cli('schedule', 'edit', id, 'rule', 'every', '6', ...config), /每隔 6 小时/);
    assert.match(await cli('schedule', 'edit', id, 'prompt', 'hello', 'there', ...config), /要这样改这个定时：[\s\S]*--yes/);
    assert.match(await cli('schedule', 'edit', id, 'prompt', 'hello', 'there', '--yes', ...config), /hello there\n$/);
    assert.equal((await env.get('schedules')).body[0].job, false);
    // A title is only a name: set or taken off without --yes; the list shows it in the prompt's place.
    assert.match(await cli('schedule', 'edit', id, 'title', '每周', '整理', ...config), /  每周 整理\n$/);
    assert.equal((await env.get('schedules')).body[0].prompt, 'hello there');
    assert.match(await cli('schedule', 'edit', id, 'title', '--none', ...config), /  hello there\n$/);

    const conversation = (await cli('schedule', 'run', id, ...config)).trim();
    await until(() => lastTurn(env, conversation), value => value?.status === 'done', 'cli run');
    assert.match(await cli('schedule', 'show', id, ...config), new RegExp('\\d\\d-\\d\\d \\d\\d:\\d\\d 手动  做完了  ' + conversation));
    assert.match(await cli('schedule', 'list', ...config), new RegExp('^' + id + '  开  web · \\S+  每隔 6 小时  '));

    await assert.rejects(cli('schedule', 'add', 'web', 'hourly', 'x', ...config), /时间规则写成/);
    await assert.rejects(cli('schedule', 'show', 'nothere1', ...config), /这个定时不存在/);
    assert.match(await cli('schedule', 'remove', id, ...config), /要删除这个定时[\s\S]*--yes/);
    assert.equal((await cli('schedule', 'remove', id, '--yes', ...config)).trim(), '已删除 ' + id);
    assert.equal((await cli('schedule', 'list', ...config)).trim(), '没有定时');
  } finally { await env.close(); }
});

test('what a schedule does and may do: shown in one summary, confirmed by the user, on its own account', () => {
  const item = { projectId: 'web', account: 'codex-a', prompt: '审查 PR', rule: { kind: 'daily', time: '12:00' }, job: true };
  const facts = { accountType: 'Codex', keepsFixedRules: true, fallbackAccount: '', next: '12-07 12:00', zone: 'Asia/Shanghai' };
  const lines = summary(item, facts);
  assert.deepEqual(lines.slice(0, 3), ['什么时候：每天 12:00，下次 12-07 12:00（Asia/Shanghai）', '要做的事：审查 PR', '在哪做：项目 web，账号 codex-a（Codex）']);
  // A 定时's branch is the user's own: it stops there until they say in its conversation to merge or drop it.
  assert.match(lines.join('\n'), /做完停在分支上，等你在那个对话里说合并或丢掉；领航不合并它/);
  assert.match(lines.join('\n'), /固定规矩点名的操作.*仍会停下来等批准/);
  assert.match(lines.at(-1), /反复触发/);
  // (A file of an older version that let 领航 merge it: the same.)
  assert.match(summary({ ...item, merge: true }, facts).join('\n'), /领航不合并它/);
  assert.match(summary({ ...item, job: false }, { ...facts, accountType: 'OpenCode', keepsFixedRules: false }).join('\n'), /不开分支，改动直接留在项目目录里[\s\S]*不会停下来问/);
  assert.match(summary({ ...item, account: '' }, { ...facts, fallbackAccount: 'codex-a' }).join('\n'), /没指定（旧定时），用项目当时用的账号，现在是 codex-a/);
  assert.match(summary(item, { ...facts, accountType: '' }).join('\n'), /已经不在这个项目里/);

  const saved = { ...item, id: 'a', enabled: true, createdAt: '', nextAt: '', runs: [] };
  assert.deepEqual(scopeChanges(saved, { rule: { kind: 'daily', time: '13:00' }, enabled: false }), []);
  assert.deepEqual(scopeChanges(saved, { prompt: '审查 PR', account: 'codex-a' }), []);
  assert.deepEqual(scopeChanges(saved, { prompt: '合并 PR' }), ['要做的事']);
  assert.deepEqual(scopeChanges(saved, { job: false }), ['在独立分支上做']);
  assert.deepEqual(runOutcome({ at: '', result: 'failed', note: '容器没有启动起来' }), { text: '没开始：容器没有启动起来', tone: 'bad', dot: 'failed', link: false });
  assert.deepEqual(runOutcome({ at: '', result: 'started', conversationId: 'c', status: 'done' }), { text: '做完了', tone: '', dot: 'running', link: true });
  // A run's branch: open, it reads as its conversation does; closed, how.
  assert.deepEqual(runOutcome({ at: '', result: 'started', conversationId: 'c', status: 'done', job: 'open' }), { text: '做完了', tone: '', dot: 'running', link: true });
  assert.deepEqual(runOutcome({ at: '', result: 'started', conversationId: 'c', status: 'done', job: 'merged' }), { text: '分支已合并', tone: '', dot: '', link: true });
  assert.deepEqual(runOutcome({ at: '', result: 'started', conversationId: 'c', status: 'done', job: 'dropped' }), { text: '分支已丢掉', tone: '', dot: '', link: true });
});

test('creating, or changing what a schedule does or may do, needs the user\'s confirmation; the phone does it as the App does', { timeout: 120_000 }, async () => {
  const env = await setup();
  try {
    const rule = { kind: 'daily', time: '12:00' };
    // Not confirmed: nothing is made.
    const unconfirmed = await env.post('schedules', { projectId: 'web', prompt: '审查 PR', rule });
    assert.equal(unconfirmed.status, 409);
    assert.match(unconfirmed.body.error, /先看过/);
    assert.deepEqual((await env.get('schedules')).body, []);

    // What the sheet shows before 确认并保存: the same lines the schedule shows once made.
    const preview = (await env.post('schedules/preview', { projectId: 'web', prompt: '审查 PR', rule, job: false })).body;
    assert.equal(preview.confirm, true);
    assert.match(preview.summary.join('\n'), /账号 codex-a（Codex CLI）[\s\S]*直接在项目目录里做，不开分支/);
    const empty = (await env.post('schedules/preview', { projectId: 'web', rule })).body;
    assert.match(empty.summary[1], /（还没写）/);

    // A new schedule runs on the account it was confirmed with (the project's usual one when none is named). Nothing lets
    // 领航 merge its branch: `merge`, as an older App sends it, is not kept.
    const made = (await env.post('schedules', { projectId: 'web', prompt: '审查 PR', rule, merge: true, confirmed: true })).body;
    assert.deepEqual([made.account, made.job, 'merge' in made], ['codex-a', false, false]);
    assert.deepEqual(made.summary, preview.summary);
    assert.equal((await env.post('schedules', { projectId: 'web', account: 'nobody', prompt: 'x', rule, confirmed: true })).status, 400);

    // A new time, or on/off: saved at once. What it does: only confirmed.
    assert.equal((await env.put('schedules/' + made.id, { rule: { kind: 'daily', time: '13:00' } })).body.label, '每天 13:00');
    const change = (await env.post('schedules/preview', { id: made.id, prompt: '审查并合并 PR' })).body;
    assert.deepEqual([change.confirm, change.changes], [true, ['要做的事']]);
    assert.match(change.summary.join('\n'), /要做的事：审查并合并 PR/);
    assert.deepEqual((await env.post('schedules/preview', { id: made.id, enabled: false })).body.confirm, false);
    const refused = await env.put('schedules/' + made.id, { prompt: '审查并合并 PR' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /改了要做的事/);
    assert.equal((await shown(env, made.id)).prompt, '审查 PR');
    assert.equal((await env.put('schedules/' + made.id, { prompt: '审查并合并 PR', confirmed: true })).body.prompt, '审查并合并 PR');
    assert.equal((await env.put('schedules/' + made.id, { account: 'nobody', confirmed: true })).status, 400);

    // The phone: the same list, preview, confirmation, run and delete.
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com' }] });
    const phone = new URL((await env.post('devices', { name: 'iPhone', backendName: '本机' })).body.link).searchParams.get('token');
    assert.equal((await env.as(phone, 'GET', 'schedules')).body[0].id, made.id);
    assert.equal((await env.as(phone, 'GET', 'schedules/' + made.id)).status, 200);
    assert.equal((await env.as(phone, 'POST', 'schedules/preview', { id: made.id, job: true })).body.confirm, true);
    assert.equal((await env.as(phone, 'PUT', 'schedules/' + made.id, { job: true })).status, 409);
    assert.equal((await env.as(phone, 'PUT', 'schedules/' + made.id, { enabled: false })).body.enabled, false);
    const second = (await env.as(phone, 'POST', 'schedules', { projectId: 'web', prompt: 'phone made', rule, confirmed: true })).body;
    const run = await env.as(phone, 'POST', 'schedules/' + second.id + '/run');
    assert.equal(run.status, 200);
    await until(() => lastTurn(env, run.body.conversationId), value => value?.status === 'done', 'phone run');
    const listed = (await env.as(phone, 'GET', 'schedules')).body.find(item => item.id === second.id);
    assert.deepEqual(listed.last.outcome, { text: '做完了', tone: '', dot: 'running', link: true });
    assert.equal((await env.as(phone, 'DELETE', 'schedules/' + second.id)).status, 200);
    // Revoked: nothing more.
    const device = (await env.get('mobile')).body.devices.find(item => item.name === 'iPhone');
    assert.equal((await env.delete('devices/' + device.id)).status, 200);
    assert.equal((await env.as(phone, 'GET', 'schedules')).status, 401);
    assert.equal((await env.as(phone, 'POST', 'schedules/' + made.id + '/run')).status, 401);

    // An account no longer in the project: the run does not start on another one, and says so.
    rewrite(env, list => { list[0].account = 'ghost'; });
    const before = (await env.get('conversations')).body.length;
    const failed = await env.post('schedules/' + made.id + '/run');
    assert.equal(failed.status, 409);
    assert.match(failed.body.error, /账号 ghost 已经不在项目 web 里/);
    assert.equal((await env.get('conversations')).body.length, before);
    assert.match((await shown(env, made.id)).summary.join('\n'), /ghost（已经不在这个项目里/);
    // One written before accounts were kept runs as before, and says so.
    rewrite(env, list => { delete list[0].account; });
    assert.match((await shown(env, made.id)).summary.join('\n'), /没指定（旧定时）.*现在是 codex-a/);
  } finally { await env.close(); }
});

test('a schedule is shown by a short title of its own, apart from its prompt; one without a title by a short stand-in', () => {
  const long = '每天检查 https://github.com/zhchxiao123/coderfleet 中打开的 Issue 和 PR，优先处理新增或有实质更新的条目。Issue：优先挑明确、可验证、尚无进行中修复的一项。';
  assert.equal(scheduleName({ title: '  每日 Issue/PR 巡查  ', prompt: long }), '每日 Issue/PR 巡查');
  // No title (written before titles, or left empty): the first clause, links by their last part, never the whole prompt.
  assert.equal(scheduleName({ title: '', prompt: long }), '每天检查 coderfleet 中打开的 Issue 和 PR');
  assert.equal(scheduleName({ prompt: '\n\n  看看昨天的提交有没有问题\n有就列出来' }), '看看昨天的提交有没有问题');
  const run = scheduleName({ prompt: '一'.repeat(100) });
  assert.equal([...run].length, 32);
  assert.ok(run.endsWith('…'));
  assert.equal(scheduleName({ prompt: 'see https://example.com/ now' }), 'see example.com now');
  assert.equal(scheduleName({ prompt: '' }), '未命名定时');

  // The title is how it is shown, not what it does: changing it needs no confirmation.
  const saved = { id: 'a', title: '审查', projectId: 'web', account: 'codex-a', prompt: '审查 PR', check: '', rule: { kind: 'daily', time: '12:00' }, job: false, enabled: true, createdAt: '', nextAt: '', runs: [] };
  assert.deepEqual(scopeChanges(saved, { title: '每日审查' }), []);
});

test('the title is kept apart from the prompt: the prompt is what each run is told, unchanged; old schedules keep theirs', { timeout: 120_000 }, async () => {
  const env = await setup();
  try {
    const rule = { kind: 'daily', time: '12:00' };
    const prompt = '审查打开的 PR，列出问题。\n第二行写得很长很长';
    assert.equal((await env.post('schedules', { projectId: 'web', title: '标'.repeat(61), prompt, rule, confirmed: true })).status, 400);
    const made = (await env.post('schedules', { projectId: 'web', title: ' 每日\nPR 审查 ', prompt, rule, confirmed: true })).body;
    assert.deepEqual([made.title, made.name, made.prompt], ['每日 PR 审查', '每日 PR 审查', prompt]);
    // The title is not part of what it does: changed at once, without the user's confirmation, and the next time stays.
    assert.equal((await env.post('schedules/preview', { id: made.id, title: '每天的 PR 审查' })).body.confirm, false);
    const renamed = (await env.put('schedules/' + made.id, { title: '每天的 PR 审查' })).body;
    assert.deepEqual([renamed.title, renamed.name, renamed.prompt, renamed.nextAt, renamed.enabled], ['每天的 PR 审查', '每天的 PR 审查', prompt, made.nextAt, true]);
    // Each run is told the prompt only, as it was written.
    const run = (await env.post('schedules/' + made.id + '/run')).body;
    const turn = await until(() => lastTurn(env, run.conversationId), value => value?.status === 'done', 'run');
    assert.ok(turn.answer.startsWith('echo:' + prompt + ':'), turn.answer);
    assert.doesNotMatch(turn.answer, /每天的 PR 审查/);
    // Emptied: shown by the stand-in again.
    assert.equal((await env.put('schedules/' + made.id, { title: '' })).body.name, '审查打开的 PR');

    // One saved before titles were kept: shown by the stand-in, its prompt untouched, and still saved without a title.
    rewrite(env, list => { list[0].title = undefined; });
    const old = await shown(env, made.id);
    assert.deepEqual([old.title, old.name, old.prompt], ['', '审查打开的 PR', prompt]);
    await env.put('schedules/' + made.id, { enabled: false });
    const saved = JSON.parse(readFileSync(join(env.root, 'state', 'schedules.json'), 'utf8')).schedules[0];
    assert.equal(saved.prompt, prompt);
    // A run that did not start is told by its name too (both Apps' notifications).
    assert.equal((await env.get('schedules')).body[0].name, '审查打开的 PR');
  } finally { await env.close(); }
});

test('a 定时 an older version let 领航 merge by itself loads as the user\'s own branch work, and the thread says once that this is gone', { timeout: 120_000 }, async () => {
  const env = await setup();
  try {
    const now = new Date();
    const old = (id, title, extra) => ({ id, title, projectId: 'web', account: 'codex-a', prompt: '审查 PR', check: '', rule: { kind: 'daily', time: '12:00' }, enabled: true,
      createdAt: now.toISOString(), nextAt: new Date(now.getTime() + 86_400_000).toISOString(), runs: [], ...extra });
    writeFileSync(join(env.root, 'state', 'schedules.json'), JSON.stringify({ schedules: [old('s1', '每日合并', { job: true, merge: true }), old('s2', '只开分支', { job: true })], origins: {}, sources: {} }));
    await env.restart();
    const notes = () => { try { return readFileSync(join(env.root, 'state', 'lead', 'thread.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(line => line.type === 'note' && /定时/.test(line.text)); } catch { return []; } };
    assert.deepEqual(notes().map(line => line.text), ['升级说明：定时「每日合并」的「领航自己合并」没有了：它每次的分支归你，做完停在分支上，等你在那个对话里说合并或丢掉。']);
    const listed = (await env.get('schedules')).body;
    assert.deepEqual(listed.map(item => [item.id, item.job, 'merge' in item]), [['s1', true, false], ['s2', true, false]]);
    assert.equal(JSON.parse(readFileSync(join(env.root, 'state', 'schedules.json'), 'utf8')).schedules.some(item => 'merge' in item), false);
    // Said once: a restart says nothing again.
    await env.restart();
    assert.equal(notes().length, 1);
  } finally { await env.close(); }
});
