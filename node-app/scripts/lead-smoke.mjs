// Explicitly opt in. Only the configured Lead model is real. No live projects,
// accounts, conversation data or executable worker tools are connected.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { Lead } from '../dist/lead.js';
import { systemLLM, configured } from '../dist/translate.js';
import { world, hostOf, sleep } from '../test/lead-world.mjs';

if (!process.argv.includes('--live')) throw new Error('Pass --live to use the configured model for a synthetic task.');
const llm = systemLLM(process.argv[3] || join(homedir(), '.coderfleet'), 'lead');
if (!configured(llm)) throw new Error('No configured Lead model.');
const dir = mkdtempSync(join(tmpdir(), 'cf-synthetic-'));
const w = world();
const host = hostOf(w,0);
host.llm = () => llm;
const lead = new Lead(dir,host);
async function settle() {
  const deadline = Date.now()+90000;
  while (lead.view().working !== null && Date.now()<deadline) await sleep(100);
  if (lead.view().working !== null) throw new Error('model timeout');
}
try {
  lead.setEnabled(true);
  const channel='project:app';
  lead.say('在稍后记下任务「统计示例列表中偶数的个数，列表为 1、2、3、4」。现在不要执行。',[],{channel});
  await settle();
  const saved = lead.view().board.tasks;
  if (saved.length!==1 || saved[0].state!=='later' || w.counts.start) throw new Error('expected one deferred task and no work');
  console.log('save OK');
  lead.say('现在开始刚才稍后的统计偶数任务，在 app 项目执行。',[],{channel});
  await settle();
  const [task]=lead.view().board.tasks;
  if (w.counts.start!==1 || task.id!==saved[0].id || task.workers.length!==1) throw new Error('expected one worker on the saved task');
  console.log('dispatch OK');
  const c=w.conversations[0], turn=w.turns[c.id][0];
  turn.answer='检查了 1、2、3、4，能被 2 整除的是 2 和 4，共 2 个。';
  turn.status=c.status='done';
  turn.finishedAt=c.last.finishedAt=new Date().toISOString();
  lead.scan();
  await settle();
  const result=lead.view().board.tasks[0];
  if (result.status!=='wait' || w.counts.send) throw new Error('expected human review without duplicate work');
  if (result.workers[0].assessment?.verdict !== 'ready') throw new Error('expected evidence-based review');
  console.log('worker review OK');
  lead.boardAction({action:'verify',id:task.id});
  await settle();
  const checked = lead.view().board.tasks[0];
  if (!checked.ready || checked.assessment?.verdict !== 'ready' || !checked.assessment.evidence || checked.state !== 'active') {
    throw new Error('expected task review with evidence and no auto-completion');
  }
  console.log('joint review OK');
} finally { rmSync(dir,{recursive:true,force:true}); }
