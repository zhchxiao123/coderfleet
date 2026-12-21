import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

test('Linux trial rescue checks the operation before stopping just its pull and legacy fallback', { timeout: 20000 }, async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['-c',
    'import os, signal; signal.pidfd_send_signal(os.pidfd_open(os.getpid()), 0)']).status !== 0) return t.skip('requires pidfd');
  const home = mkdtempSync(join(tmpdir(), 'cf-stop-'));
  const profile = join(home, '.coderfleet-multi-host-trial');
  const dir = join(home, '.cf-trial-TEST');
  const backend = join(dir, 'coderfleet-backend');
  const site = join(dir, 'site');
  const records = join(site, 'operations');
  const target = 'linux-b';
  const id = randomUUID(), request = randomUUID(), host = 'h_test';
  const image = 'mirror.local:5000/worker:0.7.0';
  const result = join(records, 'result-' + id + '.json');
  const server = createServer((req, res) => {
    const op = { id, hostId: host, availability: 'online', status: existsSync(result) ? 'failed' : 'running',
      kind: 'pull', output: '$ docker pull --platform linux/amd64 ' + image + '\n' };
    const route = req.url.split('?')[0];
    const response = route === '/v1/operations' ? [op] : route === '/v1/operations/' + id ? op
      : route === '/v1/hosts/' + host + '/requests' ? [{ id: request, operation: id, status: 'running', method: 'POST', kind: 'image' }] : null;
    res.writeHead(response ? 200 : 404).end(JSON.stringify(response));
  });
  let agent, unrelated;
  t.after(() => {
    agent?.kill();
    unrelated?.kill();
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  for (const path of [profile, records, join(backend, 'dist'), join(backend, 'node')]) mkdirSync(path, { recursive: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  writeFileSync(join(profile, 'local-backend.json'), JSON.stringify({ host: '127.0.0.1', port: server.address().port,
    workspace: join(profile, 'workspace'), stateDirectory: join(profile, 'node-state'), dockerPath: '/usr/bin/false' }));
  writeFileSync(join(profile, 'site-' + createHash('sha256').update(target).digest('hex').slice(0, 16) + '.json'),
    JSON.stringify({ target, dir, port: 30303 }));
  writeFileSync(join(site, 'host.json'), JSON.stringify({ id: host }));
  const receipt = join(records, 'request-' + request + '.json');
  writeFileSync(receipt, JSON.stringify({ operation: id, status: 'running' }));
  // A local shell stands in for SSH. The agent forks real children with the legacy argv and cwd.
  writeFileSync(join(home, 'ssh'), '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o755 });
  const docker = join(home, 'docker');
  copyFileSync('/usr/bin/python3', docker);
  writeFileSync(join(site, 'pull'), 'import time\ntime.sleep(16)\n');
  symlinkSync(process.execPath, join(backend, 'node/node'));
  const cli = join(backend, 'dist/cli.js');
  writeFileSync(join(backend, 'dist/lifecycle.js'), '// old version');
  writeFileSync(cli, `
    const { spawnSync } = require('node:child_process');
    const fs = require('node:fs');
    for (const ref of [${JSON.stringify(image)}, 'mirror.local:5000/worker:latest']) {
      fs.appendFileSync('attempts', ref + '\\n');
      const result = spawnSync(${JSON.stringify(docker)}, ['pull', '--platform', 'linux/amd64', ref], {cwd:'site'});
      if (result.signal !== 'SIGTERM') process.exit(2);
    }
    fs.writeFileSync(${JSON.stringify(result)}, '{}');
  `);
  unrelated = spawn(docker, ['pull', '--platform', 'linux/amd64', image], { cwd: site });
  agent = spawn(process.execPath, [cli, 'host', 'serve'], { cwd: dir });
  const end = once(agent, 'exit');
  const run = (...args) => promisify(execFile)(process.execPath, ['scripts/try-fleet.mjs', 'stop-pull', target, ...args],
    { env: { ...process.env, HOME: home, PATH: home + ':' + process.env.PATH } });
  await assert.rejects(run('--confirm', randomUUID()), /任务已变更/);
  assert.match((await run()).stdout, new RegExp('--confirm ' + id));
  assert.equal(agent.exitCode, null);
  writeFileSync(receipt, JSON.stringify({ operation: randomUUID(), status: 'running' }));
  await assert.rejects(run('--confirm', id), /回执不匹配/);
  writeFileSync(receipt, JSON.stringify({ operation: id, status: 'running' }));
  assert.match((await run('--confirm', id)).stdout, /下载已结束/);
  assert.equal((await end)[0], 0);
  assert.deepEqual(readFileSync(join(dir, 'attempts'), 'utf8').trim().split('\n'), [image, 'mirror.local:5000/worker:latest']);
  assert.equal(unrelated.signalCode, null);
  assert.equal(unrelated.exitCode, null);
});
