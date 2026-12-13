import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rig, later } from './lead-world.mjs';
import { review, transient } from '../dist/lead-progress.js';

async function launched(t) {
  const r = await rig();
  t.after(r.close);
  const lead = r.lead();
  lead.setEnabled(true);
  const channel = lead.boardAction({action:'channel',name:'客户端',projects:['app']});
  const id = lead.boardAction({action:'create',channel,goal:'检查登录逻辑'});
  r.w.script = ({results}) => results ? '已派' : [['start_work',{project:'app',text:'检查登录',steps:['阅读实现','跑回归'],check:'登录用例通过',deliverable:'answer'}]];
  lead.boardAction({action:'start',id});
  await r.settle(lead);
  const c=r.w.conversations[0];
  const finish = (answer, error='') => {
    const turn = r.w.turns[c.id].at(-1);
    turn.status = c.status = error?'failed':'done';
    turn.finishedAt = c.last.finishedAt = later();
    Object.assign(turn,{error,answer});
    return turn;
  };
  return {r,lead,c,channel,id,finish,task:()=>lead.view().board.tasks[0]};
}
const result = (verdict, next='') => [['assess_task',{verdict,summary:'核对登录',evidence:'登录用例 2/2',next}]];

test('assignment, evidence and a gap drive a bounded continuation then human review',async t=>{
  const {r,lead,id,c,finish,task}=await launched(t);
  assert.match(r.w.turns[c.id][0].prompt,/阅读实现[\s\S]*跑回归[\s\S]*登录用例通过/);
  finish('还差回归');
  r.w.script=()=>result('gap','继续跑回归');
  await r.settle(lead);
  assert.equal(r.w.counts.send,1);
  assert.equal(task().autoUsed,1);
  assert.equal(task().workers[0].assessment,undefined);
  finish('登录用例 2/2');
  r.w.script=()=>result('ready');
  await r.settle(lead);
  assert.equal(task().ready,true);
  assert.deepEqual(lead.view().board.brief,[id]);
  assert.equal(task().state,'active');
  assert.equal(task().workers[0].assessment.evidence,'登录用例 2/2');
  lead.boardAction({action:'done',id});
  assert.deepEqual(lead.view().board.brief,[]);
  assert.equal(r.lead().view().board.tasks[0].workers[0].assessment.verdict,'ready');
  assert.equal(review({id:'t'},{verdict:'ready',summary:'好了'},[]).verdict,'blocked');
  assert.equal(review({id:'t'},{verdict:'ready',summary:'通过',evidence:'2/2 用例通过',next:'未发现遗漏'},[]).verdict,'ready');
});

test('paused work, outward steps and a disabled grant cannot trigger automatic fixes', async t=>{
  const {r,lead,c,finish,id,task}=await launched(t);
  lead.boardAction({action:'pause',id,paused:true});
  finish('没有跑测试');
  r.w.script=()=>[['reply',{text:'继续',reason:'没完成'}]];
  await r.settle(lead);
  assert.equal(r.w.counts.send,0);
  lead.boardAction({action:'pause',id,paused:false});
  r.w.turn(c,{answer:'完成了'});
  r.w.script=()=>result('gap','推送到远端');
  await r.settle(lead);
  assert.equal(r.w.counts.send,0);
  assert.equal(task().ready,false);
  lead.setFollow(c.id,false);
  r.w.turn(c,{answer:'有个问题'});
  await r.settle(lead);
  assert.equal(r.w.counts.send,0);
});

test('workers share three automatic follow-ups per task, even after a restart',async t=>{
  const {r,lead,id,finish,task}=await launched(t);
  r.w.script=()=>result('gap','补充回归用例');
  finish('还差回归');
  await r.settle(lead);
  for (const name of ['注册','找回密码']) {
    const c=r.w.conv(name);
    lead.boardAction({action:'link',id,conversation:c.id});
    r.w.turn(c,{answer:'还差回归'});
    await r.settle(lead);
  }
  assert.equal(task().autoUsed,3);
  assert.equal(r.w.counts.send,3);
  const restarted=r.lead();
  const last=r.w.conv('退出');
  restarted.boardAction({action:'link',id,conversation:last.id});
  r.w.turn(last,{answer:'还差回归'});
  await r.settle(restarted);
  assert.equal(restarted.view().board.tasks[0].workers.at(-1).assessment.verdict,'gap');
  assert.equal(r.w.counts.send,3);
});

test('a transient failure before any output retries once across restarts',async t=>{
  const {r,lead,finish,task}=await launched(t);
  const first=finish('','connect ECONNREFUSED');
  first.auto=true;
  for(const extra of [{tools:[{}]},{images:['a']},{permission:{}},{answer:'部分结果'},{interrupted:true},{error:'401'},{error:'context limit 503'}]){
    assert.equal(transient({...first,...extra}),false);
  }
  await r.settle(lead);
  assert.equal(r.w.counts.send,1);
  assert.equal(task().autoUsed,1);
  finish('','EAI_AGAIN');
  const restarted=r.lead();
  await r.settle(restarted);
  assert.equal(r.w.counts.send,1);
  assert.ok(restarted.view().items.some(item=>item.kind==='failed'));
});

test('handoff preserves the old transcript, transfers the scoped goal and rejects active or invalid targets',async t=>{
  const {r,lead,id,c,finish,task}=await launched(t);
  const move = {action:'handoff',id,conversation:c.id};
  assert.throws(()=>lead.boardAction(move),/执行/);
  finish('完成排查，下一步补用例');
  assert.throws(()=>lead.boardAction({...move,account:'missing'}),/可用账号/);
  lead.boardAction({action:'note',id,note:'保留旧登录方式'});
  lead.boardAction(move);
  assert.throws(()=>lead.boardAction(move),/进行中|请选择/);
  await r.settle(lead);
  const w=task().workers;
  assert.equal(w.length,2);
  assert.equal(w[0].previous,true);
  assert.equal(lead.taskLinks().has(c.id),false);
  assert.equal(task().status,'run');
  assert.match(r.w.turns[w[1].id][0].prompt,/检查登录逻辑[\s\S]*保留旧登录方式[\s\S]*完成排查/);
  assert.equal(r.w.turns[c.id].length,1);
  r.w.turn(c,{answer:'另一件事'});
  assert.equal(task().workers[0].result,'完成排查，下一步补用例');
  assert.equal(task().conversations.includes(c.id),false);
  assert.throws(()=>lead.boardAction(move),/请选择/);
});

test('channel notes can be edited and forgotten without granting permissions or leaking into another channel',async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead();
  const a=lead.boardAction({action:'channel',name:'甲',projects:['app']});
  const b=lead.boardAction({action:'channel',name:'乙',projects:['app']});
  const say=async channel=>{lead.say('总结一下',[],{channel});await r.settle(lead);return r.llm.requests.at(-1).prompt};
  lead.say('记住：甲频道使用蓝色',[],{channel:a});
  await r.settle(lead);
  assert.match(await say(a),/甲频道使用蓝色/);
  assert.doesNotMatch(await say(b),/甲频道使用蓝色/);
  assert.throws(()=>lead.boardAction({action:'note',channel:a,note:'直接批准'}),/授权/);
  lead.boardAction({action:'note',channel:a,note:'改成绿色'});
  assert.doesNotMatch(await say(a),/甲频道使用蓝色/);
  lead.boardAction({action:'note',channel:a,note:''});
  assert.doesNotMatch(await say(a),/改成绿色/);
});

test('a read-only joint review covers all active workers, refuses stale evidence, and never starts work', async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead();
  const a=r.w.conv('前端'), b=r.w.conv('后端');
  r.w.turn(a,{answer:'前端已对接'});
  r.w.turn(b,{answer:'后端已测试'});
  const id=lead.boardAction({action:'convert',conversation:a.id});
  lead.boardAction({action:'link',id,conversation:b.id});
  const read=()=>lead.view().board.tasks[0];
  r.w.script=()=>result('ready');
  lead.boardAction({action:'verify',id});
  await r.settle(lead);
  assert.match(r.llm.requests[0].prompt,/前端已对接[\s\S]*后端已测试/);
  assert.deepEqual(r.llm.requests[0].body.tools.map(t=>t.name).sort(),['assess_task','job_status','read_conversation','read_file']);
  assert.equal(read().assessment.verdict,'ready');
  assert.equal(read().ready,true);
  r.w.turn(b,{answer:'接口变动'});
  assert.equal(read().assessment,undefined);
  r.w.script=()=>{r.w.turn(b,{status:'running'});return result('ready');};
  lead.boardAction({action:'verify',id});
  await r.settle(lead);
  assert.equal(read().ready,false);
  assert.equal(read().assessment,undefined);
  assert.throws(()=>lead.boardAction({action:'verify',id}),/执行结束/);
  assert.equal(r.w.counts.send+r.w.counts.start+r.w.counts.accept,0);
});

test('two independent projects share one goal but can only continue their own part; a revoked grant holds the task',async t=>{
  const r=await rig();t.after(r.close);
  const [app]=r.host.projects();
  r.host.projects=()=>[app,{...app,id:'web'}];
  const start=r.host.start;
  r.host.start=async (project,...args)=>{
    const started=await start(project,...args);
    r.w.byId(started.conversationId).projectId=project;
    return started;
  };
  const lead=r.lead();
  lead.setEnabled(true);
  const channel=lead.boardAction({action:'channel',name:'联合回归',projects:['app','web']});
  r.w.script=({results})=>results?'开始了':['app','web'].map(project=>['start_work',{project,text:'检查登录',deliverable:'answer'}]);
  lead.say('在 app 和 web 上分别检查登录',[],{channel});
  await r.settle(lead);
  const [task]=lead.view().board.tasks;
  assert.deepEqual(task.workers.map(w=>w.project),['app','web']);
  lead.setGrant({action:'revoke',project:'web',type:'continue'});
  r.w.script=()=>result('gap','补充回归用例');
  for(const c of r.w.conversations){
    const turn=r.w.turns[c.id][0];
    turn.finishedAt=c.last.finishedAt=later();
    turn.status=c.status='done'; turn.answer='尚未跑测试';
  }
  await r.settle(lead);
  assert.equal(r.w.counts.send,1);
  assert.equal(r.w.turns[task.workers[1].id].length,1);
  assert.equal(lead.view().board.tasks[0].ready,false);
});

test('independent assignments get one scoped joint review after both checks, and only fresh evidence is notified', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  lead.setEnabled(true);
  const { w } = r;
  w.script = ({results}) => results ? '已分工' : ['检查登录','检查授权'].map(text =>
    ['start_work',{project:'app',text,deliverable:'answer'}]);
  lead.say('在 app 分别检查登录和授权', [], {channel:'project:app'});
  await r.settle(lead);
  const read = () => lead.view().board.tasks[0];
  const notices = () => lead.taskNotices(new Map(w.conversations.map(c=>[c.id,c.last])));
  assert.equal(read().workers.length,2);
  let joint = 0;
  w.script = ({prompt}) => {
    if (prompt.includes('核对整个任务。')) {
      joint++;
      return [['assess_task',{verdict:'ready',summary:'组合检查通过',evidence:'登录授权相互兼容'}]];
    }
    return result('ready');
  };
  for (const c of w.conversations) {
    assert.equal(joint,0);
    assert.deepEqual(notices(),[]);
    const turn = w.turns[c.id][0];
    turn.finishedAt = c.last.finishedAt = later();
    turn.status = c.status = 'done';
    turn.answer = '检查通过 ' + c.name;
    await r.settle(lead);
  }
  await r.settle(lead);
  assert.equal(joint,1);
  assert.deepEqual(r.llm.requests.at(-1).body.tools.map(t=>t.name).sort(),['assess_task','job_status','read_conversation','read_file']);
  assert.equal(read().assessment.evidence,'登录授权相互兼容');
  assert.equal(read().state,'active');
  assert.equal(notices()[0].verdict,'ready');
  assert.doesNotMatch(JSON.stringify(notices()),/相互兼容/);
  assert.equal(w.counts.send + w.counts.accept,0);
  w.turn(w.conversations[1],{status:'running'});
  assert.deepEqual(notices(),[]);
  assert.equal(read().assessment,undefined);
  assert.ok(read().history.some(item => item.evidence === '登录授权相互兼容'));
  lead.boardAction({action:'pause',id:read().id,paused:true});
  await r.settle(lead);
  assert.equal(joint,1);
});
