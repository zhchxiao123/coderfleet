// What 领航 costs, and what holds it back: every run of its model says what it used (lead-engine.ts `Usage`: all its requests, a
// compaction's too, priced by pi's catalog or not at all); the runs add up by the user's day and by task (lead-spend.ts); at the
// daily cap only the user's own words are answered, the rest waits; and a task advances by itself for as many rounds as its
// budget has, then one card asks whether to go on.
// The engine is run on a stand-in model that says how many tokens each request used; 领航 itself on the in-memory backend
// (lead-world.mjs), whose model counts one token in and one out per request.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { until } from './helpers.mjs';
import { rig } from './lead-world.mjs';
import { catalogPrice, classifyRequestUsage, priced, run } from '../dist/lead-engine.js';
import { LeadSpend, SPEND_DAYS, localDay, spendCapOf, tokenBreakdownText, tokenText, usageStatusOf, usageSummary, usdText } from '../dist/lead-spend.js';
import { BUDGET_MORE, BUDGET_STOP } from '../dist/lead.js';
import { TASK_BUDGET } from '../dist/lead-progress.js';
import { deviceAllowed } from '../dist/server.js';
import { systemTimeZone } from '../dist/timezone.js';

const sdk = await import(new URL('../dist/vendor/pi/index.js', import.meta.url).href);
const scratch = () => mkdtempSync(join(tmpdir(), 'lead-spend-'));
/** A model pi's catalog prices (Anthropic's own listing), and that price per million tokens. */
const PRICED = 'claude-sonnet-4-5';
const price = (await sdk.ModelRuntime.create({ authPath: join(scratch(), 'auth.json'), modelsPath: null })).getModels().find(item => item.id === PRICED && item.provider === 'anthropic').cost;
const costOf = used => (used.input * price.input + used.output * price.output + (used.cacheRead ?? 0) * price.cacheRead + (used.cacheWrite ?? 0) * price.cacheWrite) / 1e6;
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + ' ≈ ' + expected);

/**
 * A stand-in for Anthropic's API that says what each request used. `script(body, n)` answers the n-th request with
 * { text } or { calls: [[name, input]] }, and `usage` as the API reports it; a request without tools is a compaction's.
 */
function meteredModel(script) {
  const requests = [];
  const server = createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', async () => {
      const body = JSON.parse(raw);
      requests.push(body);
      const said = await script(body, requests.length);
      if (said.status) { response.writeHead(said.status, { 'content-type': 'application/json' }); response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'refused' } })); return; }
      const content = said.calls ? said.calls.map(([name, input], index) => ({ type: 'tool_use', id: 'call-' + requests.length + '-' + index, name, input })) : [{ type: 'text', text: said.text }];
      const stop_reason = said.calls ? 'tool_use' : 'end_turn';
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type, data) => response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
      const startUsage = said.usage === null ? {} : { usage: { ...said.usage, output_tokens: 0 } };
      send('message_start', { message: { id: 'msg-' + requests.length, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, ...startUsage } });
      for (const [index, block] of content.entries()) {
        if (block.type === 'text') { send('content_block_start', { index, content_block: { type: 'text', text: '' } }); send('content_block_delta', { index, delta: { type: 'text_delta', text: block.text } }); }
        else { send('content_block_start', { index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }); send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }); }
        send('content_block_stop', { index });
      }
      const deltaUsage = said.usage && said.usage.output_tokens !== undefined ? { usage: { output_tokens: said.usage.output_tokens } } : {};
      send('message_delta', { delta: { stop_reason }, ...deltaUsage });
      send('message_stop', {});
      response.end();
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ requests, port: server.address().port, close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }) })));
}
const look = { name: 'look', description: '看一眼', parameters: { type: 'object', properties: {} } };
const engine = (model, id, extra = {}) => {
  const root = scratch();
  return { llm: { name: 'x', provider: 'anthropic', apiKey: 'sk-ant-test', model: id, baseUrl: 'http://127.0.0.1:' + model.port, proxy: '', problem: '' },
    directory: join(root, 'engine'), system: '你是领航。', prompt: '看两眼再说', tools: [look], call: async () => ({ output: '看了' }), limitMs: 30_000, ...extra };
};

// ── The engine: what a run used ──────────────────────

test('a run says what all its requests used together, and what that costs by the catalog\'s price', { timeout: 60_000 }, async () => {
  const steps = [
    { calls: [['look', {}]], usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 } },
    { calls: [['look', {}]], usage: { input_tokens: 200, output_tokens: 20 } },
    { text: '好了', usage: { input_tokens: 300, output_tokens: 30 } },
  ];
  const model = await meteredModel((_body, n) => steps[n - 1]);
  try {
    let told;
    const result = await run(engine(model, PRICED, { onUsage: usage => { told = usage; } }));
    assert.equal(result.text, '好了');
    const { cost, ...counted } = result.usage;
    assert.deepEqual(counted, { requests: 3, input: 600, output: 60, cacheRead: 1000, cacheWrite: 200, completeness: 'complete', missingRequests: 0, partialRequests: 0 });
    near(cost, costOf({ input: 600, output: 60, cacheRead: 1000, cacheWrite: 200 }));
    // The same is said through the callback: once, when the run is over.
    assert.deepEqual(told, result.usage);
  } finally { await model.close(); }
});

test('a compaction\'s request is counted with the run\'s own', { timeout: 60_000 }, async () => {
  const compactions = [];
  const model = await meteredModel((body, n) => {
    // (Without tools: pi asking for the summary of what it is about to drop.)
    if (!body.tools?.length) { compactions.push(n); return { text: '## Goal\n看两眼', usage: { input_tokens: 700, output_tokens: 50 } }; }
    if (n === 1) return { calls: [['look', {}]], usage: { input_tokens: 100, output_tokens: 10 } };
    // Nearly the whole context window used: pi compacts before it goes on.
    if (n === 2) return { calls: [['look', {}]], usage: { input_tokens: 199_000, output_tokens: 20 } };
    return { text: '好了', usage: { input_tokens: 300, output_tokens: 30 } };
  });
  try {
    const root = scratch();
    const { usage } = await run(engine(model, PRICED, { session: join(root, 'kept'), call: async () => ({ output: 'x'.repeat(200_000) }) }));
    assert.equal(compactions.length, 1, 'the run was compacted once');
    const { cost, ...counted } = usage;
    assert.deepEqual(counted, { requests: 4, input: 100 + 199_000 + 700 + 300, output: 10 + 20 + 50 + 30, cacheRead: 0, cacheWrite: 0, completeness: 'complete', missingRequests: 0, partialRequests: 0 });
    near(cost, costOf({ input: 200_100, output: 110 }));
  } finally { await model.close(); }
});

test('a model the catalog does not price has tokens and no amount; a run that fails or is stopped still says what it used', { timeout: 60_000 }, async () => {
  const model = await meteredModel(body => body.messages.length <= 1 ? { calls: [['look', {}]], usage: { input_tokens: 100, output_tokens: 10 } } : { text: '好了', usage: { input_tokens: 200, output_tokens: 20 } });
  try {
    const { usage } = await run(engine(model, 'never-heard-of'));
    assert.deepEqual(usage, { requests: 2, input: 300, output: 30, cacheRead: 0, cacheWrite: 0, cost: null, completeness: 'complete', missingRequests: 0, partialRequests: 0 });
    // Stopped after its first request: that one is said.
    const halt = new AbortController();
    let told;
    await assert.rejects(run(engine(model, PRICED, { signal: halt.signal, onUsage: usage_ => { told = usage_; }, call: async () => { halt.abort(); return { output: '看了' }; } })), /停下了/);
    assert.equal(told.requests >= 1, true);
    assert.equal(told.input >= 100, true);
    assert.equal(typeof told.cost, 'number');
  } finally { await model.close(); }
  // A request the service refuses: the run fails, and says it used nothing that is billed.
  const refusing = await meteredModel(() => ({ status: 400 }));
  try {
    let told;
    await assert.rejects(run(engine(refusing, PRICED, { onUsage: usage => { told = usage; } })), /请求系统模型失败/);
    assert.deepEqual([told.input, told.output, told.cost], [0, 0, 0]);
  } finally { await refusing.close(); }
});

test('the price is the catalog\'s for that model id: the interface\'s own service first, else one every service agrees on, never a guess', async () => {
  const cost = (input, output) => ({ input, output, cacheRead: 0, cacheWrite: 0 });
  const models = [
    { id: 'a', provider: 'reseller', cost: cost(1, 2) }, { id: 'a', provider: 'anthropic', cost: cost(3, 15) },
    { id: 'b', provider: 'one', cost: cost(1, 2) }, { id: 'b', provider: 'two', cost: cost(1, 2) }, { id: 'b', provider: 'plan', cost: cost(0, 0) },
    { id: 'c', provider: 'one', cost: cost(1, 2) }, { id: 'c', provider: 'two', cost: cost(2, 4) },
    { id: 'd', provider: 'plan', cost: cost(0, 0) },
  ];
  assert.deepEqual(catalogPrice(models, 'anthropic', 'a'), cost(3, 15));
  assert.deepEqual(catalogPrice(models, 'openai', 'b'), cost(1, 2), 'one price everywhere it is priced');
  assert.equal(catalogPrice(models, 'openai', 'c'), undefined, 'services disagree');
  assert.equal(catalogPrice(models, 'openai', 'd'), undefined, 'listed without a price');
  assert.equal(catalogPrice(models, 'openai', 'e'), undefined);
  const directory = join(scratch(), 'engine');
  assert.equal(await priced({ provider: 'anthropic', model: PRICED }, directory), true);
  assert.equal(await priced({ provider: 'anthropic', model: 'never-heard-of' }, directory), false);
});

// ── The records ──────────────────────────────────────

const used = (cost, extra = {}) => ({ requests: 2, input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, cost, ...extra });

test('runs add up by the user\'s day, in their time zone, and by task; an unpriced run adds tokens and is counted as such', () => {
  const directory = join(scratch(), 'lead');
  let zone = 'Asia/Shanghai';
  const spend = new LeadSpend(directory, () => zone);
  // 23:30 and 00:30 in Shanghai are two days there, and the same day in UTC.
  const late = new Date('2026-12-14T15:30:00Z');
  const early = new Date('2026-12-14T16:30:00Z');
  assert.deepEqual([localDay(late, zone), localDay(early, zone), localDay(early, 'UTC')], ['2026-12-14', '2026-12-15', '2026-12-14']);
  spend.add(used(0.25), 't1', late);
  spend.add(used(null), 't1', late);
  spend.add(used(0.5), '', early);
  assert.deepEqual(spend.day(late), { runs: 2, requests: 4, input: 2000, output: 200, cacheRead: 0, cacheWrite: 0, usd: 0.25, unpriced: 1, usageMissing: 0, usagePartial: 0, day: '2026-12-14' });
  assert.deepEqual([spend.day(early).day, spend.day(early).usd, spend.day(early).runs], ['2026-12-15', 0.5, 1]);
  // The day has turned: nothing is spent yet on the new one.
  assert.deepEqual([spend.day(new Date('2026-12-15T16:30:00Z')).usd, spend.day(new Date('2026-12-15T16:30:00Z')).runs], [0, 0]);
  assert.deepEqual(spend.task('t1'), { runs: 2, requests: 4, input: 2000, output: 200, cacheRead: 0, cacheWrite: 0, usd: 0.25, unpriced: 1, usageMissing: 0, usagePartial: 0 });
  assert.equal(spend.task('none'), undefined);
  // In another zone the same moments are another day's.
  zone = 'UTC';
  assert.equal(spend.day(early).usd, 0.25);
  // Read again from the file (a restart): the same.
  assert.deepEqual(new LeadSpend(directory, () => 'Asia/Shanghai').day(late).usd, 0.25);
  assert.equal(readFileSync(join(directory, 'spend.json'), 'utf8').includes('"2026-12-15"'), true);
});

test('the latest days are kept, older ones and the tasks last run on them go; the cap is said once a day', () => {
  const directory = join(scratch(), 'lead');
  const spend = new LeadSpend(directory, () => 'UTC');
  const day = n => new Date(Date.UTC(2026, 0, 1 + n, 12));
  for (let n = 0; n < SPEND_DAYS + 5; n += 1) spend.add(used(0.01), n === 0 ? 'old' : n === SPEND_DAYS + 4 ? 'new' : '', day(n));
  const kept = Object.keys(JSON.parse(readFileSync(join(directory, 'spend.json'), 'utf8')).days).sort();
  assert.equal(kept.length, SPEND_DAYS);
  assert.equal(kept[0], localDay(day(5), 'UTC'));
  assert.equal(spend.task('old'), undefined);
  assert.equal(spend.task('new').runs, 1);
  assert.deepEqual([spend.tell(day(70)), spend.tell(day(70)), new LeadSpend(directory, () => 'UTC').tell(day(70)), spend.tell(day(71))], [true, false, false, true]);
  // A file that is not what was written here is counted from nothing, never thrown on.
  writeFileSync(join(directory, 'spend.json'), '{"days":{"2026-03-01":{"usd":"x","runs":-1},"nonsense":{}},"tasks":[');
  assert.equal(new LeadSpend(directory, () => 'UTC').day(day(70)).usd, 0);
  // (What could not be read is kept aside, not written over.)
  assert.equal(readFileSync(join(directory, 'spend.json.unreadable'), 'utf8').endsWith('"tasks":['), true);
  writeFileSync(join(directory, 'spend.json'), '{"days":{"2026-03-12":{"usd":"x","runs":-1,"input":7},"nonsense":{"usd":1}},"tasks":{"t":{"usd":1}}}');
  const read = new LeadSpend(directory, () => 'UTC');
  assert.deepEqual([read.day(day(70)).usd, read.day(day(70)).runs, read.day(day(70)).input, read.task('t')], [0, 0, 7, undefined]);
});

test('two writers adding at once lose nothing: each adds to what the file holds then', () => {
  const directory = join(scratch(), 'lead');
  const [one, two] = [new LeadSpend(directory, () => 'UTC'), new LeadSpend(directory, () => 'UTC')];
  const at = new Date('2026-12-14T12:00:00Z');
  for (let n = 0; n < 10; n += 1) { one.add(used(0.01), 'a', at); two.add(used(0.01), 'b', at); }
  const fresh = new LeadSpend(directory, () => 'UTC');
  assert.equal(fresh.day(at).runs, 20);
  near(fresh.day(at).usd, 0.2);
  assert.deepEqual([fresh.task('a').runs, fresh.task('b').runs], [10, 10]);
});

test('amounts, token counts and the cap as they are shown and taken', () => {
  assert.deepEqual([0, 0.00001, 0.0031, 0.005, 0.42, 12.345].map(usdText), ['$0', '不到 $0.0001', '$0.0031', '$0.005', '$0.42', '$12.35']);
  assert.deepEqual([820, 12_000, 123_456, 3_400_000].map(tokenText), ['820', '1.2 万', '12.3 万', '340 万']);
  assert.deepEqual([0, 5, '2.5', ' $3 ', 0.004].map(spendCapOf), [0, 5, 2.5, 3, 0]);
  for (const wrong of [-1, 'abc', '', null, undefined, 1e9, NaN]) assert.throws(() => spendCapOf(wrong), /每天的花费上限/);
});

// ── 领航: the day's account and the cap ───────────────

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const ago = ms => new Date(Date.now() - ms).toISOString();
const ended = (w, c, extra = {}) => w.turn(c, { status: 'done', answer: '查完了，要我接着改吗？', ...extra, createdAt: ago(1000), finishedAt: ago(0) });
const idle = lead => until(() => lead.view().working, value => value === null, 'idle');
const replies = lead => lead.view().items.filter(item => item.type === 'lead').map(item => item.text);
const notes = lead => lead.view().items.filter(item => item.type === 'note').map(item => item.text);
const today = (r) => localDay(new Date(), r?.host?.timeZone?.() ?? 'UTC');
const spendFile = r => JSON.parse(readFileSync(join(r.directory, 'lead', 'spend.json'), 'utf8'));
/** The model the stand-in backend names, as one the catalog prices: each of its requests is one token in and one out. */
const pricedModel = r => { const llm = r.host.llm(); r.host.llm = () => ({ ...llm, model: PRICED }); };
const perRequest = costOf({ input: 1, output: 1 });
/** What was spent before the backend started: today's amount so far. */
const spentToday = (r, usd) => { mkdirSync(join(r.directory, 'lead'), { recursive: true }); writeFileSync(join(r.directory, 'lead', 'spend.json'), JSON.stringify({ days: { [today(r)]: { runs: 9, requests: 9, input: 9, output: 9, usd } }, tasks: {} })); };

test('each run of 领航 is put on the day\'s account and on its task\'s; both Apps are told the day in a line', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    pricedModel(r);
    r.seed(null, on);
    const lead = r.lead();
    assert.equal(lead.view().spend.said, '今天还没有花费');
    assert.equal(lead.view().spend.cap, 0);
    const c = r.w.conv('登录页改版');
    const task = lead.taskLinks().get(c.id).taskId;
    r.w.script = ({ event, said }) => said ? '在' : event ? [['nothing', {}]] : '没事';
    lead.say('在吗');
    await idle(lead);
    ended(r.w, c);
    await r.settle(lead);
    const file = spendFile(r);
    const day = file.days[today(r)];
    // (The words, what stopped in the conversation, and the task's overall check that came by itself after it.)
    assert.equal(day.runs, 3);
    const requests = r.llm.requests.length + r.checks.length;
    assert.equal(day.requests, requests);
    near(day.usd, perRequest * requests);
    assert.equal(day.unpriced, 0);
    // The runs on what stopped in the task's conversation and on the task are the task's; the user's words to 领航 itself are nobody's.
    assert.deepEqual(Object.keys(file.tasks), [task]);
    assert.equal(file.tasks[task].runs, 2);
    const view = lead.view();
    assert.equal(view.spend.said, '今天花了 ' + usdText(day.usd) + '（3 次）');
    assert.deepEqual([view.spend.runs, view.spend.capped, view.spend.priced, view.spend.note], [3, false, true, '']);
    assert.equal(view.board.tasks.find(item => item.id === task).cost, usdText(file.tasks[task].usd));
    // After a restart the day goes on from the file.
    assert.equal(r.lead().view().spend.runs, 3);
  } finally { await r.close(); }
});

test('a model without a price: tokens are counted, the amount is said to be unknown, and the cap cannot hold it', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    r.seed(null, { ...on, spendCap: 0.01 });
    const lead = r.lead();
    const c = r.w.conv('登录页改版');
    r.w.script = ({ event, said }) => said ? '在' : event ? [['nothing', {}]] : '没事';
    lead.say('在吗');
    await idle(lead);
    const view = lead.view();
    assert.match(view.spend.said, /^今天用了 \d+ token（1 次），金额未知$/);
    assert.deepEqual([view.spend.usd, view.spend.unpriced, view.spend.priced, view.spend.capped], [0, 1, false, false]);
    assert.match(view.spend.note, /查不到价格.*上限管不到它/);
    // Nothing is held back: what stops in a conversation is still read.
    assert.equal(lead.mayAdvance(), true);
    const before = r.llm.requests.length;
    ended(r.w, c);
    await r.settle(lead);
    assert.equal(r.llm.requests.length, before + 1);
    assert.deepEqual(notes(lead), []);
  } finally { await r.close(); }
});

test('the price of the model is looked up for the settings before any run: a model without one is said so at once', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    assert.equal(lead.view().spend.priced, null);
    await until(() => lead.view().spend.priced, value => value === false, 'the price looked up');
    assert.match(lead.view().spend.note, /查不到价格/);
    pricedModel(r);
    await until(() => lead.view().spend.priced, value => value === true, 'the other model\'s price looked up');
    assert.equal(lead.view().spend.note, '');
  } finally { await r.close(); }
});

test('at the daily cap the user is still answered, what stops in conversations waits and is taken up when the cap is raised; the user is told once', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    pricedModel(r);
    r.seed(null, { ...on, spendCap: 5 });
    // One request short of the cap.
    spentToday(r, 5 - perRequest / 2);
    const lead = r.lead();
    const c = r.w.conv('登录页改版');
    r.w.script = ({ event, said, results }) => results ? '' : said ? '在，听着呢' : event ? [['reply', { conversation: c.id, text: '接着改', reason: '只读，接着办' }]] : '没事';
    assert.equal(lead.mayAdvance(), true);
    lead.say('在吗');
    await idle(lead);
    // That run took the day over the cap.
    assert.equal(lead.mayAdvance(), false);
    assert.equal(lead.view().spend.capped, true);
    assert.match(lead.view().spend.note, /今天到上限了/);
    const said = () => notes(lead).filter(text => /今天的花费到上限了/.test(text));
    await until(said, value => value.length === 1, 'the user is told');
    assert.match(said()[0], /上限 \$5/);
    assert.match(said()[0], /把「每天的花费上限」调高/);
    // A turn ends in a conversation it follows: nothing is put to the model, however often it looks.
    ended(r.w, c);
    const before = r.llm.requests.length;
    await r.scans(lead, 30);
    assert.equal(r.llm.requests.length, before);
    assert.equal(r.w.counts.send, 0);
    assert.equal(r.state().handled.length, 0, 'the event is not dropped: it was not handled');
    // The user's own words are answered all the same.
    lead.say('还在吗');
    await until(() => replies(lead), value => value.filter(text => text === '在，听着呢').length === 2, 'the second answer');
    assert.equal(r.w.counts.send, 0);
    assert.equal(said().length, 1, 'told once');
    // After a restart the event waits again, and the user is not told again.
    const restarted = r.lead();
    await r.scans(restarted, 10);
    assert.equal(r.w.counts.send, 0);
    assert.equal(notes(restarted).filter(text => /今天的花费到上限了/.test(text)).length, 1);
    // A cap that is not one is refused, and changes nothing.
    assert.throws(() => restarted.setSpendCap('很多'), /每天的花费上限/);
    assert.equal(restarted.view().spend.cap, 5);
    // Raised: what waited is taken up at once.
    restarted.setSpendCap(6);
    await until(() => r.w.counts.send, value => value === 1, 'the event taken up');
    await idle(restarted);
    assert.deepEqual([restarted.view().spend.cap, restarted.view().spend.capped, restarted.mayAdvance()], [6, false, true]);
    assert.equal(r.state().spendCap, 6);
  } finally { await r.close(); }
});

test('when the user\'s day turns, what waited for the cap is taken up, and the new day starts from nothing', { timeout: 60_000 }, async t => {
  const r = await rig({ delegated: true });
  // The backend's clock is in the user's zone here; a day later is the next day there.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    pricedModel(r);
    r.seed(null, { ...on, spendCap: 5 });
    spentToday(r, 5);
    const lead = r.lead();
    const c = r.w.conv('登录页改版');
    r.w.script = ({ event, results }) => results ? '' : event ? [['reply', { conversation: c.id, text: '接着改', reason: '只读，接着办' }]] : '没事';
    ended(r.w, c);
    await r.scans(lead, 20);
    assert.equal(r.llm.requests.length, 0);
    assert.equal(lead.mayAdvance(), false);
    t.mock.timers.setTime(Date.now() + 86_400_000);
    assert.equal(lead.mayAdvance(), true);
    lead.scan();
    await until(() => r.w.counts.send, value => value === 1, 'the event taken up the next day');
    await idle(lead);
    assert.equal(lead.view().spend.runs, 1);
    assert.equal(lead.view().spend.capped, false);
  } finally { t.mock.timers.reset(); await r.close(); }
});

test('two runs that end at the same moment both leave their record', { timeout: 60_000 }, async () => {
  const r = await rig();
  const waiting = [];
  try {
    pricedModel(r);
    r.seed(null, on);
    const lead = r.lead();
    const one = r.w.conv('登录页改版');
    const two = r.w.conv('账单导出');
    lead.setFollow(one.id, true);
    lead.setFollow(two.id, true);
    ended(r.w, one);
    ended(r.w, two);
    // Both answers are held back, then let go together.
    r.w.script = ({ event }) => event ? new Promise(resolve => waiting.push(() => resolve([['nothing', {}]]))) : '没事';
    lead.scan();
    await until(() => waiting.length, value => value === 2, 'both events with the model');
    for (const release of waiting.splice(0)) release();
    await idle(lead);
    const file = spendFile(r);
    // (Each task's overall check came by itself after its run: one more run each, one request.)
    assert.equal(file.days[today(r)].runs, 4);
    assert.deepEqual(Object.values(file.tasks).map(task => task.runs), [2, 2]);
    assert.deepEqual(Object.keys(file.tasks).sort(), [lead.taskLinks().get(one.id).taskId, lead.taskLinks().get(two.id).taskId].sort());
    near(file.days[today(r)].usd, perRequest * 4);
  } finally { for (const release of waiting) release(); await r.close(); }
});

// ── 领航: a task's budget ─────────────────────────────

test('a task advances by itself for as many rounds as its budget; then what stops there waits, one card asks, and yes gives another budget\'s worth', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('登录页改版');
    const id = lead.taskLinks().get(c.id).taskId;
    const task = () => lead.view().board.tasks.find(item => item.id === id);
    assert.deepEqual([task().budget, task().rounds, task().spent], [TASK_BUDGET, 0, false]);
    // The user sets the task's budget on the task.
    assert.throws(() => lead.boardAction({ action: 'budget', id, budget: 0 }), /预算填 1 到/);
    assert.throws(() => lead.boardAction({ action: 'budget', id, budget: 2.5 }), /预算填 1 到/);
    lead.boardAction({ action: 'budget', id, budget: 2 });
    r.w.script = ({ event, said, results }) => results ? '' : said ? '在，听着呢' : /这一轮结束了/.test(event) ? [['reply', { conversation: c.id, text: '接着改', reason: '只读，接着办' }]] : [['nothing', {}]];
    const finish = () => { const turn = r.w.turns[c.id].at(-1); turn.status = c.status = 'done'; turn.answer = '查完了，要我接着改吗？'; turn.finishedAt = c.last.finishedAt = ago(0); };
    // Two turns end, each answered by 领航 itself: two rounds.
    ended(r.w, c);
    await r.settle(lead);
    finish();
    await r.settle(lead);
    assert.deepEqual([r.w.counts.send, task().rounds, task().spent], [2, 2, true]);
    // A run that only reads and finds nothing to do would take none; this one cannot even start: the budget is used up.
    finish();
    const before = r.llm.requests.length;
    await r.scans(lead, 30);
    assert.equal(r.llm.requests.length, before, 'nothing is put to the model');
    assert.equal(r.w.counts.send, 2);
    const cards = () => lead.view().items.filter(item => item.type === 'ask' && item.kind === 'budget');
    assert.equal(cards().length, 1, 'asked once, however often it looks');
    const [card] = cards();
    assert.deepEqual([card.taskId, card.conversationId, card.options, card.free], [id, '', ['仅核对一次', BUDGET_MORE, BUDGET_STOP], false]);
    assert.match(card.title, /自动推进用完了/);
    assert.match(card.asked, /推进了 2 轮/);
    assert.equal(lead.view().waiting, 1);
    // The user's own words in the task are answered all the same, and take no round.
    lead.say('在吗', [], { taskId: id });
    await until(() => replies(lead), value => value.includes('在，听着呢'), 'the answer in the task');
    assert.equal(task().rounds, 2);
    // 领航 cannot give itself more: only the user, on the card.
    await assert.rejects(lead.answerAsk(card.id, { answer: BUDGET_MORE }, 'lead'), /用户本人/);
    await assert.rejects(lead.answerAsk(card.id, { answer: '随便' }), /只能选/);
    // Yes: another budget's worth, and what waited is taken up.
    await lead.answerAsk(card.id, { answer: BUDGET_MORE });
    await until(() => r.w.counts.send, value => value === 3, 'the event taken up');
    await idle(lead);
    assert.deepEqual([task().budget, task().rounds, task().spent], [2 + TASK_BUDGET, 3, false]);
    assert.equal(cards()[0].resolved.answer, BUDGET_MORE);
    assert.match(task().history.map(entry => entry.text).join('\n'), /你同意再推进 12 轮/);
  } finally { await r.close(); }
});

test('先停下 on the budget card pauses the task; a budget raised on the task answers the card', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    r.seed(null, on);
    const lead = r.lead();
    const c = r.w.conv('登录页改版');
    const id = lead.taskLinks().get(c.id).taskId;
    const task = () => lead.view().board.tasks.find(item => item.id === id);
    const cards = () => lead.view().items.filter(item => item.type === 'ask' && item.kind === 'budget');
    const finish = () => { const turn = r.w.turns[c.id].at(-1); turn.status = c.status = 'done'; turn.answer = '查完了，要我接着改吗？'; turn.finishedAt = c.last.finishedAt = ago(0); };
    lead.boardAction({ action: 'budget', id, budget: 1 });
    r.w.script = ({ event, results }) => results ? '' : /这一轮结束了/.test(event) ? [['reply', { conversation: c.id, text: '接着改', reason: '只读，接着办' }]] : [['nothing', {}]];
    ended(r.w, c);
    await r.settle(lead);
    finish();
    await r.scans(lead, 20);
    assert.equal(cards().length, 1);
    // Raised on the task: the card is answered by that, and the turn that waited is taken up.
    lead.boardAction({ action: 'budget', id, budget: 2 });
    assert.equal(cards()[0].resolved.by, 'elsewhere');
    await until(() => r.w.counts.send, value => value === 2, 'the event taken up');
    await idle(lead);
    assert.deepEqual([task().budget, task().rounds], [2, 2]);
    // Used up again: a new card; 先停下 pauses the task, and nothing more is asked or done there.
    finish();
    await r.scans(lead, 20);
    const open = cards().filter(card => !card.resolved);
    assert.equal(open.length, 1);
    await lead.answerAsk(open[0].id, { answer: BUDGET_STOP });
    assert.equal(task().paused, true);
    assert.match(task().history[0].text, /暂停自动推进/);
    const before = r.llm.requests.length;
    await r.scans(lead, 20);
    assert.deepEqual([r.llm.requests.length, r.w.counts.send, cards().filter(card => !card.resolved).length], [before, 2, 0]);
  } finally { await r.close(); }
});

test('what an older version kept still loads: a task\'s counted follow-ups are its rounds, a state without a cap has none', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, { ...on, grants: [], thinking: 'low' });
    mkdirSync(join(r.directory, 'lead'), { recursive: true });
    writeFileSync(join(r.directory, 'lead', 'board.json'), JSON.stringify({ channels: [], tasks: [
      { id: 'old', channel: 'project:app', title: '旧任务', goal: '旧任务', project: 'app', conversations: [], state: 'active', pinned: false, updated: past, history: [],
        attempts: [{ turn: 't1', retry: true }, { turn: 't2', retry: false }, { turn: 't3', retry: false }] },
    ] }));
    const lead = r.lead();
    const [task] = lead.view().board.tasks;
    assert.deepEqual([task.rounds, task.budget, task.spent, 'attempts' in task], [3, TASK_BUDGET, false, false]);
    assert.deepEqual([lead.view().spend.cap, lead.mayAdvance()], [0, true]);
    // Written again without the old list.
    lead.boardAction({ action: 'budget', id: 'old', budget: 20 });
    const kept = JSON.parse(readFileSync(join(r.directory, 'lead', 'board.json'), 'utf8')).tasks[0];
    assert.deepEqual([kept.rounds, kept.budget, kept.retried, kept.attempts], [3, 20, true, undefined]);
  } finally { await r.close(); }
});

test('the phone may set the cap and a task\'s budget, as it may pick the model', () => {
  assert.equal(deviceAllowed('PUT', 'lead/model'), true);
  assert.equal(deviceAllowed('POST', 'lead/board'), true);
});

test('budget offers a version-bound evidence check with no further execution, even when it reports a gap', async t=>{
  const r=await rig({delegated:true}); t.after(r.close);
  r.seed(null,on);
  const lead=r.lead(), c=r.w.conv('更新 PR #511');
  const id=lead.taskLinks().get(c.id).taskId;
  lead.boardAction({action:'budget',id,budget:1});
  r.w.script=({event,results})=>results?'':/这一轮结束了/.test(event)?[['reply',{conversation:c.id,text:'检查版本',reason:'缺少证据'}]]:[['nothing',{}]];
  ended(r.w,c);
  await r.settle(lead);
  const turn=r.w.turns[c.id].at(-1);
  turn.status=c.status='done';turn.answer='执行对话报告已更新 PR #511';
  turn.finishedAt=c.last.finishedAt=ago(0);
  await r.scans(lead,15);
  const card=lead.view().items.find(i=>i.kind==='budget');
  assert.match(card.asked,/已更新 PR #511/);
  assert.ok(card.options.includes('仅核对一次'));
  r.w.check=[['assess_task',{verdict:'gap',summary:'缺少远端记录',evidence:'仅有对话转述',next:'重新推送',conversation:c.id}]];
  await lead.answerAsk(card.id,{answer:'仅核对一次'});
  await r.scans(lead,15);
  const task=lead.view().board.tasks.find(t=>t.id===id);
  assert.deepEqual([task.assessment?.verdict,task.budget,task.rounds,r.w.counts.send,r.w.counts.accept],['gap',1,1,1,0]);
  assert.deepEqual(lead.view().items.filter(i=>i.type==='ask'&&!i.resolved),[]);
  assert.ok(!r.checks.at(-1).body.tools.some(tool=>['update_task','reply','start_work','bash','approve'].includes(tool.name)));
});

test('long chats retain changes of mind without billing a separate history classifier', async t => {
  const { ContextPages } = await import('../dist/lead-context.js');
  const model = await meteredModel(body => body.tools?.length
    ? { text: '收到', usage: { input_tokens: 30, output_tokens: 2 } }
    : { text: '{"transient":[1,2,3]}', usage: { input_tokens: 70, output_tokens: 8 } });
  t.after(model.close);
  const root = scratch();
  const kept = sdk.SessionManager.create(root, root);
  const words = text => '## 用户刚对你说\n' + text;
  const say = text => kept.appendMessage({role:'user', content:words(text), timestamp:Date.now()});
  const first = '排班采用伦敦时间，开门前等我点头。';
  const second = '还是用巴黎时间吧。';
  say(first);
  say(second);
  say(first);
  // Cross the old classification threshold and reopen the session twice.
  for (let i = 0; i < 102; i++) say('随便聊聊' + i);
  kept.appendMessage({role:'assistant', content:[{type:'text',text:'好'}],timestamp:Date.now(),stopReason:'stop'});
  for (const prompt of ['接着来吧', '然后呢？']) {
    const { usage } = await run(engine(model, PRICED, {session:root, pages:new ContextPages(true), prompt:words(prompt)}));
    assert.deepEqual([usage.requests, usage.input, usage.output], [1, 30, 2]);
    const snapshot = JSON.stringify(model.requests.at(-1).system);
    assert.ok(snapshot.includes(second) && snapshot.indexOf(first) > snapshot.indexOf(second));
    assert.equal(snapshot.indexOf(first), snapshot.lastIndexOf(first));
  }
  assert.equal(model.requests.length, 2);
});

test('a thousand chat turns and stale high usage never start a full-branch summary on resume', async t => {
  const { ContextPages } = await import('../dist/lead-context.js');
  const model = await meteredModel(body => body.tools?.length
    ? { text: '好', usage: { input_tokens: 70_000, output_tokens: 1 } }
    : { text: '遗漏决定的摘要', usage: { input_tokens: 70, output_tokens: 8 } });
  t.after(model.close);
  const root = scratch();
  const kept = sdk.SessionManager.create(root, root);
  const words = text => '## 用户刚对你说\n' + text;
  const send = async () => run(engine(model, PRICED, {
    session: root, pages: new ContextPages(true), prompt: words('继续吧'),
  }));
  for (let i = 0; i < 1000; i++) {
    kept.appendMessage({role:'user', content:words('记录第' + i + '阶段的情况。'.repeat(15)), timestamp:i * 2});
    kept.appendMessage({role:'assistant', content:[{type:'text',text:'进展。'.repeat(70)}],timestamp:i * 2 + 1,stopReason:'stop'});
  }
  for (let i = 0; i < 3; i++) {
    const result = await send();
    assert.equal(result.usage.requests, 1);
    assert.equal(model.requests.length, i + 1);
    assert.ok(model.requests[i].tools?.length);
    assert.ok(JSON.stringify(model.requests[i]).length < 25000);
  }
});

// ── Usage completeness, breakdown & unknown/partial handling (A1 & A2) ──

test('classifyRequestUsage distinguishes complete (including 100% cache hit), partial, missing and refused requests', () => {
  assert.equal(classifyRequestUsage({ input: 100, output: 20, cacheRead: 0, cacheWrite: 0 }, { producedOutput: true }).status, 'complete');
  assert.equal(classifyRequestUsage({ input: 0, output: 20, cacheRead: 500, cacheWrite: 0 }, { producedOutput: true }).status, 'complete');
  assert.equal(classifyRequestUsage(undefined, { producedOutput: true }).status, 'missing');
  assert.equal(classifyRequestUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, { producedOutput: true }).status, 'missing');
  assert.equal(classifyRequestUsage({ input: 0, output: 0, totalTokens: 300 }, { producedOutput: true }).status, 'missing');
  assert.equal(classifyRequestUsage({ input: 400, output: 0 }, { producedOutput: true }).status, 'partial');
  assert.equal(classifyRequestUsage({ input: 0, output: 50 }, { producedOutput: true }).status, 'partial');
  assert.equal(classifyRequestUsage({ input: 100, output: 20, totalTokens: 200 }, { producedOutput: true }).status, 'partial');
  assert.equal(classifyRequestUsage({ input: 0, output: 0 }, { producedOutput: false, failedWithoutOutput: true }).status, 'ignored');
});

test('engine marks missing and partial upstream usage explicitly without disguising unknown as zero', { timeout: 60_000 }, async () => {
  // Anthropic-style proxy returning all-zero usage on a real response
  const zeroUsageModel = await meteredModel(() => ({ text: '好了', usage: { input_tokens: 0, output_tokens: 0 } }));
  try {
    const { usage } = await run(engine(zeroUsageModel, PRICED));
    assert.deepEqual(usage, {
      requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
      cost: null, completeness: 'missing', missingRequests: 1, partialRequests: 0,
    });
  } finally { await zeroUsageModel.close(); }

  // OpenAI-compatible proxy omitting `usage` in streaming chunks completely
  const openaiNoUsage = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ id: 'cmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: '好了' }, finish_reason: null }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ id: 'cmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise(resolve => openaiNoUsage.listen(0, '127.0.0.1', resolve));
  try {
    const port = openaiNoUsage.address().port;
    const root = scratch();
    const { usage } = await run({
      llm: { name: 'x', provider: 'openai', apiKey: 'sk-test', model: 'gpt-4o', baseUrl: 'http://127.0.0.1:' + port + '/v1', proxy: '', problem: '' },
      directory: join(root, 'engine'), system: '你是领航。', prompt: '你好', tools: [], call: async () => ({ output: '' }), limitMs: 30_000,
    });
    assert.deepEqual(usage, {
      requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
      cost: null, completeness: 'missing', missingRequests: 1, partialRequests: 0,
    });
  } finally { await new Promise(done => { openaiNoUsage.closeAllConnections(); openaiNoUsage.close(done); }); }

  const partialOutputModel = await meteredModel(() => ({ text: '好了', usage: { input_tokens: 400 } }));
  try {
    const { usage } = await run(engine(partialOutputModel, PRICED));
    assert.equal(usage.completeness, 'partial');
    assert.equal(usage.input, 400);
    assert.equal(usage.output, 0);
    assert.equal(usage.partialRequests, 1);
    assert.equal(usage.missingRequests, 0);
  } finally { await partialOutputModel.close(); }

  const mixedSteps = [
    { calls: [['look', {}]], usage: { input_tokens: 150, output_tokens: 25, cache_read_input_tokens: 300 } },
    { text: '好了', usage: { input_tokens: 0, output_tokens: 0 } },
  ];
  const mixedModel = await meteredModel((_body, n) => mixedSteps[n - 1]);
  try {
    const { usage } = await run(engine(mixedModel, PRICED));
    assert.equal(usage.requests, 2);
    assert.equal(usage.completeness, 'partial');
    assert.equal(usage.missingRequests, 1);
    assert.equal(usage.partialRequests, 0);
    assert.equal(usage.input, 150);
    assert.equal(usage.output, 25);
    assert.equal(usage.cacheRead, 300);
  } finally { await mixedModel.close(); }
});

test('LeadSpend and lead.view expose today token breakdown, task cumulative usage, and never disguise missing/partial usage as zero', { timeout: 60_000 }, async () => {
  const directory = join(scratch(), 'lead');
  const spend = new LeadSpend(directory, () => 'UTC');
  const day1 = new Date('2026-12-20T12:00:00Z');
  const day2 = new Date('2026-12-21T12:00:00Z');
  const day3 = new Date('2026-12-22T12:00:00Z');

  // Complete with cache breakdown
  spend.add({ requests: 2, input: 12_000, output: 3_000, cacheRead: 50_000, cacheWrite: 5_000, cost: 0.42, completeness: 'complete', missingRequests: 0, partialRequests: 0 }, 't-complete', day1);
  const s1 = usageSummary(spend.day(day1));
  assert.equal(s1.status, 'complete');
  assert.equal(s1.total, 70_000);
  assert.equal(s1.text, '7 万 token');
  assert.equal(s1.detail, '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000');
  assert.equal(tokenBreakdownText({ input: 100, output: 20, cacheRead: 0, cacheWrite: 0 }), '输入 100 · 输出 20 · 缓存 0');

  // Completely missing usage -> total/input/output/cache are null, never 0
  spend.add({ requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null, completeness: 'missing', missingRequests: 1, partialRequests: 0 }, 't-missing', day2);
  const s2 = usageSummary(spend.day(day2));
  assert.equal(s2.status, 'missing');
  assert.deepEqual([s2.total, s2.input, s2.output, s2.cacheRead, s2.cacheWrite], [null, null, null, null, null]);
  assert.equal(s2.text, '用量未知');
  assert.match(s2.detail, /未返回/);

  // Partial usage (one complete + one missing)
  spend.add({ requests: 1, input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, cost: 0.01, completeness: 'complete', missingRequests: 0, partialRequests: 0 }, 't-partial', day3);
  spend.add({ requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null, completeness: 'missing', missingRequests: 1, partialRequests: 0 }, 't-partial', day3);
  const s3 = usageSummary(spend.day(day3));
  assert.equal(s3.status, 'partial');
  assert.equal(s3.total, 1200);
  assert.equal(s3.missingRuns, 1);
  assert.equal(s3.text, '已记录 1200 token（1 次缺失）');
  assert.equal(s3.detail, '输入 1000 · 输出 200 · 缓存 0（部分上报缺失）');

  // Legacy spend.json without usageMissing/usagePartial: runs>0 && tokens===0 is treated as missing, never 0
  writeFileSync(join(directory, 'spend.json'), JSON.stringify({
    days: { '2026-12-23': { runs: 2, requests: 2, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, unpriced: 2 } },
    tasks: { 't-legacy': { day: '2026-12-23', runs: 1, requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, unpriced: 1 } },
  }));
  const legacy = new LeadSpend(directory, () => 'UTC');
  assert.equal(usageStatusOf(legacy.day(new Date('2026-12-23T12:00:00Z'))), 'missing');
  assert.equal(usageSummary(legacy.task('t-legacy')).total, null);

  // End-to-end lead.view() exposes today's spend breakdown + task cumulative usage + missing/partial views
  const r = await rig({ delegated: true });
  try {
    pricedModel(r);
    r.seed(null, on);
    const c = r.w.conv('统计任务');
    const lead0 = r.lead();
    const taskId = lead0.taskLinks().get(c.id).taskId;
    const dayKey = today(r);

    // Seed complete + cache for today & task
    mkdirSync(join(r.directory, 'lead'), { recursive: true });
    writeFileSync(join(r.directory, 'lead', 'spend.json'), JSON.stringify({
      days: { [dayKey]: { runs: 2, requests: 4, input: 12_000, output: 3_000, cacheRead: 50_000, cacheWrite: 5_000, usd: 0.42, unpriced: 0, usageMissing: 0, usagePartial: 0 } },
      tasks: { [taskId]: { day: dayKey, runs: 2, requests: 4, input: 12_000, output: 3_000, cacheRead: 50_000, cacheWrite: 5_000, usd: 0.42, unpriced: 0, usageMissing: 0, usagePartial: 0 } },
    }));
    const vComplete = r.lead().view();
    assert.equal(vComplete.spend.usageStatus, 'complete');
    assert.equal(vComplete.spend.tokens, 70_000);
    assert.deepEqual([vComplete.spend.input, vComplete.spend.output, vComplete.spend.cacheRead, vComplete.spend.cacheWrite], [12_000, 3_000, 50_000, 5_000]);
    assert.equal(vComplete.spend.tokenSaid, '今日 Token：7 万');
    assert.equal(vComplete.spend.tokenDetail, '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000');
    const tComplete = vComplete.board.tasks.find(item => item.id === taskId);
    assert.equal(tComplete.cost, '$0.42');
    assert.equal(tComplete.usage.status, 'complete');
    assert.equal(tComplete.usage.text, '7 万 token');
    assert.equal(tComplete.usage.detail, '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000');

    // Seed missing usage for today & task
    writeFileSync(join(r.directory, 'lead', 'spend.json'), JSON.stringify({
      days: { [dayKey]: { runs: 1, requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, unpriced: 1, usageMissing: 1, usagePartial: 0 } },
      tasks: { [taskId]: { day: dayKey, runs: 1, requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, unpriced: 1, usageMissing: 1, usagePartial: 0 } },
    }));
    const vMissing = r.lead().view();
    assert.equal(vMissing.spend.usageStatus, 'missing');
    assert.equal(vMissing.spend.tokens, null);
    assert.equal(vMissing.spend.said, '今天用量未知（1 次），金额未知');
    assert.equal(vMissing.spend.tokenSaid, '今日 Token：用量未知（1 次）');
    assert.equal(vMissing.spend.tokenDetail, '上游未返回 token 用量');
    const tMissing = vMissing.board.tasks.find(item => item.id === taskId);
    assert.equal(tMissing.usage.status, 'missing');
    assert.equal(tMissing.usage.total, null);
    assert.equal(tMissing.usage.text, '用量未知');

    // Seed partial usage for today & task
    writeFileSync(join(r.directory, 'lead', 'spend.json'), JSON.stringify({
      days: { [dayKey]: { runs: 2, requests: 3, input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, usd: 0.01, unpriced: 1, usageMissing: 1, usagePartial: 0 } },
      tasks: { [taskId]: { day: dayKey, runs: 2, requests: 3, input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, usd: 0.01, unpriced: 1, usageMissing: 1, usagePartial: 0 } },
    }));
    const vPartial = r.lead().view();
    assert.equal(vPartial.spend.usageStatus, 'partial');
    assert.equal(vPartial.spend.tokens, 1200);
    assert.equal(vPartial.spend.tokenSaid, '今日 Token：已记录 1200 token（1 次缺失）');
    assert.match(vPartial.spend.said, /1 次缺失/);
    assert.equal(vPartial.board.tasks.find(item => item.id === taskId).usage.status, 'partial');
  } finally { await r.close(); }
});
