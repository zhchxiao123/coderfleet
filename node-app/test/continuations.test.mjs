import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Continuations, ContinuationError, DEFAULT_TEXT, MAX_DELAY_MS, MIN_DELAY_MS, parseWhen, wakeText } from '../dist/continuations.js';

const dir = () => mkdtempSync(join(tmpdir(), 'cf-cont-'));

test('parseWhen: at / inMinutes / inHours, bounds, and mutual exclusion', () => {
  const now = new Date('2026-12-10T08:00:00Z');
  assert.equal(parseWhen({ inMinutes: 5 }, now).toISOString(), '2026-12-10T08:05:00.000Z');
  assert.equal(parseWhen({ inHours: 2 }, now).toISOString(), '2026-12-10T10:00:00.000Z');
  assert.equal(parseWhen({ at: '2026-12-10T09:00:00Z' }, now).toISOString(), '2026-12-10T09:00:00.000Z');
  assert.throws(() => parseWhen({}, now), ContinuationError);
  assert.throws(() => parseWhen({ inMinutes: 5, inHours: 1 }, now), ContinuationError);
  assert.throws(() => parseWhen({ inMinutes: 0 }, now), ContinuationError);
  assert.throws(() => parseWhen({ at: 'not-a-date' }, now), ContinuationError);
  assert.throws(() => parseWhen({ at: new Date(now.getTime() + MIN_DELAY_MS - 1000).toISOString() }, now), ContinuationError);
  assert.throws(() => parseWhen({ at: new Date(now.getTime() + MAX_DELAY_MS + 1000).toISOString() }, now), ContinuationError);
});

test('wakeText falls back to DEFAULT_TEXT', () => {
  assert.equal(wakeText(''), DEFAULT_TEXT);
  assert.equal(wakeText('  接着查 CI  '), '接着查 CI');
  assert.throws(() => wakeText('x'.repeat(5000)), ContinuationError);
});

test('Continuations: create replaces same conversation; claimDue removes once', () => {
  const root = dir();
  try {
    const store = new Continuations(root);
    const first = store.create({
      conversationId: 'c1', projectId: 'web', text: '先做 A', at: '2026-12-10T09:00:00.000Z', createdBy: 'agent', sourceConversationId: 'c1',
    });
    assert.equal(first.item.conversationId, 'c1');
    assert.equal(first.replaced, undefined);
    const second = store.create({
      conversationId: 'c1', projectId: 'web', text: '改做 B', at: '2026-12-10T10:00:00.000Z', createdBy: 'agent', sourceConversationId: 'c1',
    });
    assert.equal(second.replaced?.id, first.item.id);
    assert.equal(store.list().length, 1);
    assert.equal(store.forConversation('c1')?.text, '改做 B');

    store.create({ conversationId: 'c2', projectId: 'web', at: '2026-12-10T08:30:00.000Z', createdBy: 'lead' });
    const due = store.claimDue(new Date('2026-12-10T09:30:00.000Z'));
    assert.deepEqual(due.map(item => item.conversationId), ['c2']);
    assert.equal(store.list().length, 1);
    assert.equal(store.forConversation('c1')?.at, '2026-12-10T10:00:00.000Z');
    assert.equal(store.claimDue(new Date('2026-12-10T09:30:00.000Z')).length, 0);

    const later = store.claimDue(new Date('2026-12-10T10:00:00.000Z'));
    assert.equal(later.length, 1);
    assert.equal(later[0].text, '改做 B');
    assert.equal(store.list().length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Continuations: remove and removeForConversation', () => {
  const root = dir();
  try {
    const store = new Continuations(root);
    const { item } = store.create({ conversationId: 'c1', projectId: 'web', at: '2026-12-11T00:00:00.000Z', createdBy: 'user' });
    assert.equal(store.remove('missing'), undefined);
    assert.equal(store.remove(item.id)?.id, item.id);
    assert.equal(store.list().length, 0);
    store.create({ conversationId: 'c9', projectId: 'web', at: '2026-12-11T00:00:00.000Z', createdBy: 'lead' });
    assert.equal(store.removeForConversation('c9')?.conversationId, 'c9');
    assert.equal(store.list().length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
