import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment } from './helpers.mjs';
import { systemLLM } from '../dist/translate.js';

test('models: an older system model moves over, each use picks one, and no use is left pointing at nothing', async () => {
  const env = await environment();
  try {
    // An older workspace: SYSTEM_LLM_* in config.conf becomes the first model at start.
    writeFileSync(join(env.workspace, 'config.conf'), 'PROXY_HTTP_PORT=10808\nSYSTEM_LLM_PROVIDER=openai\nSYSTEM_LLM_API_KEY=sk-old\nSYSTEM_LLM_MODEL=gpt-6.2-sol\nSYSTEM_LLM_BASE_URL=https://api.openai.com/v1/\nSYSTEM_LLM_PROXY=http://127.0.0.1:10808\n');
    await env.restart();
    assert.equal(readFileSync(join(env.workspace, 'config.conf'), 'utf8'), 'PROXY_HTTP_PORT=10808\n');
    assert.equal(statSync(join(env.workspace, 'models.conf')).mode & 0o777, 0o600);
    let view = (await env.get('models')).body;
    assert.deepEqual(view.models, [{ name: 'gpt-6.2-sol', provider: 'openai', model: 'gpt-6.2-sol', apiKey: '••••••••', baseUrl: 'https://api.openai.com/v1', proxy: 'http://127.0.0.1:10808' }]);
    assert.deepEqual(view.uses.lead, { chosen: '', missing: false });
    for (const use of ['lead', 'translate', 'titles']) assert.equal(systemLLM(env.workspace, use).apiKey, 'sk-old');
    assert.ok(!JSON.stringify(view).includes('sk-old'), 'keys never go back out');

    // A second model; translation and titles take it, 领航 keeps the first.
    assert.equal((await env.post('models', { name: 'fast', provider: 'anthropic', model: 'claude-haiku-4-5' })).body.error, '要填 API Key');
    assert.equal((await env.post('models', { name: 'a b', provider: 'anthropic', model: 'x', apiKey: 'k' })).status, 400);
    assert.equal((await env.post('models', { name: 'fast', provider: 'other', model: 'x', apiKey: 'k' })).status, 400);
    view = (await env.post('models', { name: 'fast', provider: 'anthropic', model: 'claude-haiku-4-5', apiKey: 'sk-fast' })).body;
    assert.deepEqual(view.models.map(item => item.name), ['gpt-6.2-sol', 'fast']);
    assert.equal((await env.post('models', { name: 'fast', provider: 'anthropic', model: 'y', apiKey: 'k' })).body.error, '已经有叫这个名字的模型');
    view = (await env.put('model-uses', { translate: 'fast', titles: 'fast' })).body;
    assert.deepEqual([view.uses.translate.chosen, view.uses.titles.chosen, view.uses.lead.chosen], ['fast', 'fast', '']);
    assert.equal(systemLLM(env.workspace, 'translate').model, 'claude-haiku-4-5');
    assert.equal(systemLLM(env.workspace, 'lead').model, 'gpt-6.2-sol');
    assert.equal((await env.put('model-uses', { lead: 'nope' })).body.error, '没有这个模型：nope');

    // 领航's own pick, the same one the phone makes; its view lists what may be picked.
    const lead = (await env.put('lead/model', { model: 'fast' })).body;
    assert.deepEqual([lead.chosen, lead.names, lead.model, lead.configured], ['fast', ['gpt-6.2-sol', 'fast'], 'claude-haiku-4-5', true]);
    // 思考量 goes the same way (the phone may set it too): low until picked, kept, and nothing else is taken for it.
    assert.equal(lead.thinking, 'low');
    assert.equal((await env.put('lead/model', { thinking: 'medium' })).body.thinking, 'medium');
    assert.deepEqual([(await env.get('lead')).body.thinking, (await env.get('lead')).body.chosen], ['medium', 'fast']);
    assert.deepEqual((r => [r.status, r.body.error])(await env.put('lead/model', { thinking: 'loud' })), [400, '思考量只能是 关、低、中、高']);
    // Both in one call, one of them wrong: neither is kept.
    assert.equal((await env.put('lead/model', { thinking: 'off', model: 'nope' })).body.error, '没有这个模型：nope');
    assert.equal((await env.put('lead/model', { thinking: 'loud', model: '' })).status, 400);
    assert.deepEqual((view => [view.thinking, view.chosen, view.thinkingLevels.map(level => level.id + level.label).join(' ')])((await env.get('lead')).body), ['medium', 'fast', 'off关 low低 medium中 high高']);
    assert.equal((await env.put('lead/model', {})).status, 400);
    // The daily cap goes the same way (the phone may set it too): none until set, kept, and a wrong one changes nothing else.
    assert.equal((await env.get('lead')).body.spend.cap, 0);
    assert.equal((await env.put('lead/model', { spendCap: 5 })).body.spend.cap, 5);
    assert.deepEqual((r => [r.status, r.body.error])(await env.put('lead/model', { spendCap: -1, thinking: 'off' })), [400, '每天的花费上限填 0 到 10000 之间的美元数，0 是不设上限']);
    assert.deepEqual((view => [view.spend.cap, view.thinking])((await env.get('lead')).body), [5, 'medium']);
    assert.equal((await env.put('lead/model', { spendCap: 0 })).body.spend.cap, 0);
    // 巡查 and 简报时间 go the same way: on and 09:00 until set; a wrong one changes nothing, also not what came with it.
    assert.deepEqual((view => [view.patrol, view.briefAt])((await env.get('lead')).body), [true, '09:00']);
    assert.deepEqual((view => [view.patrol, view.briefAt])((await env.put('lead/model', { patrol: false, briefAt: '7:30' })).body), [false, '07:30']);
    assert.deepEqual((r => [r.status, r.body.error])(await env.put('lead/model', { briefAt: '25:00', patrol: true })), [400, '简报时间写成 09:00 这样的时间；留空就是不发']);
    assert.equal((await env.put('lead/model', { patrol: 'yes', briefAt: '' })).status, 400);
    assert.deepEqual((view => [view.patrol, view.briefAt])((await env.get('lead')).body), [false, '07:30']);
    assert.equal((await env.put('lead/model', { briefAt: '' })).body.briefAt, '');
    // What it said unasked is listed for both Apps to notify of; nothing yet.
    assert.deepEqual((await env.get('conversations/changes')).body.leadNotices, []);

    // Edited with the key left as shown: the key stays. Renamed: the uses follow.
    view = (await env.put('models/fast', { name: 'quick', provider: 'anthropic', model: 'claude-haiku-4-5', apiKey: '••••••••', proxy: 'http://127.0.0.1:1' })).body;
    assert.deepEqual([view.uses.translate.chosen, view.uses.titles.chosen, view.uses.lead.chosen], ['quick', 'quick', 'quick']);
    assert.deepEqual([systemLLM(env.workspace, 'translate').apiKey, systemLLM(env.workspace, 'translate').proxy], ['sk-fast', 'http://127.0.0.1:1']);

    // In use, a model is not removed; once no use names it, it is.
    assert.equal((await env.del('models/quick')).body.error, '领航、翻译、对话标题正在用它，先给它们换一个');
    await env.put('model-uses', { lead: '', translate: '', titles: 'gpt-6.2-sol' });
    view = (await env.del('models/quick')).body;
    assert.deepEqual(view.models.map(item => item.name), ['gpt-6.2-sol']);

    // A name that is no longer there (the file edited by hand) is said, never swapped for another model.
    writeFileSync(join(env.workspace, 'config.conf'), readFileSync(join(env.workspace, 'config.conf'), 'utf8') + 'LEAD_MODEL=gone\n');
    const gone = systemLLM(env.workspace, 'lead');
    assert.deepEqual([gone.apiKey, gone.problem], ['', '领航选的模型「gone」已经删了，到 设置 → 模型 里换一个']);
    assert.equal((await env.get('lead')).body.configured, false);
    assert.equal((await env.put('lead/settings', { enabled: true })).body.error, gone.problem);
    assert.deepEqual((await env.get('models')).body.uses.lead, { chosen: 'gone', missing: true });
  } finally { await env.close(); }
});
