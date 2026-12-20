import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fleetCommand, lockService } from '../dist/fleet-migration.js';

function example(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cf-cutover-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = (name) => ({ workspace: join(dir, name, 'workspace'), stateDirectory: join(dir, name, 'state') });
  const a = config('a'),
    b = config('b'),
    out = join(dir, 'export');
  const put = (path, data) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
  };
  put(join(a.workspace, 'projects.conf'), 'NAME=demo ACCOUNT=a PATH=' + dir + '\n');
  put(join(a.workspace, 'accounts.conf'), 'NAME=a TYPE=codex\n');
  put(join(a.workspace, 'accounts/a/key'), 'real-secret');
  put(join(a.workspace, 'conversations/id.json'), { id: 'id', project: dir, native_session_id: 'private' });
  put(join(a.workspace, 'tasks/t.json'), {
    id: 't',
    project_name: 'demo',
    status: 'done',
    sdk_control_token: 'private',
    task_secrets: { private: 1 },
  });
  put(join(a.workspace, 'tasks/t.log'), 'history\n');
  put(join(a.stateDirectory, 'schedules.json'), { schedules: [{ id: 'daily', account: 'a', projectId: 'demo', enabled: true }] });
  put(join(a.stateDirectory, 'lead/tool-secrets.json'), { key: 'private' });
  put(join(a.stateDirectory, 'lead/board.json'), { tasks: [{ state: 'active' }] });
  put(join(a.stateDirectory, 'lead/archive/task/job/file.txt'), 'evidence');
  return { dir, a, b, out, put };
}

test('offline upgrade is stable, mutually exclusive with serve, and reversible before new writes', (t) => {
  const { a } = example(t);
  const run = (verb) => fleetCommand(a, [verb]);
  const release = lockService(a);
  assert.throws(() => run('upgrade'), /停写/);
  release();
  const original = readFileSync(join(a.workspace, 'projects.conf'), 'utf8');
  const id = run('upgrade').projects[0].projectUid;
  assert.ok(id);
  assert.equal(run('upgrade').projects[0].projectUid, id);
  assert.equal(JSON.parse(readFileSync(join(a.workspace, 'conversations/id.json'))).project_uid, id);
  run('rollback');
  assert.equal(readFileSync(join(a.workspace, 'projects.conf'), 'utf8'), original);
  assert.equal(readFileSync(join(a.workspace, 'tasks/t.log'), 'utf8'), 'history\n');
  run('upgrade');
  writeFileSync(join(a.workspace, 'tasks/t.json'), '{"status":"done","new":1}');
  assert.throws(() => run('rollback'), /新写入/);
});

test('portable export excludes credentials, pauses the source, validates every byte and resumes import once', (t) => {
  const { a, b, out, put, dir } = example(t);
  fleetCommand(a, ['upgrade']);
  const { digest } = fleetCommand(a, ['export', out]);
  assert.throws(() => lockService(a), /维护/);
  assert.equal(fleetCommand(b, ['verify', out]).digest, digest);
  const pack = readFileSync(join(out, 'manifest.json'), 'utf8');
  assert.doesNotMatch(pack, /tool-secrets|accounts\/a\/key/);
  assert.doesNotMatch(readFileSync(join(out, 'workspace/tasks/t.json'), 'utf8'), /private/);
  const log = join(out, 'workspace/tasks/t.log');
  writeFileSync(log, 'tampered');
  assert.throws(() => fleetCommand(b, ['verify', out]), /清单/);
  writeFileSync(log, 'history\n');
  assert.throws(() => fleetCommand(b, ['import', out, 'bad']), /摘要/);
  const restore = () => fleetCommand(b, ['import', out, digest]);
  const result = restore();
  assert.equal(result.report.conversations, 1);
  assert.equal(result.report.turns, 1);
  assert.equal(restore().imported, true);
  assert.equal(JSON.parse(readFileSync(join(b.workspace, 'conversations/id.json'))).host_id, 'history');
  assert.equal(JSON.parse(readFileSync(join(b.stateDirectory, 'schedules.json'))).schedules[0].enabled, false);
  assert.equal(readFileSync(join(b.stateDirectory, 'lead/archive/task/job/file.txt'), 'utf8'), 'evidence');
  assert.throws(() => lockService(b), /维护/);
  fleetCommand(b, ['activate', '--confirm', digest]);
  lockService(b)();
  put(join(b.workspace, 'projects.conf'), 'NAME=target UID=new-site ACCOUNT=b PATH=' + dir + '\n');
  put(join(b.workspace, 'accounts.conf'), 'NAME=b TYPE=codex\n');
  const preview = fleetCommand(b, ['map']);
  assert.equal(preview.unbound[0].id, 'daily');
  const map = join(dir, 'mapping.json');
  put(map, { mappings: [{ ...preview.unbound[0], ...preview.targets[0], account: 'b' }] });
  assert.equal(fleetCommand(b, ['map', map, digest]).mapped, 1);
  const schedule = JSON.parse(readFileSync(join(b.stateDirectory, 'schedules.json'))).schedules[0];
  assert.deepEqual([schedule.enabled, schedule.projectId, schedule.account, schedule.projectUid], [false, 'target', 'b', 'new-site']);
  assert.throws(() => lockService(a), /维护/);
  fleetCommand(a, ['resume-source', '--confirm-target-stopped']);
  lockService(a)();
});

test('path conflicts stay unassigned and an interrupted import resumes from the same verified manifest', (t) => {
  const { a, b, out, dir, put } = example(t);
  put(join(a.workspace, 'conversations/stale.json'), { id: 'stale', project_name: 'demo', project: join(dir, 'a-moved-directory') });
  const report = fleetCommand(a, ['preflight']);
  assert.deepEqual(report.unassigned, ['conversations/stale.json']);
  fleetCommand(a, ['upgrade']);
  assert.equal(JSON.parse(readFileSync(join(a.workspace, 'conversations/stale.json'))).project_uid, 'unassigned');
  const { digest } = fleetCommand(a, ['export', out]);
  put(join(b.stateDirectory, 'fleet/maintenance.json'), { mode: 'import', digest });
  put(join(b.workspace, 'conversations/id.json'), readFileSync(join(out, 'workspace/conversations/id.json'), 'utf8'));
  assert.throws(() => lockService(b), /维护/);
  assert.equal(fleetCommand(b, ['import', out, digest]).report.conversations, 2);
  assert.equal(fleetCommand(b, ['import', out, digest]).imported, true);
  assert.equal(readFileSync(join(b.workspace, 'tasks/t.log'), 'utf8'), 'history\n');
});
