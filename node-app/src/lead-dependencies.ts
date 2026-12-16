/** Explicit waits apply to the NEXT automatic step of one assignment. An
 * observation link can participate in cycle checks but never suspends work. */
interface Task {
  id: string; project: string; state: string; title: string;
  waits?: Record<string,string>;
  watch?: {dependency?: string};
  retired?: string[];
}

export function checkDependency(tasks: Task[], owner: Task, dependency: string) {
  const byId = new Map(tasks.map(t=>[t.id,t]));
  const target = byId.get(dependency);
  if (!owner.project || !target || target.project !== owner.project) throw new Error('请选择同项目的前置任务');
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (id === owner.id) throw new Error('任务不能循环依赖');
    if (seen.has(id)) return;
    seen.add(id);
    const task = byId.get(id);
    if (task?.watch?.dependency) visit(task.watch.dependency);
    for (const next of Object.values(task?.waits ?? {})) visit(next);
  };
  visit(dependency);
}

export function dependencies(tasks: Task[], task: Task) {
  return Object.entries(task.waits ?? {}).filter(([id])=>!task.retired?.includes(id)).map(([worker,id])=>{
    const source = tasks.find(t=>t.id===id && t.project===task.project);
    const blocked = source?.state !== 'done';
    const title = source?.title || '前置任务不可用';
    const reason = !source ? '前置任务已移除，请重新选择' : blocked ? '等待「'+title+'」完成' : '前置任务已完成 · '+title;
    return {worker,id,title,blocked,reason};
  });
}
