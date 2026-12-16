import { randomUUID } from 'node:crypto';
import { AUTHORIZING } from './lead-files.js';
import { text } from './state.js';
import type { LeadProject } from './lead-types.js';
import { NEARLY_FULL } from './lead-work.js';

export interface Lesson {
  id: string;
  version: string;
  confirmedAt?: string;
  sources?: string[];
  source: string;
  project: string;
  text: string;
  account?: string;
  model?: string;
  match?: string;
}

export function changeLessons(all: Lesson[], task: { project: string; id: string }, project: LeadProject | undefined, input: Record<string, unknown>, sources?: string[]) {
  if (!task.project) throw new Error('请先确定任务所属项目');
  const old = all.find(l => l.project === task.project && l.id === input.lesson);
  if (input.lesson && (!old || old.version !== input.base)) throw new Error('这条经验已经变化，请刷新');
  const rest = all.filter(l => l !== old);
  if (input.remove === true && old) return rest;
  const value = text(input.text).trim();
  const account = text(input.account).trim(), match = text(input.match).trim();
  if (!value || value.length > 300 || match.length > 60) throw new Error('经验限 1 到 300 字，匹配词最多 60 字');
  if (AUTHORIZING.test(value + ' ' + match) || /\b(push|publish|deploy|grant|bypass)\b|推送|发布|授权|跳过|免审/i.test(value + ' ' + match))
    throw new Error('权限要在对应操作或规矩里单独设置');
  const model = text(input.model).trim();
  if (model && (!account || !/^[a-z0-9][a-z0-9_.:/-]{0,119}$/i.test(model))) throw new Error('模型偏好需要账号和有效的模型 ID');
  if (account && (!match || !project?.accounts.some(a => a.name === account && !a.paid)))
    throw new Error('偏好账号需要匹配词和本项目非按量计费账号');
  const own = rest.filter(l => l.project === task.project);
  if (own.length >= 20 || own.some(l => l.text === value)) throw new Error('每个项目最多保留 20 条不同经验');
  return [{
    id: old?.id ?? randomUUID(), version: randomUUID(), source: old?.source ?? task.id, project: task.project,
    confirmedAt:new Date().toISOString(), sources:sources ?? old?.sources,
    text: value, model: model || undefined, account: account || undefined, match: match || undefined
  }, ...rest];
}

export function preferred(project: LeadProject, lessons: Lesson[], words: string) {
  const match = lessons.find(l => l.project === project.id && l.account && l.match && words.includes(l.match));
  const account = match && project.accounts.find(a => a.name === match.account && !a.paid && a.used !== null && a.used < NEARLY_FULL);
  return account ? { ...project, defaultAccount: account.name, preferredModel: match?.model } : project;
}

export function suggestions(task: { issues: { id: string; events: unknown[] }[]; rounds: number; budget: number; assessment?: { unconfirmed?: string }; risk: string[] }) {
  const repeated = task.issues.filter(i => i.events.length >= 3);
  return [
    ...(repeated.length ? ['先复现历史回归点，再一起检查相邻场景。重点覆盖 ' + repeated.slice(0, 3).map(i => i.id).join('、').slice(0, 160)] : []),
    ...(task.assessment?.unconfirmed ? ['派发前确认可取得验证材料，交回时注明缺少的证据。'] : []),
    ...(task.risk.includes('敏感变更') ? ['涉及敏感数据的修改需要验证权限切换、数据隔离和失败恢复。'] : []),
    ...(task.rounds >= task.budget ? ['先分解可独立核对的交付项，预算过半时检查剩余范围。'] : [])
  ];
}

interface Sample {
  id: string; project: string; goal: string; state: string;
  completedAt?: string; firstCheck?: string;
  snapshot?: {account?:string; previous?: boolean; part?:{model?:string}}[];
}
interface Proposal {
  match:string; sources:string[]; why:string; text:string; account?:string; model?:string;
}

// Deliberately use words that can be shown and edited as the existing lesson
// match. Never copy an old prompt, review or tool result into a new instruction.
const category = (s:string) => s.match(/布局|动画|接口|性能|构建|测试|调研|迁移|登录|权限|同步|文档/u)?.[0];
const windowMs = 90 * 86400000;
export function experience(tasks: Sample[], projects: readonly LeadProject[], saved: Lesson[], now=Date.now()) {
  type Outcome = {id:string; at:number; account:string; model?:string; ok:boolean};
  const history = new Map<string,Outcome[]>();
  const key = (project:string,match:string) => JSON.stringify([project,match]);
  for (const t of tasks) {
    const at = Date.parse(t.completedAt ?? ''), match = category(t.goal);
    if (t.state !== 'done' || !t.firstCheck || !match || !t.project || !(at <= now && at >= now-windowMs)) continue;
    const workers = t.snapshot?.filter(w=>!w.previous) ?? [];
    // A joint result cannot be attributed to one account.
    const author = workers.length === 1 ? workers[0] : undefined;
    const k = key(t.project,match);
    if (!history.has(k)) history.set(k,[]);
    history.get(k)!.push({id:t.id,at,account:author?.account??'',model:author?.part?.model,ok:t.firstCheck==='ready'});
  }
  for (const group of history.values()) group.sort((a,b)=>b.at-a.at);
  const eligible = (project:string,account:string) => projects.find(p=>p.id===project)?.accounts
    .some(a=>a.name===account && !a.paid && a.used!==null && a.used<NEARLY_FULL);
  const lessons = saved.map(l=>{
    const at = Date.parse(l.confirmedAt ?? '');
    const latest = (history.get(key(l.project,l.match??''))??[]).filter(r=>
      r.at>at && r.account===l.account && (!l.model || l.model===r.model)).slice(0,2);
    const stale = !l.account ? undefined : now-at>windowMs ? '超过 90 天，请重新确认派发偏好'
      : latest.length===2 && latest.every(r=>!r.ok) ? '最近两次同类任务未一次通过，请重新确认' : undefined;
    return {...l,stale};
  });
  const proposals = new Map<string,Proposal>();
  for (const [k,records] of history) {
    const [project,match] = JSON.parse(k) as [string,string];
    if (lessons.some(l=>l.project===project && l.match===match && !l.stale)) continue;
    const recent = records.slice(0,20);
    const groups = new Map<string,Outcome[]>();
    for (const r of recent) {
      if (!r.account || !eligible(project,r.account)) continue;
      const id = JSON.stringify([r.account,r.model]);
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id)!.push(r);
    }
    const ranked = [...groups.values()].filter(g=>g.length>=3).map(g=>{
      const first=g[0]!, passed=g.filter(r=>r.ok).length;
      return {account:first.account,model:first.model,rate:passed/g.length,score:first.account+' '+passed+'/'+g.length};
    }).sort((a,b)=>b.rate-a.rate);
    const [best,next] = ranked;
    const sources = recent.map(r=>r.id);
    if (best && next && best.rate>=0.75 && best.rate-next.rate>=0.25) {
      proposals.set(k,{match,sources,account:best.account,model:best.model,
        why:'近 90 天「'+match+'」首次核对通过 · '+best.score+'，'+next.score,
        text:match+'任务优先沿用已验证的执行配置，交付前重跑关联用例。'});
    } else if (recent.length>=3 && recent.filter(r=>!r.ok).length>=Math.ceil(recent.length/2)) {
      proposals.set(k,{match,sources,why:'近 90 天「'+match+'」有 '+recent.filter(r=>!r.ok).length+'/'+recent.length+' 件首次核对未通过',
        text:match+'任务在执行前明确复现条件，交付前附失败用例和修复后的回归结果。'});
    }
  }
  return {lessons,forTask:(project:string,goal:string)=>proposals.get(key(project,category(goal)??''))};
}
