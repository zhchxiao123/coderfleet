import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { environment, fakeDocker, systemModel, until } from './helpers.mjs';
import { jobCodex } from './fakes.mjs';

test('a read-only instruction queued during worker startup keeps its execution limits', async t => {
  let id;
  const llm = await systemModel((prompt, results) => {
    if (results) return '收到';
    if (!prompt.includes('## 用户刚对你说')) return [['nothing', {}]];
    return id ? [['send', { conversation: id, text: '也看看手机端，只给结论' }]]
      : [['start_work', { project: 'web', text: '查一下 CI 为什么慢，告诉我原因', deliverable: 'answer' }]];
  });
  t.after(llm.close);
  // Keep the first worker in its startup window, then inspect what both workers actually receive.
  const docker = fakeDocker.replace('// The fake container uses', `
    const spec = argv.at(-1)?.match(/--spec '([^']+\\.sdk\\.json)'/)?.[1];
    if (spec) {
      const input = JSON.parse(readFileSync(spec));
      appendFileSync(state + '/starts', JSON.stringify([input.read_only, input.prompt.includes('不要修改项目里的文件')]) + '\\n');
      argv[argv.length-1] = 'for n in {1..200}; do test -e "' + state + '/go" && break; sleep 0.05; done; ' + argv.at(-1);
    }
    // The fake container uses`);
  const env = await environment({ accounts: 'NAME=codex-a TYPE=codex\n', projects: p => 'NAME=web ACCOUNT=codex-a PATH='+p+'\n',
    containers: { 'codex-web': 'running' }, bins: { codex: jobCodex, docker } });
  t.after(env.close);
  writeFileSync(join(env.workspace,'models.conf'),'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:'+llm.port+'\n');
  await env.put('lead/settings', { enabled: true });
  const items = async () => (await env.get('lead')).body.items;
  await env.post('lead/messages', { text: 'CI 为什么慢？' });
  id = (await until(items,rows=>rows.some(row=>row.type==='did'),'start')).find(row=>row.type==='did').conversationId;
  const route = 'conversations/'+id;
  await env.post('lead/messages', { text: '告诉它也看看手机端，只给结论' });
  const queue = async () => (await env.get(route+'/follow-ups')).body;
  const [withdrawn] = await until(queue,q=>q.length===1,'queued');
  assert.equal(withdrawn.instruction,undefined);
  await until(async () => (await env.get('lead')).body.working, v=>!v, 'idle');
  await env.post('lead/messages', {text:'再告诉它也看看手机端，只给结论'});
  await until(queue,q=>q.length===2,'identical prompts are distinct queue entries');
  await until(async () => (await env.get('lead')).body.working, v=>!v, 'idle');
  assert.equal((await env.del(route+'/follow-ups/'+withdrawn.id)).status,200);
  const labels = async () => (await items()).flatMap(i=>i.relays?.map(r=>r.label) ?? []);
  assert.deepEqual(await labels(),['已撤回','已排队']);
  const file = join(env.root,'state','follow-ups.json');
  const saved = readFileSync(file,'utf8');
  writeFileSync(join(env.root,'go'),'');
  await until(async () => (await env.get(route+'/turns')).body, turns => turns[1]?.status === 'done', '2 turns', 400);
  await until(async () => (await env.get("lead")).body.working, value => !value, "lead idle");
  const turns = (await env.get(route+'/turns')).body;
  assert.equal(turns[1].instruction,undefined);
  const receipt = (await items()).flatMap(i=>i.relays ?? []).at(-1);
  assert.equal(receipt.turnId,turns[1].id);
  // Restore just the queue as if the backend failed between turn creation and queue cleanup.
  writeFileSync(file,saved);
  await env.restart();
  await until(queue,q=>!q.length,'claimed after restart');
  assert.equal((await env.get(route+'/turns')).body.length,2);
  assert.deepEqual(await labels(),['已撤回',receipt.label]);
  assert.deepEqual(readFileSync(join(env.root,'starts'),'utf8').trim().split('\n').map(line=>JSON.parse(line)), [[true,true],[true,true]]);
});

import { rig } from './lead-world.mjs';

test('a restarted lead recognises its queued turn and never attributes a second identical text by content', async t => {
  const r = await rig(); t.after(r.close);
  let lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({ results }) => results ? '已派' : [['start_work', { project:'app', text:'只做调研', deliverable:'answer' }]];
  lead.say('调研手机端'); await r.settle(lead);
  const c = r.w.conversations[0], first = r.w.turns[c.id][0];
  r.w.sendMode = 'queued';
  r.w.script = ({ results }) => results ? '已转告' : [['send',{conversation:c.id,text:'也看看手机端'}]];
  lead.say('告诉它也看看手机端'); await r.settle(lead);
  const { followUp, source, text } = r.w.queued[0];
  r.w.waiting = { [c.id]: [followUp] };
  lead = r.lead();
  const row = () => lead.view().items.find(l => l.text === '告诉它也看看手机端').relays[0];
  assert.equal(row().label, '已排队');
  c.status = first.status = 'done';
  first.finishedAt = new Date().toISOString();
  r.w.waiting = {};
  const relayed = r.w.turn(c, { prompt: text, instruction:{source,queueId:followUp.id}, answer:'结论' });
  assert.equal(lead.assignmentOf(c.id).answerOnly, true);
  assert.equal(row().label, '已交回');
  r.w.turn(c, {prompt:text, instruction:{source:'user'},status:'running'});
  assert.equal(lead.assignmentOf(c.id).answerOnly, false);
  assert.equal(row().turnId, relayed.id);
  assert.equal(row().label, '已交回');
});
