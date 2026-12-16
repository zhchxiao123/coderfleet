import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {TaskRunner,hostTaskDirectory} from '../dist/tasks.js';

test('a missing worker gets time to publish the final result before being declared lost',async t=>{
  const path=mkdtempSync(join(tmpdir(),'cf-worker-exit-'));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  const project={path,container:'fixture'};
  const root=hostTaskDirectory(project);
  mkdirSync(root);
  const absent=join(path,'absent');
  writeFileSync(absent,'#!/bin/sh\nexit 1\n',{mode:0o700});
  const saved=[];
  const runner=new TaskRunner({saveTurn:turn=>saved.push([turn.id,turn.status])},absent,()=>project);
  const turns=['delayed','lost'].map(id=>({id,status:'running',origin:'node',tools:[],launchedAt:new Date().toISOString()}));
  for(const turn of turns){
    writeFileSync(join(root,turn.id+'.sdk-state.json'),JSON.stringify({pid:201,pgid:201}));
    await runner.tick(turn);
    assert.equal(turn.status,'running');
  }
  writeFileSync(join(root,'delayed.exit'),'0');
  await runner.tick(turns[0]);
  await sleep(1150);
  await runner.tick(turns[1]);
  assert.deepEqual(saved,[['delayed','done'],['lost','failed']]);
  assert.match(turns[1].error,/not replayed/);
});
