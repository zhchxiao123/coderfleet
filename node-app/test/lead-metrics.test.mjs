import {test} from 'node:test';
import assert from 'node:assert/strict';
import {measureTasks} from '../scripts/lead-metrics.mjs';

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
