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
  lead.boardAction({action:'pinChannel',channel,pinned:true});
  assert.equal(r.lead().view().board.channels.find(c=>c.id===channel).pinned,true);
  assert.throws(()=>lead.boardAction({action:'pinChannel',channel:'project:app',pinned:true}));
  lead.boardAction({action:'pinChannel',channel,pinned:false});
  assert.equal(r.lead().view().board.channels.find(c=>c.id===channel).pinned,false);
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
  assert.equal(lead.taskLinks().get(a.id).dispatched,false);
  assert.equal(lead.taskLinks().get(b.id).taskId,id);
  assert.throws(()=>lead.boardAction({action:'convert',conversation:a.id}),/已关联/);
  assert.throws(()=>lead.boardAction({action:'done',id}),/先处理/);
  assert.equal(lead.view().board.tasks[0].status,'run');
  running.status=b.status='done';
  // Only linked: nobody checks them, and nothing was asked. The task is not the user's to decide, it just stands still, and says why.
  const stopped=lead.view().board.tasks[0];
  assert.deepEqual([stopped.status,stopped.phase,stopped.label,stopped.ready],['held','held','停着',false]);
  assert.match(stopped.guide,/只是关联，领航不替你跟/);
  assert.equal(stopped.canFinish,true);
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
  const card = lead.view().items.at(-1);
  assert.deepEqual([card.kind, card.asked, card.options, card.free], ['projectChoice', '在哪个项目执行？', ['app', 'web'], false]);
  await lead.answerAsk(card.id, { answer: '取消' });
  lead.say('在 app 排查登录',[],{channel});
  await r.settle(lead);
  assert.equal(r.w.counts.start,1);
  assert.equal(lead.view().board.tasks[0].channel,channel);
});

test('a project card survives restart, lists every eligible project, and dispatches the selected one once', async t => {
  const r = await rig(); t.after(r.close);
  const [app] = r.host.projects();
  const ids = Array.from({ length: 64 }, (_, i) => 'client-' + i);
  r.host.projects = () => [app, ...ids.map(id => ({ ...app, id }))];
  const started = [];
  const start = r.host.start;
  r.host.start = async (...args) => { started.push(args.slice(0, 3)); return start(...args); };
  const lead = r.lead();
  const channel = lead.boardAction({ action: 'channel', name: '客户端', projects: ids });
  lead.boardAction({ action: 'pinProject', channel: 'project:client-63', pinned: true });
  r.w.script = ({ results }) => results ? '已派发' : [['start_work', { text: '核对登录页', deliverable: 'answer' }]];
  const ask = async () => {
    lead.say('开始核对登录页', [], { channel });
    await r.settle(lead);
    return lead.view().items.findLast(item => item.kind === 'projectChoice' && !item.resolved);
  };
  const first = await ask();
  assert.deepEqual(first.options, [ids.at(-1), ...ids.slice(0, -1)]);
  assert.equal(first.asked, '在哪个项目执行？');
  await lead.answerAsk(first.id, { answer: '取消' });
  assert.deepEqual(started, []);
  const second = await ask();
  const resumed = r.lead();
  await assert.rejects(resumed.answerAsk(second.id, { answers: { project: 'app' } }), /可用项目/);
  await assert.rejects(resumed.answerAsk(second.id, { answer: ids[0] }, 'lead'), /本人/);
  const choice = { answers: { project: ids[52] } };
  const both = await Promise.allSettled([resumed.answerAsk(second.id, choice), resumed.answerAsk(second.id, choice)]);
  assert.deepEqual(both.map(r => r.status), ['fulfilled', 'fulfilled']);
  assert.equal(both[1].value, 'processed');
  assert.equal(await r.lead().answerAsk(second.id, choice), 'processed');
  assert.deepEqual(started, [[ids[52], 'a', '核对登录页']]);
  assert.equal(resumed.view().items.find(item => item.id === second.id).resolved.answer, ids[52]);
});

test('a saved task offers only its channel projects and starts that same task after the choice', async t => {
  const r = await rig(); t.after(r.close);
  const [app] = r.host.projects();
  r.host.projects = () => [app, { ...app, id: 'web' }, { ...app, id: 'docs' }];
  const lead = r.lead();
  const channel = lead.boardAction({ action: 'channel', name: '客户端', projects: ['app', 'web'] });
  const id = lead.boardAction({ action: 'create', goal: '检查登录跳转', channel });
  r.w.script = ({ said, results }) => results ? '好' : said.startsWith('开始稍后')
    ? [['start_saved_task', { task: id }]]
    : [['start_work', { text: '检查登录跳转', deliverable: 'answer' }]];
  lead.say('开始稍后的登录任务');
  await r.settle(lead);
  const card = lead.view().items.find(item => item.kind === 'projectChoice');
  assert.deepEqual(card.options, ['app', 'web']);
  assert.equal(r.w.counts.start, 0);
  await lead.answerAsk(card.id, { answers: { project: 'web' } });
  await r.settle(lead);
  assert.equal(r.w.counts.start, 1);
  assert.deepEqual(lead.view().board.tasks.map(t => [t.id, t.project]), [[id, 'web']]);
});

test('an omitted project uses the sole project or the channel target without a card', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  r.w.script = ({ results }) => results ? '好' : [['start_work', { text: '核对结果' }]];
  lead.say('开始核对结果');
  await r.settle(lead);
  const [app] = r.host.projects();
  r.host.projects = () => [app, { ...app, id: 'web' }];
  lead.say('开始核对网页', [], { channel: 'project:web' });
  await r.settle(lead);
  assert.deepEqual(r.lines().filter(i => i.type === 'intent' && i.action === 'start').map(i => i.projectId), ['app', 'web']);
  assert.equal(r.lines().some(i => i.kind === 'projectChoice'), false);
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
  assert.equal(suggestion.history[0].evidence,'先记下修登录，建议一个后续动作');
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
  assert.deepEqual(lead.taskLinks().get(r.w.conversations[0].id),{taskTitle:'检查登录跳转', taskId:id, dispatched:true});
});

test('a task progress question is read-only and shows the actual paused task, not its own pending reply',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead(), worker=r.w.conv('验证授权');
  r.w.turn(worker,{answer:'用例通过\n<!-- CF_SEND: report.md -->'});
  const id=lead.boardAction({action:'convert',conversation:worker.id});
  lead.boardAction({action:'pause',id,paused:true});
  lead.boardAction({action:'create',goal:'不相关的登录任务',channel:'project:app'});
  r.w.script=({results})=>results?'验收依据见报告':[['list_tasks',{status:'results'}],['read_task',{task:id}]];
  lead.boardAction({action:'reply',id,text:'目前进展如何？'});
  await r.settle(lead);
  assert.deepEqual(r.llm.requests[0].body.tools.map(x=>x.name).sort(),['job_status','list_tasks','present_ui','read_conversation','read_file','read_task']);
  const prompt=r.llm.requests[0].prompt;
  assert.match(prompt,/"paused":true/);
  assert.match(prompt,/"status":"held"/);
  assert.doesNotMatch(prompt,/不相关的登录任务|领航在安排/);
  assert.match(JSON.stringify(r.llm.requests.at(-1)),/report.md/);
  assert.equal(r.w.counts.send+r.w.counts.start,0);
});

test('agent and UI agree about linked project history, isolated channels and task search',async t=>{
  const r=await rig(); t.after(r.close);
  const channel=r.lead().boardAction({action:'channel',name:'版本发布',projects:['app']});
  r.seed([
    {type:'note',id:'event',projectId:'app',text:'签名检查通过'},
    {type:'user',id:'private',channel:'elsewhere',projectId:'app',text:'不属于本频道的消息'},
  ].map(i=>({...i,at:new Date().toISOString()})));
  const lead=r.lead();
  lead.boardAction({action:'create',channel,goal:'登录回归'});
  lead.boardAction({action:'create',channel:'project:app',goal:'不属于本频道的任务'});
  for(let i=0;i<24;i++)lead.boardAction({action:'create',channel,goal:'其他任务 '+i});
  r.w.script=({results})=>results?'已找到':[['list_tasks',{query:'登录',status:'later'}]];
  lead.say('有哪些任务？',[],{channel});
  await r.settle(lead);
  const prompt=r.llm.requests[0].prompt;
  assert.match(prompt,/签名检查通过/);
  assert.match(prompt,/"total":25,"next":20/);
  assert.doesNotMatch(JSON.stringify(r.llm.requests),/不属于本频道/);
  assert.match(JSON.stringify(r.llm.requests.at(-1)),/登录回归/);
  assert.equal(r.w.counts.start,0);
});

test('an unlinked channel cannot inspect or send to an unrelated conversation',async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead(), c=r.w.conv('原项目里的对话');
  r.w.turn(c,{answer:'仅原项目内可见'});
  const channel=lead.boardAction({action:'channel',name:'空频道',projects:[]});
  r.w.script=({results})=>results?'请先指定项目':[['read_conversation',{conversation:c.id}],['send',{conversation:c.id,text:'继续'}]];
  lead.say('查看项目再继续',[],{channel});
  await r.settle(lead);
  assert.doesNotMatch(JSON.stringify(r.llm.requests),/原项目里的对话|仅原项目内可见/);
  assert.equal(r.w.counts.send,0);
});

test('project shortcuts use only lead history and unfinished work, independently of running containers and ordinary chats', async t => {
  const r = await rig(); t.after(r.close);
  const [project] = r.host.projects();
  const names = ['quiet','chat','recent','older','stopped','expired','work-b','work-a','done'];
  r.host.projects = () => names.map(id => ({...project, id, running:id !== 'stopped'}));
  const ordinary = r.w.conv('活跃的普通对话');
  ordinary.projectId = 'chat';
  r.w.turn(ordinary, {answer:'刚刚回复'});
  const ago = days => new Date(Date.now() - days * 86400000).toISOString();
  const lines = [['expired',31],['recent',1],['older',29],['stopped',2]].map(([name,days]) =>
    ({id:name, type:'user', channel:'project:'+name, at:ago(days), text:'检查进度'}));
  r.seed([...lines, ...Array.from({length:180}, (_,i) => ({id:'f'+i,type:'user',text:'全部',at:ago(0)}))], {});
  const {writeFileSync} = await import('node:fs');
  const custom = {id:'custom',name:'自建',purpose:'',projects:['quiet'],defaultProject:''};
  writeFileSync(r.directory+'/lead/board.json', JSON.stringify({channels:[custom], tasks:['work-b','work-a','done'].map(name => ({
    id:name,channel:'project:'+name,project:name,state:name==='done'?'done':'later',title:name,goal:name,
    conversations:[],history:[],updated:name==='done'?ago(45):'',
  }))}));
  let lead = r.lead();
  const all = lead.view().board;
  const list = () => lead.view().board.projectShortcuts;
  const pin = (name,pinned) => lead.boardAction({action:'pinProject',channel:'project:'+name,pinned});
  const visible = ['recent','stopped','older','work-a','work-b'].map(name=>'project:'+name);
  assert.deepEqual(list(), visible);
  assert.equal(all.channels.length,names.length+1);
  pin('quiet',true); pin('quiet',true); pin('older',true);
  lead = r.lead();
  assert.deepEqual(list(), ['project:older','project:quiet',...visible.filter(id=>id!=='project:older')]);
  pin('older',false); pin('quiet',false);
  assert.deepEqual(list(), visible);
  assert.deepEqual(lead.view().board.channels, all.channels);
  assert.deepEqual(lead.view().board.tasks, all.tasks);
  assert.equal(r.lines().length,184);
  assert.throws(()=>pin('unknown',true));
  assert.throws(()=>lead.boardAction({action:'pinProject',channel:'custom',pinned:true}));
  assert.throws(()=>pin('quiet','true'));
  lead.say('首次使用',[],{channel:'project:quiet'});
  assert.deepEqual(list(), ['project:quiet', ...visible]);
  await r.settle(lead);
});

test('a chat dispatch ties the lead reply to its implicit task and preserves the origin',async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead();
  r.w.script=({results})=>results?'已派发':[['start_work',{project:'app',text:'核对登录',deliverable:'answer'}]];
  lead.say('跑一遍登录用例',[],{channel:'project:app'});
  await r.settle(lead);
  const state=lead.view(), task=state.board.tasks[0];
  assert.equal(state.items.find(i=>i.type==='lead').taskId,task.id);
  assert.equal(lead.taskLinks().get(task.conversations[0]).dispatched,true);
});

test('a delivery branch distinguishes queued, running and stopped work and only shows a merge decision with a card; a task of one code branch is never checked as a whole and is 待验收 once merged', async t => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const r = await rig(); t.after(r.close);
  const c = r.w.conv('统一时区');
  const job = r.w.branch(c, { owner: { taskId: 'task', reviewPolicy: 'required' } });
  const environment = { id: job.id, branch: job.branch, directory: job.directory, start: 'main', base: 'b0', checkout: 'main', target: 'main', from: 'user' };
  const part = { goal: '统一时区', check: '', steps: [], environment };
  const at = new Date().toISOString();
  const board = (extra = {}) => {
    mkdirSync(join(r.directory, 'lead'), { recursive: true });
    writeFileSync(join(r.directory, 'lead', 'board.json'), JSON.stringify({ channels: [], tasks: [{ id: 'task', channel: 'project:app', title: '统一时区', goal: '统一时区', project: 'app', state: 'active',
      pinned: false, updated: at, history: [], conversations: [c.id], assignments: { [c.id]: part }, ...extra }] }));
  };
  board();
  r.seed(null, { enabled: true, since: at, handled: [], rules: [], manual: [], dismissed: {}, pending: [] });
  let lead = r.lead();
  const task = () => lead.view().board.tasks[0];
  const stand = () => { const d = task().workers.find(w => w.id === c.id).delivery; return [d.stage, d.stageLabel, d.note]; };
  const turn = r.w.turn(c, { status: 'running' });
  assert.deepEqual(stand().slice(0, 2), ['working', '在做']);
  Object.assign(turn, { status: 'failed', error: '额度用完了', finishedAt: at });
  assert.deepEqual(stand(), ['stopped', '执行失败', '额度用完了']);
  // Handed back with uncommitted changes: review first, then pending the commit.
  turn.status = c.status = 'done';
  r.w.pending = { [c.id]: ['src/a.ts'] };
  job.candidate = r.w.candidate(c.id);
  assert.deepEqual(stand().slice(0, 2), ['pending', '待复审']);
  assert.equal(task().running, 0, 'a review that has not started is not running');
  const reviewed = state => ({ id: 'rv' + state, conversation: 'rc', turn: 'rt', account: 'b', head: job.candidate.head, tree: job.candidate.tree, after: turn.id, by: 'rule', state, at });
  board({ next: '等你在卡片上决定是否继续', branchReviews: { [c.id]: [reviewed('running')] } });
  lead = r.lead();
  assert.deepEqual(stand().slice(0, 2), ['reviewing', '复审中']);
  assert.deepEqual([task().phase, task().line, task().next], ['work', '复审中', '']);
  board({ branchReviews: { [c.id]: [reviewed('changes')] } });
  lead = r.lead();
  assert.deepEqual(stand().slice(0, 2), ['review-failed', '复审要改']);
  assert.deepEqual(task().steps, []);
  board({ branchReviews: { [c.id]: [reviewed('pass')] } });
  lead = r.lead();
  assert.deepEqual(stand(), ['pending', '待提交', '成果没齐：有改了没提交的文件 src/a.ts']);
  // Passed, complete, the task's one code branch: its review is its check. The merge is decided next, with no overall check.
  r.w.pending = {};
  job.candidate = r.w.candidate(c.id);
  board({ branchReviews: { [c.id]: [{ ...reviewed('pass'), head: job.candidate.head }] } });
  lead = r.lead();
  assert.deepEqual(stand().slice(0, 2), ['pending', '待处理合并']);
  assert.deepEqual([task().phase, task().assessment], ['held', undefined]);
  assert.match(task().guide, /分支已交回，尚未合并/);
  // Decided: 合并中; decided and not in the target: the user's again, why in the note.
  job.approved = { target: 'main', head: job.candidate.head, key: job.candidate.key };
  assert.deepEqual(stand().slice(0, 2), ['merging', '合并中：合到 main']);
  job.mergeError = '合进了 research，不算交付';
  assert.deepEqual(stand(), ['stopped', '合并未完成', '确认了合并，但还没合进 main：合进了 research，不算交付']);
  // A second conversation in the task: checked as a whole first, so the branch waits for that check.
  delete job.approved; delete job.mergeError;
  const other = r.w.conv('文档');
  r.w.turn(other, { status: 'done', answer: '写好了' });
  board({ conversations: [c.id, other.id], delegated: [other.id], branchReviews: { [c.id]: [{ ...reviewed('pass'), head: job.candidate.head }] } });
  lead = r.lead();
  assert.deepEqual(stand(), ['pending', '待整体核对', '等这件任务的整体核对，通过后才出合并决定']);
  // Merged (closed by the facts, kept on the task): 已合并, and the task of one code branch is 待验收 without an overall check.
  delete r.w.jobs[c.id]; c.job = '';
  const delivered = { key: job.candidate.key, target: 'main', head: job.candidate.head, commit: 'c'.repeat(40), landing: job.candidate.landing, loose: [], only: false, at, branch: job.branch };
  board({ deliveries: { [c.id]: delivered } });
  lead = r.lead();
  assert.deepEqual(stand().slice(0, 2), ['merged', '已合入 main']);
  assert.deepEqual([task().phase, task().assessment.verdict], ['accept', 'ready']);
  assert.deepEqual(lead.taskNotices(new Map([[c.id, { id: turn.id, finishedAt: at }]])).map(notice => notice.verdict), ['ready']);
  // Results only: 已收尾, and such a task is checked as a whole (nothing of code to review).
  board({ deliveries: { [c.id]: { ...delivered, only: true, commit: '' } } });
  lead = r.lead();
  assert.deepEqual(stand().slice(0, 2), ['closed', '已收尾：只交成果，不入库']);
  assert.equal(task().assessment, undefined, 'not checked by a merge: it waits for its overall check');
  // Closed with no record of a delivery: 已收尾 as well.
  board();
  lead = r.lead();
  assert.deepEqual(stand().slice(0, 2), ['closed', '已收尾：分支关了，没有合并']);
});

test('repeated proactive suggestions stay in the original channel, never duplicating or dispatching an active task',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  const proposal={action:'suggest',goal:'核查 PR #511 的远端提交',channel:'project:app'};
  const id=lead.boardAction(proposal);
  assert.equal(lead.boardAction({...proposal,goal:'核查  PR #511 的远端提交 '}),id);
  assert.equal(r.lead().boardAction(proposal),id);
  assert.equal(lead.view().board.tasks.length,1);
  assert.equal(lead.view().board.tasks[0].state,'suggested');
  assert.equal(r.w.counts.start,0);
  assert.notEqual(lead.boardAction({...proposal,channel:''}),id);
});

test('one scan shares a conversation list across event detection, reviews and checks, and the next scan refreshes it', async t => {
  const r = await rig(); t.after(r.close);
  r.seed([], { enabled: true, patrol: false });
  const lead = r.lead();
  const conversation = r.w.conv('a');
  r.w.turn(conversation, { status: 'running' });
  lead.boardAction({ action: 'convert', conversation: conversation.id });
  const reads = t.mock.method(r.host, 'conversations');
  lead.scan();
  assert.equal(reads.mock.callCount(), 1);
  lead.scan();
  assert.equal(reads.mock.callCount(), 2);
});

test('a task is named by the short title 领航 wrote, not the user\'s words; without one (or one too long) the goal\'s start stays', async t => {
  const { taskTitle } = await import('../dist/lead-board.js');
  assert.equal(taskTitle('发到对应的项目里面去里面可以做', ' iOS 测试版上传  TestFlight '), 'iOS 测试版上传 TestFlight');
  assert.equal(taskTitle('跑回归'), '跑回归');
  assert.equal(taskTitle('跑回归', '很'.repeat(41)), `${'很'.repeat(39)}…`);
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const id = lead.boardAction({ action:'create', goal:'帮我把 iOS 测试版打包传到 TestFlight，发到对应的项目里面去里面可以做', title:'iOS 测试版上传 TestFlight', channel:'project:app' });
  const task = r.lead().view().board.tasks.find(item => item.id === id);
  assert.equal(task.title, 'iOS 测试版上传 TestFlight');
  assert.match(task.goal, /发到对应的项目里面去/);
});

test('a held task says why it is held: 已暂停 when the user paused it, 执行失败 when its round failed, else 停着', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const paused = r.w.conv('暂停的'), failed = r.w.conv('失败的'), linked = r.w.conv('只关联的');
  r.w.turn(paused, { answer: '一半' });
  const pausedId = lead.boardAction({ action: 'convert', conversation: paused.id });
  lead.boardAction({ action: 'pause', id: pausedId, paused: true });
  const turn = r.w.turn(failed, { status: 'running' });
  const failedId = lead.boardAction({ action: 'convert', conversation: failed.id });
  Object.assign(turn, { status: 'failed', error: '额度用完了', finishedAt: new Date().toISOString() }); failed.status = 'failed';
  r.w.turn(linked, { answer: '好了' });
  const linkedId = lead.boardAction({ action: 'convert', conversation: linked.id });
  const shown = id => { const task = lead.view().board.tasks.find(item => item.id === id); return [task.status, task.label]; };
  assert.deepEqual(shown(pausedId), ['held', '已暂停']);
  assert.deepEqual(shown(failedId), ['held', '执行失败']);
  assert.deepEqual(shown(linkedId), ['held', '停着']);
});

test('a task opened without a title is named by a summary of the goal, never the whole sentence (open_task, save_task, suggest_task, start_work)', async t => {
  const { taskTitle } = await import('../dist/lead-board.js');
  assert.equal(taskTitle('请把 README 的安装步骤改成中文吧'), '把 README 的安装步骤改成中文');
  assert.equal(taskTitle('麻烦你帮我看下为什么 CI 挂了'), '看下为什么 CI 挂了');
  assert.equal(taskTitle('Fix the flaky login test, then open a PR'), 'Fix the flaky login test');
  assert.ok([...taskTitle('很'.repeat(80))].length <= 24);
  // What the task is about stays: past a greeting or 有个问题, a short topic said before the request, words that only look like asking.
  for (const [goal, title] of [
    ['你好，帮我修复登录页断线后丢失草稿的问题', '修复登录页断线后丢失草稿的问题'],
    ['有个问题，帮我修复登录页断线后丢失草稿的问题', '修复登录页断线后丢失草稿的问题'],
    ['我这边有个小问题，能不能帮我把请假审批的导出改成 Excel', '把请假审批的导出改成 Excel'],
    ['嗯，那个，部署文档补一下', '部署文档补一下'],
    ['登录页，帮我看看为什么白屏', '登录页 看看为什么白屏'],
    ['请问能不能把日志轮转加上', '把日志轮转加上'],
    ['请检查一下部署脚本', '检查部署脚本'],
    ['请假审批流程优化', '请假审批流程优化'],
    ['帮助文档补全', '帮助文档补全'],
    ['请教一下 Flutter 的路由怎么配置', '请教一下 Flutter 的路由怎么配置'],
  ]) assert.equal(taskTitle(goal), title, goal);
  const goal = '帮我对比一下 app 两个分支的登录实现，顺便看看断线重连有什么区别，再用中文写个小结给我就行了';
  for (const tool of ['open_task', 'save_task', 'suggest_task', 'start_work']) for (const title of ['', '登录与重连差异']) {
    const r = await rig(); t.after(r.close);
    const lead = r.lead(); lead.setEnabled(true);
    const args = tool === 'start_work' ? { project: 'app', text: goal, deliverable: 'answer' } : { goal };
    if (title) args.title = title;
    r.w.script = ({ results }) => results ? '记下了' : [[tool, args]];
    lead.say(goal); await r.settle(lead);
    const tasks = lead.view().board.tasks;
    assert.equal(tasks.length, 1, tool);
    assert.equal(tasks[0].title, title || '对比 app 两个分支的登录实现', `${tool} ${title || '(omitted)'}`);
    assert.equal(tasks[0].goal, goal);
  }
  const preamble = '有个问题，帮我修复登录页断线后丢失草稿的问题';
  for (const tool of ['open_task', 'save_task', 'suggest_task', 'start_work']) {
    const r = await rig(); t.after(r.close);
    const lead = r.lead(); lead.setEnabled(true);
    r.w.script = ({ results }) => results ? '记下了' : [[tool, tool === 'start_work' ? { project: 'app', text: preamble, deliverable: 'answer' } : { goal: preamble }]];
    lead.say(preamble); await r.settle(lead);
    assert.equal(lead.view().board.tasks[0]?.title, '修复登录页断线后丢失草稿的问题', tool);
  }
  // A conversation made a task, or a task the user named themselves: the name as it is.
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const conv = r.w.conv('请假审批流程优化');
  const converted = lead.boardAction({ action: 'convert', conversation: conv.id });
  const created = lead.boardAction({ action: 'create', goal: '请假审批流程优化' });
  const titled = id => lead.view().board.tasks.find(task => task.id === id).title;
  assert.deepEqual([titled(converted), titled(created)], ['请假审批流程优化', '请假审批流程优化']);
});

test('a task\'s colour state follows what its label says as it goes 执行失败 → 已暂停 → 已完成, though the failed round stays on record', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const conv = r.w.conv('失败后暂停再完成的');
  const turn = r.w.turn(conv, { status: 'running' });
  const id = lead.boardAction({ action: 'convert', conversation: conv.id });
  Object.assign(turn, { status: 'failed', error: '额度用完了', finishedAt: new Date().toISOString() }); conv.status = 'failed';
  const shown = () => { const task = lead.view().board.tasks.find(item => item.id === id);
    return [task.status, task.label, task.failed, task.workers.some(w => !w.previous && w.failure)]; };
  assert.deepEqual(shown(), ['held', '执行失败', true, true]);
  lead.boardAction({ action: 'pause', id, paused: true });
  assert.deepEqual(shown(), ['held', '已暂停', false, true]);
  lead.boardAction({ action: 'pause', id, paused: false });
  assert.deepEqual(shown(), ['held', '执行失败', true, true]);
  lead.boardAction({ action: 'done', id });
  assert.deepEqual(shown().slice(0, 3), ['done', '已完成', false]);
});

test('the tools that open a task ask 领航 for a short title', async () => {
  const { SUGGEST, workSpec } = await import('../dist/lead-tools.js');
  const spec = workSpec({ order: [], models: {} });
  assert.match(spec.title.description, /不要照搬用户原话/);
  assert.ok(JSON.stringify(SUGGEST).includes('title'));
});

test('a project card for work that joins a task lists only what that task can take, and says plainly when it no longer fits', async t => {
  const r = await rig(); t.after(r.close);
  const [app] = r.host.projects();
  r.host.projects = () => [app, { ...app, id: 'web' }];
  const lead = r.lead();
  // One message, two pieces of work: the first names its project (the task is app's), the second names none.
  r.w.script = ({ results }) => results ? '好' : [['start_work', { project: 'app', text: '查登录页' }], ['start_work', { text: '查注册页' }]];
  const said = lead.say('在 app 查登录页，再查注册页');
  await r.settle(lead);
  const task = lead.view().board.tasks.find(item => item.id === said.id);
  assert.equal(task.channel, 'project:app');
  const card = lead.view().items.findLast(item => item.kind === 'projectChoice' && !item.resolved);
  assert.deepEqual(card.options, ['app'], 'web cannot join an app task: it is not offered');
  lead.boardAction({ action: 'pause', id: task.id, paused: true });
  await assert.rejects(lead.answerAsk(card.id, { answers: { project: 'app' } }), /对不上了[\s\S]*取消/);
  await lead.answerAsk(card.id, { answer: '取消' });
  assert.equal(lead.view().items.find(item => item.id === card.id).resolved.answer, '取消');
});
