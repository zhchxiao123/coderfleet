// Run after package:backend. Uses only an isolated home and a loopback
// controller. It must never register a real systemd unit or touch Docker.
import { strict as assert } from 'node:assert';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { environment, until } from '../test/helpers.mjs';
import { findBundle } from '../dist/remote.js';
const run = promisify(execFile);
// On an arm64 Linux runner with x64 user emulation, supply an unpacked
// x64 glibc directory. Only the disposable copy of the launcher is changed.
const libs = process.env.CF_TEST_X64_LIBS;
const bundle = findBundle('bundles', libs ? 'x64' : process.arch);
assert.ok(bundle, 'run npm run package:backend first');
const controller = await environment();
const home = join(controller.root, 'site-user');
const site = join(home, '.coderfleet-host');
const options = {
  cwd: home,
  timeout: 30000,
  env: {
    HOME: home,
    CF_TEST_X64_LIBS: libs,
    PATH: controller.bin + ':' + process.env.PATH,
    FAKE_STATE: controller.root,
    CODERFLEET_HOST_HOME: site,
    CODERFLEET_HOST_MANUAL: '1',
  },
};
const install = async (...args) => {
  const p = run('sh', ['coderfleet-backend/install.sh', ...args], options);
  if (args[0] === 'host') {
    const result = await controller.post('hosts/invites', { name: 'bundle' });
    p.child.stdin.end(result.body.code + '\n');
  }
  return p;
};
let child;
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exit = once(child, 'exit');
  child.kill();
  await exit;
}
try {
  mkdirSync(home);
  await run('tar', ['-xzf', join(process.cwd(), bundle.path)], options);
  if (libs) {
    const launcher = join(home, 'coderfleet-backend/bin/coderfleet-backend');
    const script = readFileSync(launcher, 'utf8');
    writeFileSync(
      launcher,
      script.replace(
        'exec "$here/node/node"',
        'exec "$CF_TEST_X64_LIBS/ld-linux-x86-64.so.2" --library-path "$CF_TEST_X64_LIBS" "$here/node/node"'
      )
    );
  }
  const base = 'http://127.0.0.1:' + controller.port;
  const installed = await install('host', base);
  assert.match(installed.stdout, /CODERFLEET_HOST_RESULT manual/);
  assert.ok(!existsSync(join(home, '.coderfleet-backend')));
  const identity = readFileSync(join(site, 'host.json'), 'utf8');
  const first = readlinkSync(join(site, 'current'));
  const bin = join(site, 'current/bin/coderfleet-backend');
  for (const phase of ['initial', 'host-upgrade', 'host-rollback']) {
    if (phase !== 'initial') await install(phase);
    assert.equal(readFileSync(join(site, 'host.json'), 'utf8'), identity);
    assert.equal(readlinkSync(join(site, 'current')) === first, phase !== 'host-upgrade');
    const { stdout } = await run(bin, ['host', 'status'], options);
    assert.equal(JSON.parse(stdout).id, JSON.parse(identity).id);
    child = spawn(bin, ['host', 'serve'], { cwd: home, env: options.env, stdio: 'inherit' });
    const status = async () => (await controller.get('hosts')).body.find((h) => h.name === 'bundle');
    await until(status, (h) => h?.availability === 'online', 'packaged host connected');
    await stop();
    await until(status, (h) => h?.availability === 'offline', 'packaged host stopped');
    console.log(phase, 'ok');
  }
  const management = join(site, 'operations/request-delete.json');
  writeFileSync(management, JSON.stringify({ id: 'delete', status: 'running', operation: 'removal' }));
  await assert.rejects(install('host-upgrade'), /未完成操作 delete/);
  assert.equal(readlinkSync(join(site, 'current')), first);
  writeFileSync(join(site, 'operations/result-removal.json'), JSON.stringify({ status: 'succeeded' }));
  await run(bin, ['host', 'check-idle'], options);
  console.log('refused upgrade with pending management request');
  writeFileSync(join(site, 'operations/start-unresolved.json'), JSON.stringify({ id: 'unresolved', phase: 'launching' }));
  await assert.rejects(install('host-upgrade'), /未完成操作/);
  assert.equal(readlinkSync(join(site, 'current')), first);
  console.log('refused upgrade with pending launch');
} finally {
  await stop();
  await controller.close();
}
