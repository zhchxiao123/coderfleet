import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SearchIndex, searchWords, snippet, titleMatches, titleRank } from '../dist/search.js';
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
const marks = (text, ranges) => ranges.map(([start, end]) => text.slice(start, end));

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
  // A name matches when every word is in it or in its project.
  assert.ok(titleMatches({ name: '登录页 Bug', projectId: 'web' }, ['bug', 'web']));
  assert.ok(!titleMatches({ name: '登录页 Bug', projectId: 'web' }, ['bug', 'api']));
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
    // Letters with case beyond ASCII, in short words (LIKE) and long ones (trigram).
    seed(env.workspace, env.project, { id: 'c8', name: 'Umlaute', updated: '2026-10-01T09:00:00+00:00' }, [
      { id: 't10', prompt: 'ÄRGER MIT DEM ÜBERSETZER', log: said('ΣΟΦΙΑΣ ΚΟΣΜΟΣ') },
    ]);
    // A long conversation: a hit far back is fetched with the turns around it, never all the way down.
    seed(env.workspace, env.project, { id: 'c9', name: '很长的对话', updated: '2026-09-01T09:00:00+00:00' }, Array.from({ length: 60 }, (_, index) => ({
      id: 'l' + String(index).padStart(2, '0'), prompt: index === 10 ? '远处的那个 needle' : '第 ' + index + ' 轮', log: said('好'),
      created: '2026-09-01T08:' + String(index).padStart(2, '0') + ':00+00:00',
    })));
    await env.restart();
    assert.equal((await env.del('conversations/c4')).status, 200);

    // Names and messages in one list, the latest first. c1 is found by its name (updated after its matching turn)
    // and by a message, c2 by a message only; archived, deleted, non-chat, forked copies and service prompts stay out.
    const login = await search(env, { q: '登录' });
    assert.equal(login.status, 200);
    assert.deepEqual(ids(login), ['c1', 'c2']);
    const [named, said2] = login.body.results;
    assert.deepEqual([named.name, named.projectId, named.at], ['登录问题', 'web', '2026-11-01T09:00:00.000Z']);
    assert.deepEqual(marks(named.name, named.title.highlights), ['登录']);
    assert.deepEqual([named.message.turnId, named.message.role, named.message.hits], ['t1', 'user', 1]);
    assert.deepEqual(marks(named.message.snippet.text, named.message.snippet.highlights), ['登录']);
    assert.equal(said2.title, undefined, 'c2 is found by what was said, not its name');
    assert.deepEqual([said2.message.turnId, said2.at], ['t3', '2026-11-01T08:00:00.000Z']);
    // By name only: no message, the conversation opens at its end.
    const other = (await search(env, { q: '另一个' })).body.results;
    assert.deepEqual(other.map(item => [item.conversationId, !!item.title, !!item.message]), [['c2', true, false]]);
    assert.deepEqual(ids(await search(env, { q: 'api' })), ['c2'], 'a project\'s name matches its conversations');
    // Two-character Chinese (LIKE), longer Chinese (trigram), English in any case, code with symbols.
    assert.deepEqual(ids(await search(env, { q: '超时问题' })), ['c1']);
    assert.deepEqual((await search(env, { q: 'DOCKER Compose' })).body.results.map(item => item.message.turnId), ['t2']);
    const effect = await search(env, { q: 'Effect' });
    assert.equal(effect.body.results[0].message.role, 'assistant');
    const both = await search(env, { q: '登录 超时' });
    assert.equal(both.body.results[0].message.role, 'user', 'only the user said both words');
    // A word in both the user's message and the answer of one turn: the answer, the later of the two, is shown.
    const zeta = (await search(env, { q: 'zeta' })).body.results;
    assert.deepEqual(zeta.map(item => [item.conversationId, item.message.role, item.message.hits]), [['c7', 'assistant', 2]]);
    assert.deepEqual(ids(await search(env, { q: 'a.b_c' })), ['c1']);
    assert.deepEqual(ids(await search(env, { q: '100%' })), ['c1'], 'LIKE wildcards are literal');
    assert.deepEqual(ids(await search(env, { q: '1%' })), [], '…also in short words');
    assert.deepEqual(ids(await search(env, { q: '库 排队' })), ['c1'], 'every word, in one message');
    assert.deepEqual(ids(await search(env, { q: '登录 排队' })), []);
    assert.deepEqual(ids(await search(env, { q: '分叉' })), ['c6']);
    // Case beyond ASCII: short words, long words, and the marks in what is shown.
    for (const q of ['är', 'Ü', 'σο', 'ärger', 'übersetzer', 'σοφια', 'UMLAUTE']) assert.deepEqual(ids(await search(env, { q })), ['c8'], q);
    // Final sigma: 'ΟΣ' lowers to 'ος' in JS and to 'οσ' in Dart; both find the same.
    for (const q of ['ΙΑ ΟΣ', 'ος', 'οσ', 'φιας', 'φιασ']) assert.deepEqual(ids(await search(env, { q })), ['c8'], q);
    const greek = (await search(env, { q: 'σο' })).body.results[0].message.snippet;
    assert.deepEqual(marks(greek.text, greek.highlights), ['ΣΟ']);

    // Scope: project, archived.
    assert.deepEqual(ids(await search(env, { q: '登录', project: 'api' })), ['c2']);
    assert.deepEqual(ids(await search(env, { q: '登录', project: 'web' })), ['c1']);
    assert.deepEqual(ids(await search(env, { q: '登录', archived: '1' })), ['c3']);
    // c3 and c2 matched at the same moment: the larger id first, so the order is always the same.
    assert.deepEqual(ids(await search(env, { q: '登录', archived: 'all' })), ['c1', 'c3', 'c2']);
    assert.deepEqual(ids(await search(env, { q: '已归档', archived: 'all' })), ['c3'], 'an archived conversation by its name');
    assert.deepEqual(ids(await search(env, { q: '已归档' })), []);
    assert.deepEqual((await search(env, { q: '登录', archived: 'all' })).body.results.map(item => item.archived ?? false), [false, true, false]);
    assert.equal((await env.get('search?q=%E7%99%BB&project=nope')).status, 404);
    assert.equal((await env.get('search?q=+')).status, 400);
    assert.equal((await env.get('search?q=x&archived=2')).status, 400);
    assert.equal((await env.get('search?q=x&cursor=junk')).status, 400);

    // Paging: one conversation a page, then the end; the pages together are the whole list, in its order.
    const whole = ids(await search(env, { q: '登录', archived: 'all' }));
    const first = await search(env, { q: '登录', archived: 'all', limit: '1' });
    const second = await search(env, { q: '登录', archived: 'all', limit: '1', cursor: first.body.next });
    const third = await search(env, { q: '登录', archived: 'all', limit: '1', cursor: second.body.next });
    assert.deepEqual([...ids(first), ...ids(second), ...ids(third)], whole);
    assert.equal(third.body.next, '');

    // The phone may search, and open a hit further back than the page it holds: the turns around it, at most 50.
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com/' }] });
    const phone = new URL((await env.post('devices', { name: 'iPhone', backendName: '本机' })).body.link).searchParams.get('token');
    assert.deepEqual(ids(await search(env, { q: '登录' }, phone)), ['c1', 'c2']);
    const needle = (await search(env, { q: 'needle' }, phone)).body.results[0].message.turnId;
    assert.equal(needle, 'l10');
    const turnIds = response => response.body.turns.map(turn => turn.id);
    const near = await env.as(phone, 'GET', 'conversations/c9/turns?before=l50&around=l10&limit=10');
    assert.deepEqual([turnIds(near)[0], turnIds(near).at(-1), near.body.earlier, near.body.gap], ['l08', 'l17', 8, 32]);
    const capped = await env.as(phone, 'GET', 'conversations/c9/turns?before=l59&around=l10&limit=500');
    assert.deepEqual([turnIds(capped).length, turnIds(capped).includes('l10'), capped.body.earlier, capped.body.gap], [50, true, 0, 9]);
    const close = await env.as(phone, 'GET', 'conversations/c9/turns?before=l12&around=l10&limit=10');
    assert.deepEqual([turnIds(close)[0], turnIds(close).at(-1), close.body.earlier, close.body.gap], ['l02', 'l11', 2, 0]);
    // Filling the gap below that window, a page at a time.
    const below = await env.as(phone, 'GET', 'conversations/c9/turns?before=l50&after=l17&limit=10');
    assert.deepEqual([turnIds(below)[0], turnIds(below).at(-1), below.body.gap], ['l18', 'l27', 22]);
    const end = await env.as(phone, 'GET', 'conversations/c9/turns?before=l50&after=l47&limit=500');
    assert.deepEqual([turnIds(end), end.body.gap], [['l48', 'l49'], 0]);
    const most = await env.as(phone, 'GET', 'conversations/c9/turns?before=l59&after=l00&limit=500');
    assert.equal(turnIds(most).length, 50);
    assert.equal((await env.as(phone, 'GET', 'conversations/c9/turns?before=l10&after=l10')).status, 400);
    assert.equal((await env.as(phone, 'GET', 'conversations/c9/turns?before=l10&around=l10')).status, 400);
    assert.equal((await env.as(phone, 'GET', 'conversations/c9/turns?before=l20&around=nope')).status, 404);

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
      const conversations = [{ id: 'c', name: '对话', projectId: 'p', updatedAt: '2026-12-01T00:00:00Z' }];
      const found = q => index.search({ q, conversations, limit: 20 }).hits.map(hit => hit.message?.turnId);
      assert.equal(found('答案').length, 1, 'one hit per conversation');
      assert.equal(index.search({ q: '答案', conversations, limit: 20 }).hits[0].message.hits, 2);
      assert.deepEqual(found('第一版'), ['a']);
      turns = { a: turn('a', '第二版答案') };
      version = 2;
      index.drain();
      assert.deepEqual(found('第一版'), []);
      assert.deepEqual(found('第二版'), ['a']);
      assert.deepEqual(found('另一个'), [], 'a turn that is gone leaves the index');
      assert.equal(index.search({ q: '答案', conversations, limit: 20 }).hits[0].message.hits, 1);
    } finally { index.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('ranking: the exact name, then names with every word, then the rest, each the latest first; the words marked in names and snippets', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coderfleet-search-'));
  try {
    const turn = (id, conversationId, createdAt, prompt, answer = '好') => ({ id, conversationId, prompt, answer, createdAt, blocks: [], tools: [], status: 'done' });
    const turns = Object.fromEntries([
      // Said in November: by time alone, these would all come before the names (changed in October).
      turn('t1', 'exact', '2026-11-01T00:00:00Z', '这个 bug 修了'),
      turn('t2', 'body-old', '2026-11-02T00:00:00Z', '登录失败'),
      turn('t3', 'body-new', '2026-11-05T00:00:00Z', '登录失败的 BUG 又出现了'),
      turn('t4', 'half', '2026-11-03T00:00:00Z', 'bug 在登录接口'),
      turn('t5', 'older-part', '2026-11-04T00:00:00Z', '无关'),
    ].map(item => [item.id, item]));
    const source = { finishedTurnStamps: () => Object.keys(turns).map(id => ({ id, key: id })), readTurn: id => turns[id] };
    const conversation = (id, name, updatedAt, projectId = 'web') => ({ id, name, projectId, updatedAt });
    const conversations = [
      conversation('exact', '登录', '2026-10-01T00:00:00Z'),
      conversation('older-part', '登录问题', '2026-10-02T00:00:00Z'),
      conversation('newer-part', '修复登录', '2026-10-03T00:00:00Z'),
      conversation('body-old', '杂项', '2026-10-04T00:00:00Z'),
      conversation('body-new', '其它', '2026-10-05T00:00:00Z'),
      conversation('half', '修复登录页', '2026-10-06T00:00:00Z'),
      conversation('spaced', '  登录   BUG ', '2026-10-07T00:00:00Z'),
      conversation('both', 'Bug：登录页', '2026-10-08T00:00:00Z'),
      conversation('project', '别的', '2026-10-09T00:00:00Z', '登录服务'),
    ];
    const index = await SearchIndex.open(directory, source);
    try {
      index.drain();
      const search = (q, extra = {}) => index.search({ q, conversations, limit: 20, ...extra });
      const ids = result => result.hits.map(hit => hit.conversationId);
      const names = new Map(conversations.map(item => [item.id, item.name]));
      const titleMarks = hit => marks(names.get(hit.conversationId), hit.title?.highlights ?? []);
      const snippetMarks = hit => (hit.message ? marks(hit.message.snippet.text, hit.message.snippet.highlights) : []);

      // One word: 登录 exactly, then names with it, then the project and messages; within each the latest first, as
      // before (half's message, said in November, is later than the other names' changes).
      const one = search('登录');
      assert.deepEqual(ids(one), ['exact', 'half', 'both', 'spaced', 'newer-part', 'older-part', 'body-new', 'body-old', 'project']);
      const byId = new Map(one.hits.map(hit => [hit.conversationId, hit]));
      assert.deepEqual(titleMarks(byId.get('exact')), ['登录']);
      assert.deepEqual(titleMarks(byId.get('half')), ['登录']);
      assert.equal(byId.get('body-old').title, undefined, 'a name without the word has nothing marked');
      assert.deepEqual(snippetMarks(byId.get('body-new')), ['登录']);
      assert.equal(byId.get('project').title, undefined);

      // Two words, any case and spacing: the name that is the query (blanks aside), then a name with both in another
      // order, then messages with both; a name with one word and a message with the other is not a match (unchanged).
      const two = search('登录 bug');
      assert.deepEqual(ids(two), ['spaced', 'both', 'body-new', 'half']);
      const twoById = new Map(two.hits.map(hit => [hit.conversationId, hit]));
      assert.deepEqual(titleMarks(twoById.get('spaced')), ['登录', 'BUG']);
      assert.deepEqual(titleMarks(twoById.get('both')), ['Bug', '登录']);
      // Found by a message, its name still shows the word it has, and the snippet both.
      assert.deepEqual(titleMarks(twoById.get('half')), ['登录']);
      assert.deepEqual(snippetMarks(twoById.get('half')), ['bug', '登录']);
      assert.deepEqual(snippetMarks(twoById.get('body-new')), ['登录', 'BUG']);
      assert.ok(!ids(two).includes('exact'), 'the words split between name and message do not match');

      // No result.
      assert.deepEqual(ids(search('登录 没有这个词')), []);

      // Paging goes through the ranks in the same order, nothing twice, nothing left out.
      const pages = [];
      for (let cursor, page; !page || page.next; cursor = page.next) {
        page = search('登录', { limit: 2, ...(cursor ? { cursor } : {}) });
        pages.push(...ids(page));
      }
      assert.deepEqual(pages, ids(one));

      // What GET search answers for these (search plus each conversation's name and project): the desktop's and the
      // phone's tests show exactly this (mobile/test/fixtures/search_ranking.json; UPDATE_FIXTURES=1 writes it).
      const answers = Object.fromEntries(['登录', '登录 bug', '登录 没有这个词'].map(q => {
        const result = search(q);
        const byId = new Map(conversations.map(item => [item.id, item]));
        return [q, { results: result.hits.map(hit => ({ ...hit, name: byId.get(hit.conversationId).name, projectId: byId.get(hit.conversationId).projectId })), next: result.next }];
      }));
      const fixture = new URL('../../mobile/test/fixtures/search_ranking.json', import.meta.url);
      if (process.env.UPDATE_FIXTURES) writeFileSync(fixture, JSON.stringify(answers, null, 2) + '\n');
      assert.deepEqual(JSON.parse(readFileSync(fixture, 'utf8')), answers, 'the clients\' fixture is what the backend answers now');
    } finally { index.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('titleRank', () => {
  const rank = (name, q) => titleRank(name, searchWords(q));
  assert.equal(rank('登录', '登录'), 0);
  assert.equal(rank('登录', ' 登录  登录 '), 0, 'a word said twice is one word');
  assert.equal(rank(' Login   Bug', 'login BUG'), 0);
  assert.equal(rank('Bug login', 'login bug'), 1);
  assert.equal(rank('登录问题', '登录'), 1);
  assert.equal(rank('登录', '登录 bug'), 2);
  assert.equal(rank('别的', '登录'), 2);
});
