import { interpret } from './lead-agreement.js';
import type { Scope } from './lead-board.js';

interface Target { id: string; title: string; channel: string; state: string }

/** Normalize only leading request verbs and reference words. A substring somewhere
 * in the prompt is not evidence of an instruction to a particular worker. */
const reference = (s: string) => s.replace(/^(?:(?:昨天|今天|上次|之前|刚才|刚刚|前天|那个|这个|关于|请问|帮我看看|帮我|麻烦你|请|的)\s*)+/u,'');
const topic = (s: string) => reference(s).replace(/^(?:排查|修复|检查|调查|处理|解决|优化|复查|实现|修|看)(?:一下|下)?\s*/u,'').replace(/[。！？!?，,]+$/u,'');

export function separate(words: string, scope?: Scope) {
  if (scope?.taskId || scope?.targetProject) return false;
  return /^(?:另(?:外)?一件事|单独处理|另一个任务|另开(?:一个)?任务|独立处理)(?:[，,：:\s]|$)/u.test(words)
    || /^(?:另外|此外|除此之外|另请|再帮我|再麻烦你)[，,\s]*(?:帮我|请)?(?:调研|研究|调查|开发|设计|排查|分析|规划|整理|检查|修复|实现|创建|新建|写)/u.test(words);
}

/**
 * Words said while a run on the user's earlier request is going on that go into that run: only those that say they add to or
 * change it (顺便、还有、改成、别…). Anything else is a request of its own, and runs apart: taken into the wrong run, a new request
 * would be read, dispatched and stopped together with the earlier one.
 */
export function follows(words: string) {
  const line = words.trim();
  // Words that say so wherever they open the sentence (首页顺便也看下…), and short ones that do only at its start (也查网络、别动签名).
  return /^.{0,10}?(?:顺便|顺带|另外再|再加上|刚才那|刚刚那|上面那|前面那|改成|改为|换成)/u.test(line)
    || /^(?:请|那|那就)?(?:还有|再加|再把|并且|而且|同时|也|刚才|刚刚|不要|别|不用|先别|只要|记得|注意|补充|对了)/u.test(line);
}

/** Whether the words name a project the earlier request does not: then they are about other work, whatever they start with. */
export function elsewhere(words: string, earlier: string, projects: readonly string[]) {
  const names = (s: string) => new Set(projects.filter(id => new RegExp('(?:^|[^A-Za-z0-9_.-])' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9_.-])', 'iu').test(s)));
  const before = names(earlier);
  return [...names(words)].some(id => !before.has(id));
}

export function haltCommand(words:string) {
  const line=words.trim().replace(/[！!。]+$/u,'');
  if (/^(?:请)?(?:先|现在|马上|立即)?(?:停一下|停下|停掉|停止|别做了|不要继续了)(?:这个任务|这件事|执行)?$/u.test(line)) return 'stop';
  if (/^(?:请)?(?:先)?暂停(?:一下|自动推进|跟进)?$/u.test(line)) return 'pause';
  return '';
}

export function address<T extends Target>(tasks: T[], scope: Scope, words: string) {
  const explicit = scope.taskId ? tasks.find(t=>t.id===scope.taskId) : undefined;
  const candidates = scope.taskId ? (explicit ? [explicit] : []) :
    tasks.filter(t=>(t.state==='active' || t.state==='done') && (!scope.channel || t.channel === scope.channel));
  const matches = candidates.flatMap(task => {
    const exact = ['「'+task.title+'」',task.id,task.title].find(s=>s && words.startsWith(s));
    if (exact) {
      const rest = words.slice(exact.length), subject = rest.replace(/^[，,：:\s]+/u,'');
      if (subject && (exact === '「'+task.title+'」' || (exact === task.id && rest !== subject) || /^[：:]/u.test(rest)))
        return task.state==='done' && !interpret(subject).query ? [] : [{task,subject,explicit:true}];
    }
    const line = reference(words);
    const name = [task.title,topic(task.title)].find(n => n && line.startsWith(n) && (n===task.title || n.length>=3));
    if (!name) return [];
    const subject = line.slice(name.length).replace(/^[，,：:\s]+/u,'');
    const input = interpret(subject);
    // Natural shorthand may only ask, restrict or extend acceptance. No
    // implicit takeover, approval, execution command or change of project.
    if (task.state==='done' && !input.query) return [];
    if (!(haltCommand(subject) || input.query || input.resultOnly || input.confirm || input.additions.length)) return [];
    return [{task,subject,explicit:false}];
  });
  const best = matches.some(m=>m.explicit) ? matches.filter(m=>m.explicit) : matches;
  return { task: explicit ?? best[0]?.task, subject: best[0]?.subject ?? words, ambiguous: best.length>1 };
}

/** A pending request has no task until start_work succeeds. Only narrow
 * delivery rights here. Never reuse the pending title to authorize a write. */
export function restriction(request: string, words: string) {
  const line = reference(words);
  const name = topic(request);
  const change = interpret(name.length >= 3 && line.startsWith(name)
    ? line.slice(name.length).replace(/^[，,：:\s]+/u,'') : words);
  return change.resultOnly || change.confirm ? change : undefined;
}

// Applied after resolving undo rights and tool progress. Full history and
// pagination always keep the original rows, even across an App upgrade.
export function threadRole(item: Record<string,unknown>) {
  if (item.requestId || item.error || item.ok===false || item.undo || item.undone ||
      [item.files,item.attachments].some(a=>Array.isArray(a) && a.length) ||
      (Array.isArray(item.steps) && item.steps.some(step=>['failed','denied','interrupted'].includes(step.status)))) return 'main';
  if (item.type==='lead' && item.taskId && (!item.proactive || item.proactive==='patrol')) return 'update';
  if (item.type==='seen' || item.type==='tool' || (item.type==='did' && item.action!=='start')) return 'activity';
  return 'main';
}
