// Run explicitly with "node test/lead-load.mjs". Only temporary workspace and local scripted model.
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {environment,systemModel,until} from './helpers.mjs';

const release=[];
const model=await systemModel(()=>new Promise(resolve=>release.push(resolve)));
const env=await environment({accounts:'NAME=a TYPE=claude\n',projects:path=>'NAME=app ACCOUNT=a PATH='+path+'\n'});
const timings={};
const measure=async(name,operation)=>{
  const start=performance.now(), value=await operation();
  (timings[name]??=[]).push(performance.now()-start);
  return value;
};
const get=async path=>{
  const reply=await env.get(path);
  assert.equal(reply.status,200);
  return reply.body;
};
const turnPath=i=>'conversations/c'+i+'/changes?last=10';
try {
  const created=new Date(Date.now()-60000).toISOString();
  writeFileSync(join(env.workspace,'models.conf'),'NAME=m MODEL=m API_KEY=synthetic BASE_URL=http://127.0.0.1:'+model.port+'\n');
  for(let i=0;i<1051;i++) {
    const entry={project_name:'app',account:'a',type:'claude',created};
    writeFileSync(join(env.workspace,'conversations','c'+i+'.json'),JSON.stringify({...entry,id:'c'+i,name:'历史'+i}));
    writeFileSync(join(env.workspace,'tasks','t'+i+'.json'),JSON.stringify({...entry,id:'t'+i,conversation_id:'c'+i,status:'done',prompt:'检查 '+i,finished:created}));
  }
  await env.restart();
  const cold=await measure('coldRead',()=>get(turnPath(500)));
  assert.equal(cold.turns[0].prompt,'检查 500');
  assert.equal((await get('conversations/changes')).conversations.length,1051);
  for(let i=0;i<4;i++) assert.equal((await env.put('conversations/c'+i+'/lead',{follow:true})).status,200);
  assert.equal((await env.put('lead/settings',{enabled:true})).status,200);
  // Replay stops at boot without launching any CLI or external work.
  const state=join(env.root,'state','lead','state.json');
  const {readFileSync}=await import('node:fs');
  writeFileSync(state,JSON.stringify({...JSON.parse(readFileSync(state)),since:new Date(Date.now()-120000).toISOString()}));
  await env.restart();
  await until(()=>release.length,n=>n===4,'four simultaneous task sessions');
  const clients=[0,1,2];
  const polling=clients.map(async()=>{
    for(const path of ['lead/changes','conversations/changes']) {
      const {etag}=await get(path);
      await get(path+'?since='+etag+'&wait=2000');
    }
  });
  for(let i=0;i<10;i++){
    const receipt=await measure('send',()=>env.post('lead/messages',{text:'进度如何？'}));
    const run='u:'+receipt.body.item.id;
    await until(()=>release.length,n=>n>=5+i,'active user');
    await Promise.all(clients.map(async n=>{
      for(let j=0;j<3;j++) {
        const id=30*i+n*3+j+20;
        const page=await measure('read',()=>get(turnPath(id)));
        assert.equal(page.turns[0].prompt,'检查 '+id);
      }
    }));
    await measure('stopped',async()=>{
      const answer=await measure('stop',()=>env.post('lead/stop',{run}));
      assert.equal(answer.body.stopped,true);
      await until(()=>get('lead'),view=>!view.chatTurns.some(t=>t.run===run),'actually stopped');
    });
  }
  await Promise.all(polling);
  assert.equal((await get('lead')).going.length,4);
  for(const [name,times] of Object.entries(timings)) {
    times.sort((a,b)=>a-b);
    console.log(name,'n',times.length,'ms p50',times[Math.floor(times.length/2)].toFixed(1),'p95',times[Math.ceil(.95*times.length)-1].toFixed(1),'max',times.at(-1).toFixed(1));
  }
} finally {
  await env.put('lead/settings',{enabled:false});
  for(const done of release) done('结束');
  await env.close();await model.close();
}
