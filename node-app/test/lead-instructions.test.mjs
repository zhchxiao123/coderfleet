import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rig } from './lead-world.mjs';

async function linked(t) {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(), c = r.w.conv('修复侧栏');
  r.w.turn(c,{answer:'已处理'});
  const id = lead.boardAction({action:'convert',conversation:c.id});
  return {r,lead,c,id,task:()=>lead.view().board.tasks.find(t=>t.id===id)};
}

test('questions about failures and existing results preserve evidence and allow only reads', async t => {
  const {r,lead,id,task} = await linked(t);
  const before = task();
  r.w.script = ()=>'正在检查';
  for (const text of ['哪个测试失败了？','现在为什么还没交付？','我能看一下刚才的截图吗？','「修复侧栏」目前进展如何？','今天还有哪些任务需要我确认？','现在还有几项待办？','还在跑吗？']) {
    lead.boardAction({action:'reply',id,text});
    assert.equal(task().arranging, false, text);
    await r.settle(lead);
    assert.deepEqual(task().history,before.history,'reading progress cannot reset a stalled task clock');
    assert.deepEqual([task().revision,task().decisions],[before.revision,before.decisions],text);
    assert.deepEqual(r.llm.requests.at(-1).body.tools.map(x=>x.name).sort(),
      ['job_status','list_tasks','present_ui','read_conversation','read_file','read_task'],text);
  }
  lead.boardAction({action:'reply',id,text:'做完了吗，先别合并'}); await r.settle(lead);
  assert.equal(task().revision,1);
  assert.equal(task().resultOnly,true);
});

for (const entry of ['main','channel','task']) test(entry+' amends the linked task once before forwarding the original request', async t=>{
  const {r,lead,c,id,task} = await linked(t);
  const text='再加一个旋转后保留草稿的测试，先不要合并。';
  const send=r.host.send;
  const observed=[];
  r.host.send=async (...args)=>{ observed.push(task().resultOnly);return send(...args); };
  r.w.script=({results})=>results?'已转达':[['send',{conversation:c.id,text:'请补测试'}]];
  if(entry==='task') lead.boardAction({action:'reply',id,text});
  else lead.say(text,[],entry==='channel'?{channel:'project:app'}:{});
  await r.settle(lead);
  assert.deepEqual(observed,[true]);
  assert.equal(task().revision,1);
  assert.deepEqual(task().decisions.map(d=>d.text),[text]);
  assert.deepEqual(task().criteria.map(c=>c.title),['旋转后保留草稿的测试']);
  assert.ok(!task().workers[0].delegated);
});

test('an explicit change invalidates delivery before the next model call, including after restart',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  r.w.script=({results})=>results?'已派':[['start_work',{project:'app',text:'调整侧栏',outcome:'交付并合并侧栏改动',resultOnly:false,criteria:['完成布局'],branch:true}]];
  lead.say('调整侧栏并合并');await r.settle(lead);
  const task=lead.view().board.tasks[0];
  assert.deepEqual([task.resultOnly,task.confirm],[false,false]);
  const job={conversationId:task.conversations[0],owner:{taskId:task.id}};
  assert.ok(lead.deliveryCurrent(job,task.revision));
  r.w.script=()=> '已记录';
  lead.say('「'+task.title+'」先不要合并，只保留在分支，等我验收。');
  const stale=!lead.deliveryCurrent(job,task.revision);
  await r.settle(lead);
  const saved=r.lead().view().board.tasks[0];
  assert.ok(stale);
  assert.deepEqual([saved.revision,saved.resultOnly,saved.confirm],[1,true,true]);
});

test('ambiguous task names get a clarification without dispatch or mutation',async t=>{
  const {r,lead} = await linked(t);
  const c=r.w.conv('修复侧栏');
  lead.boardAction({action:'convert',conversation:c.id});
  r.w.script=()=> '不该调用';
  lead.say('「修复侧栏」先别合并');await r.settle(lead);
  assert.equal(r.llm.requests.length,0);
  assert.match(lead.view().items.at(-1).text,/同名/);
  assert.ok(lead.view().board.tasks.every(t=>!t.revision));
});

test('a failed handoff cannot discard the user restriction or grant a later merge', async t=>{
  const {r,lead,c,id,task}=await linked(t);
  r.host.send=async()=>{throw new Error('offline');};
  r.w.script=({results})=>results?'未发送':[['send',{conversation:c.id,text:'请继续'}]];
  lead.say('先别合并');await r.settle(lead);
  assert.equal(task().resultOnly,true);
  r.w.script=()=> '收到';
  lead.boardAction({action:'reply',id,text:'可以合并了'});await r.settle(lead);
  assert.equal(task().resultOnly,true);
  assert.equal(lead.deliveryCurrent({conversationId:c.id,owner:{taskId:id}},task().revision),false);
});

test('an initial instruction to retain the branch wins over the dispatch suggestion',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  r.w.script=({results})=>results?'已派':[['start_work',{project:'app',text:'调整侧栏',outcome:'交付侧栏改动',resultOnly:false,confirm:false,branch:true}]];
  lead.say('调整侧栏，先别合并，等我验收');await r.settle(lead);
  const task=lead.view().board.tasks[0];
  assert.deepEqual([task.resultOnly,task.confirm],[true,true]);
});

test('natural references separate a past inquiry, a withdrawal and an unrelated assignment', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const link = name => lead.boardAction({action:'convert',conversation:r.w.conv(name).id});
  const login = link('修复登录页面'), payment = link('排查支付问题');
  r.w.script = ()=>'收到';
  const query = lead.say('昨天那个支付问题解决了吗？');
  const hold = lead.say('登录页面先别合并。');
  const other = lead.say('再帮我研究一下新的支付方案。');
  assert.deepEqual([query.taskId,query.inquiry,hold.taskId,other.taskId,other.into],[payment,true,login,undefined,undefined]);
  const tasks = lead.view().board.tasks;
  assert.equal(tasks.find(t=>t.id===login).resultOnly,true);
  assert.ok(!tasks.find(t=>t.id===payment).revision);
  await r.settle(lead);
});

test('short names cannot silently disambiguate two tasks or interrupt a different channel',async t=>{
  const r = await rig(); t.after(r.close);
  const lead=r.lead();
  for(const name of ['修复登录页面','检查登录页面']) lead.boardAction({action:'convert',conversation:r.w.conv(name).id});
  lead.say('登录页面先别合并');
  assert.match(lead.view().items.at(-1).text,/多个|同名/);
  assert.ok(lead.view().board.tasks.every(t=>!t.revision));
  assert.equal(r.llm.requests.length,0);
});

test('withdrawal during dispatch follows the request even before a worker exists', async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  let dispatched=false;
  r.w.script=()=>{
    if(dispatched) return '知道了';
    dispatched=true;
    return [['start_work',{project:'app',text:'修复登录页面',outcome:'可以合并',resultOnly:false,confirm:false,branch:true}]];
  };
  lead.say('帮我修一下登录页面。');
  lead.say('顺便看看注册页面。');
  lead.say('登录页面先别合并，等我验收。');
  await r.settle(lead);
  const [task]=lead.view().board.tasks;
  assert.deepEqual([task.resultOnly,task.confirm],[true,true]);
  assert.equal(task.conversations.length,1);
});

test('the two clients share a safe timeline rule for task updates and failures',async()=>{
  const {threadRole}=await import('../dist/lead-routing.js');
  const patrol={type:'lead',proactive:'patrol',taskId:'task'};
  assert.equal(threadRole(patrol),'update');
  for(const change of [{requestId:'r'},{proactive:'alarm'},{steps:[{status:'failed'}]},{files:['report']}])
    assert.equal(threadRole({...patrol,...change}),'main');
  assert.equal(threadRole({type:'tool',ok:true}),'activity');
  assert.equal(threadRole({type:'tool',ok:false}),'main');
  assert.equal(threadRole({type:'did',undo:true}),'main');
});

test('a named stop is synchronous, survives restart and never goes through model discretion',async t=>{
  const {r,lead,id,task}=await linked(t);
  const receipt=lead.say('修复侧栏先停一下');
  assert.equal(receipt.taskId,id);
  assert.ok(task().stopped);
  await r.settle(lead);
  assert.ok(r.lead().view().board.tasks[0].stopped);
  assert.equal(r.llm.requests.length,0);
});

test('an unmatched historical question cannot add instructions to a running task',async t=>{
  const {r,lead}=await linked(t);
  r.w.script=()=>'未找到';
  const query=lead.say('昨天那个支付问题解决了吗？');
  assert.ok(query.inquiry);
  assert.equal(query.taskId,undefined);
  await r.settle(lead);
  assert.ok(!r.llm.requests.at(-1).body.tools.some(x=>x.name==='start_work'));
});
