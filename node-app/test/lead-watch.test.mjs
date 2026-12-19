import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rig } from './lead-world.mjs';
const url = 'https://github.com/owner/demo/pull/42';

test('watch is opt-in, tasks can only watch GitHub PRs, observation cannot call GitHub', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead(), c = r.w.conv('目录');
  const id = lead.boardAction({ action: 'convert', conversation: c.id, delegate: true });
  for (const bad of ['http://localhost:22/a/b/pull/1', url + '?secret=x', url.replace('demo', '..')])
    assert.throws(() => lead.boardAction({ action: 'watch', id, mode: 'read', url: bad }));
  assert.throws(() => lead.boardAction({ action: 'watch', id, mode: 'repair', url }));
  lead.boardAction({ action: 'watch', id, mode: 'observe' });
  const next = r.lead();
  assert.equal(next.view().board.tasks[0].watch.mode, 'observe');
  next.boardAction({ action: 'watch', id, mode: 'off' });
  assert.equal(next.view().board.tasks[0].watch, undefined);
});

test('only public read endpoints are used, missing CI is never a pass', async () => {
  const { githubPull } = await import('../dist/lead-watch.js');
  const head = 'a'.repeat(40);
  const seen = [];
  const read = async (address, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'omit');
    seen.push(address);
    return Response.json(address.endsWith('/42') ? { state: 'open', head: { sha: head } } : address.endsWith('/status') ?
      { total_count: 0 } : { total_count: 101, check_runs: [{ status: 'completed', conclusion: 'success' }] });
  };
  assert.deepEqual(await githubPull(url, read), { state: 'open', head, ci: 'unknown' });
  assert.equal(seen.length, 3);
  await assert.rejects(githubPull('https://localhost/a/b/pull/42', read));
  assert.equal(seen.length, 3);
});

test('watch reports changes once across restarts, quiet hours queue the update, revocation wins a late result', async t => {
  let now = Date.parse('2026-12-16T02:00:00Z');
  const r = await rig({ clock: () => now }); t.after(r.close);
  let ci = 'failed', calls = 0, delayed;
  r.host.timeZone = () => 'UTC';
  r.host.readPull = async () => {
    calls++; if (ci === 'later') return new Promise(resolve => { delayed = resolve });
    return { state: 'open', head: 'a'.repeat(40), ci };
  };
  const lead = r.lead(); lead.setEnabled(true);
  const c = r.w.conv('组件'), id = lead.boardAction({ action: 'convert', conversation: c.id, delegate: true });
  lead.boardAction({ action: 'watch', id, mode: 'read', url });
  await r.scans(lead, 3);
  const notices = () => r.lines().filter(l => l.proactive === 'patrol');
  assert.equal(calls, 1);
  assert.equal(notices().length, 0);
  now += 8 * 3600000;
  await r.scans(lead, 3);
  assert.match(notices()[0].text, /CI 失败/);
  const next = r.lead();
  await r.scans(next, 3);
  assert.equal(notices().length, 1);
  ci = 'passed'; now += 600000;
  await r.scans(next, 3);
  assert.match(notices()[1].text, /CI 通过/);
  now += 600000; ci = 'later'; await r.scans(next, 2);
  next.boardAction({ action: 'watch', id, mode: 'off' });
  delayed({ state: 'open', head: 'b'.repeat(40), ci: 'failed' });
  await r.scans(next, 3);
  assert.equal(notices().length, 2);
  assert.equal(r.w.counts.send, 0);
});

test('only one CI repair per approved candidate, never after the user closes monitoring', async t => {
  let now = Date.now() + 20000;
  const r = await rig({ clock: () => now }); t.after(r.close);
  const lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({ results }) => results ? '已派' : [['start_work', { project: 'app', text: '修正日历', outcome: '只交分支', resultOnly: true }]];
  lead.say('修正日历'); await r.settle(lead);
  const task = lead.view().board.tasks[0], c = r.w.conversations[0];
  const job = r.w.branch(c, { owner: { taskId: task.id } });
  job.candidate = r.w.candidate(c.id);
  r.host.readPull = async () => ({ state: 'open', head: job.candidate.head, ci: 'failed' });
  lead.boardAction({ action: 'watch', id: task.id, mode: 'repair', url });
  const turn = r.w.turns[c.id][0];
  c.status = turn.status = 'done'; c.last.finishedAt = turn.finishedAt = new Date(now - 1).toISOString();
  r.w.script = () => [['nothing', {}]];
  await r.scans(lead, 12);
  assert.equal(r.w.counts.send, 1);
  assert.match(r.w.turns[c.id].at(-1).prompt, /仅在本任务独立分支/);
  assert.equal(r.w.counts.accept, 0);
  now += 600000; await r.scans(lead, 5);
  assert.equal(r.w.counts.send, 1);
  lead.boardAction({ action: 'watch', id: task.id, mode: 'off' });
  now += 600000; await r.scans(lead, 3);
  assert.equal(r.w.counts.send, 1);
});

test('local observation highlights dependent work, file overlap and missed commitments without network calls', async t => {
  const { localSignals } = await import('../dist/lead-watch.js');
  const task = { id: 'a', title: '任务', project: 'app', state: 'active', files: ['layout.dart'], watch: { dependency: 'b' }, next: '补回归', updated: '2026-12-16T08:00:00Z' };
  const other = { ...task, id: 'b', title: '前置工作' };
  const signals = localSignals(task, [task, other], Date.parse('2026-12-16T10:00:00Z'));
  assert.equal(signals.length, 3);
  assert.match(signals.join(' '), /前置任务尚未完成.*同时修改 layout.dart.*补回归/);
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const a = lead.boardAction({ action: 'convert', conversation: r.w.conv('甲').id });
  const b = lead.boardAction({ action: 'convert', conversation: r.w.conv('乙').id });
  lead.boardAction({ action: 'watch', id: a, mode: 'observe', dependency: b });
  assert.throws(() => lead.boardAction({ action: 'watch', id: b, mode: 'observe', dependency: a }), /循环/);
});

test('repair monitoring holds automatic completion until CI is green on this exact branch head', async t => {
  let now = Date.now() + 30000;
  const r = await rig({ clock: () => now }); t.after(r.close);
  const lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({ results }) => results ? '已派' : [['start_work', { project: 'app', text: '修正日历', outcome: '保留分支', resultOnly: true }]];
  lead.say('修正日历'); await r.settle(lead);
  const task = lead.view().board.tasks[0], c = r.w.conversations[0];
  const job = r.w.branch(c, { owner: { taskId: task.id } });
  job.candidate = r.w.candidate(c.id);
  let head = 'old';
  r.host.readPull = async () => ({ state: 'open', head, ci: 'passed' });
  lead.boardAction({ action: 'watch', id: task.id, mode: 'repair', url });
  const turn = r.w.turns[c.id][0];
  c.status = turn.status = 'done'; c.last.finishedAt = turn.finishedAt = new Date(now - 1).toISOString();
  r.w.script = ({ prompt, results }) => results ? '' : prompt.includes('现在要你做的事：整体核对') ? [['assess_task', { verdict: 'ready', summary: '通过', evidence: '测试 2/2' }]] : [['nothing', {}]];
  await r.scans(lead, 25);
  assert.equal(lead.view().board.tasks[0].label, '等待 CI');
  head = job.candidate.head;
  now += 600000;
  await r.scans(lead, 15);
  assert.equal(lead.view().board.tasks[0].state, 'done');
  assert.equal(r.w.counts.accept, 0);
  assert.equal(r.w.counts.send, 0);
});

test('revoking a repair while its CI event waits in the task queue prevents a send', async t => {
  let now = Date.now() + 20000;
  const r = await rig({ clock: () => now, gather: 5000 }); t.after(r.close);
  const lead = r.lead(); lead.setEnabled(true);
  r.w.script = ({ results }) => results ? '已派' : [['start_work', { project: 'app', text: '验证缓存', outcome: '只交分支', resultOnly: true }]];
  lead.say('验证缓存'); await r.settle(lead);
  const task = lead.view().board.tasks[0], c = r.w.conversations[0];
  const job = r.w.branch(c, { owner: { taskId: task.id } });
  job.candidate = r.w.candidate(c.id);
  r.host.readPull = async () => ({ state: 'open', head: job.candidate.head, ci: 'failed' });
  lead.boardAction({ action: 'watch', id: task.id, mode: 'repair', url });
  const turn = r.w.turns[c.id][0];
  c.status = turn.status = 'done'; c.last.finishedAt = turn.finishedAt = new Date(now - 1).toISOString();
  r.w.script = ({prompt,results}) => results ? '' : prompt.includes('现在要你做的事：整体核对')
    ? [['assess_task',{verdict:'ready',summary:'缓存验证通过',evidence:'测试结果'}]] : [['nothing',{}]];
  lead.scan();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lead.view().board.tasks[0].watch.pull.ci, 'failed');
  lead.boardAction({ action: 'watch', id: task.id, mode: 'off' });
  for (let i=0;i<60 && lead.view().board.tasks[0].state!=='done';i++) {
    now += 6000;
    lead.scan();
    await new Promise(resolve=>setTimeout(resolve,15));
  }
  assert.equal(lead.view().working,null);
  assert.equal(r.w.counts.send, 0);
  assert.equal(r.w.counts.accept, 0);
});

test('observation previews the destination and intended action locally, without network, notification or repair',async t=>{
  let now=Date.parse('2026-12-16T12:00:00Z');
  const r=await rig({clock:()=>now});t.after(r.close);
  let calls=0;
  r.host.readPull=async()=>{calls++;throw Error('unexpected read');};
  const lead=r.lead();lead.setEnabled(true);
  const [one,two]=['布局','验证'].map(name=>lead.boardAction({action:'convert',conversation:r.w.conv(name).id}));
  lead.boardAction({action:'watch',id:two,mode:'observe',dependency:one});
  await r.scans(lead,2);
  const event=lead.view().board.tasks.find(t=>t.id===two).watch.events[0];
  assert.deepEqual([event.project,event.taskId,event.source,event.action],['app',two,'local','record']);
  assert.match(event.preview,/提醒/);
  assert.equal(calls,0);
  assert.equal(r.lines().filter(l=>l.proactive).length,0);
  assert.equal(r.w.counts.send,0);
});

test('CI incident identity uses the full head and survives fluctuating checks, reconfiguration and restart',async t=>{
  let now=Date.parse('2026-12-16T10:00:00Z'),head='a'.repeat(40),ci='failed';
  const r=await rig({clock:()=>now});t.after(r.close);
  r.host.timeZone=()=>'UTC';
  r.host.readPull=async()=>({state:'open',head,ci});
  let lead=r.lead();lead.setEnabled(true);
  const id=lead.boardAction({action:'convert',conversation:r.w.conv('验证').id});
  const configure=mode=>lead.boardAction({action:'watch',mode,id,url});
  configure('read');
  const scan=async()=>{now+=360000;await r.scans(lead,2);};
  const failures=()=>r.lines().filter(l=>l.proactive==='patrol' && l.text.includes('CI 失败'));
  await scan();ci='pending';await scan();ci='failed';await scan();
  configure('off');configure('read');lead=r.lead();await scan();
  assert.equal(failures().length,1);
  head='a'.repeat(39)+'b';await scan();
  assert.equal(failures().length,2);
  assert.equal(r.w.counts.send,0);
});

test('a new local signal leaves unchanged CI out, a version change still reports it', async () => {
  const {watchReport}=await import('../dist/lead-watch.js');
  const watch={mode:'read',project:'app',id:'w',url,pull:{state:'open',head:'a'.repeat(40),ci:'passed'}};
  const first=watchReport('t',0,watch,[],10);
  const second=watchReport('t',0,first.record,['前置任务已完成'],10);
  assert.deepEqual(second.notify,['前置任务已完成']);
  const changed=watchReport('t',0,{...second.record,pull:{...watch.pull,head:'b'.repeat(40)}},['前置任务已完成'],10);
  assert.equal(changed.notify.length,1);
  assert.match(changed.notify[0],/bbbbbbbbbb/);
});
