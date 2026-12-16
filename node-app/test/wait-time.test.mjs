// A wait (an approval or a question) keeps the time it began across a restart of this service: the Apps tell it once,
// by that time and its request id, not again at the restart's time.
import assert from 'node:assert/strict';
import { mkdtempSync, appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { WorkspaceStore } from '../dist/store.js';
import { applyEvent } from '../dist/tasks.js';

const running = () => ({
  id: 't1', origin: 'node', conversationId: 'c1', projectId: 'app', prompt: 'p', images: [], auto: false, status: 'running',
  createdAt: new Date().toISOString(), launchedAt: new Date().toISOString(), answer: '', tools: [], blocks: [],
});
const pending = fields => ({ type: 'system', subtype: 'coderfleet_permission_pending', task_id: 't1', tool_call_id: 'ask-1', tool_name: 'Bash', tool_input: {}, ...fields });

for (const [name, fields] of [['a log that writes the time in the event', { at: '2026-12-16T11:59:00.000Z' }], ['an older log without it', {}]]) {
  test(`after a restart, the same wait keeps its first time (${name})`, async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'wait-time-'));
    try {
      const store = new WorkspaceStore(workspace, () => undefined);
      const turn = running();
      store.createTurn(turn, '/p');
      // The runner reads the worker's event as it comes and saves the turn.
      const event = pending(fields);
      appendFileSync(store.logPath(turn.id), JSON.stringify(event) + '\n');
      applyEvent(turn, event);
      store.saveTurn(turn);
      const first = turn.permission.askedAt;
      if (fields.at) assert.equal(first, fields.at, 'the worker\'s time');
      await sleep(30);
      // A restart: the turn is read again from its record and the same, unchanged log.
      const again = new WorkspaceStore(workspace, () => undefined).turn('t1');
      assert.equal(again.permission.id, 'ask-1');
      assert.equal(again.permission.askedAt, first);
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });
}

test('a new request in the same turn is a new wait, with its own time', async () => {
  const turn = running();
  applyEvent(turn, pending({}));
  const first = turn.permission.askedAt;
  await sleep(5);
  applyEvent(turn, { type: 'system', subtype: 'coderfleet_permission_closed', task_id: 't1', tool_call_id: 'ask-1', status: 'approved' });
  applyEvent(turn, pending({ tool_call_id: 'ask-2' }));
  assert.equal(turn.permission.id, 'ask-2');
  assert.ok(turn.permission.askedAt > first);
});

test('two waits in one turn, read again from an older log after a restart: the open one keeps its first time, not the earlier wait time', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'wait-time-'));
  try {
    const store = new WorkspaceStore(workspace, () => undefined);
    const turn = running();
    store.createTurn(turn, '/p');
    const events = [pending({}), { type: 'system', subtype: 'coderfleet_permission_closed', task_id: 't1', tool_call_id: 'ask-1', status: 'approved' }];
    let first = '';
    for (const event of events) { appendFileSync(store.logPath(turn.id), JSON.stringify(event) + '\n'); applyEvent(turn, event); first ||= turn.permission?.askedAt ?? ''; }
    store.saveTurn(turn);
    await sleep(20);
    const second = pending({ tool_call_id: 'ask-2' });
    appendFileSync(store.logPath(turn.id), JSON.stringify(second) + '\n');
    applyEvent(turn, second);
    store.saveTurn(turn);
    const waiting = turn.permission.askedAt;
    assert.ok(waiting > first);
    await sleep(30);
    // The log is read again from its start: ask-1 first, then ask-2. Neither takes the other's time, nor the restart's.
    const again = new WorkspaceStore(workspace, () => undefined).turn('t1');
    assert.equal(again.permission.id, 'ask-2');
    assert.equal(again.permission.askedAt, waiting);
    assert.deepEqual(again.asked, { 'ask-2': waiting }, 'only the wait still open is kept');
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

/** Writes [count] approvals into the log (all but the last answered), as the runner reads them. */
function approvals(store, turn, count) {
  for (let k = 1; k <= count; k += 1) {
    const events = [pending({ tool_call_id: 'ask-' + k })];
    if (k < count) events.push({ type: 'system', subtype: 'coderfleet_permission_closed', task_id: 't1', tool_call_id: 'ask-' + k, status: 'approved' });
    for (const event of events) { appendFileSync(store.logPath(turn.id), JSON.stringify(event) + '\n'); applyEvent(turn, event); }
  }
  store.saveTurn(turn);
}

test('a long log (51 approvals in one turn), read again after a restart: the one still waiting keeps its first time', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'wait-time-'));
  try {
    const store = new WorkspaceStore(workspace, () => undefined);
    const turn = running();
    store.createTurn(turn, '/p');
    approvals(store, turn, 51);
    const waiting = turn.permission.askedAt;
    await sleep(30);
    const again = new WorkspaceStore(workspace, () => undefined).turn('t1');
    assert.equal(again.permission.id, 'ask-51');
    assert.equal(again.permission.askedAt, waiting);
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

for (const count of [1, 2]) {
  test(`a turn recorded by the version before (its latest wait as one { id, at }), ${count} approval(s), read after the update: the wait keeps its time`, async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'wait-time-'));
    try {
      const store = new WorkspaceStore(workspace, () => undefined);
      const turn = running();
      store.createTurn(turn, '/p');
      approvals(store, turn, count);
      const waiting = turn.permission.askedAt;
      // As the version before wrote it.
      const file = join(workspace, 'tasks', 't1.json');
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      raw.node.asked = { id: 'ask-' + count, at: waiting };
      writeFileSync(file, JSON.stringify(raw));
      await sleep(30);
      const again = new WorkspaceStore(workspace, () => undefined).turn('t1');
      assert.equal(again.permission.id, 'ask-' + count);
      assert.equal(again.permission.askedAt, waiting);
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });
}
