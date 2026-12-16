/** The source of a task and later instructions survive conversation hand-offs. Never grants tool permissions. */
export interface Agreement {
  source?: string;
  outcome?: string;
  confirm?: boolean;
  resultOnly?: boolean;
  revision?: number;
  decisions?: { source: string; text: string }[];
}

export function requirements(t: Agreement): string {
  return [t.outcome, ...(t.decisions ?? []).map(d => d.text)].filter(Boolean).join('\n');
}

/** Keep the old version for untouched tasks, including decisions already displayed before upgrade. */
export const revisionOf = (t?: Agreement) => t?.revision ? '@' + t.revision : '';

export const progressOnly = (words: string) =>
  /^(?:(?:请|帮我|看看|查一下|看一下|说说|汇报一下|现在|目前|今天|这个频道|这个任务|这件事|这项任务|的|任务)\s*)*(?:进度|进展|进度如何|进展如何|进度怎么样|进展怎么样|怎么样|怎么样了|做到哪了|做到哪一步了|完成了吗|做完了吗|有哪些任务|有什么成果|有哪些成果|有什么事等我决定|有哪些事等我定)[了呢吗？?。!！\s]*$/u.test(words);

export function taskGoal(words: string, project: string, assignment: string): string {
  const bare = words.trim().replace(/[。！!，,\s]+$/u, '');
  const placeholder = bare === project || /^(?:好[的啊]?|可以[的啊]?|行|同意|确认|继续|开始[吧]?|嗯+|没问题|ok|yes)$/iu.test(bare);
  return placeholder && assignment.trim() ? assignment.trim() : words;
}
