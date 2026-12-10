// Firing a due continuation into an idle conversation (and DELETE / HTTP list).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeCodex } from './fakes.mjs';
import { environment, lastTurn, until } from './helpers.mjs';

test('a due continuation starts a turn on the same conversation; DELETE cancels', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const conversation = (await env.post('conversations', { projectId: 'web', name: '续聊目标' })).body;
    // Confirmed create via HTTP (as 领航's apply path after the card).
    const created = (await env.post('continuations', {
      conversation: conversation.id, inMinutes: 5, text: '到点接着做', confirmed: true,
    })).body;
    assert.equal(created.conversationId, conversation.id);
    assert.equal(created.text, '到点接着做');
    assert.equal((await env.get('continuations')).body.length, 1);

    // Make it due: rewrite at into the past so the next tick claims it.
    const path = join(env.root, 'state', 'continuations.json');
    const file = JSON.parse(readFileSync(path, 'utf8'));
    file.continuations[0].at = new Date(Date.now() - 1000).toISOString();
    writeFileSync(path, JSON.stringify(file));

    await until(() => lastTurn(env, conversation.id), turn => turn?.prompt === '到点接着做' && turn.status === 'done', 'continuation turn');
    assert.deepEqual((await env.get('continuations')).body, []);

    // Cancel path: create again, DELETE.
    const again = (await env.post('continuations', {
      conversation: conversation.id, inMinutes: 10, text: '别发', confirmed: true,
    })).body;
    assert.equal((await env.delete('continuations/' + again.id)).status, 200);
    assert.deepEqual((await env.get('continuations')).body, []);
  } finally { await env.close(); }
});
