import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { rig } from './lead-world.mjs';
import { LeadBoard } from '../dist/lead-board.js';

async function example(t) {
  const r=await rig(); t.after(r.close);
  const dir=join(r.directory,'lead');
  mkdirSync(dir,{recursive:true});
  const board=new LeadBoard(dir,r.host,()=>[]);
  const goal='修复「任务详情页输入框」挡住最后一行';
  const part={goal,check:'真机证据',steps:['测试输入框']};
  const old=r.w.conv('旧执行'), current=r.w.conv('重试');
  for (const c of [old,current]) {
    r.w.branch(c);
    r.w.turn(c,c===old?{status:'failed',error:'The worker did not start in the container'}:{answer:'已改并测试'});
    board.opened({},'task',goal,c,part);
  }
  await r.host.delivery(current.id);
  r.host.untouchedBranch=async()=>true;
  return {r,dir,board,old,current};
}

test('an empty failed startup is history after the same assignment delivers, without losing its requirements or branch', async t=>{
  const {r,board,old,current,dir}=await example(t);
  const stamp=board.version('task');
  const retired=await board.recoverAttempts('task',stamp,()=>true);
  assert.deepEqual(retired,[old.id]);
  const saved=new LeadBoard(dir,r.host,()=>[]);
  assert.equal(saved.linked(old.id),undefined);
  assert.equal(saved.linked(current.id).id,'task');
  assert.ok(saved.wantsCheck('task'));
  assert.notEqual(saved.version('task'),stamp);
  assert.equal(saved.task('task').handedOff[old.id].previous,true);
  assert.equal(saved.task('task').steps.every(s=>s.by===current.id),true);
  assert.equal(r.w.jobs[old.id].job.state,'open');
  assert.deepEqual(await saved.recoverAttempts('task',saved.version('task'),()=>true),[]);
});

test('different work, dirty branches, blocked authority and races never retire a worker', async t=>{
  for (const scenario of ['dirty','different','paused','changed','worked','approval']) {
    const {r,board,old}=await example(t);
    if(scenario==='different') board.task('task').assignments[old.id].goal='修复另一个页面';
    if(scenario==='worked') r.w.turns[old.id][0].tools.push({status:'completed'});
    if(scenario==='approval') r.w.jobs[old.id].job.approved=true;
    r.host.untouchedBranch=async()=>{
      if(scenario==='changed') r.w.turn(old,{status:'running'});
      if(scenario==='paused') board.change({action:'pause',id:'task',paused:true},new Set());
      return scenario!=='dirty';
    };
    assert.deepEqual(await board.recoverAttempts('task',board.version('task'),()=>true),[],scenario);
    assert.ok(board.linked(old.id));
  }
});

test('a single read-only result goes straight to its evidence check and closes without another coordination call',async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead(); lead.setEnabled(true);
  r.w.script=({results})=>results?'已安排':[['start_work',{project:'app',text:'报告测试数量',deliverable:'answer',outcome:'说明测试结果',criteria:['报告数量']}]];
  lead.say('只读检查测试数量'); await r.settle(lead);
  const c=r.w.conversations[0], turn=r.w.turns[c.id][0];
  turn.status=c.status='done';
  turn.answer='node --test，3 项通过，0 项失败。';
  turn.finishedAt=c.last.finishedAt=new Date(Date.now()+1000).toISOString();
  let coordination=0;
  r.w.script=({results})=>{if(!results)coordination++;return results?'':[['nothing',{}]];};
  r.w.check=[['assess_task',{verdict:'ready',summary:'3 项通过',evidence:'node --test 输出 3/3',checks:[{id:'A1',status:'passed',evidence:'3/3'}]}]];
  await r.scans(lead,30);
  assert.equal(coordination,0);
  assert.equal(r.checks.length,1);
  assert.match(r.checks[0].prompt,/3 项通过/);
  assert.equal(lead.view().board.tasks[0].state,'done');
  assert.equal(r.w.counts.send,0);
});

test('non-identical retries require an explicit current-version decision and carry the original checks',async t=>{
  const {r,board,old,current}=await example(t);
  const task=board.task('task');
  task.assignments[old.id].goal='补齐手机端验证';
  task.assignments[old.id].check='手机横屏截图';
  board.reply('task','交回分支');
  r.seed(null,{enabled:true,since:new Date(Date.now()-60000).toISOString(),handled:[],rules:[],manual:[],dismissed:{},pending:[]});
  const lead=r.lead();
  const version=lead.view().board.tasks[0].recoverVersion;
  assert.ok(version);
  await assert.rejects(lead.recoverAttempts('task','old'),/无法归并/);
  await lead.recoverAttempts('task',version);
  const view=lead.view().board.tasks[0];
  assert.deepEqual(view.conversations,[current.id]);
  assert.match(view.workers.find(w=>w.id===current.id).part.check,/手机横屏截图/);
  assert.equal(view.recoverVersion,undefined);
  assert.equal(r.w.counts.accept,0);
});

test('recovery preserves a passing review of the very same branch, but requires a new overall check',async t=>{
  const {board,old,current,r}=await example(t);
  const job=r.w.jobs[current.id].job;
  job.owner.reviewPolicy='required';
  assert.deepEqual(await board.recoverAttempts('task',board.version('task'),()=>true,true),[]);
  board.addReview('task',current.id,{...job.candidate,account:'test',state:'pass'});
  assert.deepEqual(await board.recoverAttempts('task',board.version('task'),()=>true,true),[old.id]);
  assert.equal(board.reviewsOf(current.id).at(-1)?.state,'pass');
  assert.ok(board.wantsCheck('task'));
});

test('a handoff carries the findings on the current version, and an unresolved review prevents recovery',async t=>{
  const {board,current,r}=await example(t);
  const job=r.w.jobs[current.id].job;
  board.addReview('task',current.id,{...job.candidate,account:'test',state:'changes',reasons:'窄屏仍遮挡',tests:'截图失败'});
  assert.match(board.transfer('task',current.id).message,/窄屏仍遮挡[\s\S]*截图失败/);
  assert.deepEqual(await board.recoverAttempts('task',board.version('task'),()=>true,true),[]);
});

test('the user can take a verified branch without merging or closing its checkout after recovery',async t=>{
  const {r,board,current}=await example(t);
  await board.recoverAttempts('task',board.version('task'),()=>true);
  r.seed(null,{enabled:true,since:new Date(Date.now()-60000).toISOString(),handled:[],rules:[],manual:[],dismissed:{},pending:[]});
  r.w.script=()=>[['nothing',{}]];
  r.w.check=[['assess_task',{verdict:'ready',summary:'可以交付',evidence:'实测通过'}]];
  const lead=r.lead();
  await r.scans(lead,40);
  const card=lead.view().items.find(i=>i.type==='ask'&&!i.resolved&&i.delivery);
  const answer='保留分支，不合并';
  assert.ok(card?.options.includes(answer),JSON.stringify(card?.options));
  await assert.rejects(lead.answerAsk(card.id,{answer},'lead'),/用户/);
  await lead.answerAsk(card.id,{answer});
  await r.scans(lead,10);
  assert.equal(lead.view().board.tasks[0].canFinish,true);
  assert.equal(r.w.counts.accept,0);
  assert.equal(r.w.jobs[current.id].job.state,'open');
});
