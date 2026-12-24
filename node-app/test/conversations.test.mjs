import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeCodex } from './fakes.mjs';

test('conversations are archived, restored and deleted like in the Python service', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const id = (await env.post('conversations', { projectId: 'web' })).body.id;
    await env.post('conversations/' + id + '/turns', { prompt: 'hello' });
    const turn = await until(() => lastTurn(env, id), value => value.status === 'done', 'turn');
    const file = join(env.workspace, 'conversations', id + '.json');
    const listed = async archived => (await env.get('conversations' + (archived ? '?archived=1' : ''))).body.map(item => item.id);

    assert.equal((await env.put('conversations/' + id, { archived: true })).status, 200);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).status, 'archived');
    assert.deepEqual(await listed(false), []);
    assert.deepEqual(await listed(true), [id]);
    // Still readable, and writing in it brings it back.
    assert.equal((await env.get('conversations/' + id + '/turns')).body.length, 1);
    await env.post('conversations/' + id + '/turns', { prompt: 'again' });
    await until(() => lastTurn(env, id), value => value.prompt === 'again' && value.status === 'done', 'second turn');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).status, 'active');
    assert.deepEqual(await listed(false), [id]);

    await env.put('conversations/' + id, { archived: true });
    await env.put('conversations/' + id, { archived: false });
    assert.deepEqual(await listed(false), [id]);

    // Deleting removes the record; the task records stay (as in Python).
    assert.equal((await env.del('conversations/' + id)).status, 200);
    assert.equal(existsSync(file), false);
    assert.ok(existsSync(join(env.workspace, 'tasks', turn.id + '.json')));
    assert.deepEqual(await listed(false), []);
    assert.equal((await env.del('conversations/' + id)).status, 404);
  } finally {
    await env.close();
  }
});

test('conversations can be pinned and unpinned, staying on top across lists and pagination', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const oldId = (await env.post('conversations', { projectId: 'web', name: '旧对话' })).body.id;
    await new Promise(resolve => setTimeout(resolve, 15));
    const midId = (await env.post('conversations', { projectId: 'web', name: '中间对话' })).body.id;
    await new Promise(resolve => setTimeout(resolve, 15));
    const newId = (await env.post('conversations', { projectId: 'web', name: '新对话' })).body.id;
    const oldFile = join(env.workspace, 'conversations', oldId + '.json');
    const updatedBefore = JSON.parse(readFileSync(oldFile, 'utf8')).updated;

    // Pinning persists without moving `updated`.
    const pinned = await env.put('conversations/' + oldId, { pinned: true });
    assert.equal(pinned.status, 200);
    assert.equal(pinned.body.pinned, true);
    const saved = JSON.parse(readFileSync(oldFile, 'utf8'));
    assert.equal(saved.pinned, true);
    assert.equal(saved.updated, updatedBefore);

    // GET conversations exposes pinned only on pinned entries.
    const list = (await env.get('conversations')).body;
    assert.equal(list.find(item => item.id === oldId)?.pinned, true);
    assert.equal(list.find(item => item.id === newId)?.pinned, undefined);

    // GET conversations/changes?limit=2 puts pinned conversations first so pagination never drops them.
    const page = (await env.get('conversations/changes?limit=2&wait=0')).body;
    assert.deepEqual(page.conversations.map(item => item.id), [oldId, newId]);
    assert.equal(page.conversations[0].pinned, true);
    assert.equal(page.total, 3);

    // Unpinning returns the conversation to its original chronological position (its `updated` never moved).
    assert.equal((await env.put('conversations/' + oldId, { pinned: false })).status, 200);
    assert.equal(JSON.parse(readFileSync(oldFile, 'utf8')).pinned, undefined);
    const unpinnedPage = (await env.get('conversations/changes?limit=2&wait=0')).body;
    assert.deepEqual(unpinnedPage.conversations.map(item => item.id), [newId, midId]);

    // Pinning again, renaming preserves pinned state; archiving clears pinned and refuses pinning.
    assert.equal((await env.put('conversations/' + oldId, { pinned: true })).status, 200);
    assert.equal((await env.put('conversations/' + oldId, { name: '置顶旧对话' })).status, 200);
    assert.equal(JSON.parse(readFileSync(oldFile, 'utf8')).pinned, true);
    assert.equal((await env.put('conversations/' + oldId, { archived: true })).status, 200);
    assert.equal(JSON.parse(readFileSync(oldFile, 'utf8')).pinned, undefined);
    assert.equal((await env.put('conversations/' + oldId, { pinned: true })).status, 409);

    // Restoring does not resurrect pinned.
    assert.equal((await env.put('conversations/' + oldId, { archived: false })).status, 200);
    assert.equal((await env.get('conversations')).body.find(item => item.id === oldId)?.pinned, undefined);
  } finally {
    await env.close();
  }
});
