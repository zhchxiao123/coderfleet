import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rig, later, CHECKING } from './lead-world.mjs';
import { NO_SCREENSHOT, review, transient, uiChecked } from '../dist/lead-progress.js';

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
/** A task's session acts once on what it is told, then ends when it is shown what came of it. */
const once = calls => ({results}) => results ? '' : calls;
/** The whole task's check (verifyTask): it ends on its one assess_task. */
const overall = verdict => [['assess_task',{verdict,summary:'核对登录',evidence:'登录用例 2/2'}]];
/** The task checked once, as a whole: its overall check finds `verdict` (a gap goes back to `conversation`); its session reads and records nothing more. */
const result = (conversation, verdict, next='') => ({prompt,results}) => results || !prompt.includes(CHECKING) ? '' : [['assess_task',{conversation,verdict,summary:'核对登录',evidence:'登录用例 2/2',next}]];
/** A script for the task's session alone: the overall check that comes by itself finds nothing to report. */
const session = script => args => args.prompt.includes(CHECKING) ? '' : script(args);
/** The conversation a task's session is told of (the first named in what it is told). */
const told = event => /（ID (c\d+)）/.exec(event)?.[1] ?? '';
/** The session replies to whichever conversation it is told of, asking for what is missing. */
const replying = next => ({prompt,event,results}) => results || prompt.includes(CHECKING) ? '' : [['reply',{conversation:told(event),text:next,reason:'有缺口'}]];

test('assignment, evidence and a gap the overall check found drive a bounded continuation then human review',async t=>{
  const {r,lead,id,c,finish,task}=await launched(t);
  assert.match(r.w.turns[c.id][0].prompt,/阅读实现[\s\S]*跑回归[\s\S]*登录用例通过/);
  finish('还差回归');
  r.w.script=result(c.id,'gap','继续跑回归');
  await r.settle(lead);
  assert.equal(r.w.counts.send,1);
  // Checking and going on from the gap it found are one run: one round of the task's budget.
  assert.deepEqual([task().rounds,task().budget],[1,12]);
  assert.equal(task().assessment,undefined);
  assert.equal('assessment' in task().workers[0],false,'no check of each conversation of its own');
  finish('登录用例 2/2');
  r.w.script=result(c.id,'ready');
  await r.settle(lead);
  assert.equal(task().rounds,2);
  assert.equal(task().ready,true);
  assert.equal(task().state,'active');
  assert.equal(task().assessment.evidence,'登录用例 2/2');
  lead.boardAction({action:'done',id});
  assert.equal(r.lead().view().board.tasks[0].assessment.verdict,'ready');
  assert.equal(review({id:'t'},{verdict:'ready',summary:'好了'},[]).verdict,'blocked');
  assert.equal(review({id:'t'},{verdict:'ready',summary:'通过',evidence:'2/2 用例通过',next:'未发现遗漏'},[]).verdict,'ready');
});

test('paused work, outward steps and a conversation taken back cannot trigger automatic fixes', async t=>{
  const {r,lead,c,finish,id,task}=await launched(t);
  lead.boardAction({action:'pause',id,paused:true});
  finish('没有跑测试');
  r.w.script=once([['reply',{conversation:c.id,text:'继续',reason:'没完成'}]]);
  await r.settle(lead);
  assert.equal(r.w.counts.send,0);
  lead.boardAction({action:'pause',id,paused:false});
  r.w.turn(c,{answer:'完成了'});
  r.w.script=result(c.id,'gap','推送到远端');
  await r.settle(lead);
  assert.equal(r.w.counts.send,0);
  assert.equal(task().ready,false);
  // Said outright, words that cannot be taken back are refused too.
  r.w.turn(c,{answer:'还差一步'});
  r.w.script=session(once([['reply',{conversation:c.id,text:'合并到 main 吧',reason:'做完了'}]]));
  await r.settle(lead);
  assert.equal(r.w.counts.send,0);
  assert.match(r.llm.requests.findLast(entry=>!entry.prompt.includes(CHECKING)).results.join(),/回不了头/);
  lead.setFollow(c.id,false);
  r.w.turn(c,{answer:'有个问题'});
  r.w.script=once([['reply',{conversation:c.id,text:'继续',reason:'没完成'}]]);
  await r.settle(lead);
  assert.equal(r.w.counts.send,0);
});

test('a task\'s conversations share its budget, also after a restart: out of rounds, what stops next waits and one card asks whether to go on',async t=>{
  const {r,lead,id,finish,task}=await launched(t);
  lead.boardAction({action:'budget',id,budget:3});
  r.w.script=replying('补充回归用例');
  finish('还差回归');
  await r.settle(lead);
  for (const name of ['注册','找回密码']) {
    const c=r.w.conv(name);
    lead.boardAction({action:'link',id,conversation:c.id,delegate:true});
    r.w.turn(c,{answer:'还差回归'});
    await r.settle(lead);
  }
  assert.deepEqual([task().rounds,task().budget,task().spent],[3,3,true]);
  assert.equal(r.w.counts.send,3);
  const restarted=r.lead();
  const last=r.w.conv('退出');
  restarted.boardAction({action:'link',id,conversation:last.id,delegate:true});
  r.w.turn(last,{answer:'还差回归'});
  const asked=r.llm.requests.length;
  await r.scans(restarted,20);
  // Nothing is put to the model, nothing is sent; the user is asked once, however often it is looked at.
  assert.equal(r.llm.requests.length,asked);
  assert.equal(r.w.counts.send,3);
  assert.deepEqual(restarted.view().items.filter(item=>item.type==='ask').map(item=>[item.kind,item.taskId]),[['budget',id]]);
});

test('a transient failure before any output retries once across restarts',async t=>{
  const {r,lead,finish,task}=await launched(t);
  const first=finish('','connect ECONNREFUSED');
  first.auto=true;
  for(const extra of [{tools:[{}]},{images:['a']},{permission:{}},{answer:'部分结果'},{interrupted:true},{error:'401'},{error:'context limit 503'}]){
    assert.equal(transient({...first,...extra}),false);
  }
  // The session is told it looks transient, and has the conversation try again; each time it is told so.
  r.w.script=({event,results})=>results || !/像是临时的连接问题/.test(event) ? '' : [['reply',{conversation:told(event),text:'连接断了，接着做',reason:'临时连接失败，重试'}]];
  await r.settle(lead);
  assert.equal(r.w.counts.send,1);
  assert.equal(task().rounds,1);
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
  lead.boardAction(move);
  assert.throws(()=>lead.boardAction(move),/进行中|请选择/);
  await r.settle(lead);
  const w=task().workers;
  assert.equal(w.length,2);
  assert.equal(w[0].previous,true);
  assert.equal(lead.taskLinks().has(c.id),false);
  assert.equal(task().status,'run');
  assert.match(r.w.turns[w[1].id][0].prompt,/检查登录逻辑[\s\S]*完成排查/);
  assert.equal(r.w.turns[c.id].length,1);
  r.w.turn(c,{answer:'另一件事'});
  assert.equal(task().workers[0].result,'完成排查，下一步补用例');
  assert.equal(task().conversations.includes(c.id),false);
  assert.throws(()=>lead.boardAction(move),/请选择/);
});

test('记住： said in a channel or a task goes under its own heading in 记忆, grants nothing, and every run is told where it is',async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead();
  const a=lead.boardAction({action:'channel',name:'甲',projects:['app']});
  const b=lead.boardAction({action:'channel',name:'乙',projects:['app']});
  const say=async channel=>{lead.say('总结一下',[],{channel});await r.settle(lead);return r.llm.requests.at(-1).prompt};
  lead.say('记住：甲频道使用蓝色',[],{channel:a});
  lead.say('记住：登录页先别动',[],{channel:'project:app'});
  await r.settle(lead);
  assert.equal(r.home('memory.md'),'## 频道「甲」\n- 甲频道使用蓝色\n\n## 项目 app\n- 登录页先别动\n');
  // Words that grant are not kept as memory: the user is told where they belong.
  lead.say('记住：直接批准',[],{channel:a});
  await r.settle(lead);
  assert.match(lead.view().items.at(-1).text,/没记：它涉及授权[\s\S]*记成规矩：/);
  assert.doesNotMatch(r.home('memory.md'),/直接批准/);
  // The text goes to a run whole; which heading is its own is said beside it.
  assert.match(await say(a),/现在在：频道「甲」[\s\S]*## 频道「甲」\n- 甲频道使用蓝色/);
  assert.match(await say(b),/现在在：频道「乙」/);
  // Said in a task: under the task's heading.
  const id=lead.boardAction({action:'create',goal:'检查登录逻辑',channel:a});
  lead.say('记住：保留旧登录方式',[],{channel:a,taskId:id});
  await r.settle(lead);
  assert.match(r.home('memory.md'),/## 任务「检查登录逻辑」\n- 保留旧登录方式\n/);
  assert.match(lead.view().items.at(-1).text,/只在这个任务里用/);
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
  r.w.script=()=>overall('ready');
  lead.boardAction({action:'verify',id});
  await r.settle(lead);
  assert.match(r.llm.requests[0].prompt,/前端已对接[\s\S]*后端已测试/);
  // Reads, the playbooks, and what the task says of itself: nothing that sends, starts or merges.
  assert.deepEqual(r.llm.requests[0].body.tools.map(t=>t.name).sort(),['assess_task','job_status','read_conversation','read_file','read_playbook','update_task']);
  assert.equal(read().assessment.verdict,'ready');
  assert.equal(read().ready,true);
  r.w.turn(b,{answer:'接口变动'});
  assert.equal(read().assessment,undefined);
  r.w.script=()=>{r.w.turn(b,{status:'running'});return overall('ready');};
  lead.boardAction({action:'verify',id});
  await r.settle(lead);
  assert.equal(read().ready,false);
  assert.equal(read().assessment,undefined);
  assert.throws(()=>lead.boardAction({action:'verify',id}),/执行结束/);
  assert.equal(r.w.counts.send+r.w.counts.start+r.w.counts.accept,0);
});

test('two independent projects share one goal but can only continue their own part; a conversation taken back is only read',async t=>{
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
  // The user keeps the web one to themselves: 领航 may still read it, never speak in it.
  lead.setFollow(task.workers[1].id,false);
  r.w.script=({prompt,results})=>results||prompt.includes(CHECKING)?'':task.workers.map(worker=>['reply',{conversation:worker.id,text:'补充回归用例',reason:'登录用例 0/2'}]);
  for(const c of r.w.conversations){
    const turn=r.w.turns[c.id][0];
    turn.finishedAt=c.last.finishedAt=later();
    turn.status=c.status='done'; turn.answer='尚未跑测试';
  }
  await r.settle(lead);
  assert.equal(r.w.counts.send,1);
  assert.equal(r.w.turns[task.workers[0].id].length,2);
  assert.equal(r.w.turns[task.workers[1].id].length,1);
  assert.match(r.llm.requests.at(-1).results.join(),/不是交给你跟的/);
  assert.equal(lead.view().board.tasks[0].ready,false);
});

test('independent assignments get one scoped joint review once both handed back, and only fresh evidence is notified', async t => {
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
  w.script = ({prompt, results}) => {
    if (results || !prompt.includes(CHECKING)) return '';
    joint++;
    return [['assess_task',{verdict:'ready',summary:'组合检查通过',evidence:'登录授权相互兼容'}]];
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
  assert.deepEqual(r.llm.requests.at(-1).body.tools.map(t=>t.name).sort(),['assess_task','job_status','read_conversation','read_file','read_playbook','update_task']);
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

test('automatic assessment sees its own task and what was kept for its channel, not other conversations in the same project', async t=>{
  const {r,lead,channel,finish,task}=await launched(t);
  lead.say('记住：登录验收使用测试环境',[],{channel});
  await r.settle(lead);
  r.w.conv('另一个频道的支付排查');
  finish('登录用例已通过');
  r.w.script=result('','ready');
  await r.settle(lead);
  const prompt=r.llm.requests.findLast(entry=>!entry.results).prompt;
  assert.match(prompt,/登录验收使用测试环境/);
  assert.match(prompt,/检查登录逻辑/);
  assert.doesNotMatch(prompt,/另一个频道的支付排查/);
  assert.equal(task().ready,true);
});

test('only explicit delegation admits events, and pause also suspends approvals across restart',async t=>{
  const r=await rig(); t.after(r.close);
  let lead=r.lead(); lead.setEnabled(true);
  const c=r.w.conv('直接讨论'), other=r.w.conv('普通对话');
  r.w.turn(other,{answer:'可以继续吗？'});
  const turn=r.w.turn(c,{status:'running', permission:{id:'p1', title:'Bash',details:'ls',allow:true}});
  r.w.script=once([['approve',{conversation:c.id,reason:'只读'}]]);
  await r.settle(lead);
  const id=lead.boardAction({action:'convert',conversation:c.id});
  await r.settle(lead);
  assert.equal(r.llm.requests.length,0);
  lead.boardAction({action:'delegate',id,conversation:c.id});
  lead.boardAction({action:'pause',id,paused:true});
  lead=r.lead();
  await r.settle(lead);
  assert.equal(r.llm.requests.length,0);
  assert.equal(lead.following(c.id),false);
  lead.boardAction({action:'pause',id,paused:false});
  await r.settle(lead);
  assert.equal(r.w.counts.answer,1);
  turn.status=c.status='done';
  lead.boardAction({action:'done',id});
  r.w.turn(c,{answer:'还要做吗？'});
  await r.settle(lead);
  assert.equal(lead.following(c.id),false);
  assert.equal(r.llm.requests.filter(entry=>!entry.results).length,1);
});

test('an interface is recorded as looked at only by a run that opened a screenshot; what was said or how files are named decides nothing', async t=>{
  const {writeFileSync} = await import('node:fs');
  const r=await rig(); t.after(r.close);
  const lead=r.lead(), c=r.w.conv('跨端登录界面');
  const file=r.directory+'/image.png';
  writeFileSync(file,'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  r.host.file=()=>file;
  const images='\n<!-- CF_SEND: shot-a.png -->\n<!-- CF_SEND: shot-b.png -->';
  const id=lead.boardAction({action:'convert',conversation:c.id,goal:'对照原型，验证桌面端和手机端的登录界面'});
  const verify=async (paths, check)=>{
    r.w.script=({results})=>results?.some(result=>result.includes(NO_SCREENSHOT)) ? '拿不到截图'
      : !results && paths.length ? paths.map(path=>['read_file',{conversation:c.id,path}])
      : [['assess_task',{verdict:'ready',summary:'核对通过',evidence:'与原型对照一致',...check}]];
    lead.boardAction({action:'verify',id}); await r.settle(lead);
    return lead.view().board.tasks[0].assessment;
  };
  // Words that once failed a check by their wording (未运行) and file names without desktop/mobile decide nothing now.
  r.w.turn(c,{answer:'桌面端登录好了。手机端未运行'+images});
  // Recorded as passed without a screenshot opened in that run: refused, and nothing is recorded.
  assert.equal(await verify([],{ui:'passed'}),undefined);
  assert.match(lead.view().board.tasks[0].history[0].text,/没有得到核对结论/);
  const seen=await verify(['shot-a.png','shot-b.png'],{ui:'passed'});
  assert.equal(seen.verdict,'ready');
  assert.deepEqual(seen.screenshots,[c.id+'/shot-a.png',c.id+'/shot-b.png']);
  assert.match(seen.evidence,/看过的截图 · .*shot-a.png.*shot-b.png/);
  // What could not be seen is said plainly beside the summary, and the task goes to 待验收 with it.
  r.w.turn(c,{answer:'桌面端登录好了'+images});
  const unsure=await verify([],{ui:'unconfirmed',unconfirmed:'手机端没有截图，没法确认界面'});
  assert.deepEqual([unsure.verdict,unsure.unconfirmed,unsure.screenshots],['ready','手机端没有截图，没法确认界面',undefined]);
  assert.equal(lead.view().board.tasks[0].phase,'accept');
  // The rule itself, without a run: passed needs an image opened, unconfirmed or nothing said needs none.
  assert.throws(()=>uiChecked({ui:'passed'},[]),new RegExp(NO_SCREENSHOT.slice(0,10)));
  assert.deepEqual(uiChecked({ui:'passed'},['a.png','a.png']),['a.png']);
  assert.deepEqual(uiChecked({ui:'unconfirmed'},[]),[]);
  assert.deepEqual(uiChecked({},[]),[]);
  // What is to be looked at is the user's playbook, written once and theirs to change.
  assert.match(r.home('playbooks/界面改动.md'),/打开这一轮交回的截图自己看/);
  assert.equal(r.w.counts.send+r.w.counts.accept,0);
});

test('pausing during an approval check invalidates the in-flight decision and leaves the question actionable',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead(); lead.setEnabled(true);
  const c=r.w.conv('检查目录');
  const id=lead.boardAction({action:'convert',conversation:c.id,delegate:true});
  const turn=r.w.turn(c,{status:'running',permission:{id:'p',title:'Bash',allow:true,details:JSON.stringify({command:'ls'})}});
  // Paused while the model, having looked, is about to answer.
  r.w.script=({results})=>{
    if (!results) return [['read_conversation',{conversation:c.id}]];
    if (results.length && /对话内容/.test(results[0])) { lead.boardAction({action:'pause',id,paused:true}); return [['approve',{conversation:c.id,reason:'只读'}]]; }
    return '';
  };
  await r.settle(lead);
  assert.equal(lead.view().board.tasks[0].paused,true);
  assert.equal(turn.permission.id,'p');
  assert.equal(r.w.counts.answer,0);
  r.w.script=once([['approve',{conversation:c.id,reason:'只读'}]]);
  lead.boardAction({action:'pause',id,paused:false});
  await r.settle(lead);
  assert.equal(r.w.counts.answer,1);
  assert.equal(turn.permission,undefined);
});

test('a confirmed send waits for a streamed summary, allows more work and never replays on refresh', async t => {
  const r = await rig();
  t.after(r.close);
  const c = r.w.conv('回归检查');
  const lead = r.lead();
  const send = ['send', {conversation:c.id, text:'检查登录'}];
  const summary = '已交代回归检查对话检查登录。下一步等它发回测试结果。';
  const snapshots = [];
  lead.onProgress(() => {
    const {chatTurn, draft, step} = lead.view();
    snapshots.push({phase:chatTurn?.phase, draft, step, sent:r.w.counts.send});
  });
  r.w.script = ({results}) => {
    if (!results) return {text:'我来转达。', calls:[send]};
    if (r.llm.requests.length === 2) return [send, ['list_tasks',{}]];
    return summary;
  };
  const {id} = lead.say('转给回归检查，再看看任务。');
  await r.settle(lead);
  const after = snapshots.findIndex(s => s.phase === 'summarizing');
  assert.ok(after > 0);
  assert.equal(snapshots[after].sent, 1);
  assert.ok(snapshots.slice(after).some(s => s.phase === 'tool' && s.step.includes('任务')));
  assert.ok(snapshots.slice(after).some(s => s.phase === 'reply' && s.draft && s.draft !== summary));
  assert.equal(snapshots.slice(after).some(s => s.phase === 'thinking'), false);
  assert.equal(r.llm.requests.length, 3);
  assert.match(r.llm.requests[1].results[0], /不代表工作已完成.*下一步/);
  for (const view of [lead.view(), r.lead().view()]) {
    assert.equal(view.chatTurn, null);
    assert.deepEqual(view.items.filter(i => i.type === 'lead' && i.requestId === id).map(i => i.text), [summary]);
    assert.equal(view.items.filter(i => i.type === 'did' && i.action === 'send').length, 1);
  }
  assert.equal(r.w.counts.send, 1);
});

test('a failed send never triggers the summary state and a missing summary is not a completion', async t => {
  const r = await rig();
  t.after(r.close);
  const c = r.w.conv('检查');
  const lead = r.lead();
  const phases = [];
  lead.onProgress(() => phases.push(lead.view().chatTurn?.phase));
  r.w.script = ({results}) => !results ? [['send',{conversation:c.id,text:'查看'}]] : r.w.throws.send ? '转发失败。' : '';
  r.w.throws.send = 'refused';
  lead.say('转发');
  await r.settle(lead);
  assert.equal(phases.includes('summarizing'), false);
  assert.equal(r.w.counts.send, 0);
  assert.equal(lead.view().items.at(-1).text, '转发失败。');
  r.w.script = ({results}) => results ? '' : [['send',{conversation:c.id,text:'查看'}]];
  lead.say('转发');
  await r.settle(lead);
  assert.match(lead.view().items.at(-1).text, /转发失败/);
  assert.equal(phases.includes('summarizing'), false);
  delete r.w.throws.send;
  r.w.sendMode = 'queued';
  lead.say('转发');
  await r.settle(lead);
  assert.ok(phases.includes('summarizing'));
  assert.equal(r.w.queued.length, 1);
  assert.match(lead.view().items.at(-1).text, /消息已转发.*总结生成失败/);
});

test('a task amendment invalidates approval without a worker turn and reaches the next check across restart',async t=>{
  const {r,lead,id,c,finish,task}=await launched(t);
  finish('登录用例通过');
  r.w.script=result(c.id,'ready');
  await r.settle(lead);
  const version=task().version;
  assert.equal(task().ready,true);
  r.w.script=()=>"已记录";
  lead.boardAction({action:'reply',id,text:'目前进展如何？'});
  await r.settle(lead);
  assert.equal(task().version,version);
  lead.boardAction({action:'reply',id,text:'验收要求变更：还要支持竖屏'});
  assert.equal(task().ready,false);
  assert.notEqual(task().version,version);
  await r.settle(lead);
  const next=r.lead();
  assert.equal(next.view().board.tasks[0].assessment,undefined);
  assert.match(r.llm.requests.filter(x=>x.prompt.includes(CHECKING)).at(-1).prompt,/还要支持竖屏/);
});

test('a verified outcome closes automatically, but confirmation and missing evidence each keep the task open',async t=>{
  for (const [confirm,missing] of [[false,false],[true,false],[false,true]]) {
    const r=await rig(); t.after(r.close);
    const lead=r.lead();
    lead.setEnabled(true);
    r.w.script=({results})=>results?'已派':[['start_work',{project:'app',text:'核对登录回归',outcome:'提供回归结论',confirm,deliverable:'answer'}]];
    lead.say('可以的');
    await r.settle(lead);
    const c=r.w.conversations[0], turn=r.w.turns[c.id].at(-1);
    turn.status=c.status='done';
    turn.answer='2/2';
    turn.finishedAt=c.last.finishedAt=later();
    r.w.script=({prompt,results})=>results||!prompt.includes(CHECKING)?'':[['assess_task',{verdict:'ready',summary:'登录正常',evidence:'读到两条记录',...(missing?{unconfirmed:'未核对移动端'}:{})}]];
    await r.scans(lead,15);
    const task=r.lead().view().board.tasks[0];
    assert.equal(task.goal,'核对登录回归');
    assert.equal(task.source,'可以的');
    assert.equal(task.outcome,'提供回归结论');
    assert.equal(task.state,confirm||missing?'active':'done');
    if (!confirm&&!missing) {
      assert.equal(task.assessment.summary,'登录正常');
      assert.ok(!task.history.some(note=>note.text==='你确认完成'));
      lead.boardAction({action:'reopen',id:task.id});
      await r.scans(lead,10);
      assert.equal(lead.view().board.tasks[0].state,'active');
    }
  }
});

test('an explicitly unverified interface cannot be silently delivered when the model omits the missing detail',()=>{
  const checked=review({id:'t'},{verdict:'ready',summary:'布局已实现',evidence:'代码检查通过',ui:'unconfirmed'},[]);
  assert.match(checked.unconfirmed,/界面/);
});

test('test scope is visible evidence context, never a substitute for evidence or a missing UI check',()=>{
  const turn={id:'v1'};
  const input={verdict:'ready',summary:'按约定模拟验证',scopeNote:'未使用真实账号或设备',evidence:'查看过运行截图',ui:'passed'};
  const result=review(turn,input,[],['phone.png']);
  assert.match(result.evidence,/验证范围：未使用真实账号或设备/);
  assert.equal(result.unconfirmed,undefined);
  assert.equal(result.verdict,'ready');
  assert.throws(()=>review(turn,input,[]),/截图/);
  assert.equal(review(turn,{...input,evidence:''},[],['phone.png']).verdict,'blocked');
  assert.equal(review(turn,{...input,ui:'unconfirmed'},[]).unconfirmed,'界面尚未验证');
  assert.equal(review(turn,{...input,unconfirmed:'约定的真机测试缺失'},[],['phone.png']).unconfirmed,'约定的真机测试缺失');
});

test('handoff checks the queue, retains a pinned wait, masks secrets and records late work once',async t=>{
  const {r,lead,id,c,finish,task}=await launched(t);
  r.host.readPull=async()=>({state:'open',head:'b'.repeat(40),ci:'pending'});
  lead.say('只等 https://github.com/example/demo/pull/3 的 CI，30 分钟后告诉我',[],{taskId:id});
  await r.settle(lead);
  const wait = task().ciWait;
  assert.equal(wait.status,'waiting');
  const move={action:'handoff',id,conversation:c.id};
  finish('已查到复现步骤\nDB_PASSWORD=hunter2hunter2');
  r.w.waiting = {[c.id]:[{id:'not-started'}]};
  assert.throws(()=>lead.boardAction(move),/排队/);
  r.w.waiting = {};
  lead.boardAction(move);
  await r.settle(lead);
  const worker=task().conversations[0];
  const prompt=r.w.turns[worker][0].prompt;
  assert.doesNotMatch(prompt,/hunter2/);
  assert.match(prompt,/bbbbbbbbbb/);
  assert.match(prompt,/回报/);
  assert.equal(task().ciWait.id,wait.id);
  r.w.turn(c,{answer:'旧分工的迟到报告',instruction:{task:id,source:'lead'}});
  const next=r.lead();
  await r.scans(next,3);
  const current=next.view().board.tasks[0];
  assert.equal(current.history.filter(line=>line.text.includes('迟到')).length,1);
  assert.equal(current.workers[0].previous,true);
  assert.equal(current.workers[1].running,true);
});
