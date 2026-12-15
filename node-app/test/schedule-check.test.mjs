import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkArgs, checkRefused, checkVerdict, masked, ScheduleChecks, secretFiles, tail } from '../dist/schedule-check.js';
import { runOutcome, Schedules, summary } from '../dist/schedules.js';
import { environment, until } from './helpers.mjs';
import { fakeCodex } from './fakes.mjs';

const temporary = () => mkdtempSync(join(tmpdir(), 'coderfleet-check-'));
const FACTS = { accountType: 'Codex', keepsFixedRules: true, fallbackAccount: '', next: '', zone: 'UTC' };
const input = (more = {}) => ({ projectId: 'web', account: 'codex-a', prompt: 'review', check: '', rule: { kind: 'daily', time: '09:00' }, job: false, merge: false, ...more });
const json = path => JSON.parse(readFileSync(path, 'utf8'));
/** How a version that knows nothing of checks reads schedules.json: an item is on only when `enabled` is true. */
const olderReads = path => json(path).schedules.map(item => ({ id: item.id, enabled: item.enabled === true }));

test('a check command: what is refused, how its output is kept, how its exit code is read', () => {
  assert.equal(checkRefused(''), '');
  assert.equal(checkRefused('./scripts/has-new-commits.sh'), '');
  assert.equal(checkRefused('./scripts/check.sh && grep deploy notes.md'), '', 'the narrow reading: a word is not a deploy');
  // Running a script named for deploying is one, as it is for the AI.
  assert.match(checkRefused('./scripts/deploy-check.sh'), /部署/);
  assert.match(checkRefused('git push origin main'), /推送.*不能保存/);
  assert.match(checkRefused('cat .env'), /密钥/);
  assert.match(checkRefused('x'.repeat(2001)), /最长/);

  assert.equal(masked('token ghp_abcdefghijklmnopqrstuvwxyz0123 ok'), 'token *** ok');
  assert.equal(masked('Authorization: Bearer abcdefghijklmnop.qrs'), 'Authorization: Bearer ***');
  assert.equal(masked('key=sk-proj-0123456789abcdefghij'), 'key=***');
  assert.equal(masked('nothing here'), 'nothing here');
  assert.equal(tail('abc', 10), 'abc');
  assert.equal(tail('0123456789', 4), '6789');
  assert.equal(Buffer.byteLength(tail('检查'.repeat(1000), 2048)) <= 2048, true);

  assert.deepEqual(checkVerdict({ exitCode: 0, timedOut: false }), { verdict: 'passed', note: '' });
  assert.deepEqual(checkVerdict({ exitCode: 1, timedOut: false }), { verdict: 'held', note: '' });
  assert.deepEqual(checkVerdict({ exitCode: 127, timedOut: false }), { verdict: 'error', note: '检查出错（退出码 127）' });
  assert.equal(checkVerdict({ exitCode: null, timedOut: true }).verdict, 'error');
  assert.match(checkVerdict({ exitCode: null, timedOut: true }).note, /超时/);
});

test('the check container: read-only project, one writable folder, secrets covered, no sign-in, no privileges, limited', async () => {
  const project = temporary();
  try {
    for (const name of ['.env', '.env.example', 'config/.npmrc', 'keys/server.pem', 'node_modules/x/.env', 'src/app.js', '.ssh/id_ed25519', '.ssh/id_ed25519.pub']) {
      mkdirSync(join(project, name, '..'), { recursive: true });
      writeFileSync(join(project, name), 'x');
    }
    assert.deepEqual((await secretFiles(project)).sort(), ['.env', '.ssh/id_ed25519', 'config/.npmrc', 'keys/server.pem']);
    const args = checkArgs({ name: 'coderfleet-check-1', image: 'coderfleet:latest', platform: 'linux/arm64', network: 'coderfleet_intnet', env: ['HTTP_PROXY=http://172.21.0.2:7890', 'TZ=UTC'],
      projectPath: '/p', checkPath: '/p/.coderfleet/check', empty: '/state/check-empty', secrets: ['.env'], command: './check.sh' });
    const pairs = new Set(args.map((value, index) => args[index - 1] + ' ' + value));
    for (const pair of ['--network coderfleet_intnet', '--pull never', '--cap-drop ALL', '--security-opt no-new-privileges', '--pids-limit 256', '--memory 1g', '--cpus 1',
      '-v /p:/workspace:ro', '-v /p/.coderfleet/check:/workspace/.coderfleet/check', '-v /state/check-empty:/workspace/.env:ro', '-e HTTP_PROXY=http://172.21.0.2:7890', '--entrypoint bash', '-c ./check.sh']) {
      assert.ok(pairs.has(pair), pair);
    }
    assert.ok(args.includes('--read-only') && args.includes('--rm'));
    assert.ok(!args.some(value => /accounts|docker\.sock|\.claude|\.codex/.test(value)), 'no sign-in, no Docker socket');
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('checks run two at a time, wait at most so long, and a slow one is stopped', { timeout: 60_000 }, async () => {
  const root = temporary();
  try {
    // A docker that sleeps as long as the command says, and logs what it was asked.
    const docker = join(root, 'docker');
    writeFileSync(docker, `#!/bin/sh
echo "$*" >> ${root}/calls.log
case "$1" in
  inspect) printf '"img"\\t["TZ=UTC","SECRET=1"]\\t{"bridge":{}}\\n' ;;
  rm) exit 0 ;;
  run) for last; do :; done; sh -c "$last" ;;
esac
`);
    chmodSync(docker, 0o755);
    const project = join(root, 'project');
    mkdirSync(join(project, '.coderfleet', 'check'), { recursive: true });
    writeFileSync(join(project, '.coderfleet', 'check', 'old.txt'), 'stale');
    const checks = new ScheduleChecks(docker, join(root, 'state'), { timeout: 1500, queueTimeout: 400, parallel: 1 });
    const spec = command => ({ command, container: 'codex-web', relay: false, projectPath: project, platform: 'linux/amd64' });

    const first = checks.run('a', spec('echo one; sleep 1; exit 1'));
    await new Promise(done => setTimeout(done, 100));
    assert.equal(checks.waiting('b'), false);
    const second = checks.run('b', spec('exit 0'));
    await new Promise(done => setTimeout(done, 50));
    assert.equal(checks.waiting('b'), true, 'the second waits for the first');
    await assert.rejects(second, /排队等了/);
    const done = await first;
    assert.equal(done.exitCode, 1);
    assert.equal(done.output.trim(), 'one');
    assert.equal(existsSync(join(project, '.coderfleet', 'check', 'old.txt')), false, 'the writable folder is emptied first');

    const slow = await checks.run('c', spec('sleep 5'));
    assert.equal(slow.timedOut, true);
    assert.equal(slow.exitCode, null);
    assert.match(readFileSync(join(root, 'calls.log'), 'utf8'), /rm -f coderfleet-check-/);
    // Only proxy settings and the time zone come from the project container.
    assert.doesNotMatch(readFileSync(join(root, 'calls.log'), 'utf8'), /SECRET/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an item with a check lives in its own file; an older version never reads it switched on, whenever a move stops', () => {
  const state = temporary();
  try {
    const plainPath = join(state, 'schedules.json');
    const checkedPath = join(state, 'schedules-checked.json');
    let store = new Schedules(state, () => 'UTC');
    const plain = store.create(input());
    assert.equal(existsSync(checkedPath), false, 'no second file until an item has a check');
    const gated = store.create(input({ check: './ready.sh' }));
    assert.deepEqual(json(plainPath).schedules.map(item => item.id), [plain.id]);
    assert.deepEqual(json(checkedPath).schedules.map(item => [item.id, item.check, item.enabled]), [[gated.id, './ready.sh', true]]);
    assert.deepEqual(store.list().map(item => [item.id, item.check]), [[plain.id, ''], [gated.id, './ready.sh']]);

    // Putting a check on and taking it off move the item; nothing else about it changes.
    store.change(plain.id, { check: 'test -f go' });
    assert.deepEqual(json(plainPath).schedules, []);
    assert.deepEqual(json(checkedPath).schedules.map(item => item.id).sort(), [gated.id, plain.id].sort());
    store.change(plain.id, { check: '' });
    assert.deepEqual(json(plainPath).schedules.map(item => [item.id, item.enabled]), [[plain.id, true]]);
    assert.deepEqual(json(checkedPath).schedules.map(item => item.id), [gated.id]);

    // Stopped after step 1 of putting a check on: schedules.json holds it switched off, with its check and own on/off.
    const before = json(plainPath);
    const marker = { ...before.schedules[0], check: 'test -f go', enabled: false, on: true };
    writeFileSync(plainPath, JSON.stringify({ ...before, schedules: [marker] }));
    assert.deepEqual(olderReads(plainPath), [{ id: plain.id, enabled: false }]);
    store = new Schedules(state, () => 'UTC');
    let item = store.get(plain.id);
    assert.deepEqual([item.check, item.enabled], ['test -f go', true], 'the move is finished from what step 1 kept');
    assert.deepEqual(json(plainPath).schedules, []);
    assert.ok(json(checkedPath).schedules.some(entry => entry.id === plain.id && entry.enabled === true));

    // Stopped after step 2: both hold it; the copy with the check wins.
    writeFileSync(plainPath, JSON.stringify({ ...json(plainPath), schedules: [marker] }));
    store = new Schedules(state, () => 'UTC');
    assert.equal(store.list().filter(entry => entry.id === plain.id).length, 1);
    assert.equal(store.get(plain.id).check, 'test -f go');
    assert.deepEqual(json(plainPath).schedules, []);

    // Taking it off stopped after step 1: schedules.json holds it without a check, so it wins.
    const off = { ...marker, check: '', enabled: true };
    delete off.on;
    writeFileSync(plainPath, JSON.stringify({ ...json(plainPath), schedules: [off] }));
    store = new Schedules(state, () => 'UTC');
    item = store.get(plain.id);
    assert.deepEqual([item.check, item.enabled], ['', true]);
    assert.deepEqual(json(checkedPath).schedules.map(entry => entry.id), [gated.id]);

    // An older version rewriting schedules.json keeps away from the other file: the item with a check is still there.
    writeFileSync(plainPath, JSON.stringify({ schedules: json(plainPath).schedules.map(entry => ({ ...entry, check: undefined })), origins: {}, sources: {}, zone: 'UTC' }));
    assert.equal(new Schedules(state, () => 'UTC').get(gated.id).check, './ready.sh');
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('a check\'s run: passed goes on, held by the clock in a row counts into one, an error fails; a restart ends a check', () => {
  const state = temporary();
  try {
    const store = new Schedules(state, () => 'UTC');
    const item = store.create(input({ check: './ready.sh' }));
    const check = (code, output = '') => ({ command: './ready.sh', exitCode: code, ms: 10, timedOut: false, output });
    const begin = (manual = false) => manual ? store.begin(item.id) : (() => {
      const at = new Date(Date.now() + Math.random() * 1000).toISOString();
      store.change(item.id, {});
      // As the clock does: a checking run.
      const due = store.claimDue(new Date(Date.parse(store.get(item.id).nextAt) + 1000), () => false);
      return due[0]?.at ?? at;
    })();

    let at = begin();
    assert.equal(store.get(item.id).runs.at(-1).result, 'checking');
    store.checked(item.id, at, check(1, 'no commits'), 'held');
    at = begin();
    store.checked(item.id, at, check(1, 'still none'), 'held');
    let runs = store.get(item.id).runs;
    assert.equal(runs.length, 1);
    assert.deepEqual([runs[0].result, runs[0].count, runs[0].check.output, runs[0].at], ['held', 2, 'still none', at]);
    assert.ok(runs[0].firstAt < at);
    assert.match(runOutcome({ ...runs[0], since: '12-06 09:00' }).text, /条件没满足 ×2（最早 12-06 09:00）/);

    // By hand: its own record, never counted in.
    at = begin(true);
    store.checked(item.id, at, check(1), 'held');
    assert.deepEqual(store.get(item.id).runs.map(run => [run.result, run.manual ?? false]), [['held', false], ['held', true]]);
    assert.equal(runOutcome(store.get(item.id).runs.at(-1)).text, '条件没满足，没开对话');

    at = begin(true);
    store.checked(item.id, at, check(2), 'error', '检查出错（退出码 2）');
    assert.equal(runOutcome(store.get(item.id).runs.at(-1)).text, '没开始：检查出错（退出码 2）');
    at = begin(true);
    store.checked(item.id, at, check(0), 'passed');
    assert.equal(store.get(item.id).runs.at(-1).result, 'starting');
    store.finish(item.id, at, { result: 'started', conversationId: 'c1' });
    assert.equal(store.get(item.id).runs.at(-1).check.exitCode, 0);

    begin(true);
    assert.equal(runOutcome({ result: 'checking', waiting: true, at: '' }).text, '等待检查…');
    new Schedules(state, () => 'UTC').recover();
    assert.equal(store.get(item.id).runs.at(-1).note, '后台在检查的时候停了');

    assert.match(summary({ ...item }, FACTS).join('\n'), /先检查：\.\/ready\.sh（在只读的临时容器里运行/);
    assert.doesNotMatch(summary({ ...item, check: '' }, FACTS).join('\n'), /先检查/);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

const setup = () => environment({
  accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
  containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
});
const dockerCalls = env => readFileSync(join(env.root, 'docker.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

test('through the backend: a check decides whether the run opens a conversation, by hand and by the clock', { timeout: 120_000 }, async () => {
  const env = await setup();
  try {
    writeFileSync(join(env.project, '.env'), 'TOKEN=real');
    // Saving: the fixed rules refuse what nobody could approve; a check is confirmed like what the schedule does.
    const refused = await env.post('schedules', { projectId: 'web', prompt: 'x', rule: { kind: 'daily', time: '09:00' }, check: 'git push origin main', confirmed: true });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /推送/);
    const preview = (await env.post('schedules/preview', { projectId: 'web', prompt: 'x', rule: { kind: 'daily', time: '09:00' }, check: 'test -f go' })).body;
    assert.ok(preview.summary.some(line => line.startsWith('先检查：test -f go')));
    const item = (await env.post('schedules', { projectId: 'web', prompt: 'look around', rule: { kind: 'daily', time: '09:00' }, check: 'echo checked > .coderfleet/check/summary.txt; test -f go', confirmed: true })).body;
    assert.equal(item.check, 'echo checked > .coderfleet/check/summary.txt; test -f go');
    const unconfirmed = await env.put('schedules/' + item.id, { check: 'true' });
    assert.equal(unconfirmed.status, 409);
    assert.match(unconfirmed.body.error, /先检查/);

    // Not met (exit 1): no conversation, said at once, recorded by hand.
    const conversations = (await env.get('conversations')).body.length;
    const held = await env.post('schedules/' + item.id + '/run');
    assert.equal(held.status, 409);
    assert.match(held.body.error, /没跑：条件没满足/);
    assert.equal((await env.get('conversations')).body.length, conversations);
    let detail = (await env.get('schedules/' + item.id)).body;
    assert.deepEqual([detail.runs[0].result, detail.runs[0].manual, detail.runs[0].check.exitCode], ['held', true, 1]);
    assert.equal(detail.runs[0].outcome.text, '条件没满足，没开对话');
    assert.equal(readFileSync(join(env.project, '.coderfleet', 'check', 'summary.txt'), 'utf8').trim(), 'checked');

    // How the check container was started: the project's network, its proxy only, the secret covered, no sign-in.
    const run = dockerCalls(env).find(call => call[0] === 'run');
    const pairs = new Set(run.map((value, index) => run[index - 1] + ' ' + value));
    assert.ok(pairs.has('--network relay-net'));
    assert.ok(pairs.has('-e HTTP_PROXY=http://172.21.0.2:7890'));
    assert.ok(pairs.has('-v ' + env.project + ':/workspace:ro'));
    assert.ok(run.some(value => value.endsWith(':/workspace/.env:ro')));
    assert.ok(!run.some(value => /OPENAI_API_KEY|accounts\//.test(value)));

    // Met: the conversation opens as before, and the run keeps what the check printed.
    writeFileSync(join(env.project, 'go'), '');
    const started = (await env.post('schedules/' + item.id + '/run')).body;
    assert.ok(started.conversationId);
    detail = await until(() => env.get('schedules/' + item.id).then(response => response.body), value => value.runs[0].result === 'started', 'started run');
    assert.equal(detail.runs[0].check.exitCode, 0);
    await until(() => env.get('schedules/' + item.id).then(response => response.body), value => !value.busy, 'run done');

    // An error (not 0 or 1): refused at once by hand; by the clock the Apps are told, a held run is not.
    await env.put('schedules/' + item.id, { check: 'echo broken; exit 3', confirmed: true });
    const broken = await env.post('schedules/' + item.id + '/run');
    assert.equal(broken.status, 409);
    assert.match(broken.body.error, /没跑：检查出错（退出码 3）\nbroken/);
    const due = () => {
      const path = join(env.root, 'state', 'schedules-checked.json');
      const file = json(path);
      file.schedules[0].nextAt = new Date(Date.now() - 60_000).toISOString();
      writeFileSync(path, JSON.stringify(file));
    };
    due();
    await env.restart();
    detail = await until(() => env.get('schedules/' + item.id).then(response => response.body), value => value.runs.length === 4 && value.runs[0].result === 'failed', 'clock error');
    assert.equal(detail.runs[0].manual, undefined);
    let changes = (await env.get('conversations/changes')).body;
    assert.deepEqual(changes.scheduleFailures.map(entry => [entry.id, entry.note]), [[item.id, '检查出错（退出码 3）']]);

    await env.put('schedules/' + item.id, { check: 'exit 1', confirmed: true });
    due();
    await env.restart();
    detail = await until(() => env.get('schedules/' + item.id).then(response => response.body), value => value.runs[0].result === 'held', 'clock held');
    changes = (await env.get('conversations/changes')).body;
    assert.deepEqual(changes.scheduleFailures, []);
    assert.equal((await env.get('conversations')).body.length, conversations + 1);
  } finally { await env.close(); }
});
