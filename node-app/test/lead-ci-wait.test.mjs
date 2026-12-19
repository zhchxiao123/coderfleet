import test from 'node:test';
import assert from 'node:assert/strict';
import { rig } from './lead-world.mjs';

const url = 'https://github.com/example/demo/pull/42';
const head = 'a'.repeat(40);
const start = Date.parse('2026-12-19T16:50Z');
async function setup(t) {
  let now = start, reads = 0;
  const r = await rig({clock: () => now});
  t.after(r.close);
  r.host.timeZone = () => 'UTC';
  r.host.readPull = async () => { reads++; return {head, state:'open', ci:'pending'}; };
  const lead = r.lead();
  lead.setEnabled(true);
  const request = async (words = 'app 项目，只等 '+url+' 这版测试，最晚今天下午五点告诉我，别改代码', scope) => {
    const line = lead.say(words, [], scope);
    await r.settle(lead);
    return line.id;
  };
  return {r, lead, request, reads: () => reads, advance: minutes => { now = start + minutes*60000; }};
}
test('an explicit wait pins a public PR, deadline and destination without workers or repair', async t => {
  const {r, lead, request, reads} = await setup(t);
  const id = await request();
  const task = lead.view().board.tasks[0];
  assert.equal(task.ciWait.id, id);
  assert.equal(task.ciWait.head, head);
  assert.equal(task.ciWait.deadline, start+600000);
  assert.equal(task.waitForCI, true);
  assert.equal(task.watch, undefined);
  assert.equal(reads(), 1);
  assert.equal(r.w.conversations.length, 0);
  assert.match(r.lines().at(-1).text,/17:00.*UTC/);
  assert.deepEqual(r.lead().view().board.tasks[0].ciWait, task.ciWait);
});

for (const [name, patch, pattern] of [
  ['green', {ci:'passed'}, /CI 通过/], ['red', {ci:'failed'}, /CI 失败/],
  ['closed', {state:'closed'}, /已关闭/], ['merged', {state:'merged'}, /已合并/],
  ['newer', {head:'b'.repeat(40),ci:'passed'}, /已换版/],
]) test('a single report across restart: '+name, async t => {
  const {r, request, advance} = await setup(t);
  const id = await request();
  r.host.readPull = async () => ({head, state:'open',ci:'pending', ...patch});
  advance(5);
  const lead = r.lead();
  await r.scans(lead,4);
  advance(12);
  const restarted = r.lead();
  await r.scans(restarted,3);
  const reports = r.lines().filter(l=>l.waitId===id);
  assert.equal(reports.length,1);
  assert.match(reports[0].text,pattern);
  assert.match(reports[0].text,/aaaaaaa/);
  assert.equal(restarted.view().board.tasks[0].state,'done');
  assert.equal(restarted.view().items.find(i=>i.id===id).ciStatus, restarted.view().board.tasks[0].ciWait.label);
  assert.equal(r.w.counts.send,0);
  assert.equal(r.w.conversations.length,0);
});

test('no implicit deadline, no background permission, and a status question checks just once', async t => {
  const {r,lead,request,reads} = await setup(t);
  await request('只等 '+url+' 的 CI 通知我');
  assert.match(r.lines().at(-1).text,/截止时间/);
  lead.setPatrol(false);
  await request();
  assert.match(r.lines().at(-1).text,/开启/);
  await request(url+' 测试现在过了吗？');
  assert.equal(reads(),1);
  assert.equal(lead.view().board.tasks.length,0);
  assert.equal(r.w.conversations.length,0);
});

test('absolute deadline wins over a hanging read, including restart on either side of the thread write', async t => {
  const {r,lead,request,advance} = await setup(t);
  const id = await request();
  let finish;
  r.host.readPull = () => new Promise(resolve=>{finish=resolve;});
  advance(5); lead.tick();
  advance(10); lead.tick();
  finish({head, state:'open', ci:'passed'});
  await r.scans(lead,2);
  const reports = () => r.lines().filter(l=>l.waitId===id);
  assert.equal(reports().length,1);
  assert.match(reports()[0].text,/截至约定时间未确认/);
  const {readFileSync,writeFileSync} = await import('node:fs');
  const file = r.directory+'/lead/board.json';
  const snapshot = JSON.parse(readFileSync(file));
  snapshot.tasks[0].state = 'active';
  snapshot.tasks[0].ciWait.status = 'pending-report';
  for (const missing of [false,true]) {
    writeFileSync(file,JSON.stringify(snapshot));
    if (missing) writeFileSync(r.directory+'/lead/thread.jsonl',r.lines().filter(l=>l.waitId!==id).map(l=>JSON.stringify(l)).join('\n')+'\n');
    const next = r.lead();
    await r.scans(next,3);
    assert.equal(reports().length,1);
    assert.equal(next.view().board.tasks[0].ciWait.status,'reported');
  }
});

test('a paused wait reports the delay after resume and never attributes a later pass to the deadline', async t => {
  const {r,lead,request,advance,reads} = await setup(t);
  const waitId = await request();
  const id = lead.view().board.tasks[0].id;
  lead.boardAction({action:'pause',id,paused:true});
  advance(20); await r.scans(lead,2);
  assert.equal(reads(),1);
  assert.equal(r.lines().some(l=>l.waitId),false);
  lead.boardAction({action:'pause',id,paused:false});
  await r.scans(lead,2);
  assert.match(r.lines().find(l=>l.waitId===waitId).text,/恢复后补报/);
});

test('two tasks share a PR read, withdrawal wins over a late reply, and a stale cancellation cannot replace another wait', async t => {
  const {r,lead,request,advance} = await setup(t);
  const tasks = ['测试','资料'].map(name => lead.boardAction({action:'convert',conversation:r.w.conv(name).id}));
  const [a,b] = tasks;
  const first = await request(undefined,{taskId:a});
  const next = await request('PR 等待改到今天 17:10',{taskId:a});
  assert.throws(()=>lead.boardAction({action:'cancel-wait',id:a,wait:first}));
  const second = await request(undefined,{taskId:b});
  let finish, count=0;
  r.host.readPull = () => new Promise(resolve=>{count++;finish=resolve;});
  advance(5); lead.tick();
  lead.boardAction({action:'cancel-wait',id:a,wait:next});
  finish({head,state:'open',ci:'failed'});
  await r.scans(lead,3);
  assert.equal(count,1);
  assert.deepEqual(r.lines().filter(l=>l.waitId).map(l=>l.waitId),[second]);
  assert.equal(r.w.counts.send,0);
});

async function branch(t) {
  const setupData = await setup(t);
  const {r,lead} = setupData;
  r.w.script = ({results})=>results?'已派':[['start_work',{project:'app',text:'修日历',outcome:'保留分支',resultOnly:true}]];
  lead.say('修日历'); await r.settle(lead);
  const task = lead.view().board.tasks[0], c = r.w.conversations[0];
  const job = r.w.branch(c,{owner:{taskId:task.id}});
  job.candidate = r.w.candidate(c.id);
  const finish = () => {
    const turn = r.w.turns[c.id][0];
    c.status = turn.status = 'done';
    c.last.finishedAt = turn.finishedAt = new Date(Date.now()+10).toISOString();
    r.w.script = ({ prompt, results }) => results ? '' : prompt.includes('现在要你做的事：整体核对')
      ? [['assess_task', { verdict:'ready',summary:'所有验收项满足',evidence:'2/2' }]] : [['nothing',{}]];
  };
  return {...setupData,taskId:task.id,finish};
}

test('a read-only wait blocks early automatic delivery and combines a green result with final delivery', async t=>{
  const {r,lead,request,advance,taskId,finish}=await branch(t);
  const id=await request(undefined,{taskId});
  finish(); await r.scans(lead,15);
  assert.equal(lead.view().board.tasks[0].state,'active');
  r.host.readPull=async()=>({head,state:'open',ci:'passed'});
  advance(5);await r.scans(lead,8);
  assert.equal(lead.view().board.tasks[0].state,'done');
  const reports=r.lines().filter(l=>l.waitId===id || l.type==='lead' && l.text.includes('已交付'));
  assert.equal(reports.length,1);
  assert.match(reports[0].text,/CI 通过.*已交付/s);
});

test('conflicting explicit no-write request suspends only the matching repair until reauthorized', async t=>{
  const {r,lead,request,taskId}=await branch(t);
  lead.boardAction({action:'watch',id:taskId,mode:'repair',url});
  await request(undefined,{taskId});
  assert.equal(lead.view().board.tasks[0].ciWait,undefined);
  assert.equal(lead.view().board.tasks[0].watch.repairHeld,true);
  assert.match(r.lines().at(-1).text,/暂停.*修复/);
});

test('during quiet hours the result is in the main thread without a device notice', async t=>{
  const {r,lead,request,advance}=await setup(t);
  r.host.timeZone = () => 'Asia/Shanghai';
  const id=await request('app 项目，'+url+'，最晚今天 01:00 通知我');
  r.host.readPull=async()=>({head,state:'open',ci:'passed'});
  advance(5); await r.scans(lead,3);
  const report = lead.view().items.find(l=>l.waitId===id);
  assert.equal(report.threadRole,'main');
  assert.match(report.text,/01:00 Asia\/Shanghai/);
  assert.equal(lead.notices().some(n=>n.id===report.id),false);
});

test('a different PR number or ambiguous time cannot silently change an existing wait', async t=>{
  const {r,lead,request}=await setup(t);
  const first=await request();
  const taskId=lead.view().board.tasks[0].id;
  for (const words of ['PR #43 改到明天 17:00','截止时间改到下周三 17:00','改到 30 分钟后或者 17:45','取消等待 PR #43']) {
    await request(words,{taskId});
    const wait=lead.view().board.tasks[0].ciWait;
    assert.equal(wait.id,first,words);
    assert.equal(wait.status,'waiting',words);
    assert.match(r.lines().at(-1).text,/请/);
  }
});

test('first lookup cannot silently bind an old request after the target task changes', async t=>{
  const {r,lead}=await setup(t);
  const c=r.w.conv('交付');
  const id=lead.boardAction({action:'convert',conversation:c.id});
  let finish;
  r.host.readPull=()=>new Promise(resolve=>{finish=resolve;});
  lead.say('只等 '+url+' 的 CI，最晚 17:00 告诉我',[],{taskId:id});
  for(let i=0;!finish && i<100;i++) await new Promise(resolve=>setTimeout(resolve,5));
  r.w.turn(c,{prompt:'修改目标',answer:'已更改'});
  finish({state:'open',head,ci:'pending'});
  await r.settle(lead);
  assert.equal(lead.view().board.tasks[0].ciWait,undefined);
  assert.match(r.lines().at(-1).text,/变化/);
});
