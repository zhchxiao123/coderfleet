import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeAcpAgent } from './fakes.mjs';
import { environment, lastTurn, until } from './helpers.mjs';

test('Grok forks from the latest finished turn via _x.ai/session/fork, rejects earlier turns, and refuses stale unforked branches', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=grok-a TYPE=grok\nNAME=kimi-a TYPE=kimi\n',
    projects: project => `NAME=gapp ACCOUNT=grok-a PATH=${project}\nNAME=kapp ACCOUNT=kimi-a PATH=${project}\n`,
    containers: { 'grok-gapp': 'running', 'kimi-kapp': 'running' },
    bins: { grok: fakeAcpAgent, kimi: fakeAcpAgent },
  });
  try {
    // Grok: two turns. Only the latest finished turn is forkable.
    const source = (await env.post('conversations', { projectId: 'gapp' })).body.id;
    await env.post('conversations/' + source + '/turns', { prompt: 'first' });
    const turn1 = await until(() => lastTurn(env, source), t => t.status === 'done', 'grok turn 1');
    await env.post('conversations/' + source + '/turns', { prompt: 'second' });
    const turn2 = await until(() => lastTurn(env, source), t => t.prompt === 'second' && t.status === 'done', 'grok turn 2');

    const turns = (await env.get('conversations/' + source + '/turns')).body;
    assert.deepEqual(turns.map(t => [t.id, t.forkable]), [[turn1.id, false], [turn2.id, true]]);

    // Trying to fork the earlier turn is rejected explicitly.
    const refused = await env.post('conversations/' + source + '/fork', { turnId: turn1.id });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /最新一轮/);

    // Forking the latest turn succeeds.
    const fork = (await env.post('conversations/' + source + '/fork', { turnId: turn2.id })).body;
    assert.deepEqual([fork.fork.source_session_id, fork.fork.message_uuid, fork.fork.target_session_id, fork.fork.inherited_task_ids],
      ['grok-session', '', '', [turn1.id, turn2.id]]);

    // Create a second fork before running anything, to test the stale-source guard below.
    const staleFork = (await env.post('conversations/' + source + '/fork', { turnId: turn2.id })).body;

    // First turn in `fork` runs `_x.ai/session/fork` -> `session/resume(newSessionId)` -> `session/prompt`.
    await env.post('conversations/' + fork.id + '/turns', { prompt: 'branch' });
    let turn = await until(() => lastTurn(env, fork.id), t => t.prompt === 'branch' && t.status === 'done', 'grok fork turn');
    assert.equal(turn.sessionId, 'grok-session-fork');
    assert.equal(turn.answer, 'grok:branch:base:resumed=grok-session-fork:forked=grok-session');

    // Second turn resumes the forked session directly without forking again.
    await env.post('conversations/' + fork.id + '/turns', { prompt: 'more' });
    turn = await until(() => lastTurn(env, fork.id), t => t.prompt === 'more' && t.status === 'done', 'grok second fork turn');
    assert.equal(turn.sessionId, 'grok-session-fork');
    assert.equal(turn.answer, 'grok:more:base:resumed=grok-session-fork');

    // If the source conversation advances before an unforked Grok branch sends its first message, refuse instead of silently leaking newer turns.
    await env.post('conversations/' + source + '/turns', { prompt: 'moved' });
    await until(() => lastTurn(env, source), t => t.prompt === 'moved' && t.status === 'done', 'source moved');
    const stale = await env.post('conversations/' + staleFork.id + '/turns', { prompt: 'too-late' });
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /原对话在分叉后又有了新消息/);

    // Unsupported agent type (kimi): not forkable and rejected with 409.
    const kimiConv = (await env.post('conversations', { projectId: 'kapp' })).body.id;
    await env.post('conversations/' + kimiConv + '/turns', { prompt: 'hi' });
    const kimiTurn = await until(() => lastTurn(env, kimiConv), t => t.status === 'done', 'kimi turn');
    const kimiTurns = (await env.get('conversations/' + kimiConv + '/turns')).body;
    assert.equal(kimiTurns[0].forkable, false);
    const kimiRefused = await env.post('conversations/' + kimiConv + '/fork', { turnId: kimiTurn.id });
    assert.equal(kimiRefused.status, 409);
    assert.match(kimiRefused.body.error, /暂不支持分叉/);
  } finally { await env.close(); }
});
