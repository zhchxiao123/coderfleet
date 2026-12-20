import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync,readFileSync,mkdirSync,writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeCodex } from './fakes.mjs';
import { joinSite,siteConfig } from '../dist/host-agent.js';
import { deviceAllowed } from '../dist/server.js';

async function fixture(t) {
  const env=await environment({accounts:'NAME=a TYPE=codex\n',projects:path=>'NAME=home ACCOUNT=a PATH='+path+'\n',
    bins:{codex:fakeCodex},containers:{'codex-home':'running','codex-api':'running'}});
  const host=join(env.root,'site-b'),project=join(env.root,'code-b');
  mkdirSync(project);
  const invite=await env.post('hosts/invites',{name:'linux-b'});
  const base='http://127.0.0.1:'+env.port;
  const id=await joinSite(host,base,invite.body.code,join(env.bin,'docker'));
  await assert.rejects(joinSite(join(env.root,'unregistered'),base,invite.body.code),/无效/);
  const token=siteConfig(host).token;
  assert.equal((await env.as(token,'GET','projects')).status,401);
  const status=async ()=> (await env.get('hosts')).body.find(x=>x.id===id);
  const wait=state=>until(status,row=>row.availability===state,state,180);
  let child;
  async function start(){
    child=spawn(process.execPath,['dist/cli.js','host','serve'],{
      stdio:['ignore','inherit','inherit'],env:{...process.env,FAKE_PROJECT:project,CODERFLEET_HOST_HOME:host}});
    await wait('online');
  }
  async function stop(){
    if(child && child.exitCode===null && !child.signalCode){
      const exited=once(child,'exit'); child.kill();await exited;
    }
  }
  t.after(async()=>{await stop();await env.close();});
  await start();
  const account=await env.post('accounts',{hostId:id,name:'b',type:'codex'});
  assert.equal(account.status,201,JSON.stringify(account.body));
  const created=await env.post('projects',{hostId:id,name:'api',account:'b',path:project,start:false});
  assert.equal(created.status,201,JSON.stringify(created.body));
  writeFileSync(join(env.root,'primary.json'),JSON.stringify({home:'a',api:'b'}));
  return {env,id,host,project,start,stop,status,wait};
}

test('two sites: registration, isolation, live commands, offline history, independent scheduling and recovery', {timeout:60000},async t=>{
  const {env,id,host,project,start,stop,wait}=await fixture(t);
  const projects=(await env.get('projects')).body;
  const api=projects.find(p=>p.id==='api');
  assert.equal(api.hostId,id);
  assert.ok(api.projectUid);
  assert.equal(existsSync(join(env.workspace,'accounts','b')),false);
  assert.equal(existsSync(join(host,'accounts','b')),true);
  assert.equal((await env.post('projects',{name:'API',account:'a',path:env.project})).status,409);
  assert.ok((await env.post('projects',{name:'new',account:'b',path:env.project})).status>=400);
  const chat=async projectId=>(await env.post('conversations',{projectId})).body.id;
  const [a,b]=await Promise.all([chat('home'),chat('api')]);
  const send=(c,prompt)=>env.post('conversations/'+c+'/turns',{prompt});
  const [first,second]=await Promise.all([send(a,'home1'),send(b,'remote1')]);
  assert.equal(first.status,200,JSON.stringify(first.body));
  assert.equal(second.status,200,JSON.stringify(second.body));
  const turn=second.body.turn.id;
  await stop();
  await wait('offline');
  assert.ok((await send(b,'forbidden')).status>=400);
  assert.ok((await env.get('projects/api/files')).status>=400);
  await until(()=>existsSync(join(project,'.coderfleet-tasks',turn+'.exit')),Boolean,'offline worker');
  await env.restart();
  assert.equal((await lastTurn(env,b)).prompt,'remote1');
  await until(()=>lastTurn(env,a),x=>x.status==='done','local result');
  assert.equal((await send(a,'home2')).status,200);
  await start();
  const result=await until(()=>lastTurn(env,b),x=>x.status==='done','remote result');
  assert.match(result.answer,/remote1/);
  const log=turn+'.log';
  assert.equal(readFileSync(join(env.workspace,'tasks',log),'utf8'),readFileSync(join(project,'.coderfleet-tasks',log),'utf8'));
  assert.ok(!existsSync(join(env.project,'.coderfleet-tasks',log)));
  assert.equal(readFileSync(join(env.root,'docker.log'),'utf8').split('\n').filter(line=>line.includes('--task-marker')&&line.includes(turn)).length,1);
  await env.restart();
  await wait('online');
  assert.match((await lastTurn(env,b)).answer,/remote1/);
  assert.equal((await env.delete('hosts/'+id)).status,200);
  assert.ok((await send(b,'never')).status>=400);
  assert.equal((await lastTurn(env,b)).status,'done');
});

test('only the owner can pair or revoke hosts',()=>{
  for(const access of ['chat','full']){
    assert.equal(deviceAllowed('POST','hosts/invites',access),false);
    assert.equal(deviceAllowed('DELETE','hosts/h_001',access),false);
  }
});

test('remote files, settings, durable send receipts and offline schedules', {timeout:60000}, async t=>{
  const {env,id,project,stop,wait}=await fixture(t);
  const remote = (await env.get('projects')).body.find(p=>p.id==='api');
  assert.equal((await env.get('settings?hostId='+id)).status,200);
  assert.equal((await env.get('projects/api/job-support')).status,200);
  const bytes=Buffer.alloc(700000,65);
  const uploaded=await env.upload('api','example.txt',bytes);
  assert.equal(uploaded.status,200,JSON.stringify(uploaded.body));
  assert.deepEqual(readFileSync(join(project,uploaded.body.path.slice('/workspace/'.length))),bytes);
  assert.equal((await env.post('conversations',{projectId:'api',projectUid:'old'})).status,409);
  const create={projectId:'api',projectUid:remote.projectUid,sendId:'create-0001'};
  const chat=(await env.post('conversations',create)).body.id;
  assert.equal((await env.post('conversations',create)).body.id,chat);
  const path='conversations/'+chat+'/turns';
  const input={prompt:'one send',sendId:'turn-0001'};
  const [first,dup]=await Promise.all([env.post(path,input),env.post(path,input)]);
  assert.equal(first.status,200,JSON.stringify(first.body));
  assert.equal(dup.body.turn.id,first.body.turn.id);
  await until(()=>lastTurn(env,chat),x=>x.status==='done','remote done');
  await env.restart();
  await wait('online');
  assert.equal((await env.post(path,input)).body.turn.id,first.body.turn.id);
  assert.equal((await env.post(path,{...input,prompt:'changed'})).status,409);
  const ids=[];
  for(const scope of [{projectId:'api',account:'b'},{conversation:chat}]){
    const result=await env.post('schedules',{...scope,prompt:'once',rule:{kind:'daily',time:'09:00'},confirmed:true});
    assert.equal(result.status,201,JSON.stringify(result.body));
    assert.equal(result.body.hostId,id);
    ids.push(result.body.id);
  }
  await stop();
  await wait('offline');
  for (const key of ids) {
    const path='schedules/'+key;
    await env.post(path+'/run');
    const scheduled=(await env.get(path)).body;
    assert.equal(scheduled.last.result,'failed',JSON.stringify(scheduled.last));
  }
});

