import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rig } from './lead-world.mjs';
import { deviceAllowed } from '../dist/server.js';

test('project channels are virtual, custom channels survive restart and refuse ambiguous or invalid targets', async t => {
  const r = await rig(); t.after(r.close);
  const projects = r.host.projects();
  r.host.projects = () => [...projects,{...projects[0],id:'web'}];
  const lead = r.lead();
  assert.equal(lead.view().board.channels.length, 2);
  const channel = lead.boardAction({ action:'channel', name:'发版', projects:['app','web'] });
  const id = lead.boardAction({ action:'create', goal:'跑回归', channel });
  assert.equal(r.lead().view().board.tasks[0].channel, channel);
  assert.throws(()=>lead.boardAction({ action:'start', id }), /先选择/);
  assert.throws(()=>lead.boardAction({ action:'start', id, project:'bad' }), /项目不存在/);
  assert.equal(r.w.counts.start,0);
  assert.equal(deviceAllowed('POST','lead/board'),true);
});

test('ordinary conversations can be converted and linked without starting or duplicating a turn', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(), a=r.w.conv('a'), b=r.w.conv('b');
  r.w.turn(a,{answer:'报告\n<!-- CF_SEND: report.md -->'});
  const running=r.w.turn(b,{status:'running'});
  const id=lead.boardAction({action:'convert',conversation:a.id});
  lead.boardAction({action:'link',id,conversation:b.id});
  assert.throws(()=>lead.boardAction({action:'convert',conversation:a.id}),/已关联/);
  assert.throws(()=>lead.boardAction({action:'done',id}),/先处理/);
  assert.equal(lead.view().board.tasks[0].status,'run');
  running.status=b.status='done';
  assert.equal(lead.view().board.tasks[0].status,'wait');
  lead.boardAction({action:'done',id});
  assert.deepEqual(r.lead().view().board.tasks[0].workers[0].files,['report.md']);
  lead.boardAction({action:'reopen',id});
  assert.equal(r.w.counts.start+r.w.counts.send,0);
});

test('task dispatch uses the normal worker and links it, without an issue tracker', async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead();
  r.w.script=({results})=>results?'已派发':[['start_work',{project:'app',text:'查回归',deliverable:'answer'}]];
  const id=lead.boardAction({action:'create',goal:'查回归',channel:'project:app'});
  lead.boardAction({action:'start',id});
  assert.throws(()=>lead.boardAction({action:'start',id}));
  await r.settle(lead);
  assert.equal(r.w.counts.start,1);
  assert.equal(lead.view().board.tasks.length,1);
  assert.equal(lead.view().board.tasks[0].workers.length,1);
  assert.equal(lead.view().items.find(i=>i.type==='lead').channel,'project:app');
  assert.doesNotMatch(r.llm.requests[0].prompt,/mattpocock|to-tickets/);
});

test('a scoped user message never opens work in a guessed project, even with an overlapping name', async t=>{
  const r=await rig(); t.after(r.close);
  const [app]=r.host.projects();
  r.host.projects=()=>[app,{...app,id:'web'}];
  const lead=r.lead();
  const channel=lead.boardAction({action:'channel',name:'客户端',projects:['app','web']});
  r.w.script=({results})=>results?'好':[['start_work',{project:'app',text:'查回归'}]];
  lead.say('排查 apple 登录',[],{channel});
  await r.settle(lead);
  assert.equal(r.w.counts.start,0);
  assert.match(lead.view().items.at(-1).text,/在哪个项目执行/);
  lead.say('在 app 排查登录',[],{channel});
  await r.settle(lead);
  assert.equal(r.w.counts.start,1);
  assert.equal(lead.view().board.tasks[0].channel,channel);
});

test('saving and suggesting are separate from scheduling and survive a restart',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  r.w.script=({results})=>results?'已记下':[['save_task',{goal:'修登录'}],['suggest_task',{goal:'加回归用例'}]];
  lead.say('先记下修登录，建议一个后续动作',[],{channel:'project:app'});
  await r.settle(lead);
  assert.deepEqual(r.lead().view().board.tasks.map(t=>t.status).sort(),['later','suggested']);
  assert.equal(r.w.counts.start,0);
  const suggestion=lead.view().board.tasks.find(t=>t.status==='suggested');
  lead.boardAction({action:'ignore',id:suggestion.id});
  assert.equal(lead.view().board.tasks.length,1);
});

test('task followups can inspect results and send to their worker only; finished results stay fixed',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead(), a=r.w.conv('关联的对话'), b=r.w.conv('其他对话');
  const turn=r.w.turn(a,{answer:'已写报告\n<!-- CF_SEND: report.md -->'});
  const id=lead.boardAction({action:'convert',conversation:a.id});
  lead.boardAction({action:'later',id});
  lead.boardAction({action:'resume',id});
  r.w.script=({results})=>results?'看过了':[['read_task',{task:id}],['send',{conversation:b.id,text:'发错了'}]];
  lead.boardAction({action:'reply',id,text:'进展如何？'});
  await r.settle(lead);
  assert.equal(r.w.counts.send,0);
  assert.match(JSON.stringify(r.llm.requests.at(-1)),/report.md/);
  assert.doesNotMatch(r.llm.requests[0].prompt,/其他对话/);
  r.w.script=({results})=>results?'已转达':[['send',{conversation:a.id,text:'补充风险'}]];
  lead.boardAction({action:'reply',id,text:'要求补充风险'});
  await r.settle(lead);
  assert.equal(r.w.counts.send,1);
  const last=r.w.turns[a.id].at(-1);
  last.status=a.status='done';last.answer='已补充';
  lead.boardAction({action:'done',id});
  r.w.turn(a,{answer:'下一件工作'});
  const worker=r.lead().view().board.tasks[0].workers[0];
  assert.equal(worker.result,'已补充');
  assert.equal(worker.fileTurns['report.md'],turn.id);
});

test('one request can open two workers under the same task',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  r.w.script=({results})=>results?'已安排':[['start_work',{project:'app',text:'分析日志'}],['start_work',{project:'app',text:'跑测试'}]];
  lead.say('分析日志并跑测试');
  await r.settle(lead);
  const {tasks}=lead.view().board;
  assert.equal(tasks.length,1);
  assert.equal(tasks[0].workers.length,2);
  assert.equal(tasks[0].goal,'分析日志并跑测试');
});

test('asking to start a saved task uses its original goal and creates no second card',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  const id=lead.boardAction({action:'create',goal:'检查登录跳转',channel:'project:app'});
  r.w.script=({said,results})=>results?'已安排':said.startsWith('开始稍后')
    ? [['start_saved_task',{task:id}]]
    : [['start_work',{project:'app',text:'检查登录跳转',deliverable:'answer'}]];
  lead.say('开始稍后的登录任务',[],{channel:'project:app'});
  await r.settle(lead);
  assert.equal(r.w.counts.start,1);
  assert.deepEqual(lead.view().board.tasks.map(t=>t.id),[id]);
  assert.equal(lead.view().board.tasks[0].workers.length,1);
  assert.equal(lead.taskLinks().get(r.w.conversations[0].id),'检查登录跳转');
});
