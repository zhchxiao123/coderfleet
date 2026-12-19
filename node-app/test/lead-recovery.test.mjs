import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { rig } from './lead-world.mjs';
import { LeadBoard, NO_FACTS } from '../dist/lead-board.js';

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

// Cut a real, successful journal at each durable boundary. A process which
// reached the host but not its receipt must never assume the call was lost.
async function sendCut(t, point) {
  const r=await rig(); t.after(r.close);
  const c=r.w.conv('列表');
  const lead=r.lead();
  const id=lead.boardAction({action:'convert',conversation:c.id});
  r.w.script=({results})=>results?'已交代':[['send',{conversation:c.id,text:'保留分页'}]];
  const user=lead.say('列表保留分页');
  await r.settle(lead);
  const lines=r.lines(), intent=lines.find(i=>i.type==='intent');
  assert.ok(intent);
  const at=lines.findIndex(i=>i.type===point);
  assert.notEqual(at,-1,point);
  if (point==='intent'||point==='outbound') {
    r.w.turns[c.id]=[];c.status='done';delete c.last;r.w.counts.send=0;
  }
  r.seed(lines.slice(0,at),{...r.state(),pending:[{id:user.id,started:true}]});
  return {r,c,id};
}

for (const point of ['intent','outbound','did']) test('restart at send boundary '+point, async t=>{
  const {r}=await sendCut(t,point);
  const calls=r.llm.requests.length;
  await r.settle(r.lead());
  await r.settle(r.lead());
  assert.equal(r.llm.requests.length,calls,'do not re-plan the whole request');
  assert.equal(r.w.counts.send,point==='intent'?0:1);
  assert.equal(r.rechecks().length,point==='did'?1:0);
  assert.equal(r.lines().filter(i=>i.type==='did').length,point==='outbound'?1:0);
});

test('a stop or changed requirement between prepare and delivery cancels the old action', async t=>{
  for(const change of ['stop','revision','moved']) {
    const {r,c,id}=await sendCut(t,'outbound');
    const board = new LeadBoard(join(r.directory,'lead'),r.host,()=>[]);
    if(change==='stop') board.change({action:'stop',id},new Set());
    if(change==='revision') board.record(id,{criteria:['补证据']});
    if(change==='moved') r.w.turn(c,{prompt:'已经改方案了'});
    await r.settle(r.lead());await r.settle(r.lead());
    assert.equal(r.w.counts.send,0,change);
    assert.equal(r.rechecks().length,0);
  }
});

test('same source deduplicates per recipient, later independent messages still go out', async t=>{
  const r=await rig(); t.after(r.close);
  const a=r.w.conv('甲'), b=r.w.conv('乙');
  r.w.script=({results})=>results?'好了':[a,b,a].map(c=>['send',{conversation:c.id,text:'跑回归'}]);
  for(let i=0;i<2;i++) {
    const current=r.lead();
    current.say('通知两边跑回归');await r.settle(current);
  }
  assert.equal(r.w.counts.send,4);
  const intents=r.lines().filter(i=>i.type==='intent');
  assert.equal(new Set(intents.map(i=>i.key)).size,4);
  assert.ok(intents.every(i=>i.retry));
});

for (const action of ['start','card']) test(action+' can resume once before outbound without another model call',async t=>{
  const r=await rig(); t.after(r.close);
  const c=r.w.conv('实施');
  const turn=r.w.turn(c,{answer:'选哪个？'});
  const at=new Date().toISOString();
  if(action==='card')r.seed([{id:'ask',at,type:'ask',kind:'finished',key:'t:'+turn.id,turnId:turn.id,conversationId:c.id,conversation:c.name,projectId:'app',asked:'选哪个？',options:['我去看'],free:true,why:'',lean:'',evidence:[]}]);
  const lead=r.lead(),op=action==='card'?'send':'start';
  r.w.script=({results})=>results?'已转达':[action==='card'?['answer_card',{card:'ask',answer:'用A'}]:['start_work',{project:'app',text:'跑测试'}]];
  r.w.crash[op]='before';
  const user=lead.say(action==='card'?'回它用A':'在 app 跑测试');
  for(let i=0;i<100&&!r.w.frozen.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  const lines=r.lines(), atSend=lines.findIndex(i=>i.type==='outbound');
  assert.ok(atSend>0);r.w.crash={};
  const calls=r.llm.requests.length;
  r.seed(lines.slice(0,atSend),{...r.state(),pending:[{id:user.id,started:true}]});
  await r.settle(r.lead());await r.settle(r.lead());
  assert.equal(r.w.counts[op],1);
  assert.equal(r.llm.requests.length,calls);
  assert.equal(r.rechecks().length,0);
});

test('an open decision in a board view never leaks into a handoff snapshot', async t => {
  const { board, current, r } = await example(t);
  const snapshot = () => board.transfer('task', current.id).snapshot.delivery.stage;
  assert.equal(snapshot(), 'pending');
  const view = board.view(r.w.conversations, { ...NO_FACTS, deciding: new Set([current.id]) });
  assert.equal(view.tasks[0].workers.find(w => w.id === current.id).delivery.stage, 'decide');
  assert.equal(snapshot(), 'pending');
});
