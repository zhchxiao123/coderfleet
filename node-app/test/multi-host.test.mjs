import { twoPagePdf } from './pdf-fixture.mjs';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readFileSync, mkdirSync, readdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { acceptor, Channel } from '../dist/host-protocol.js';
import { ManagementReceipts } from '../dist/host-receipts.js';
import { once, EventEmitter } from 'node:events';
import { environment, lastTurn, port, systemModel, until } from './helpers.mjs';
import { fakeAcpAgent, fakeCodex, jobCodex, deliveryCodex } from './fakes.mjs';
import { machineCodex } from './machine-codex.mjs';
import { HostAgent, joinSite, siteConfig } from '../dist/host-agent.js';
import { deviceAllowed } from '../dist/server.js';

test('agent retries when WebSocket upgrades but no session is returned', { timeout: 30000 }, async () => {
  const env = await environment();
  const server = createServer();
  const ws = acceptor();
  let attempts = 0;
  server.on('upgrade', (req, socket, head) => ws.handleUpgrade(req, socket, head, peer => {
    peer.on('error', () => peer.terminate());
    peer.once('message', () => {
      attempts++;
      if (attempts > 1) peer.send(JSON.stringify({ session: 'reconnected' }));
    });
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const site = join(env.root, 'stall');
  mkdirSync(site);
  writeFileSync(join(site, 'host.json'), JSON.stringify({
    address: 'http://127.0.0.1:' + server.address().port, id: 'test', token: 'fixture', dockerPath: join(env.bin, 'docker'),
  }));
  const agent = new HostAgent(site);
  const done = agent.serve();
  try {
    await until(() => agent.online(), Boolean, 'a fresh session after a silent handshake', 400);
    assert.equal(attempts, 2);
  } finally {
    agent.close();
    await done;
    await new Promise(resolve => server.close(resolve));
    await env.close();
  }
});

async function fixture(t, codex = fakeCodex, agentEnv = {}, { separateDocker = false, projectName = 'api' } = {}) {
  const env = await environment({
    accounts: 'NAME=a TYPE=codex\n',
    projects: (path) => 'NAME=home UID=local-project ACCOUNT=a PATH=' + path + '\n',
    bins: { codex },
    containers: { 'codex-home': 'running', 'codex-api': 'running' },
  });
  const host = join(env.root, 'site-b'),
    project = join(env.root, 'code-b');
  mkdirSync(project);
  // Tests running both workspaces must not share the namespaced Docker mounts.
  if (separateDocker) {
    const state = join(env.root, 'docker-b');
    mkdirSync(state);
    writeFileSync(join(state, 'containers.json'), JSON.stringify({ 'codex-api': 'running' }));
    agentEnv = { ...agentEnv, FAKE_STATE: state };
  }
  const invite = await env.post('hosts/invites', { name: 'linux-b' });
  const base = 'http://127.0.0.1:' + env.port;
  const id = await joinSite(host, base, invite.body.code, join(env.bin, 'docker'));
  await assert.rejects(joinSite(join(env.root, 'unregistered'), base, invite.body.code), /无效/);
  const token = siteConfig(host).token;
  assert.equal((await env.as(token, 'GET', 'projects')).status, 401);
  const status = async () => (await env.get('hosts')).body.find((x) => x.id === id);
  const wait = (state) => until(status, (row) => row.availability === state, state, 180);
  let child;
  async function start() {
    child = spawn(process.execPath, ['dist/cli.js', 'host', 'serve'], {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, ...agentEnv, FAKE_PROJECT: project, CODERFLEET_HOST_HOME: host, CODERFLEET_HELPER_HOME: join(env.root, 'site-helper') },
    });
    await wait('online');
  }
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  t.after(async () => {
    await stop();
    await env.close();
  });
  await start();
  const account = await env.post('accounts', { hostId: id, name: 'b', type: 'codex' });
  assert.equal(account.status, 201, JSON.stringify(account.body));
  const created = await env.post('projects', { hostId: id, name: projectName, account: 'b', path: project, start: false });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  writeFileSync(join(env.root, 'primary.json'), JSON.stringify({ home: 'a', [projectName]: 'b' }));
  return { env, id, host, project, start, stop, status, wait };
}

test('trial chat probe checks two remote Harness turns, session continuity and duplicate sends', {timeout: 45000}, async t => {
  const { env, id, project } = await fixture(t);
  const script = fakeAcpAgent.replace(
    "chunk(name + ':' + params.prompt[0].text + ':' + model + (resumed ? ':resumed=' + resumed : ''));",
    `const code = process.env.FAKE_STATE + '/session-code';
     if (!resumed) (await import('node:fs')).writeFileSync(code, params.prompt[0].text.match(/[0-9a-f]{12}/)[0], { flag: 'wx' });
     chunk(readFileSync(code, 'utf8'));`
  );
  writeFileSync(join(env.bin, 'dsh'), script, { mode: 0o755 });
  writeFileSync(join(env.root, 'containers.json'), JSON.stringify({ 'codex-home': 'running', 'codex-api': 'running', 'dsh-demo': 'running' }));
  writeFileSync(join(env.root, 'primary.json'), JSON.stringify({ home: 'a', api: 'b', demo: 'ds' }));
  const account = await env.post('accounts', { hostId: id, name: 'ds', type: 'dsh', auth: 'env', env: { DEEPSEEK_API_KEY: 'sk-fixture' } });
  assert.equal(account.status, 201);
  const created = await env.post('projects', { hostId: id, name: 'demo', account: 'ds', path: project, start: false });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const profile = join(env.root, '.coderfleet-multi-host-trial');
  mkdirSync(profile);
  const { token } = JSON.parse(readFileSync(join(env.root, 'config.json'), 'utf8'));
  writeFileSync(join(profile, 'local-backend.json'), JSON.stringify({
    host: '127.0.0.1', port: env.port, token, workspace: join(profile, 'workspace'),
    stateDirectory: join(profile, 'node-state'), dockerPath: '/usr/bin/false',
  }));
  const child = spawn(process.execPath, ['scripts/check-trial-chat.mjs', 'demo'], {
    env: { ...process.env, HOME: env.root }, stdio: ['ignore', 'pipe', 'inherit'], timeout: 35000,
  });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  assert.equal((await once(child, 'close'))[0], 0);
  assert.deepEqual(output.trim().split('\n').map(line => JSON.parse(line).turn), [1, 2]);
  assert.equal(readFileSync(join(env.root, 'docker.log'), 'utf8').split('--task-marker').length - 1, 2);
});

test('remote worker bundle survives SSH umask 077 and an inaccessible entry point fails before launch', {
  skip: process.platform !== 'linux', timeout: 60000,
}, async (t) => {
  const mask = process.umask(0o077);
  const { env, project, host } = await fixture(t).finally(() => process.umask(mask));
  const chat = (await env.post('conversations', { projectId: 'api' })).body.id;
  const send = (prompt) => env.post('conversations/' + chat + '/turns', { prompt });
  await send('first');
  const turn = await until(() => lastTurn(env, chat), (x) => x.status === 'done' || x.status === 'failed', 'first turn');
  assert.equal(turn.status, 'done', turn.error);
  const tasks = join(project, '.coderfleet-tasks');
  const bundle = join(tasks, readdirSync(tasks).find(name => name.startsWith('node-workers-')));
  for (const name of readdirSync(bundle, { recursive: true })) {
    const item = statSync(join(bundle, name));
    assert.equal(item.mode & 0o777, item.isDirectory() ? 0o755 : 0o644, name);
  }
  assert.equal(statSync(join(host, 'host.json')).mode & 0o077, 0);
  unlinkSync(join(bundle, 'codex-worker.js'));
  await send('second');
  const failed = await until(() => lastTurn(env, chat), (x) => x.status === 'failed', 'permission error');
  assert.match(failed.error, /coderfleet-tasks.*权限/);
  const row = JSON.parse(readFileSync(join(host, 'operations', 'start-' + failed.id + '.json'), 'utf8'));
  assert.equal(row.phase, 'failed');
  assert.equal(row.token, '');
  assert.equal(readFileSync(join(env.root, 'docker.log'), 'utf8').split('--task-marker').length - 1, 1);
});

test(
  'two sites: registration, isolation, live commands, offline history, independent scheduling and recovery',
  { timeout: 60000 },
  async (t) => {
    const { env, id, host, project, start, stop, wait } = await fixture(t);
    const projects = (await env.get('projects')).body;
    const api = projects.find((p) => p.id === 'api');
    assert.equal(api.hostId, id);
    assert.ok(api.projectUid);
    assert.equal(existsSync(join(env.workspace, 'accounts', 'b')), false);
    assert.equal(existsSync(join(host, 'accounts', 'b')), true);
    assert.equal((await env.post('projects', { name: 'API', account: 'a', path: env.project })).status, 409);
    assert.ok((await env.post('projects', { name: 'new', account: 'b', path: env.project })).status >= 400);
    const chat = async (projectId) => (await env.post('conversations', { projectId })).body.id;
    const [a, b] = await Promise.all([chat('home'), chat('api')]);
    const send = (c, prompt) => env.post('conversations/' + c + '/turns', { prompt });
    const [first, second] = await Promise.all([send(a, 'home1'), send(b, 'remote1')]);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const turn = second.body.turn.id;
    await stop();
    await wait('offline');
    assert.ok((await send(b, 'forbidden')).status >= 400);
    assert.ok((await env.get('projects/api/files')).status >= 400);
    await until(() => existsSync(join(project, '.coderfleet-tasks', turn + '.exit')), Boolean, 'offline worker');
    // Restore the last controller checkpoint before the site acknowledged creation.
    const roster = join(env.root, 'state', 'hosts.json');
    const hosts = JSON.parse(readFileSync(roster, 'utf8'));
    const creation = hosts[0].requests.find((r) => r.name === 'api' && r.change === 'create');
    assert.equal(creation.status, 'succeeded');
    creation.status = 'unknown';
    writeFileSync(roster, JSON.stringify(hosts));
    await env.restart();
    assert.equal((await lastTurn(env, b)).prompt, 'remote1');
    await until(
      () => lastTurn(env, a),
      (x) => x.status === 'done',
      'local result'
    );
    assert.equal((await send(a, 'home2')).status, 200);
    await start();
    const receipts = (await env.get('hosts/' + id + '/requests')).body;
    assert.equal(receipts.find((r) => r.id === creation.id).status, 'succeeded');
    assert.equal((await env.post('projects', { hostId: id, name: 'api', account: 'b', path: project })).status, 409);
    const result = await until(
      () => lastTurn(env, b),
      (x) => x.status === 'done',
      'remote result'
    );
    assert.match(result.answer, /remote1/);
    const log = turn + '.log';
    assert.equal(readFileSync(join(env.workspace, 'tasks', log), 'utf8'), readFileSync(join(project, '.coderfleet-tasks', log), 'utf8'));
    assert.ok(!existsSync(join(env.project, '.coderfleet-tasks', log)));
    assert.equal(
      readFileSync(join(env.root, 'docker.log'), 'utf8')
        .split('\n')
        .filter((line) => line.includes('--task-marker') && line.includes(turn)).length,
      1
    );
    await env.restart();
    await wait('online');
    assert.match((await lastTurn(env, b)).answer, /remote1/);
    assert.equal((await env.delete('hosts/' + id)).status, 200);
    assert.ok((await send(b, 'never')).status >= 400);
    assert.equal((await lastTurn(env, b)).status, 'done');
  }
);

test('bulk commands use the selected site and never fall back to local when offline', async t => {
  const { env, id, stop, wait } = await fixture(t);
  const path = 'containers/start?hostId=' + id;
  const op = await env.post(path);
  assert.equal(op.body.target, '全部容器', JSON.stringify(op.body));
  await until(() => env.get('operations/' + op.body.id), r => r.body.status === 'succeeded', 'remote start');
  const receipts = async () => (await env.get('hosts/' + id + '/requests')).body.filter(r => r.kind === 'containers');
  assert.equal((await receipts()).length, 1);
  await stop();
  await wait('offline');
  assert.ok((await env.post(path)).status >= 400);
  assert.equal((await receipts()).length, 1);
});

test('only the owner can pair or revoke hosts', () => {
  for (const access of ['chat', 'full']) {
    assert.equal(deviceAllowed('POST', 'hosts/invites', access), false);
    assert.equal(deviceAllowed('DELETE', 'hosts/h_001', access), false);
  }
});

test('remote files, settings, durable send receipts and offline schedules', { timeout: 60000 }, async (t) => {
  const { env, id, project, stop, wait } = await fixture(t);
  const remote = (await env.get('projects')).body.find((p) => p.id === 'api');
  assert.equal((await env.get('settings?hostId=' + id)).status, 200);
  assert.equal((await env.get('projects/api/job-support')).status, 200);
  const bytes = Buffer.alloc(700000, 65);
  const pdf = await env.upload('api', 'report.pdf', twoPagePdf());
  const preview = await env.get('projects/api/uploads/' + pdf.body.path.split('/').pop() + '?preview=1&page=2');
  assert.deepEqual([preview.body.kind, preview.body.page, preview.body.pages], ['pdf', 2, 2]);
  const uploaded = await env.upload('api', 'example.txt', bytes);
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  assert.deepEqual(readFileSync(join(project, uploaded.body.path.slice('/workspace/'.length))), bytes);
  // Streamed download from a remote execution host works without the 50 MB JSON cap.
  const remoteDownload = await fetch('http://127.0.0.1:' + env.port + '/v1/projects/api/files/raw?path=' + encodeURIComponent(uploaded.body.path.slice('/workspace/'.length)) + '&download=1', {
    headers: { Authorization: 'Bearer synthetic-node-test-token-0000000' },
  });
  assert.equal(remoteDownload.status, 200);
  assert.equal(remoteDownload.headers.get('content-type'), 'application/octet-stream');
  assert.equal(remoteDownload.headers.get('content-length'), String(bytes.length));
  assert.deepEqual(Buffer.from(await remoteDownload.arrayBuffer()), bytes);
  assert.equal((await env.post('conversations', { projectId: 'api', projectUid: 'old' })).status, 409);
  const create = { projectId: 'api', projectUid: remote.projectUid, sendId: 'create-0001' };
  const chat = (await env.post('conversations', create)).body.id;
  assert.equal((await env.post('conversations', create)).body.id, chat);
  const path = 'conversations/' + chat + '/turns';
  const input = { prompt: 'one send', sendId: 'turn-0001' };
  const [first, dup] = await Promise.all([env.post(path, input), env.post(path, input)]);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(dup.body.turn.id, first.body.turn.id);
  await until(
    () => lastTurn(env, chat),
    (x) => x.status === 'done',
    'remote done'
  );
  await env.restart();
  await wait('online');
  assert.equal((await env.post(path, input)).body.turn.id, first.body.turn.id);
  assert.equal((await env.post(path, { ...input, prompt: 'changed' })).status, 409);
  const ids = [];
  for (const scope of [{ projectId: 'api', account: 'b' }, { conversation: chat }]) {
    const result = await env.post('schedules', { ...scope, prompt: 'once', rule: { kind: 'daily', time: '09:00' }, confirmed: true });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.hostId, id);
    ids.push(result.body.id);
  }
  await stop();
  await wait('offline');
  for (const key of ids) {
    const path = 'schedules/' + key;
    await env.post(path + '/run');
    const scheduled = (await env.get(path)).body;
    assert.equal(scheduled.last.result, 'failed', JSON.stringify(scheduled.last));
  }
});

test('remote Git branch uses a real worktree and refuses mounts of the host credential directory', { timeout: 60000 }, async (t) => {
  const { env, project, host, id } = await fixture(t, jobCodex);
  const git = (...args) => execFileSync('git', ['-C', project, ...args]);
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=test@example.com', '-c', 'user.name=Tester', 'commit', '--allow-empty', '-m', 'initial');
  const refused = await env.put('projects/api/mounts', { mounts: [host + ':/host:ro'] });
  assert.ok(refused.status >= 400, JSON.stringify(refused));
  const chat = (await env.post('conversations', { projectId: 'api' })).body.id;
  const response = await env.post('conversations/' + chat + '/turns', { prompt: 'write hello.txt remote', job: true });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  await until(
    () => lastTurn(env, chat),
    (x) => x.status === 'done' || x.status === 'failed',
    'branch done'
  );
  const job = (await env.get('conversations/' + chat + '/job')).body.job;
  assert.equal(job.hostId, id);
  assert.equal(readFileSync(join(project, '.coderfleet-work', job.id, 'hello.txt'), 'utf8').trim(), 'remote');
  assert.ok(!existsSync(join(env.project, '.coderfleet-work', job.id)));
  assert.equal((await env.get('conversations/' + chat + '/job/changes')).status, 200);
});

test('questions, interruption, mid-turn messages and stale bindings after recreation', { timeout: 60000 }, async (t) => {
  const { env, id, project, stop, start, wait } = await fixture(t);
  const chat = (await env.post('conversations', { projectId: 'api' })).body.id;
  const send = (prompt, sendId) => env.post('conversations/' + chat + '/turns', { prompt, sendId });
  const last = () => lastTurn(env, chat);
  await send('question');
  const turn = await until(last, (t) => t.permission, 'question');
  await stop();
  await wait('offline');
  const answer = () =>
    env.post('turns/' + turn.id + '/permission', {
      id: turn.permission.id,
      answers: { '喜欢哪种颜色？（单选）': '蓝', '要哪些水果？': '梨' },
    });
  assert.ok((await answer()).status >= 400);
  await start();
  const answered = await answer();
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  await until(last, (t) => t.status === 'done', 'answered');
  await send('slow');
  await until(last, (t) => t.answer === 'working' && t.controlReady, 'working');
  const steer = await send('also this', 'midturn-1');
  assert.equal(steer.body.delivered, 'message', JSON.stringify(steer.body));
  await send('also this', 'midturn-1');
  const done = await until(last, (t) => t.status === 'done', 'steered');
  assert.equal(done.answer.match(/steered:also this/g)?.length, 1);
  await send('slow');
  const running = await until(last, (t) => t.status === 'running' && t.controlReady, 'ready');
  assert.equal((await env.post('turns/' + running.id + '/cancel')).status, 200);
  await until(last, (t) => t.status === 'cancelled', 'interrupted');
  const before = (await env.get('projects')).body.find((p) => p.id === 'api');
  const removing = await env.delete('projects/api');
  assert.equal(removing.status, 200, JSON.stringify(removing.body));
  await until(
    async () => (await env.get('operations/' + removing.body.id)).body,
    (op) => op.status === 'succeeded',
    'removed'
  );
  const recreated = await env.post('projects', { name: 'api', account: 'b', hostId: id, path: project, start: false });
  assert.equal(recreated.status, 201, JSON.stringify(recreated.body));
  const after = (await env.get('projects')).body.find((p) => p.id === 'api');
  assert.notEqual(before.projectUid, after.projectUid);
  assert.equal((await send('reject')).status, 409);
});

test('management receipts survive a lost reply, discard secrets and never rerun an accepted command', async (t) => {
  const env = await environment();
  t.after(() => env.close());
  const lifecycle = { operation: () => undefined };
  const receipts = new ManagementReceipts(env.root, lifecycle);
  let attempts = 0;
  const run = async () => {
    attempts++;
    return { key: 'secret-value', output: 'private-output' };
  };
  await receipts.run('attempt', run);
  const recovered = new ManagementReceipts(env.root, lifecycle);
  await assert.rejects(recovered.run('attempt', run), /已登记/);
  assert.equal(attempts, 1);
  assert.deepEqual(recovered.lookup(['attempt', 'missing']), [
    { id: 'attempt', status: 'succeeded' },
    { id: 'missing', status: 'unknown' },
  ]);
  assert.doesNotMatch(readFileSync(join(env.root, 'request-attempt.json'), 'utf8'), /secret|private/);
  lifecycle.operation = () => ({ status: 'running' });
  await recovered.run('remove', async () => ({ id: 'async-operation' }));
  lifecycle.onFinished({ id: 'async-operation', status: 'succeeded', output: 'secret' });
  lifecycle.operation = () => undefined;
  assert.equal(new ManagementReceipts(env.root, lifecycle).lookup(['remove'])[0].status, 'succeeded');
  assert.equal(deviceAllowed('GET', 'hosts/h1/requests', 'chat'), false);
  assert.equal(deviceAllowed('GET', 'project-roots', 'chat'), false);
  assert.equal(deviceAllowed('GET', 'project-roots', 'full'), false);
  assert.equal(deviceAllowed('POST', 'operations/o1/cancel', 'chat'), false);
});

test('stop and approval bypass a backpressured upload and have reserved request slots', async () => {
  const socket = new EventEmitter();
  const frames = [];
  Object.assign(socket, {
    bufferedAmount: 1024 * 1024,
    readyState: 1,
    send: (b) => frames.push(JSON.parse(b.subarray(37))),
    terminate: () => {},
  });
  const channel = new Channel(socket, 's');
  const calls = [];
  try {
    for (let i = 0; i < 120; i++) calls.push(channel.call('upload'));
    assert.throws(() => channel.call('upload'), /繁忙/);
    calls.push(channel.call('stop'), channel.call('control'));
    assert.deepEqual(
      frames.map((f) => f.op),
      ['stop', 'control']
    );
  } finally {
    channel.close();
    await Promise.allSettled(calls);
  }
});

test('trial lead probe requires a live ls step even if history has the right answer', { timeout: 40000 }, async t => {
  // Directory metadata is available through the agent even when its Docker room cannot start.
  const { env, project } = await fixture(t, fakeCodex, { FAKE_ROOM_FAIL: 'room unavailable' });
  mkdirSync(join(project, 'fastapi-demo/app'), { recursive: true });
  const profile = join(env.root, '.coderfleet-multi-host-trial');
  mkdirSync(profile);
  const { token } = JSON.parse(readFileSync(join(env.root, 'config.json')));
  writeFileSync(join(profile, 'local-backend.json'), JSON.stringify({
    host: '127.0.0.1', port: env.port, token, workspace: join(profile, 'workspace'),
    stateDirectory: join(profile, 'node-state'), dockerPath: '/usr/bin/false',
  }));
  const target = 'me@linux-b';
  const key = createHash('sha256').update(target).digest('hex').slice(0, 16);
  writeFileSync(join(profile, 'site-' + key + '.json'), JSON.stringify({ target, dir: '/tmp/.cf-trial-test' }));
  let useTools = true;
  const llm = await systemModel((prompt, results) => results || !useTools ? 'app/' : [['ls', { path: '/projects/api/fastapi-demo' }]]);
  t.after(() => llm.close());
  writeFileSync(join(env.workspace, 'models.conf'),
    'NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  await env.put('lead/settings', { enabled: true });
  for (const [expected, args] of [[0, []], [1, []], [0, ['--direct']]]) {
    const before = llm.requests.length;
    const child = spawn(process.execPath, ['scripts/check-trial-lead.mjs', target, 'api', ...args], {
      env: { ...process.env, HOME: env.root }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
    assert.equal((await once(child, 'close'))[0], expected, output);
    assert.match(output, expected ? /未确认通过工具/ : /已验证远程 ls/);
    if (args.length) assert.equal(llm.requests.length, before);
    useTools = false;
  }
  assert.equal((await env.get('lead')).body.items.filter(x => x.type === 'user').length, 3);
});

test('领航 reads current remote source without a Docker room and keeps a failed lookup separate from history', { timeout: 60000 }, async t => {
  const flags = { FAKE_ROOM_FAIL: 'no room' };
  const { env, project, stop, start, wait } = await fixture(t, fakeCodex, flags);
  await env.restart(() => {
    const path = join(env.root, 'config.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path)), dockerPath: '/usr/bin/false' }));
  });
  await wait('online');
  mkdirSync(join(project, 'src'));
  const rel = 'src/代码 #&?.py';
  const file = join(project, rel);
  const secret = 'never-return-key-987654321';
  writeFileSync(file, 'line-one\nreturn "from-live-disk"\nAPI_KEY="' + secret + '"\n');
  writeFileSync(join(project, '.env'), 'hidden-secret');
  writeFileSync(join(project, 'binary'), Buffer.from([1, 0, 4]));
  writeFileSync(join(project, 'huge'), 'x'.repeat(512 * 1024 + 1));
  symlinkSync('../.env', join(project, 'src/public.py'));
  symlinkSync('../../config.json', join(project, 'src/outside.py'));
  const llm = await systemModel((prompt, results) => {
    if (!prompt.includes('## 用户刚对你说\n')) return [['nothing', {}]];
    if (results) return '核对完毕';
    return [
      ['read', { path: '/projects/api/' + rel, offset: 2, limit: 1 }],
      ['read', { path: '/projects/api/.env' }],
      ['read', { path: '/projects/api/src/public.py' }],
      ['read', { path: '/projects/api/src/outside.py' }],
    ];
  });
  t.after(() => llm.close());
  writeFileSync(join(env.workspace, 'models.conf'),
    'NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  await env.put('lead/settings', { enabled: true });
  async function ask(text, channel) {
    const { item } = (await env.post('lead/messages', { text, channel })).body;
    const { items } = await until(async () => (await env.get('lead')).body,
      v => v.items.some(x => x.type === 'lead' && x.requestId === item.id), text);
    return { reply: items.find(x => x.type === 'lead' && x.requestId === item.id).text,
      steps: items.find(x => x.id === item.id).progress ?? [] };
  }
  const natural = await ask('看看 api 项目里这个接口是怎么实现的，读源码再回答');
  const result = llm.requests.find(r => r.results).results;
  assert.match(result[0], /from-live-disk/);
  assert.doesNotMatch(result[0], /line-one/);
  assert.match(result[1], /密钥/);
  assert.doesNotMatch(result.join(' '), /hidden-secret|never-return-key|managed-token|servicePort/);
  assert.deepEqual(natural.steps.map(s => s.status), ['completed','failed','failed','failed']);
  const before = llm.requests.length;
  const direct = await ask('/read api/' + rel);
  assert.match(direct.reply, /linux-b.*代码/);
  assert.match(direct.reply, /line-one/);
  assert.doesNotMatch(direct.reply, /never-return-key/);
  assert.equal(direct.steps[0].title, '读取文件');
  assert.equal(direct.steps[0].status, 'completed');
  assert.match((await ask('/read ' + rel, 'project:api')).reply, /from-live-disk/);
  assert.match((await ask('/read main.py')).reply, /请指定项目/);
  assert.match((await ask('/read api/../home/foo')).reply, /无效/);
  assert.match((await ask('/read api/.env')).reply, /密钥|无效/);
  assert.match((await ask('/read api/' + rel, 'project:home')).reply, /当前范围没有/);
  for (const name of ['src/public.py','src/outside.py','binary','huge','missing.txt','src']) {
    const failed = await ask('/read api/' + name);
    assert.equal(failed.steps[0]?.status, 'failed', failed.reply);
    assert.doesNotMatch(failed.reply, /hidden-secret|from-live-disk/);
  }
  await stop();
  await wait('offline');
  const offline = await ask('/read api/' + rel);
  assert.match(offline.reply, /离线/);
  assert.doesNotMatch(offline.reply, /from-live-disk/);
  writeFileSync(file, 'updated on the remote');
  flags.FAKE_DOCKER_DOWN = '1';
  await start();
  assert.match((await ask('/ls api/src')).reply, /代码/);
  assert.match((await ask('/read /projects/api/' + rel)).reply, /updated on the remote/);
  assert.equal(llm.requests.length, before);
  assert.equal(existsSync(join(env.root, 'lead-workspace.json')), false);
});

test('领航 resolves the same relative file against the named project or current channel and never falls back on disconnect', { timeout: 45000 }, async t => {
  const { env, project, stop, wait } = await fixture(t);
  writeFileSync(join(env.project, 'main.py'), 'from local home');
  writeFileSync(join(project, 'main.py'), 'from remote api');
  const llm = await systemModel((prompt, results) => {
    if (!prompt.includes('## 用户刚对你说\n')) return [['nothing', {}]];
    if (results) return '已经查看';
    return [['read', { path: prompt.endsWith('跨频道检查') ? '/projects/home/main.py' : 'main.py' }]];
  });
  t.after(() => llm.close());
  writeFileSync(join(env.workspace, 'models.conf'),
    'NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  await env.put('lead/settings', { enabled: true });
  const read = async (text, channel) => {
    const before = llm.requests.length;
    const { item } = (await env.post('lead/messages', { text, channel })).body;
    await until(async () => (await env.get('lead')).body,
      v => v.items.some(x => x.type === 'lead' && x.requestId === item.id), text);
    return llm.requests.slice(before).find(r => r.results)?.results[0];
  };
  assert.match(await read('分析 api 项目的入口'), /from remote api/);
  assert.match(await read('分析 home 项目的入口'), /from local home/);
  assert.match(await read('看看入口文件', 'project:api'), /from remote api/);
  assert.match(await read('跨频道检查', 'project:api'), /当前范围没有/);
  await stop();
  await wait('offline');
  assert.match(await read('重新分析 api 项目的入口'), /离线/);
});

test('领航 refreshes a remote conversation dataset without keeping temporary files or using a local copy', {timeout: 60000}, async t => {
  const { env, project, stop, wait, start } = await fixture(t);
  const conversationId = (await env.post('conversations', { projectId: 'api' })).body.id;
  const path = 'report.csv';
  const file = join(project, path);
  writeFileSync(join(env.project, path), 'city,count\nhome,99');
  writeFileSync(file, 'city,count\nremote,7');
  const refresh = () => env.post('lead/ui/live', { source: 'dataset', binding: { conversationId, path, columns: ['city', 'count'] } });
  const temporary = () => readdirSync(join(env.root, 'state')).filter(name => name.startsWith('lead-read-'));
  assert.equal((await refresh()).status, 409);
  await env.post('conversations/' + conversationId + '/turns', { prompt: '<!-- CF_SEND: report.csv -->' });
  await until(() => lastTurn(env, conversationId), turn => turn.status === 'done', 'sent CSV');
  const first = await refresh();
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.blocks.at(-1).rows, [['remote', '7']]);
  assert.deepEqual(temporary(), []);
  writeFileSync(file, 'city,count\n"unterminated');
  assert.equal((await refresh()).status, 409);
  assert.deepEqual(temporary(), []);
  await stop();
  await wait('offline');
  assert.equal((await refresh()).status, 409);
  assert.deepEqual(temporary(), []);
  writeFileSync(file, 'city,count\nremote,8');
  await start();
  assert.deepEqual((await refresh()).body.blocks.at(-1).rows, [['remote', '8']]);
  assert.deepEqual(temporary(), []);
});

test('领航 grounds the current code and API question even when the OpenAI-compatible model never calls tools', {timeout: 60000}, async t => {
  const { env, project, wait, stop, start } = await fixture(t, fakeCodex, { FAKE_ROOM_FAIL: 'no room' }, { projectName: 'demo' });
  await env.restart(() => {
    const path = join(env.root, 'config.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path)), dockerPath: '/usr/bin/false' }));
  });
  await wait('online');
  const entry = join(project, 'fastapi-demo', 'app', 'main.py');
  mkdirSync(join(project, 'fastapi-demo', 'app'), { recursive: true });
  mkdirSync(join(project, 'other-checkout'));
  writeFileSync(join(project, 'fastapi-demo', '.env'), 'never-read-env');
  writeFileSync(join(project, 'private.txt'), 'never-read-private');
  writeFileSync(entry, 'API_KEY="never-return-key-987654321"\n@app.get("/fresh-first")\n');
  const question = '分析一下 demo 项目的当前代码结构，看看有哪些接口。';
  const requests = [];
  const model = createServer((req, res) => {
    let raw = '';
    req.on('data', b => raw += b);
    req.on('end', () => {
      const body = JSON.parse(raw);
      const content = JSON.stringify(body.messages.at(-1));
      if (body.tools?.length) requests.push(body);
      const text = content.match(/\/fresh-\w+/)?.[0] || '没有 ls 和 read，只能复述旧交付 /outdated';
      const chunk = delta => 'data: ' + JSON.stringify({id:'c',object:'chat.completion.chunk',model:body.model,
        choices:[{index:0,delta,finish_reason:delta.content ? null : 'stop'}]}) + '\n\n';
      res.writeHead(200, {'content-type':'text/event-stream'});
      res.end(chunk({role:'assistant',content:text}) + chunk({}) + 'data: [DONE]\n\n');
    });
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  t.after(() => { model.closeAllConnections(); model.close(); });
  writeFileSync(join(env.workspace, 'models.conf'),
    'NAME=m PROVIDER=openai MODEL=deepseek-harness API_KEY=fake BASE_URL=http://127.0.0.1:' + model.address().port + '/v1\n');
  await env.put('lead/settings', {enabled:true});
  const ask = async text => {
    const { item } = (await env.post('lead/messages', { text })).body;
    const { items } = await until(async () => (await env.get('lead')).body,
      v => v.items.some(x => x.type === 'lead' && x.requestId === item.id), text);
    return { reply:items.find(x => x.type === 'lead' && x.requestId === item.id).text,
      steps:items.find(x => x.id === item.id).progress ?? [] };
  };
  assert.match((await ask('之前交付了什么')).reply, /outdated/);
  const first = await ask(question);
  const initial = requests.at(-1);
  const names = initial.tools.map(t => t.function.name);
  assert.deepEqual(names.sort(), ['find', 'grep', 'ls', 'read']);
  assert.match(first.reply, /fresh-first/);
  assert.ok(first.steps.some(s => s.title === '查看目录' && s.status === 'completed'));
  assert.ok(first.steps.some(s => s.title === '读取文件' && s.status === 'completed'));
  assert.doesNotMatch(JSON.stringify(initial), /never-read-env|never-read-private|never-return-key|outdated/);
  assert.doesNotMatch(JSON.stringify(initial.messages.at(-1)), /\.env/);
  const structure = await ask('分析一下 demo 项目的当前代码结构。');
  assert.ok(structure.steps.some(s => s.title === '查看目录'));
  assert.ok(!structure.steps.some(s => s.title === '读取文件'));
  assert.doesNotMatch(structure.reply, /outdated/);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /fresh-first/);
  const ignored = await ask('不要读取磁盘，仅根据之前的交付分析 demo 的当前代码结构和接口');
  assert.equal(ignored.steps.length, 0);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages.at(-1)), /fresh-first/);
  await stop();
  await wait('offline');
  const before = requests.length;
  const offline = await ask(question);
  assert.match(offline.reply, /离线/);
  assert.doesNotMatch(offline.reply, /fresh-first|outdated/);
  assert.equal(requests.length, before);
  writeFileSync(entry, '@app.get("/fresh-second")\n');
  await start();
  const second = await ask(question);
  assert.match(second.reply, /fresh-second/);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages.at(-1)), /fresh-first/);
});

test('领航 grounds the current code question locally and confines follow-up reads to this project', { timeout: 60000 }, async t => {
  const { env, project } = await fixture(t, fakeCodex, {}, { separateDocker: true });
  writeFileSync(join(env.project, 'main.py'), '@app.get("/local-only")\n');
  writeFileSync(join(project, 'main.py'), 'wrong-project');
  symlinkSync(join(project, 'main.py'), join(env.project, 'server.py'));
  const model = await systemModel((prompt, results) => {
    if (!prompt.includes('## 用户刚对你说\n')) return [['nothing', {}]];
    return results ? '核对完成' : [['read', { path: '/projects/api/main.py' }], ['read', { path: '/lead/work/test.md' }]];
  });
  t.after(() => model.close());
  writeFileSync(join(env.workspace, 'models.conf'),
    'NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:' + model.port + '\n');
  await env.put('lead/settings', { enabled: true });
  const text = '分析一下 home 项目的当前代码结构，看看有哪些接口。';
  const { item } = (await env.post('lead/messages', { text })).body;
  await until(async () => (await env.get('lead')).body,
    v => v.items.some(x => x.type === 'lead' && x.requestId === item.id), text);
  assert.match(model.requests.find(r => r.prompt.includes(text)).prompt, /local-only/);
  assert.doesNotMatch(JSON.stringify(model.requests), /wrong-project/);
  const blocked = model.requests.find(r => r.results).results;
  assert.equal(blocked.length, 2);
  for (const message of blocked) assert.match(message, /只能查看当前项目/);
});

test('领航 uses identical relative tools in a local and a remote project and keeps /lead on the controller', { timeout: 60000 }, async t => {
  const { env, project, stop, wait } = await fixture(t, fakeCodex, {}, { separateDocker: true });
  writeFileSync(join(env.project, 'main.py'), 'marker-local\n');
  writeFileSync(join(project, 'main.py'), 'marker-remote\n');
  const tools = [
    ['ls', {}], ['read', { path: 'main.py' }], ['find', { pattern: 'main.py' }],
    ['grep', { pattern: 'marker-' }], ['bash', { command: 'cat main.py' }],
    ['bash', { command: 'cat /lead/work/note.txt' }],
    ['bash', { command: 'cat main.py /lead/work/note.txt' }],
    ['read', { path: '/lead/work/note.txt' }],
  ];
  const llm = await systemModel((prompt, results) => {
    if (!prompt.includes('## 用户刚对你说\n')) return [['nothing', {}]];
    return results ? '读完了' : tools;
  });
  t.after(() => llm.close());
  writeFileSync(join(env.workspace, 'models.conf'),
    'NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  await env.put('lead/settings', { enabled: true });
  const home = join(env.root, 'state', 'lead', 'home');
  mkdirSync(join(home, 'work'), { recursive: true });
  writeFileSync(join(home, 'work', 'note.txt'), 'controller-note');
  writeFileSync(join(home, 'main.py'), 'wrong-fallback');
  const ask = async (text, channel) => {
    const before = llm.requests.length;
    const { item } = (await env.post('lead/messages', { text, channel })).body;
    await until(async () => (await env.get('lead')).body,
      v => v.items.some(x => x.type === 'lead' && x.requestId === item.id), text);
    const requests = llm.requests.slice(before);
    const results = requests.find(r => r.results).results;
    assert.doesNotMatch(results.join(' '), /wrong-fallback/);
    assert.match(results[5], /controller-note/);
    assert.match(results[7], /controller-note/);
    return { results, tools: requests.find(r => r.prompt.includes(text)).body.tools.filter(x => tools.some(([key]) => key === x.name)) };
  };
  const local = await ask('看看 home 项目的入口和笔记');
  const remote = await ask('看看项目的入口和笔记', 'project:api');
  assert.match(local.results[6], /marker-local\s+controller-note/);
  assert.match(remote.results[6], /分开查看/);
  for (const [{ results }, expected] of [[local, 'marker-local'], [remote, 'marker-remote']]) {
    assert.match(results[0], /main.py/);
    assert.equal(results[1].trim(), expected);
    assert.match(results[2], /main.py/);
    assert.ok(results[3].includes(expected), results[3]);
    assert.equal(results[4].trim(), expected);
  }
  assert.deepEqual(local.tools.map(x => x.name), ['read', 'ls', 'grep', 'find', 'bash']);
  const normalized = list => JSON.stringify(list).replaceAll(/\/projects\/(?:api|home)\b/g, '/projects/PROJECT');
  assert.equal(normalized(local.tools), normalized(remote.tools));
  await stop();
  await wait('offline');
  const lost = await ask('再看 api 项目的入口和笔记');
  for (const result of lost.results.slice(0, 5)) assert.match(result, /离线/);
});

test('领航 sees the remote checkout without Docker on the control plane, including after reconnect', { timeout: 60000 }, async t => {
  const { env, project, wait, stop, start } = await fixture(t);
  // Match the trial desktop. Only the agent has a working Docker handler.
  await env.restart(() => {
    const path = join(env.root, 'config.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path)), dockerPath: '/usr/bin/false' }));
  });
  await wait('online');
  mkdirSync(join(project, 'src'));
  const file = join(project, 'src', 'live.py');
  writeFileSync(file, 'return "remote-v1"\n');
  writeFileSync(join(project, '.env'), 'SECRET=never-show-this');
  const calls = [
    ['ls', { path: '/projects' }],
    ['ls', { path: '/projects/api' }],
    ['read', { path: '/projects/api/src/live.py' }],
    ['grep', { path: '/projects/api', pattern: 'remote-v' }],
    ['find', { path: '/projects/api', pattern: '*.py' }],
    ['bash', { command: 'cat /projects/api/src/live.py' }],
    ['read', { path: '/projects/api/.env' }],
    ['ls', { path: '/projects/home' }],
    ['bash', { command: 'ls /projects/home /projects/api' }],
  ];
  const llm = await systemModel((prompt, results) => {
    if (!prompt.includes('## 用户刚对你说\n')) return [['nothing', {}]];
    if (results) return '核对结束';
    return prompt.includes('首次检查') ? calls : [calls[2]];
  });
  t.after(() => llm.close());
  writeFileSync(join(env.workspace, 'models.conf'),
    'NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  await env.put('lead/settings', { enabled: true });
  async function ask(text) {
    const before = llm.requests.length;
    assert.equal((await env.post('lead/messages', { text })).status, 200);
    const requests = () => llm.requests.slice(before).filter(r => r.prompt.includes(text));
    const first = await until(() => requests()[0], Boolean, text);
    assert.match(first.prompt, /远程执行机.*linux-b/);
    assert.ok(first.body.tools.some(tool => tool.name === 'read'));
    assert.ok(!first.body.tools.some(tool => tool.name === 'write'));
    return until(() => requests().find(r => r.results), Boolean, '读目录和文件', 300);
  }
  async function directory(text) {
    const before = llm.requests.length;
    const { item } = (await env.post('lead/messages', { text })).body;
    const view = await until(async () => (await env.get('lead')).body,
      v => v.items.some(x => x.type === 'lead' && x.requestId === item.id), text);
    assert.equal(llm.requests.length, before, 'direct directory requests do not depend on the model');
    return { answer: view.items.find(x => x.requestId === item.id).text,
      step: view.items.find(x => x.id === item.id).progress?.[0] };
  }
  const root = await directory('列出 api 项目当前磁盘上的目录结构');
  assert.match(root.answer, /linux-b/);
  assert.match(root.answer, /src\//);
  assert.doesNotMatch(root.answer, /\.env/);
  assert.equal(existsSync(join(env.root, 'lead-workspace.json')), false);
  assert.equal(root.step.status, 'completed');
  assert.equal(root.step.title, '查看目录');
  assert.match((await directory('/ls api/src')).answer, /live.py/);
  assert.match((await directory('/ls /projects/api/../home')).answer, /无效/);
  assert.match((await directory('/ls api/.env')).answer, /无效/);
  mkdirSync(join(project, '目录 #?&'));
  writeFileSync(join(project, '目录 #?&', 'new.txt'), 'not returned');
  assert.match((await directory('/ls api/目录 #?&')).answer, /new.txt/);
  assert.equal((await directory('/ls api/missing')).step.status, 'failed');
  assert.match((await directory('/ls missing')).answer, /没有这个项目/);
  const { results, prompt } = await ask('首次检查，api 是远程项目吗？看一下代码');
  assert.match(prompt, /本机工作间.*Docker 没有响应/);
  assert.match(prompt, /- api（.*远程执行机 linux-b，在线/);
  assert.match(prompt, /- b（codex，.*远程执行机 linux-b/);
  assert.match(results[0], /api\//);
  assert.doesNotMatch(results[0], /home\//);
  assert.match(results[1], /src\//);
  assert.match(results[2], /remote-v1/);
  assert.match(results[3], /src\/live.py:1:.*remote-v1/);
  assert.match(results[4], /src\/live.py/);
  assert.match(results[5], /remote-v1/);
  assert.match(results[6], /密钥/);
  assert.match(results[7], /本机工作间/);
  assert.match(results[8], /逐个项目/);
  assert.doesNotMatch(results.join(' '), /never-show-this/);
  await stop();
  await wait('offline');
  const lost = await directory('/ls api/src');
  assert.match(lost.answer, /离线/);
  assert.equal(lost.step.status, 'failed');
  const offline = await ask('掉线检查，再读一次 api 的文件');
  assert.match(offline.prompt, /linux-b.*离线/);
  assert.match(offline.results[0], /离线/);
  writeFileSync(file, 'return "remote-v2"\n');
  await start();
  writeFileSync(join(project, 'src', 'new.py'), '');
  assert.match((await directory('/ls /projects/api/src')).answer, /new.py/);
  assert.match((await ask('已重连，重新读 api 最新代码')).results[0], /remote-v2/);
});

test('lead dispatch, review, merge on B and archive on A remain accessible after disconnect', { timeout: 120000 }, async (t) => {
  const { env, project, id, stop, wait } = await fixture(t, deliveryCodex);
  const git = (...args) =>
    execFileSync('git', ['-C', project, '-c', 'user.email=test@example.org', '-c', 'user.name=Test', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'initial');
  const llm = await systemModel((prompt, results) => {
    if (results) return '已处理 ' + results.join(' | ');
    if (prompt.includes('## 现在要你做的事：整体核对'))
      return [['assess_task', { verdict: 'ready', summary: '核对通过', evidence: '检查了文件' }]];
    if (!prompt.includes('## 用户刚对你说\n')) return [['nothing', {}]];
    return [
      [
        'start_work',
        {
          project: 'api',
          text: 'do commit src/app.ts ok;shot shots/page.png;note verify.log test-passed',
          branch: true,
          review: true,
          target: 'main',
        },
      ],
    ];
  });
  t.after(() => llm.close());
  writeFileSync(
    join(env.workspace, 'models.conf'),
    'NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:' + llm.port + '\n'
  );
  await env.put('lead/settings', { enabled: true });
  const lead = async () => (await env.get('lead')).body;
  const item = async (type) => (await lead()).items.find((x) => x.type === type && (type !== 'ask' || x.delivery));
  assert.equal((await env.post('lead/messages', { text: '修改 api，复审后合到 main' })).status, 200);
  const started = await until(() => item('did'), Boolean, 'lead dispatch', 300);
  const chat = started.conversationId;
  const job = async () => (await env.get('conversations/' + chat + '/job')).body.job;
  const decision = await until(() => item('ask'), Boolean, 'merge decision', 600);
  const before = await job();
  assert.equal(before.hostId, id);
  assert.equal(decision.delivery.binding.target, 'main');
  assert.equal((await env.post('lead/asks/' + decision.id, { answer: '收下并合并' })).status, 200);
  await until(job, (j) => j?.state === 'merged', 'remote merge', 600);
  assert.equal(git('show', 'main:src/app.ts'), 'ok');
  assert.equal(existsSync(join(project, '.coderfleet-work', before.id)), false);
  assert.equal(existsSync(join(env.project, 'src', 'app.ts')), false);
  const task = await until(
    async () => (await lead()).board.tasks.find((x) => x.conversations.includes(chat)),
    (x) => x?.deliverables?.some((file) => file.archive),
    'delivery'
  );
  const archived = task.deliverables.filter((file) => file.archive);
  assert.deepEqual(archived.map((file) => file.name).sort(), ['page.png', 'verify.log']);
  await stop();
  await wait('offline');
  for (const file of archived)
    assert.equal((await env.get('lead/archive?path=' + encodeURIComponent(file.archive) + '&raw=1')).status, 200);
});

test('a chat device can answer the remote helper card, and site B revokes the grant at exit', { timeout: 60000 }, async (t) => {
  const { env, id, host, project } = await fixture(t, machineCodex);
  const home = join(env.root, 'site-helper');
  const helperPort = await port();
  mkdirSync(home, { mode: 0o700, recursive: true });
  writeFileSync(
    join(env.bin, 'careful'),
    '#!/bin/sh\nn=0\nwhile [ ! -f release ] && [ "$n" -lt 200 ]; do n=$((n+1)); /bin/sleep 0.1; done\necho "ok $@"\n',
    { mode: 0o755 }
  );
  writeFileSync(join(home, 'policy.json'), JSON.stringify({ path: [env.bin], rules: [], unlisted: 'deny', gui_tools: [] }));
  writeFileSync(
    join(host, 'config.conf'),
    'RELAY_IP=127.0.0.1\nHELPER_PORT=' + helperPort + '\nHELPER_BRIDGE_RELAY_PORT=' + helperPort + '\n'
  );
  const child = spawn(process.execPath, ['dist/helper/main.js', 'serve', '--port', String(helperPort), '--host', '127.0.0.1'], {
    env: { ...process.env, CODERFLEET_HELPER_HOME: home },
    stdio: 'inherit',
  });
  try {
    const site = '?hostId=' + id;
    await until(() => existsSync(join(home, 'run.json')), Boolean, 'helper ready');
    assert.equal((await env.post('helper/policy' + site, { set: { program: 'careful', action: 'confirm' } })).status, 200);
    assert.equal((await env.put('projects/api/helper', { access: 'command' })).body.helper, 'command');
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com' }] });
    const phone = new URL((await env.post('devices', { name: 'phone', backendName: 'controller' })).body.link).searchParams.get('token');
    assert.equal((await env.as(phone, 'GET', 'helper/audit' + site)).status, 403);
    const chat = (await env.post('conversations', { projectId: 'api' })).body.id;
    const sent = await env.post('conversations/' + chat + '/turns', { prompt: 'machine careful site-b' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const turn = await until(
      () => lastTurn(env, chat),
      (v) => v.permission,
      'helper permission'
    );
    assert.match(turn.permission.title, /linux-b/);
    assert.match(turn.permission.id, /^helper-/);
    const answer = await env.as(phone, 'POST', 'turns/' + turn.id + '/permission', {
      id: turn.permission.id,
      answers: { [turn.permission.questions[0].question]: '允许这一次' },
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const secret = readFileSync(join(home, 'secret'), 'utf8').trim();
    await env.restart(async () => {
      writeFileSync(join(project, 'release'), 'ok');
      const receipt = join(host, 'operations', 'start-' + turn.id + '.json');
      await until(
        () => JSON.parse(readFileSync(receipt, 'utf8')).phase,
        (v) => v === 'finished',
        'agent reaped worker while controller offline'
      );
      const probe = async () =>
        fetch('http://127.0.0.1:' + helperPort + '/control/token', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
          body: JSON.stringify({ task: turn.id, label: 'api', access: 'command', root: project }),
        });
      await until(probe, (r) => r.status === 409, 'grant revoked');
    });
    const done = await until(
      () => lastTurn(env, chat),
      (v) => v.status === 'done',
      'helper done'
    );
    assert.equal(JSON.parse(done.answer.split('|')[2]).stdout, 'ok site-b\n');
    assert.equal(readFileSync(join(env.root, 'state', 'hosts.json'), 'utf8').includes(secret), false);
  } finally {
    if (child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  }
});

test('remote activity is scoped to its execution host and the owner can browse its project root', async t => {
  process.env.FAKE_PULL_MS = '30000';
  const { env, id, project } = await fixture(t).finally(() => { delete process.env.FAKE_PULL_MS; });
  const suffix = '?hostId=' + id;
  mkdirSync(join(project, 'new'));
  mkdirSync(join(project, '.hidden'));
  assert.equal((await env.put('settings' + suffix, { PROJECTS_ROOT: project })).status, 200);
  const roots = await env.get('project-roots' + suffix + '&path=' + encodeURIComponent(project));
  assert.equal(roots.status, 200, JSON.stringify(roots.body));
  assert.deepEqual(roots.body.directories, [join(project, 'new')]);
  assert.equal(roots.body.selectable, true);
  assert.ok((await env.get('project-roots' + suffix + '&path=/')).status >= 400);
  assert.ok((await env.put('settings' + suffix, { PROJECTS_ROOT: '/' })).status >= 400);
  const op = (await env.post('image/pull' + suffix)).body;
  assert.equal(op.hostId, id);
  await until(() => env.get('operations'), r => r.body.some(a => a.id === op.id && a.hostId === id && a.step && !a.output), 'remote progress');
  const local = (await env.post('image/pull')).body;
  assert.ok((await env.post('operations/' + local.id + '/cancel' + suffix)).status >= 400);
  assert.ok((await env.post('operations/' + op.id + '/cancel?hostId=local')).status >= 400);
  const cancel = await env.post('operations/' + op.id + '/cancel' + suffix);
  assert.ok(cancel.body.cancelRequestedAt, JSON.stringify(cancel.body));
  await until(() => env.get('operations'), r => r.body.some(a => a.id === op.id && a.status === 'cancelled'), 'remote cancel');
  const remote = (await env.get('operations/' + op.id)).body;
  assert.doesNotMatch(remote.output, /docker tag|改为下载/);
  await until(() => env.get('operations/' + local.id), r => r.body.status === 'succeeded', 'independent local operation');
});
