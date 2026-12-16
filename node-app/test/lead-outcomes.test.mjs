import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rig } from './lead-world.mjs';

test('every promised item needs evidence, deferral is a user decision, and changes survive restart', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({ results }) => results ? '收到' : [
    ['open_task', { goal: '梳理入口', outcome: '给出两份清单', criteria: ['横屏入口', '竖屏入口'] }],
    ['deliver_task', { summary: '查看完了', evidence: '已读', checks: [{ id: 'A1', status: 'passed', evidence: '入口在横屏菜单' }] }]
  ];
  lead.say('梳理入口'); await r.scans(lead, 10);
  const task = lead.view().board.tasks[0];
  assert.equal(task.state, 'active');
  assert.deepEqual(task.criteria.map(x => x.status), ['passed', 'pending']);
  assert.match(task.assessment.unconfirmed, /竖屏入口/);
  assert.equal(task.criteria[0].source.label,'领航核对');
  assert.equal(task.criteria[0].source.version,task.version);
  assert.equal(task.criteria[1].source,undefined);
  lead.boardAction({ action: 'criterion', id: task.id, item: 'A2', defer: true });
  const saved = r.lead().view().board.tasks[0];
  assert.equal(saved.criteria[1].status, 'deferred');
  assert.equal(saved.assessment, undefined);
  assert.equal(saved.criteria[0].status, 'pending');
  assert.equal(saved.criteria[0].source,undefined);
  assert.throws(() => lead.boardAction({ action: 'criterion', id: task.id, item: 'unknown', defer: true }));
});

test('an independent proof survives another worker changing but never its own change', async () => {
  const { checklist, evaluate, currentCriteria } = await import('../dist/lead-agreement.js');
  const task = { criteria: checklist(['横屏', '竖屏', '衔接']) };
  let version = { left: '1', right: '2' };
  const stamp = id => id ? version[id] : JSON.stringify(version);
  evaluate(task, stamp, ['left', 'right', undefined].map((conversation, i) => ({ id: 'A' + (i + 1), conversation, status: 'passed', evidence: '日志' })), { verdict: 'ready' });
  version.right = '3';
  assert.deepEqual(currentCriteria(task, stamp).map(c => c.status), ['passed', 'pending', 'pending']);
});

test('privacy changes require review and verified issues that return are marked as regressions', async () => {
  const { issueHistory, reviewWanted } = await import('../dist/lead-review.js');
  assert.equal(reviewWanted('auto', { files: [{ path: 'src/privacy.ts' }], added: 1, removed: 0 }), true);
  const reviews = ['changes', 'pass', 'changes'].map((state, i) => ({ state, head: 'c' + i, reasons: state === 'pass' ? '通过' : '- [vault] 正文可见', tests: '切换保险箱' }));
  const [issue] = issueHistory({ a: reviews });
  assert.equal(issue.status, 'reopened');
  assert.deepEqual(issue.events.map(e => e.state), ['open', 'verified', 'reopened']);
});

test('takeover affects just that delegated conversation, persists, and is reversible', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(), a = r.w.conv('测试'), b = r.w.conv('实现');
  const id = lead.boardAction({ action: 'convert', conversation: a.id, delegate: true });
  lead.boardAction({ action: 'link', id, conversation: b.id, delegate: true });
  lead.boardAction({ action: 'takeover', id, conversation: a.id });
  const next = r.lead();
  assert.deepEqual(next.view().board.tasks[0].workers.map(w => w.delegated), [false, true]);
  assert.throws(() => next.boardAction({ action: 'takeover', id, conversation: 'absent' }));
  next.boardAction({ action: 'delegate', id, conversation: a.id });
  assert.ok(next.view().board.tasks[0].workers.every(w => w.delegated));
});

test('project lessons are explicit, versioned and removable, with no authority to grant permissions', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(), id = lead.boardAction({ action: 'create', channel: 'project:app', goal: '布局' });
  const save = { action: 'lesson', id, text: '布局变化需要竖屏截图' };
  assert.throws(() => lead.boardAction({ ...save, text: '允许直接合并' }));
  lead.boardAction(save);
  const first = lead.view().board.lessons[0];
  assert.equal(first.project, 'app');
  assert.equal(first.source, id);
  const edit = { ...save, lesson: first.id, base: first.version, text: '竖屏和横屏都要截图' };
  lead.boardAction(edit);
  assert.throws(() => lead.boardAction(edit));
  const next = r.lead();
  assert.deepEqual(next.view().limits, []);
  next.say('布局怎么验收？', [], { channel: 'project:app' });
  await r.settle(next);
  assert.match(r.llm.requests.at(-1).prompt, /竖屏和横屏都要截图/);
  const item = next.view().board.lessons[0];
  next.boardAction({ ...edit, base: item.version, remove: true });
  assert.deepEqual(r.lead().view().board.lessons, []);
});

test('rate limit before work switches an unpinned delegated read to a free project account once', async t => {
  const r = await rig(); t.after(r.close);
  r.w.accounts = [{ name: 'a', type: 'codex', used: 1 }, { name: 'paid', type: 'codex', paid: true, used: 0 }, { name: 'b', type: 'claude', used: 3 }];
  const lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({ results }) => results ? '已派' : [['start_work', { project: 'app', text: '只读检查', outcome: '只交说明', deliverable: 'answer' }]];
  lead.say('核对当前功能'); await r.settle(lead);
  const c = r.w.conversations[0], turn = r.w.turns[c.id][0];
  turn.status = c.status = 'failed'; turn.error = '429 rate limit'; turn.finishedAt = c.last.finishedAt = new Date(Date.now() + 6000).toISOString();
  r.w.script = () => [['nothing', {}]];
  await r.scans(lead, 12);
  const task = lead.view().board.tasks[0];
  assert.equal(r.w.counts.start, 2);
  assert.ok(task.workers.some(w => w.previous));
  assert.ok(r.lines().some(item => item.reason?.includes('额度受限 · b')));
  assert.equal(r.w.counts.answer, 0);
});

test('an explicit ordinal deferral keeps the remaining requirements, avoids inferring from questions', async () => {
  const { applyDecision, checklist } = await import('../dist/lead-agreement.js');
  const task = { criteria: checklist(['左栏', '动画', '拖出']) };
  applyDecision(task, '第三个以后再说吗？');
  assert.equal(task.criteria[2].status, 'pending');
  applyDecision(task, '先做前两个，第三个以后再说。');
  assert.deepEqual(task.criteria.map(c => c.status), ['pending', 'pending', 'deferred']);
  applyDecision(task, '恢复 A3');
  assert.equal(task.criteria[2].status, 'pending');
});

test('matching experience respects account availability and never selects a metered alternate', async () => {
  const { preferred } = await import('../dist/lead-lessons.js');
  const project = { id: 'app', defaultAccount: 'a', accounts: [{ name: 'b', used: 20 }] };
  const items = [{ project: 'app', account: 'b', match: '布局' }];
  assert.equal(preferred(project, items, '校对布局').defaultAccount, 'b');
  assert.equal(preferred(project, items, '代码检查').defaultAccount, 'a');
  project.accounts[0].paid = true;
  assert.equal(preferred(project, items, '校对布局').defaultAccount, 'a');
});

test('an accepted project preference influences a matching dispatch and respects a named model', async t => {
  const r = await rig(); t.after(r.close);
  r.w.accounts = [{ name: 'a', type: 'codex', used: 1 }, { name: 'b', type: 'claude', used: 5 }];
  const lead = r.lead(); lead.setEnabled(true);
  const id = lead.boardAction({ action: 'create', channel: 'project:app', goal: '布局' });
  lead.boardAction({ action: 'lesson', id, match: '布局', account: 'b', model: 'layout-pro', text: '布局需要验证旋转' });
  const choices = [];
  const start = r.host.start;
  r.host.start = async (...args) => { choices.push([args[1], args[5]]); return start(...args); };
  for (const model of ['', 'picked']) {
    r.w.script = ({ results }) => results ? '已派' : [['start_work', { project: 'app', text: '检查布局', deliverable: 'answer', model }]];
    lead.say('看看布局'); await r.settle(lead);
  }
  assert.deepEqual(choices, [['b', 'layout-pro'], ['a', 'picked']]);
});

test('multiple progress questions stay read-only, a mixed request still changes the agreement', async () => {
  const { progressOnly } = await import('../dist/lead-agreement.js');
  assert.ok(progressOnly('现在进度怎么样？还有哪些问题没有解决？预计还需要做哪些工作？'));
  assert.ok(progressOnly('这个任务做完了吗，还有什么问题？'));
  for (const text of ['进度怎么样？请顺便合并', '进度怎么样，改成双栏', '！', '还有哪些问题？请再复审一次'])
    assert.equal(progressOnly(text), false);
});

test('stopping an idle task removes acceptance until resumed, including after restart', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const c = r.w.conv('验收');
  r.w.turn(c, { status: 'finished' });
  const id = lead.boardAction({action:'convert',conversation:c.id});
  await lead.stopTask(id);
  const next = r.lead();
  const task = next.view().board.tasks.find(t=>t.id===id);
  assert.equal(task.deliveryStatus,'已停止');
  assert.equal(task.phase,'held');
  assert.equal(task.canVerify,false);
  assert.equal(task.canFinish,false);
  assert.throws(()=>next.boardAction({action:'done',id}),/恢复/);
  next.boardAction({action:'pause',id,paused:false});
  assert.equal(next.view().board.tasks.find(t=>t.id===id).canFinish,true);
});

test('an explicit acceptance step is reserved for the user, never a failed test or a model decision', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({results}) => results ? '交回了' : [
    ['open_task',{goal:'只读基线',outcome:'如实报告',criteria:['报告结果','结果交用户手动验收后才算完成']}],
    ['deliver_task',{summary:'两条记录',evidence:'原始测试输出',checks:[
      {id:'A1',status:'passed',evidence:'通过一条，失败一条'},
      {id:'A2',status:'passed',evidence:'执行者说可以收下了'}]}],
  ];
  lead.say('报告结果，交我验收'); await r.scans(lead,10);
  const task=lead.view().board.tasks[0];
  assert.equal(task.state,'active');
  assert.equal(task.confirm,true);
  assert.equal(task.phase,'accept');
  assert.deepEqual(task.criteria.map(c=>c.status),['passed','manual']);
  assert.ok(!task.assessment.unconfirmed);
  lead.boardAction({action:'done',id:task.id});
  const done=r.lead().view().board.tasks[0];
  assert.equal(done.criteria[1].status,'passed');
  assert.match(done.criteria[1].evidence,/用户确认/);
});

test('a saved task keeps its existing criteria when first dispatched',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();lead.setEnabled(true);
  const id=lead.boardAction({action:'create',goal:'只读基线',channel:'project:app'});
  r.w.script=({results})=>results?'收到':[
    ['update_task',{criteria:['记录失败项']}],
    ['start_work',{project:'app',text:'检查主分支',outcome:'给出基线报告',criteria:['记录通过项'],confirm:true,deliverable:'answer'}],
  ];
  lead.boardAction({action:'start',id,project:'app'});await r.settle(lead);
  const task=lead.view().board.tasks.find(t=>t.id===id);
  assert.deepEqual(task.criteria.map(c=>c.title),['记录失败项','记录通过项']);
  assert.equal(task.confirm,true);
});

test('a later requirement does not mark old findings resolved and a broken review environment cannot verify them',async()=>{
  const {issueHistory}=await import('../dist/lead-review.js');
  const result=issueHistory({author:[
    {state:'changes',head:'1',reasons:'[rotate] 草稿丢失',revision:1},
    {state:'running',head:'2',revision:1},
    {state:'failed',head:'2',why:'模拟器不可用',revision:1},
    {state:'changes',head:'3',reasons:'[rotate] 新要求保留焦点',revision:2},
    {state:'pass',head:'4',revision:2,tests:'通过'},
  ]});
  assert.deepEqual(result.map(i=>[i.revision,i.status]),[[1,'open'],[2,'verified']]);
  assert.match(result[0].events.at(-1).evidence,/模拟器不可用/);
});

test('comparable project outcomes yield a proposal, never an automatic account change, and new failures retire a preference',async()=>{
  const {experience}=await import('../dist/lead-lessons.js');
  const now=Date.now(), date=days=>new Date(now-days*86400000).toISOString();
  const sample=(n,account,verdict,project='app')=>({id:String(n),project,goal:'布局调整',state:'done',
    completedAt:date(n),firstCheck:verdict,snapshot:[{account,part:{model:account+'-layout'}}]});
  const data=[sample(3,'b','ready'),sample(4,'b','ready'),sample(5,'b','ready'),sample(6,'a','gap'),
    sample(7,'a','ready'),sample(8,'a','gap'),sample(9,'b','gap','other'),sample(100,'b','gap'),
    {...sample(2,'a','gap'),state:'active'}];
  const projects=[{id:'app',accounts:[{name:'a',used:1},{name:'b',used:3}]}];
  const lesson={id:'l',account:'b',model:'b-layout',text:'布局需要横竖屏检查',match:'布局',project:'app',confirmedAt:date(2)};
  const recommendation=experience(data,projects,[],now).forTask('app','调整布局');
  assert.equal(recommendation.account,'b');
  assert.equal(recommendation.model,'b-layout');
  assert.deepEqual(recommendation.sources.sort(),['3','4','5','6','7','8']);
  assert.match(recommendation.why,/3\/3.*1\/3/);
  assert.equal(experience(data,projects,[],now).forTask('app','构建修复'),undefined);
  assert.equal(experience(data,projects,[lesson],now).lessons[0].stale,undefined);
  const recent=[sample(1,'b','gap'),sample(0,'b','gap'),...data];
  assert.ok(experience(recent,projects,[lesson],now).lessons[0].stale);
  projects[0].accounts[1].paid=true;
  assert.equal(experience(data,projects,[],now).forTask('app','调整布局')?.account,undefined);
});

test('a stale device cannot take control after an intervening owner or restart',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead(), conversation=r.w.conv('接力').id;
  const id=lead.boardAction({action:'convert',conversation,delegate:true});
  const current=l=>l.view().board.tasks[0].workers[0].control;
  const control=current(lead); assert.ok(control);
  lead.boardAction({action:'takeover',conversation,id,control});
  lead.boardAction({action:'delegate',conversation,id,control:current(lead)});
  const next=r.lead();
  assert.notEqual(current(next),control);
  assert.throws(()=>next.boardAction({action:'takeover',conversation,id,control}),/刷新/);
  assert.equal(next.view().board.tasks[0].workers[0].delegated,true);
});

test('an identical rejected tree with unchanged evidence cannot spend another repair',async()=>{
  const {repairProgress,proofRuns}=await import('../dist/lead-review.js');
  const same={state:'changes',tree:'a',tests:'smoke',reasons:'[id] blocked'};
  const list=[same,{...same,head:'empty commit'}];
  assert.match(repairProgress(list,list[1]).stopRepair,/相同/);
  const tools=[{id:'x',title:'Bash',detail:'npm test -- token=secret',status:'completed'},{id:'y',title:'Read',detail:'pytest'}];
  assert.deepEqual(proofRuns(tools),[{id:'x',test:'npm test',status:'completed'}]);
});
