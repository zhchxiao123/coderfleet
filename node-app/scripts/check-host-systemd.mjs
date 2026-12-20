// Run with the bundle's node on an idle, disposable Linux test machine.
// Deliberately never overwrite or remove a pre-existing unit.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const command = promisify(execFile);
const service = 'coderfleet-host.service';
const unit = '/etc/systemd/system/' + service;
const bundle = resolve(process.argv[3] || 'coderfleet-backend');
assert.equal(process.argv[2], '--disposable', 'requires a disposable Linux host with systemd and real Docker');
assert.equal(process.getuid(), 0);
assert.ok(existsSync('/run/systemd/system'));
const ctl = (...args) => execFileSync('systemctl', args, { encoding: 'utf8', timeout: 30000 }).trim();
for (const name of ['coderfleet-backend.service', service]) {
  assert.equal(ctl('show', name, '-p', 'LoadState', '--value'), 'not-found', 'existing service: ' + name);
  assert.equal(ctl('show', name, '-p', 'DropInPaths', '--value'), '', 'existing drop-ins: ' + name);
}
assert.ok(!existsSync(unit));
const work = mkdtempSync('/tmp/cf-systemd-');
const root = join(work, 'agent');
const home = join(work, 'home');
const workspace = join(work, 'workspace');
const config = join(work, 'controller.json');
const token = randomBytes(32).toString('hex');
const env = { HOME: home, CODERFLEET_HOST_HOME: root, PATH: '/usr/local/bin:/usr/local/sbin:/usr/bin:/usr/sbin:/bin:/sbin' };
const install = async (action, code, source = bundle) => {
  const task = command('sh', [join(source, 'install.sh'), action, ...(code ? [base] : [])], { env, timeout: 120000 });
  task.child.stdin.end(code ? code + '\n' : '');
  const { stdout } = await task;
  assert.match(stdout, /CODERFLEET_HOST_RESULT systemd\s*$/);
  assert.equal(ctl('is-enabled', service), 'enabled');
  assert.equal(ctl('is-active', service), 'active');
};
let base, server;
const api = async (path, body) => {
  const res = await fetch(base + '/v1/' + path, {
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  assert.ok(res.ok, path + ' failed with HTTP ' + res.status);
  return res.json();
};
const wait = async (status) => {
  for (let i = 0; i < 120; i++) {
    const entry = (await api('hosts')).find((x) => x.name === 'systemd-test');
    if (entry?.availability === status) return entry;
    await sleep(500);
  }
  throw Error('site did not go ' + status);
};
try {
  console.log('Isolated directory', work);
  for (const dir of [workspace, home]) mkdirSync(dir);
  process.env.HOME = home;
  process.env.CODERFLEET_HELPER_HOME = join(home, 'helper');
  delete process.env.CODERFLEET_NODE_TOKEN;
  const { serve } = await import(pathToFileURL(join(bundle, 'dist/server.js')));
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  base = 'http://127.0.0.1:' + port;
  writeFileSync(config, JSON.stringify({ port, workspace, stateDirectory: join(work, 'state'), token }), { mode: 0o600 });
  server = await serve(config);
  const invite = await api('hosts/invites', { name: 'systemd-test' });
  await install('host', invite.code);
  const first = await wait('online');
  assert.ok(first.docker);
  const current = () => readlinkSync(join(root, 'current'));
  const original = current();
  const identity = () => readFileSync(join(root, 'host.json'), 'utf8');
  const before = identity();
  console.log('Install, enable and register passed. Docker', first.docker);
  for (const action of ['host-upgrade', 'host-rollback']) {
    ctl('stop', service);
    await wait('offline');
    await install(action);
    const next = await wait('online');
    assert.equal(next.id, first.id);
    assert.ok(before === identity(), 'registration changed');
    assert.equal(original === current(), action === 'host-rollback');
    console.log(action, 'passed with same identity');
  }
  // It can print a version, but fails after exec before becoming ready.
  // A simple Type=simple + is-active check could accept this update.
  const broken = join(work, 'broken');
  mkdirSync(join(broken, 'bin'), { recursive: true });
  for (const file of ['install.sh', 'install-host.sh']) copyFileSync(join(bundle, file), join(broken, file));
  writeFileSync(join(broken, 'bin', 'coderfleet-backend'), '#!/bin/sh\nif [ "$1" = version ]; then echo test; exit 0; fi\nexit 25\n', {
    mode: 0o755,
  });
  const previous = readlinkSync(join(root, 'previous'));
  await assert.rejects(install('host-upgrade', undefined, broken), /执行机服务启动失败/);
  assert.equal(current(), original);
  assert.equal(readlinkSync(join(root, 'previous')), previous);
  assert.equal(ctl('is-active', service), 'active');
  assert.equal((await wait('online')).id, first.id);
  console.log('Failed startup restored service, release pointers and registration');
  const pending = join(root, 'operations', 'start-test.json');
  writeFileSync(pending, JSON.stringify({ id: 'test', phase: 'launching' }));
  await assert.rejects(install('host-upgrade'), /未完成操作/);
  rmSync(pending);
  assert.equal(current(), original);
  assert.equal(ctl('is-active', service), 'active');
  console.log('Refused upgrade with an unresolved launch');
} finally {
  try {
    if (existsSync(unit)) {
      assert.ok(readFileSync(unit, 'utf8').includes('Environment=CODERFLEET_HOST_HOME=' + root + '\n'), 'unit ownership changed');
      ctl('disable', '--now', service);
      rmSync(unit);
      ctl('daemon-reload');
      assert.equal(ctl('show', service, '-p', 'LoadState', '--value'), 'not-found');
    }
    rmSync(work, { recursive: true, force: true });
    console.log('Test service and temporary data removed');
  } finally {
    if (server)
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
  }
}
