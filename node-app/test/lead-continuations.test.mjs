// 一次性续聊 through 领航: create/cancel wait on a card only the user confirms.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CANCEL, CONFIRM } from '../dist/lead.js';
import { fakeCodex } from './fakes.mjs';
import { environment, systemModel, until } from './helpers.mjs';

const said = prompt => (prompt.split('## 用户刚对你说\n')[1] ?? '').split('\n')[0];

test('领航 proposes 续聊 on cards only the user confirms', { timeout: 120_000 }, async () => {
  let conversationId = '';
  let wakeId = '';
  const llm = await systemModel((prompt, results) => {
    const words = said(prompt);
    if (results) return /没做成/.test(results.join()) ? '没办成：' + results.join() : '好了：' + results.join();
    if (/列出续聊/.test(words)) return [['list_continuations', {}]];
    if (/替我点/.test(words)) return [['answer_card', { card: words.split(' ').at(-1).trim(), answer: CONFIRM }]];
    if (/过两小时续/.test(words)) return [['schedule_continuation', { action: 'create', conversation: conversationId, inHours: 2, text: '接着查结果' }]];
    if (/取消续聊/.test(words)) return [['schedule_continuation', { action: 'remove', id: wakeId }]];
    return '好了。';
  });
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
  const items = async () => (await env.get('lead')).body.items;
  const say = async text => {
    const before = (await items()).filter(item => item.type === 'lead').length;
    assert.equal((await env.post('lead/messages', { text })).status, 200);
    return (await until(items, value => value.filter(item => item.type === 'lead').length > before, 'reply to ' + text)).filter(item => item.type === 'lead').at(-1).text;
  };
  const cards = async () => (await items()).filter(item => item.type === 'ask' && item.kind === 'schedule' && item.continuation);
  const list = async () => (await env.get('continuations')).body;
  try {
    await env.put('lead/settings', { enabled: true });
    conversationId = (await env.post('conversations', { projectId: 'web', name: '查 CI' })).body.id;

    await say('过两小时续那个查 CI 的对话');
    const [card] = await cards();
    assert.deepEqual(card.options, [CONFIRM, CANCEL]);
    assert.match(card.asked, /你点「确认」才会生效/);
    assert.match(card.asked, /接着查结果/);
    assert.deepEqual(await list(), []);

    assert.match(await say('替我点 ' + card.id), /没办成：.*本人/);
    assert.deepEqual(await list(), []);

    assert.equal((await env.post('lead/asks/' + card.id, { answer: CONFIRM })).status, 200);
    const [made] = await list();
    wakeId = made.id;
    assert.equal(made.conversationId, conversationId);
    assert.equal(made.text, '接着查结果');
    assert.ok((await items()).some(item => item.type === 'note' && /设好了续聊「查 CI」/.test(item.text)));

    assert.match(await say('列出续聊'), new RegExp(wakeId));

    await say('取消续聊');
    const remove = (await cards()).at(-1);
    assert.match(remove.asked, /取消这条续聊/);
    assert.equal((await env.post('lead/asks/' + remove.id, { answer: CONFIRM })).status, 200);
    assert.deepEqual(await list(), []);
  } finally { await env.close(); await llm.close(); }
});
