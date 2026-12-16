import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Jobs } from '../dist/jobs.js';

test('repeated board lookups share one parse until the job file changes, without sharing mutable results', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-jobs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'jobs.json');
  const jobs = new Jobs(dir, '');
  const replace = title => {
    const job = { id: 'j', conversationId: 'c', title, state: 'open', owner: { taskId: 't' } };
    writeFileSync(file + '.next', JSON.stringify({ c: job, 'c:old': { ...job, id: 'old', state: 'merged' } }));
    renameSync(file + '.next', file);
  };
  assert.equal(jobs.get('c'), undefined);
  replace('one');
  const parse = JSON.parse;
  let reads = 0;
  t.mock.method(JSON, 'parse', (raw, ...args) => {
    if (typeof raw === 'string' && raw.includes('"c:old"')) reads++;
    return parse(raw, ...args);
  });
  jobs.get('c').owner.taskId = 'changed';
  jobs.list()[0].owner.taskId = 'changed';
  jobs.earlier('c')[0].owner.taskId = 'changed';
  assert.equal(jobs.get('c').owner.taskId, 't');
  assert.equal(jobs.earlier('c')[0].owner.taskId, 't');
  assert.deepEqual([...jobs.states()], [['c', 'open']]);
  assert.equal(reads, 1);
  replace('two');
  assert.equal(jobs.get('c').title, 'two');
  jobs.patch('c', ['open'], { state: 'merged' });
  assert.equal(jobs.get('c').state, 'merged');
  unlinkSync(file);
  assert.equal(jobs.get('c'), undefined);
});
