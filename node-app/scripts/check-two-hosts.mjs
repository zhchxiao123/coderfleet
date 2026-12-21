// Opt-in two-machine test. The caller supplies a trusted SSH alias and an
// existing Debian-compatible test image. No real login or model API is used.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { environment, lastTurn, until } from '../test/helpers.mjs';
import { fakeCodex } from '../test/fakes.mjs';
import { findBundle } from '../dist/remote.js';

const [target, image, archive] = process.argv.slice(2);
assert.ok(
  target && /^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/.test(target) && image && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(image),
  'Usage: node scripts/check-two-hosts.mjs trusted-ssh-alias existing-node-image [--trial]'
);
const trial = archive === '--trial';
const sshArgs = [
  '-T',
  '-o',
  'ControlPersist=no',
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=18',
  '-o',
  'ServerAliveInterval=10',
  '-o',
  'ExitOnForwardFailure=yes',
];
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const nonce = randomBytes(8).toString('hex');
const name = 'probe' + nonce;
const container = 'codex-' + name;
const root = '/tmp/cf-check-' + nonce;
const cli = './coderfleet-backend/bin/coderfleet-backend';
const home = mkdtempSync('/tmp/cf-check-');
const socket = join(home, 'master');
const session = (cmd, extra = [], timeout = 35000) => {
  // Tunnel uses its own transport, so a dropped link does not end the site agent.
  const control = extra.includes('-R') ? ['-S', 'none'] : ['-S', socket];
  const proc = spawn('ssh', [...sshArgs, ...control, ...extra, target, cmd], { timeout, stdio: 'pipe' });
  let out = '',
    err = '';
  proc.stdin.on('error', () => {});
  proc.stdout.on('data', (b) => {
    out += b;
  });
  proc.stderr.on('data', (b) => {
    err += b;
  });
  const done = once(proc, 'close').then(([code]) => ({
    code,
    out: out.trim(),
    err: err
      .split('\n')
      .filter((x) => !x.startsWith('**'))
      .join('\n')
      .trim(),
  }));
  return { proc, done, output: () => out };
};
async function remote(cmd, input = '', timeout) {
  const r = session(cmd, [], timeout);
  if (typeof input === 'string') r.proc.stdin.end(input);
  else input.pipe(r.proc.stdin);
  const result = await r.done;
  if (result.code !== 0) throw Error('SSH exit ' + result.code + ' ' + result.err.slice(-500));
  return result.out;
}
const prefix =
  'set -eu; cd ' +
  root +
  '; export HOME=' +
  root +
  '/home CODERFLEET_HOST_HOME=' +
  root +
  '/site CODERFLEET_HELPER_HOME=' +
  root +
  '/helper; ';
const run = (cmd, ...args) => remote(prefix + cmd, ...args);
let env,
  agent,
  tunnel,
  port,
  master,
  created = false;
async function ready(connection) {
  const status = await Promise.race([
    until(
      () => connection.output(),
      (s) => s.includes('ready'),
      'SSH handshake',
      500
    ),
    connection.done.then((result) => {
      throw Error('SSH failed ' + result.err);
    }),
  ]);
  assert.ok(status.includes('ready'));
}
async function startBackend(config) {
  const child = fork(new URL('../dist/cli.js', import.meta.url), ['serve', config], {
    env: { ...process.env, CODERFLEET_MANAGED: '1' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const closed = once(child, 'close');
  const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
  try {
    const value = await Promise.race([once(child, 'message'), closed]);
    assert.equal(value[0], 'ready', 'test controller failed to start');
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return async () => {
    child.kill('SIGKILL');
    await closed;
  };
}
async function connect() {
  tunnel = session('echo ready; cat >/dev/null', ['-R', '127.0.0.1:' + port + ':127.0.0.1:' + env.port], 180000);
  await ready(tunnel);
  const addresses = await run("ss -lntH 'sport = :" + port + "' | awk '{print $4}'");
  assert.equal(addresses, '127.0.0.1:' + port);
}
async function stop(p) {
  if (!p) return;
  p.proc.stdin.end();
  const timer = setTimeout(() => p.proc.kill(), 5000);
  try {
    await p.done;
  } finally {
    clearTimeout(timer);
  }
}
async function waitHost(availability) {
  return until(
    async () => (await env.get('hosts')).body.find((h) => h.name === name),
    (h) => h?.availability === availability,
    availability,
    650
  );
}
async function post(path, body) {
  const r = await env.post(path, body);
  if (r.status >= 300) throw Error(path + ' ' + r.status + ' ' + r.body.error);
  return r.body;
}
async function complete(chat) {
  const t = await until(
    () => lastTurn(env, chat),
    (t) => ['done', 'failed'].includes(t?.status),
    'turn completion',
    500
  );
  assert.equal(t.status, 'done', t.error);
  return t;
}
try {
  delete process.env.CODERFLEET_NODE_TOKEN;
  process.env.HOME = home;
  process.env.TMPDIR = home;
  process.env.CODERFLEET_HELPER_HOME = join(home, 'helper');
  master = session('echo ready; cat >/dev/null', ['-M'], 600000);
  await ready(master);
  const arch = await remote('uname -m');
  assert.ok(['aarch64', 'x86_64'].includes(arch));
  const bundle = findBundle('bundles', arch === 'aarch64' ? 'arm64' : 'x64');
  assert.ok(bundle, 'please run package:backend first');
  await remote('set -eu; docker image inspect ' + image + ' >/dev/null; command -v ss >/dev/null; mkdir -m 700 ' + root);
  created = true;
  console.log('Created private test directory', root);
  await run('mkdir home project');
  if (trial) {
    // Use the exact package already cached on the trial host. Never join the user's site.
    const cached = await remote('set -eu; set -- "$HOME"/.cf-trial-*/bundle.tgz; test "$#" = 1; test -f "$1"; echo "$1"');
    assert.match(cached, /^\/[a-zA-Z0-9_./-]+\/\.cf-trial-[a-zA-Z0-9]+\/bundle\.tgz$/);
    await run('ln -s ' + cached + ' bundle.tgz');
  } else if (archive) {
    assert.match(archive, /^\/tmp\/cf-pack-[a-f0-9]+\/bundle\.tgz$/);
    await run('cp ' + archive + ' bundle.tgz');
  } else await run('cat > bundle.tgz', createReadStream(bundle.path), 300000);
  assert.equal((await run('sha256sum bundle.tgz')).split(' ')[0], sha(readFileSync(bundle.path)));
  await run('tar xzf bundle.tgz; test -x ' + cli + '; ' + cli + ' version');
  assert.equal(await run('cat coderfleet-backend/dist/build-id'), readFileSync('dist/build-id', 'utf8').trim(), 'controller/worker build mismatch');
  const node = './coderfleet-backend/node/node';
  port = Number(
    await run(
      node + ` -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'`
    )
  );
  assert.ok(port > 1024 && port < 65536);
  env = await environment({
    startBackend,
    token: randomBytes(32).toString('hex'),
    accounts: 'NAME=localuser TYPE=codex\n',
    projects: (path) => 'NAME=here UID=here ACCOUNT=localuser PATH=' + path + '\n',
    bins: { codex: fakeCodex },
    containers: { 'codex-here': 'running' },
  });
  await connect();
  const invite = await post('hosts/invites', { name });
  const base = 'http://127.0.0.1:' + port;
  await run(cli + ' host join ' + base, invite.code + '\n');
  // Delay only the return of the first real docker exec -d. Drop the
  // tunnel after Docker accepts it, before the controller receives the ACK.
  await run(
    'mkdir bin; cat > bin/docker; chmod 755 bin/docker; touch hold',
    `#!/bin/sh
set -eu
if [ "$1" = exec ] && [ "$2" = -d ] && [ -f ${root}/hold ]; then
  "$REAL_DOCKER" "$@"
  touch ${root}/accepted
  for i in $(seq 1 230); do test -f ${root}/hold || exit 0; sleep 0.1; done
  exit 1
fi
exec "$REAL_DOCKER" "$@"
`
  );
  const startAgent = () => {
    agent = session(
      prefix +
        `export REAL_DOCKER=$(command -v docker); export PATH=$PWD/bin:$PATH; timeout 180 ${cli} host serve </dev/null & pid=$!; trap 'kill -TERM "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT; cat >/dev/null`,
      [],
      190000
    );
  };
  startAgent();
  const host = await waitHost('online');
  assert.equal(host.platform, 'linux');
  assert.ok(host.docker);
  console.log('Registered Linux agent', host.arch, 'docker', host.docker);
  const hostId = host.id,
    account = 'account' + nonce;
  await post('accounts', { hostId, name: account, type: 'codex', proxy: 'off' });
  await post('projects', { hostId, name, account, path: root + '/project', start: false });
  const gate = `
    require('node:fs').appendFileSync('/workspace/launches',prompt+'\\n');
    if(prompt==='offline-test') {
      for(let i=0;i<900&&!require('node:fs').existsSync('/workspace/release');i++)
        await new Promise(done=>setTimeout(done,100));
      if(!require('node:fs').existsSync('/workspace/release'))throw Error('gate timed out');
    }`;
  await run('cat > codex; chmod 755 codex', fakeCodex.replace('  const resume = resumed;', gate + '\n  const resume = resumed;'));
  // The official image runs as a non-root user. Only the disposable mount is writable.
  if (trial) await run('chmod 755 project; touch project/launches; chmod 666 project/launches');
  await run(`docker run -d --entrypoint sleep --pull never --rm --name ${container} --label cfcheck=${nonce} --network none --memory 320m --cpus 0.7 --pids-limit 80 \
    -e CODERFLEET_ACCOUNT_NAME=${account} -w /workspace -v ${root}/project:/workspace \
    -v ${root}/codex:/usr/local/bin/codex:ro -v ${root}/coderfleet-backend/node/node:/usr/local/bin/node:ro ${image} 240;
    docker exec ${container} bash -c 'node --version && command -v setsid && test "$(command -v codex)" = /usr/local/bin/codex'`);
  const upload = Buffer.alloc(750000, 33);
  assert.equal((await env.upload(name, 'chunk.txt', upload)).status, 200);
  assert.equal((await run('sha256sum project/.coderfleet-uploads/*')).split(' ')[0], sha(upload));
  console.log('Project, account and multipart upload verified');
  const local = (await post('conversations', { projectId: 'here' })).id;
  const chat = (await post('conversations', { projectId: name })).id;
  const path = 'conversations/' + chat + '/turns';
  const schedules = [];
  for (const scope of [{ projectId: name, account }, { conversation: chat }]) {
    const scheduled = await post('schedules', { ...scope, prompt: 'do-not-run', rule: { kind: 'daily', time: '09:00' }, confirmed: true });
    assert.equal(scheduled.hostId, hostId);
    schedules.push(scheduled.id);
  }
  const input = { sendId: 'probe-' + nonce, prompt: 'offline-test' };
  const [issued] = await Promise.all([
    post(path, input),
    post('conversations/' + local + '/turns', { prompt: 'local-test' }),
    (async () => {
      await run('for i in $(seq 1 150); do if test -f accepted && test -f project/launches; then exit 0; fi; sleep 0.1; done; exit 1');
      await stop(tunnel);
      tunnel = undefined;
    })(),
  ]);
  const id = issued.turn.id;
  assert.match(id, /^[a-zA-Z0-9_-]+$/);
  const pending = JSON.parse(readFileSync(join(env.workspace, 'tasks', id + '.json'), 'utf8')).node;
  assert.equal(pending.launchPending, true);
  assert.ok(pending.syncIssue);
  console.log('Confirmed lost launch acknowledgement after real docker exec');
  await waitHost('offline');
  assert.ok((await env.post(path, { prompt: 'must-not-run' })).status >= 400);
  for (const key of schedules) {
    const route = 'schedules/' + key;
    await env.post(route + '/run');
    assert.equal((await env.get(route)).body.last.result, 'failed');
  }
  assert.match((await complete(local)).answer, /local-test/);
  await post('conversations/' + local + '/turns', { prompt: 'local-again' });
  assert.match((await complete(local)).answer, /local-again/);
  console.log('Remote link down, local work continues, new remote sends refused');
  const log = 'project/.coderfleet-tasks/' + id + '.log';
  await env.restart(async () => {
    await run(
      'rm hold; touch project/release; for i in $(seq 1 120); do test ! -f project/.coderfleet-tasks/' +
        id +
        '.exit || exit 0; sleep 0.1; done; exit 1'
    );
  });
  await waitHost('offline');
  assert.equal((await lastTurn(env, chat)).prompt, input.prompt);
  await connect();
  await waitHost('online');
  const done = await complete(chat);
  assert.equal(done.id, id);
  assert.match(done.answer, /offline-test/);
  assert.equal((await post(path, input)).turn.id, id);
  assert.equal(await run('cat project/launches'), input.prompt);
  const bytes = readFileSync(join(env.workspace, 'tasks', id + '.log'));
  assert.equal((await run('sha256sum ' + log)).split(' ')[0], sha(bytes));
  console.log('Recovered after restart, identical logs', bytes.length, 'bytes, exactly one invocation');
  const search = await until(
    () => env.get('search?q=offline-test&project=' + name),
    (r) => r.status !== 200 || !r.body.indexing,
    'index ready'
  );
  assert.equal(search.status, 200);
  assert.ok(search.body.results.some((x) => x.conversationId === chat));
  console.log('Verified full-text search and both kinds of offline schedule');

  await post(path, { prompt: 'question' });
  const last = () => lastTurn(env, chat);
  const question = await until(last, (t) => t.permission, 'remote question');
  const permission = 'turns/' + question.id + '/permission';
  const answer = { id: question.permission.id, answers: { '喜欢哪种颜色？（单选）': '蓝', '要哪些水果？': '梨' } };
  await stop(agent);
  agent = undefined;
  await waitHost('offline');
  assert.ok((await env.post(permission, answer)).status >= 400);
  startAgent();
  await waitHost('online');
  await post(permission, answer);
  assert.equal((await complete(chat)).id, question.id);
  console.log('Reattached to live worker and answered after agent restart');
  await post(path, { prompt: 'slow' });
  await until(last, (t) => t.answer === 'working' && t.controlReady, 'mid-turn message');
  const steer = { prompt: 'more', sendId: 'steer-' + nonce };
  assert.equal((await post(path, steer)).delivered, 'message');
  await post(path, steer);
  assert.equal((await complete(chat)).answer.match(/steered:more/g)?.length, 1);
  const cancelling = await post(path, { prompt: 'slow' });
  await until(last, (t) => t.id === cancelling.turn.id && t.answer === 'working' && t.controlReady, 'interruptible turn');
  await post('turns/' + cancelling.turn.id + '/cancel', {});
  await until(last, (t) => t.status === 'cancelled', 'confirmed exit');
  assert.deepEqual((await run('cat project/launches')).split('\n'), ['offline-test', 'question', 'slow', 'slow']);
  console.log('One steering message and confirmed cancellation, no replay of offline schedules');
  if (trial) {
    const replies = [], recoveries = [], expected = ['offline-test', 'question', 'slow', 'slow'];
    for (let i = 0; i < 12; i++) {
      if (i % 4 === 0) {
        await stop(tunnel);
        tunnel = undefined;
        await waitHost('offline');
        assert.ok((await env.post(path, { prompt: 'must-not-run' })).status >= 400);
        const begin = Date.now();
        await connect();
        assert.equal((await waitHost('online')).id, hostId);
        recoveries.push(Date.now() - begin);
      }
      const request = { sendId: 'soak-' + nonce + '-' + i, prompt: '连续验证-' + i };
      const begin = Date.now();
      const sent = await post(path, request);
      const turn = await complete(chat);
      assert.equal(turn.id, sent.turn.id);
      assert.equal(turn.answer.split(request.prompt).length, 2);
      replies.push(Date.now() - begin);
      assert.equal((await post(path, request)).turn.id, turn.id);
      expected.push(request.prompt);
    }
    const actual = (await run('cat project/launches')).split('\n');
    assert.deepEqual(actual, expected);
    const hashes = await run('for f in project/.coderfleet-tasks/*.exit; do sha256sum "${f%.exit}.log"; done');
    const rows = hashes.split('\n');
    assert.equal(rows.length, expected.length);
    for (const row of rows) {
      const [, hash, file] = /^([a-f0-9]{64})  project\/\.coderfleet-tasks\/([a-zA-Z0-9_-]+\.log)$/.exec(row);
      assert.equal(sha(readFileSync(join(env.workspace, 'tasks', file))), hash);
    }
    console.log(JSON.stringify({ repliesMs: replies, reconnectMs: recoveries, launches: actual.length, identicalLogs: rows.length }));
  }
  assert.equal((await env.delete('hosts/' + hostId)).status, 200);
  console.log('Revoked test agent');
} finally {
  await stop(agent);
  await stop(tunnel);
  if (env) await env.close();
  try {
    if (created) {
      await run(
        `if [ "$(docker inspect -f '{{index .Config.Labels "cfcheck"}}' ${container} 2>/dev/null || true)" = "${nonce}" ]; then docker rm -f ${container} >/dev/null; fi; cd /tmp; rm -rf -- ${root}; test ! -e ${root}`
      );
      console.log('Cleaned up test directory and container');
    }
  } finally {
    await stop(master);
    rmSync(home, { force: true, recursive: true });
  }
}
