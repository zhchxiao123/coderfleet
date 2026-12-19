import {test} from 'node:test';
import assert from 'node:assert/strict';
import {measureNoise, measureTasks} from '../scripts/lead-metrics.mjs';

test('offline counts keep unfinished and stopped tasks, exclude absent checks and do not print message text', () => {
  const tasks = [
    {id:'a', project:'p', state:'done', createdAt:'2026-01-01T00:00:00Z', completedAt:'2026-01-01T00:02:00Z',
      firstCheck:'gap', overall:{verdict:'ready'}, conversations:['c'], branchReviews:{c:[{risk:'敏感变更',state:'failed',why:'private'}]}},
    {id:'b', project:'p', state:'active', stopped:true, conversations:[]},
    {id:'d', project:'p', state:'active', conversations:[]},
  ];
  const lines = [
    {type:'user', taskId:'a', inquiry:true, text:'private'},
    {type:'ask', conversationId:'c', key:'one', id:'1',kind:'decide'},
    {type:'resolved', ask:'1', by:'user',answer:'private'},
    {type:'ask', taskId:'a', key:'one', id:'2',kind:'decide'},
    {type:'ask', taskId:'a', key:'two', id:'3',kind:'budget'},
    {type:'ask', conversationId:'unlinked', key:'x', id:'4',kind:'decide'},
  ];
  const report = measureTasks(tasks, lines);
  const [first, stopped, pending] = report.tasks;
  assert.deepEqual([first.durationMs,first.followUps,first.decisions,first.repeats,first.open],[120000,1,1,1,2]);
  assert.deepEqual([first.risk,first.reason,stopped.reason,pending.durationMs],['敏感变更','review-failed','user-stop',null]);
  assert.deepEqual(report.groups.map(g=>[g.count,g.checked,g.firstPassRate]),[[1,1,0],[2,0,null]]);
  assert.doesNotMatch(JSON.stringify(report),/private/);
});

test('noise counts what reaches the main thread for what the user said, and how cards ended, without any text', () => {
  const at = minute => '2026-01-01T00:' + String(minute).padStart(2, '0') + ':00Z';
  const lines = [
    {type:'user', id:'u1', at:at(0), text:'private'},
    {type:'lead', id:'l1', at:at(1), requestId:'u1', text:'private'},
    {type:'lead', id:'l2', at:at(10), taskId:'t', text:'private'},
    {type:'ask', id:'a1', at:at(10), taskId:'t', kind:'decide'},
    {type:'lead', id:'l3', at:at(20), taskId:'t', quiet:true, text:'private'},
    {type:'ask', id:'a2', at:at(30), taskId:'t', kind:'approval'},
    {type:'ask', id:'a3', at:at(40), taskId:'t', kind:'finished', heldUntil:at(50)},
    {type:'ask', id:'a4', at:at(41), taskId:'t', kind:'finished'},
    {type:'resolved', id:'r1', at:at(11), ask:'a1', by:'user', answer:'private'},
    {type:'resolved', id:'r2', at:at(39), ask:'a2', by:'elsewhere', how:'timeout'},
    {type:'resolved', id:'r3', at:at(45), ask:'a3', by:'elsewhere', how:'you'},
  ];
  const noise = measureNoise(lines);
  assert.deepEqual([noise.said, noise.replies, noise.unasked], [1, 1, {loud:1, quiet:1}]);
  assert.deepEqual(noise.cards, {written:4, shown:3, heldBack:1, onCard:1, open:1, elsewhere:{timeout:1, you:1}});
  assert.equal(noise.perSaid, 4);
  assert.deepEqual(noise.handBacks, {1:2, 2:1});
  assert.doesNotMatch(JSON.stringify(noise), /private/);
  assert.equal(measureNoise(lines, at(25)).said, 0);
});

test('per-task counters compare duplicate dispatches, missing waits and idle model calls without message data', () => {
  const tasks=[{id:'task',state:'active',conversations:['c'],ciWait:{id:'w',status:'pending-report',result:'private'}}];
  const lines=[{type:'model_use',taskId:'task',run:'r',requests:3},
    {type:'model_use',taskId:'task',run:'empty',requests:2},
    ...[1,2].map(()=>({type:'did',conversationId:'c',run:'r',intent:'same',said:'private'}))];
  const report=measureTasks(tasks,lines);
  assert.equal(report.tasks[0].duplicateDispatches,1);
  assert.equal(report.tasks[0].missingReports,1);
  assert.equal(report.tasks[0].noActionCalls,2);
  assert.doesNotMatch(JSON.stringify(report),/private/);
});
