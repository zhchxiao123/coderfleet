// Run from node-app. Only the spawned debug process group and its private
// managed backend are stopped. No profiles or tokens from the user's App.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

if (process.platform==='win32') throw new Error('This test uses POSIX process groups');
const profile=mkdtempSync(join(tmpdir(),'cf-debug-'));
const port=await new Promise((resolve,reject)=>{
  const server=createServer();
  server.on('error',reject);
  server.listen(0,'127.0.0.1',()=>{
    const port=server.address().port;
    server.close(()=>resolve(port));
  });
});
const configPath=join(profile,'local-backend.json'), token=randomBytes(32).toString('hex');
const url='http://127.0.0.1:'+port;
const config={port,token,host:'127.0.0.1',workspace:join(profile,'workspace'),stateDirectory:join(profile,'node-state'),dockerPath:'/usr/bin/false'};
writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
writeFileSync(join(profile,'backends.json'),JSON.stringify([{id:'acceptance',kind:'local',name:'隔离测试',url,configPath}]));
const app=spawn('/bin/sh',['-c','npm run build && npm run desktop'],{
  env:{...process.env,CODERFLEET_DEBUG_PROFILE:profile},detached:true,stdio:'inherit'
});
let closed=false;
function quit() {
  if(!closed && app.pid && app.exitCode===null && !app.signalCode) process.kill(-app.pid,'SIGTERM');
  closed=true;
}
async function api(path,method='GET'){
  const result=await fetch(url+'/v1/'+path,{method,headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(4000)});
  assert.ok(result.ok,result.status+' '+path);
  return result.json();
}
try {
  let health;
  for(let i=0;i<100 && app.exitCode===null;i++){
    await wait(300);
    health=await api('health').catch(()=>null);
    if(health)break;
  }
  assert.ok(health,'debug instance did not connect to its isolated workspace');
  assert.equal(health.buildId,(await import('../dist/version.js')).BUILD_ID);
  assert.equal(health.supervised,true);
  assert.equal((await api('conversations')).length,0);
  assert.equal((await api('lead')).board.tasks.length,0);
  await wait(1100);
  assert.equal(app.exitCode,null);
  console.log('DEBUG build',health.buildId,'empty isolated project, lead and conversations available');
  quit();
  await wait(1500);
  assert.equal((await api('health')).pid,health.pid);
  console.log('DEBUG background service remained available after Electron exited');
} finally {
  quit();
  await api('shutdown','POST').catch(()=>{});
  await wait(900);
  if(await api('health').catch(()=>null)) throw new Error('Isolated service still running: '+profile);
  if(JSON.parse(readFileSync(configPath,'utf8')).port===port) rmSync(profile,{recursive:true,force:true});
}
