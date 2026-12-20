// Cross-platform rehearsal with generated data only. Run on the development
// machine with a trusted SSH alias and an already unpacked backend on Linux.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const [target, bundle, expected] = process.argv.slice(2);
assert.ok(
  target && (target === '--receive' || /^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/.test(target)) && /^\/[a-zA-Z0-9_./-]+$/.test(bundle),
  'SSH alias and remote bundle directory required'
);
const receiving = target === '--receive';
const work = mkdtempSync('/tmp/cf-cutover-');
const project = join(work, 'sample');
const config = join(work, 'config.json');
const pack = join(work, 'export');
const token = randomBytes(32).toString('hex');
const path = (key) => join(work, key);
const put = (key, data) => {
  mkdirSync(dirname(path(key)), { recursive: true });
  writeFileSync(path(key), typeof data === 'string' ? data : JSON.stringify(data));
};
const cli = receiving ? join(bundle, 'dist/cli.js') : fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const fleet = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, [cli, 'fleet', ...args, '--config', config], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20000,
    })
  );
const marker = '迁移检查sample884';
const evidence = 'evidence from original job\n';
const common = {
  account: 'example',
  type: 'codex',
  project,
  project_name: 'demo',
  native_session_id: 'do-not-export',
  created: '2026-01-01T12:00:00Z',
};
let server;
try {
  process.env.HOME = work;
  process.env.CODERFLEET_HELPER_HOME = path('helper');
  delete process.env.CODERFLEET_NODE_TOKEN;
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  put('config.json', { port, token, workspace: 'workspace', stateDirectory: 'state' });
  if (!receiving) {
    mkdirSync(project);
    put('workspace/accounts.conf', 'NAME=example TYPE=codex\n');
    const conf = 'NAME=demo ACCOUNT=example PATH=' + project + '\n';
    put('workspace/projects.conf', conf);
    put('workspace/accounts/example/key', 'do-not-export');
    put('workspace/conversations/demo.json', {
      ...common,
      name: '迁移测试',
      id: 'demo',
      status: 'active',
      mode: 'chat',
      last_task_id: 'first',
    });
    put('workspace/tasks/first.json', {
      ...common,
      id: 'first',
      conversation_id: 'demo',
      status: 'done',
      prompt: marker,
      execution_backend: 'cli',
      sdk_control_token: 'do-not-export',
    });
    put('workspace/tasks/first.log', '{"type":"result","result":"ok"}\n');
    put('state/schedules.json', { schedules: [{ id: 'daily', account: 'example', projectId: 'demo', enabled: true }] });
    put('state/lead/archive/task/job/proof.txt', evidence);
    assert.deepEqual(fleet('preflight').errors, []);
    fleet('upgrade');
    fleet('rollback');
    assert.equal(readFileSync(path('workspace/projects.conf'), 'utf8'), conf);
    fleet('upgrade');
    const { digest } = fleet('export', pack);
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.equal(existsSync(path('export/workspace/accounts')), false);
    for (const name of ['conversations/demo', 'tasks/first'])
      assert.ok(!readFileSync(path('export/workspace/' + name + '.json'), 'utf8').includes('do-not-export'));
    assert.ok(existsSync(path('state/fleet/maintenance.json')));
    copyFileSync(fileURLToPath(import.meta.url), path('check.mjs'));
    const tar = execFileSync('tar', ['--format=ustar', '-C', work, '-cf', '-', 'check.mjs', 'export'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const cmd =
      'set -eu; umask 077; dir=$(mktemp -d /tmp/cf-history-XXXXXXXX); trap \'rm -rf -- "$dir"\' EXIT; cd "$dir"; tar xf -; ' +
      bundle +
      '/node/node check.mjs --receive ' +
      bundle +
      ' ' +
      digest;
    execFileSync('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=20', target, cmd], {
      input: tar,
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 120000,
    });
    assert.ok(fleet('resume-source', '--confirm-target-stopped').resumed);
    console.log('Source restored after receiver stopped');
  } else {
    const archive = join(process.cwd(), 'export');
    assert.equal(fleet('verify', archive).digest, expected);
    const report = fleet('import', archive, expected).report;
    assert.deepEqual([report.conversations, report.turns, report.schedules], [1, 1, 1]);
    assert.ok(fleet('import', archive, expected).imported);
    assert.ok(fleet('activate', '--confirm', expected).activated);
    assert.equal(JSON.parse(readFileSync(path('workspace/conversations/demo.json'), 'utf8')).host_id, 'history');
    assert.equal(readFileSync(path('state/lead/archive/task/job/proof.txt'), 'utf8'), evidence);
    assert.equal(JSON.parse(readFileSync(path('state/schedules.json'), 'utf8')).schedules[0].enabled, false);
    const { serve } = await import(pathToFileURL(join(bundle, 'dist/server.js')));
    server = await serve(config);
    const api = (name, body) =>
      fetch('http://127.0.0.1:' + port + '/v1/' + name, {
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(12000),
      });
    let found = false;
    for (let i = 0; i < 100; i++) {
      const response = await api('search?q=sample884');
      assert.equal(response.status, 200);
      const result = await response.json();
      if (!result.indexing && result.results.some((x) => x.conversationId === 'demo')) {
        found = true;
        break;
      }
      await sleep(100);
    }
    assert.ok(found, 'imported conversation did not appear in search');
    const turns = await (await api('conversations/demo/turns')).json();
    assert.equal(turns.length, 1);
    assert.equal(turns[0].prompt, marker);
    assert.ok([400, 404, 409].includes((await api('conversations/demo/turns', { prompt: 'must-not-dispatch' })).status));
    assert.equal((await (await api('conversations/demo/turns')).json()).length, 1);
    console.log('Digest, retry, archive, disabled schedule, full-text search and read-only history verified');
  }
} finally {
  if (server)
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  rmSync(work, { recursive: true, force: true });
}
