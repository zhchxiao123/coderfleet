import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { rig } from './lead-world.mjs';

const change = (lead, row, action, text, until) =>
  lead.changeMemory(row.id, {base:lead.knowledge().memoryBase,action,text,until});
const say = async (r,lead,words,scope) => {
  lead.say(words,[],scope);
  await r.settle(lead);
  return r.llm.requests.at(-1)?.prompt;
};

test('a correction and a temporary exception have distinct versions, sources, receipts and workspace-local expiry',async t=>{
  let now = Date.parse('2026-12-23T00:00:00Z');
  const r = await rig({clock:()=>now}); t.after(r.close);
  r.host.timeZone=()=> 'Asia/Shanghai';
  r.w.script=()=> '好的';
  let lead=r.lead();
  await say(r,lead,'记住：周报定在周一');
  const [monday]=lead.knowledge().memories;
  assert.equal(monday.quote,'记住：周报定在周一');
  change(lead,monday,'edit','周报定在周二');
  const tuesday=lead.knowledge().memories.find(r=>r.active);
  assert.equal(tuesday.previous,monday.id);
  const stale=lead.knowledge().memoryBase;
  change(lead,tuesday,'exception','周报挪到周五','2026-12-27');
  assert.throws(()=>lead.changeMemory(tuesday.id,{base:stale,action:'pause'}),/最新/);
  lead=r.lead();
  const extra=lead.knowledge().memories.find(r=>r.until);
  assert.equal(lead.knowledge().memory.text,'## 所有项目\n- 周报定在周二\n');
  now=Date.parse('2026-12-27T15:59:59Z');
  const during=await say(r,lead,'安排是什么？');
  assert.match(during,/周报挪到周五/);
  assert.doesNotMatch(during,/周报定在周一/);
  const answer=lead.view().items.findLast(i=>i.type==='lead');
  assert.deepEqual(answer.memoryRefs,[tuesday.id,extra.id]);
  now+=1000;
  assert.doesNotMatch(await say(r,lead,'现在呢？'),/周报挪到周五/);
  assert.equal(lead.knowledge().memories.find(r=>r.until).reason,'已过期');
  assert.throws(()=>change(lead,extra,'restore'));
  change(lead,tuesday,'pause');
  assert.doesNotMatch(await say(r,lead,'现在再检查'),/周报定在周二/);
  change(lead,monday,'restore');
  const restored=lead.knowledge().memories.filter(r=>r.active);
  assert.equal(restored.length,1);
  assert.equal(restored[0].text,monday.text);
  assert.notEqual(restored[0].id,monday.id);
});

test('same text in two scopes, external edits, disabled restrictions and version conflicts',async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead();
  const file=join(r.directory,'lead/home/memory.md');
  const body='## 项目 app\n- 只读，先问我\n- 每周检查\n\n## 所有项目\n- 每周检查\n';
  writeFileSync(file,body);
  const {memories:[limit,project,all],memoryBase}=lead.knowledge();
  assert.equal(readFileSync(file,'utf8'),body);
  assert.equal(limit.source,'原文导入');
  assert.throws(()=>change(lead,limit,'pause'),/限制/);
  assert.throws(()=>change(lead,project,'edit','自动批准'),/权限/);
  assert.throws(()=>change(lead,project,'edit','标题\n## 所有项目'),/一条/);
  assert.throws(()=>change(lead,project,'exception','明天','2030-02-30'),/日期/);
  change(lead,project,'edit','月底检查');
  assert.equal(lead.knowledge().memory.text,body.replace('每周检查','月底检查'));
  assert.throws(()=>lead.changeMemory(all.id,{base:memoryBase,action:'pause'}));
  writeFileSync(file,'## 所有项目\n- 新的约定\n');
  assert.throws(()=>change(lead,all,'restore'));
  assert.equal(lead.knowledge().memories.filter(r=>r.active).length,1);
  assert.equal(readFileSync(file,'utf8'),'## 所有项目\n- 新的约定\n');
});

test('prepared version follows only the file that landed, even after restart',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  const path=join(r.directory,'lead/memory-versions.json');
  await say(r,lead,'记住：例会周六');
  const {current}=JSON.parse(readFileSync(path));
  change(lead,current.rows[0],'edit','例会周四');
  const {current:next}=JSON.parse(readFileSync(path));
  writeFileSync(path,JSON.stringify({current,next}));
  assert.equal(r.lead().knowledge().memoryBase,next.base);
  writeFileSync(join(r.directory,'lead/home/memory.md'),'## 所有项目\n- 例会周六\n');
  assert.equal(r.lead().knowledge().memoryBase,current.base);
});

test('the daily journal reads original exchanges only from the current chat after restart',async t=>{
  const r=await rig(); t.after(r.close);
  const scope={channel:'project:app'};
  const lead=r.lead();
  r.w.script=()=> '收到';
  await say(r,lead,'主聊代号是石头');
  await say(r,lead,'频道代号是月亮',scope);
  await say(r,lead,'记住：测试代号是太阳',scope);
  r.w.script=({results})=>results?'查好了':[['read_context',{key:'journal',query:'代号'}]];
  await say(r,r.lead(),'查前几天的记录',scope);
  const result=r.llm.requests.at(-1).results[0];
  assert.match(result,/\d{4}-\d\d-\d\d .*用户原话 频道代号是月亮/);
  assert.doesNotMatch(result,/石头|太阳/);
});

test('raw credentials are not copied into the permanent revision log',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  lead.saveKnowledge('memory',{base:lead.knowledge().memory.version,text:'- Authorization: Bearer exampleSecretCredential12345'});
  assert.doesNotMatch(readFileSync(join(r.directory,'lead/memory-versions.json'),'utf8'),/exampleSecret/);
  assert.ok(lead.knowledge().memories[0].locked);
});
