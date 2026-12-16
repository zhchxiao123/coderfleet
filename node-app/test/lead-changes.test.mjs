import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ChangeFeed} from '../dist/change-feed.js';
import {rig,sleep} from './lead-world.mjs';
import {until} from './helpers.mjs';

test('three listeners share a snapshot, invalidate before notification and recover a missed change',async()=>{
  let now=100,calls=0;
  const feed=new ChangeFeed(()=>now);
  const read=()=>feed.read('main',()=>++calls);
  assert.deepEqual([read(),read(),read()],[1,1,1]);
  const heard=[];
  for(let i=0;i<3;i++) feed.listen(()=>heard.push(read()));
  const unsubscribe=feed.listen(()=>heard.push(-1));
  unsubscribe();
  feed.change();feed.change();
  await sleep(90);
  assert.deepEqual(heard,[2,2,2]);
  now+=3000;
  assert.equal(read(),3);
  feed.close();
});

test('duplicate change notifications coalesce per task, gather is timed, and a missed turn reconciles once',async t=>{
  let now=Date.now();
  const r=await rig({clock:()=>now,gather:500,delegated:true});
  t.after(r.close);
  r.seed([],{enabled:true,since:new Date(now-10000).toISOString()});
  const lead=r.lead(), a=r.w.conv('A'), b=r.w.conv('B');
  r.w.script=()=> '已查看';
  lead.tick();
  r.w.turn(a,{answer:'好了'}); r.w.turn(b,{answer:'好了'});
  for(const id of [a.id,a.id,a.id]) lead.changed(id);
  now+=300;lead.tick();
  assert.equal(r.llm.requests.length,0);
  now+=550;lead.tick();
  await until(()=>r.llm.requests.length,n=>n===1,'first batch');
  await until(()=>lead.view().working,v=>v===null,'idle');
  now+=16000;lead.tick();now+=550;lead.tick();
  await until(()=>r.llm.requests.length,n=>n>=2,'reconciliation');
  await r.settle(lead);
  lead.changed(b.id);lead.changed(a.id);now+=16000;lead.tick();await sleep(70);
  assert.equal(r.llm.requests.length,2);
});
