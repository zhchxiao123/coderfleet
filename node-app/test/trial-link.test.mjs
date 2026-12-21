import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { BUILD_ID, VERSION } from '../dist/version.js';

test('trial link identifies the running desktop and suggests only a matching launcher before SSH', async t => {
  const home = mkdtempSync(join(tmpdir(), 'cf trial link-'));
  const profile = join(home, '.coderfleet-multi-host-trial');
  const id = '123456abcdef';
  const active = VERSION + '+' + id;
  const server = createServer((req, res) => res.end(JSON.stringify({ buildId: active })));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });
  mkdirSync(profile);
  writeFileSync(join(profile, 'local-backend.json'), JSON.stringify({
    host: '127.0.0.1', port: server.address().port, dockerPath: '/usr/bin/false',
    workspace: join(profile, 'workspace'), stateDirectory: join(profile, 'node-state'), token: 'private-value',
  }));
  const root = join(home, 'test app');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  copyFileSync('scripts/try-fleet.mjs', join(root, 'scripts/try-fleet.mjs'));
  symlinkSync(resolve('dist'), join(root, 'dist'), 'dir');
  writeFileSync(join(home, 'ssh'), '#!/bin/sh\ntouch attempted\nexit 1\n', { mode: 0o755 });
  const run = (...flags) => promisify(execFile)(process.execPath,
    ['test app/scripts/try-fleet.mjs', 'link', 'me@linux-b', ...flags],
    { cwd: home, env: { ...process.env, HOME: home, PATH: home + ':' + process.env.PATH } });
  const cached = join(root, '.cache/trial-' + id);
  mkdirSync(join(cached, 'scripts'), { recursive: true });
  mkdirSync(join(cached, 'dist'));
  writeFileSync(join(cached, 'scripts/try-fleet.mjs'), '');
  writeFileSync(join(cached, 'package.json'), JSON.stringify({ version: VERSION }));
  writeFileSync(join(cached, 'dist/build-id'), id);
  await assert.rejects(run('--reuse-build', 'ab0123456789'), ({ stderr }) => {
    assert.ok(stderr.includes(BUILD_ID) && stderr.includes(active));
    assert.ok(stderr.includes("node 'test app/.cache/trial-" + id + "/scripts/try-fleet.mjs' link 'me@linux-b' --reuse-build ab0123456789"));
    assert.doesNotMatch(stderr, /private-value/);
    return true;
  });
  writeFileSync(join(cached, 'dist/build-id'), 'ab0123456789');
  await assert.rejects(run(), ({ stderr }) => stderr.includes(active) && !stderr.includes('.cache'));
  assert.equal(existsSync(join(home, 'attempted')), false);
});
