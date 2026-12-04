import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SearchIndex, searchWords, snippet } from '../dist/search.js';
import { fakeCodex } from './fakes.mjs';
import { environment, lastTurn, until } from './helpers.mjs';

const lines = values => values.map(value => JSON.stringify(value)).join('\n') + '\n';
const said = text => lines([{ type: 'assistant', message: { content: [{ type: 'text', text }] } }]);

/** A Python-service conversation and its tasks (Claude CLI logs), as older workspaces have them. */
function seed(workspace, project, conversation, tasks) {
  mkdirSync(join(workspace, 'conversations'), { recursive: true });
  mkdirSync(join(workspace, 'tasks'), { recursive: true });
  writeFileSync(join(workspace, 'conversations', conversation.id + '.json'), JSON.stringify({
    name: '历史对话', account: 'codex-a', type: 'claude', project, project_name: 'web', native_session_id: '', status: 'active', mode: 'chat',
    created: '2026-11-01T08:00:00+00:00', updated: '2026-11-01T09:00:00+00:00', last_task_id: '', ...conversation,
  }));
  for (const [index, task] of tasks.entries()) {
    writeFileSync(join(workspace, 'tasks', task.id + '.json'), JSON.stringify({
      status: 'done', account: 'codex-a', type: 'claude', prompt: '', project, project_name: 'web', conversation_id: conversation.id,
      native_session_id: '', created: '2026-11-0' + (index + 1) + 'T08:00:00+00:00', execution_backend: 'cli', ...task, log: undefined,
    }));
    writeFileSync(join(workspace, 'tasks', task.id + '.log'), task.log ?? '');
  }
}

/** Waits until history is indexed, then searches. */
async function search(env, query, bearer) {
  const path = 'search?' + new URLSearchParams(query);
  return until(() => bearer ? env.as(bearer, 'GET', path) : env.get(path), response => response.status !== 200 || !response.body.indexing, 'indexed search');
}
const ids = response => response.body.results.map(item => item.conversationId);

test('search words and snippets', () => {
  assert.deepEqual(searchWords('  登录  Timeout 登录 '), ['登录', 'timeout']);
  assert.deepEqual(searchWords('   '), []);
  const long = 'x'.repeat(100) + ' 修复登录接口的\n\n超时问题 ' + 'y'.repeat(300);
  const shown = snippet(long, ['登录', '超时']);
  assert.ok(shown.text.startsWith('…') && shown.text.endsWith('…'));
  assert.ok(shown.text.includes('修复登录接口的 超时问题'), 'whitespace runs are collapsed');
  assert.deepEqual(shown.highlights.map(([start, end]) => shown.text.slice(start, end)), ['登录', '超时']);
  const code = snippet('Call useLayoutEffect or USEEFFECT', ['effect']);
  assert.deepEqual(code.highlights.map(([start, end]) => code.text.slice(start, end)), ['Effect', 'EFFECT']);
  // Overlapping matches merge; a surrogate pair is never cut.
  assert.deepEqual(snippet('aaaa', ['aa', 'aaa']).highlights, [[0, 4]]);
  const emoji = snippet('😀'.repeat(30) + 'hit', ['hit'], 5, 9);
  assert.ok(!/^…[\uDC00-\uDFFF]/.test(emoji.text));
});

test('full-text search: history, scope, short words, code, paging, the phone, live turns, rebuilds', { timeout: 180_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\nNAME=api ACCOUNT=codex-a PATH=${project}-api\n`,
    containers: { 'codex-web': 'running', 'codex-api': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    seed(env.workspace, env.project, { id: 'c1', name: '登录问题' }, [
      { id: 't1', prompt: '修复登录接口的超时问题', log: said('已经把 useEffect 改成 useLayoutEffect，见 src/a.b_c-d.ts。') },
      { id: 't2', prompt: 'Docker compose up -d fails', log: said('数据库连接池满了，100% 的请求在排队。') },
    ]);
    seed(env.workspace, env.project, { id: 'c2', name: '另一个', project_name: 'api' }, [
      { id: 't3', prompt: '登录页样式', log: said('改好了。') },
    ]);
    // Archived, deleted (its task stays), not a chat, and service-written prompts.
    seed(env.workspace, env.project, { id: 'c3', name: '已归档', status: 'archived' }, [{ id: 't4', prompt: '归档里的登录', log: said('好') }]);
    seed(env.workspace, env.project, { id: 'c4', name: '删掉的' }, [{ id: 't5', prompt: '删掉的登录记录', log: said('好') }]);
    seed(env.workspace, env.project, { id: 'c5', name: 'pipeline', mode: 'pipeline' }, [{ id: 't6', prompt: '流水线登录', log: said('好') }]);
    // A fork shows t1 again, read-only: it must not be found twice.
    seed(env.workspace, env.project, { id: 'c6', name: '分叉', fork: { inherited_task_ids: ['t1'], target_session_id: 's' } }, [{ id: 't7', prompt: '接着分叉', log: said('嗯') }]);
    writeFileSync(join(env.workspace, 'tasks', 't8.json'), JSON.stringify({
      id: 't8', status: 'done', account: 'codex-a', type: 'claude', prompt: '服务写的登录提醒', project: env.project, project_name: 'web', conversation_id: 'c2',
      created: '2026-11-09T08:00:00+00:00', execution_backend: 'sdk', node: { launchedAt: '2026-11-09T08:00:00Z', checkRound: 1 },
    }));
    writeFileSync(join(env.workspace, 'tasks', 't8.log'), '');
    seed(env.workspace, env.project, { id: 'c7', name: '两边都有' }, [{ id: 't9', prompt: '查一下 zeta', log: said('zeta 查好了') }]);
    await env.restart();
    assert.equal((await env.del('conversations/c4')).status, 200);

    // Two-character Chinese (LIKE), longer Chinese (trigram), English in any case, code with symbols.
    const login = await search(env, { q: '登录' });
    assert.equal(login.status, 200);
    assert.deepEqual(ids(login), ['c2', 'c1'], 'archived, deleted, non-chat, forked copies and service prompts stay out');
    assert.equal(login.body.results[1].hits, 1);
    assert.equal(login.body.results[1].turnId, 't1');
    assert.equal(login.body.results[1].role, 'user');
    assert.equal(login.body.results[1].name, '登录问题');
    assert.equal(login.body.results[1].projectId, 'web');
    const { text, highlights } = login.body.results[1].snippet;
    assert.deepEqual(highlights.map(([start, end]) => text.slice(start, end)), ['登录']);
    assert.deepEqual(ids(await search(env, { q: '超时问题' })), ['c1']);
    assert.deepEqual((await search(env, { q: 'DOCKER Compose' })).body.results.map(item => item.turnId), ['t2']);
    const effect = await search(env, { q: 'Effect' });
    assert.equal(effect.body.results[0].role, 'assistant');
    // A word in both the user's message and the answer of one turn: the answer, the later of the two, is shown.
    const both = await search(env, { q: '登录 超时' });
    assert.equal(both.body.results[0].role, 'user', 'only the user said both words');
    const zeta = (await search(env, { q: 'zeta' })).body.results;
    assert.deepEqual(zeta.map(item => [item.conversationId, item.role, item.hits]), [['c7', 'assistant', 2]]);
    assert.deepEqual(ids(await search(env, { q: 'a.b_c' })), ['c1']);
    assert.deepEqual(ids(await search(env, { q: '100%' })), ['c1'], 'LIKE wildcards are literal');
    assert.deepEqual(ids(await search(env, { q: '1%' })), [], '…also in short words');
    assert.deepEqual(ids(await search(env, { q: '库 排队' })), ['c1'], 'every word, in one message');
    assert.deepEqual(ids(await search(env, { q: '登录 排队' })), []);
    assert.deepEqual(ids(await search(env, { q: '分叉' })), ['c6']);

    // Scope: project, archived.
    assert.deepEqual(ids(await search(env, { q: '登录', project: 'api' })), ['c2']);
    assert.deepEqual(ids(await search(env, { q: '登录', archived: '1' })), ['c3']);
    assert.deepEqual(ids(await search(env, { q: '登录', archived: 'all' })), ['c3', 'c2', 'c1']);
    assert.equal((await search(env, { q: '登录', archived: 'all' })).body.results[0].archived, true);
    assert.equal((await env.get('search?q=%E7%99%BB&project=nope')).status, 404);
    assert.equal((await env.get('search?q=+')).status, 400);
    assert.equal((await env.get('search?q=x&archived=2')).status, 400);
    assert.equal((await env.get('search?q=x&cursor=junk')).status, 400);

    // Paging: one conversation a page, then the end.
    const first = await search(env, { q: '登录', archived: 'all', limit: '1' });
    const second = await search(env, { q: '登录', archived: 'all', limit: '1', cursor: first.body.next });
    const third = await search(env, { q: '登录', archived: 'all', limit: '1', cursor: second.body.next });
    assert.deepEqual([...ids(first), ...ids(second), ...ids(third)], ['c3', 'c2', 'c1']);
    assert.equal(third.body.next, '');

    // The phone may search, and open a hit further back than the page it holds.
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com/' }] });
    const phone = new URL((await env.post('devices', { name: 'iPhone', backendName: '本机' })).body.link).searchParams.get('token');
    assert.deepEqual(ids(await search(env, { q: '登录' }, phone)), ['c2', 'c1']);
    const through = await env.as(phone, 'GET', 'conversations/c1/turns?before=t2&from=t1');
    assert.deepEqual([through.body.turns.map(turn => turn.id), through.body.earlier], [['t1'], 0]);
    assert.equal((await env.as(phone, 'GET', 'conversations/c1/turns?before=t1&from=t2')).status, 400);

    // A turn run here is found once it finishes; a deleted conversation's are not.
    const live = (await env.post('conversations', { projectId: 'web' })).body.id;
    await env.post('conversations/' + live + '/turns', { prompt: 'zebra crossing 斑马线' });
    await until(() => lastTurn(env, live), turn => turn.status === 'done', 'live turn');
    await until(() => search(env, { q: '斑马' }), response => ids(response).includes(live), 'live turn indexed');
    await env.del('conversations/' + live);
    assert.deepEqual(ids(await search(env, { q: '斑马' })), []);

    // The index is derived: of another version, or not a database at all, it is built again with the same answers.
    const before = (await search(env, { q: '登录', archived: 'all' })).body.results;
    const file = join(env.root, 'state', 'search', 'index.db');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA user_version = 99');
    db.close();
    await env.restart();
    // Right after the start the index already knows what it has still to read: never an empty, complete-looking answer.
    const early = await env.get('search?q=%E7%99%BB%E5%BD%95&archived=all');
    assert.ok(early.body.indexing || JSON.stringify(early.body.results) === JSON.stringify(before), JSON.stringify(early.body));
    assert.deepEqual((await search(env, { q: '登录', archived: 'all' })).body.results, before);
  } finally {
    await env.close();
  }
});

test('an index file that is not a database is replaced, and turns that change or go are read again', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coderfleet-search-'));
  try {
    writeFileSync(join(directory, 'index.db'), 'not a database');
    const turn = (id, answer) => ({ id, conversationId: 'c', prompt: '', answer, createdAt: '2026-12-01T00:00:00Z', blocks: [], tools: [], status: 'done' });
    let turns = { a: turn('a', '第一版答案'), b: turn('b', '另一个答案') };
    let version = 1;
    const source = { finishedTurnStamps: () => Object.keys(turns).map(id => ({ id, key: id + version })), readTurn: id => turns[id] };
    const index = await SearchIndex.open(directory, source);
    try {
      assert.equal(index.unavailable, '');
      index.drain();
      const found = q => index.search({ q, conversationIds: ['c'], limit: 20 }).hits.map(hit => hit.turnId);
      assert.equal(found('答案').length, 1, 'one hit per conversation');
      assert.equal(index.search({ q: '答案', conversationIds: ['c'], limit: 20 }).hits[0].hits, 2);
      assert.deepEqual(found('第一版'), ['a']);
      turns = { a: turn('a', '第二版答案') };
      version = 2;
      index.drain();
      assert.deepEqual(found('第一版'), []);
      assert.deepEqual(found('第二版'), ['a']);
      assert.deepEqual(found('另一个'), [], 'a turn that is gone leaves the index');
      assert.equal(index.search({ q: '答案', conversationIds: ['c'], limit: 20 }).hits[0].hits, 1);
    } finally { index.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
