import { text, record } from './state.js';
import type { Review } from './lead-progress.js';

/** The source of a task and later instructions survive conversation hand-offs. Never grants tool permissions. */
export interface Agreement {
  criteria?: Criterion[];
  source?: string;
  outcome?: string;
  confirm?: boolean;
  resultOnly?: boolean;
  revision?: number;
  /** Changes the task evidence set without invalidating reviews on the same branch and requirements. */
  recovered?: number;
  decisions?: { source: string; text: string }[];
}

export function requirements(t: Agreement): string {
  return [t.outcome, ...(t.decisions ?? []).map(d => d.text), ...(t.criteria ?? []).map(c => c.id + ' ' + c.title + (c.status === 'deferred' ? '（用户延期，本轮排除）' : ''))].filter(Boolean).join('\n');
}

/** Keep the old version for untouched tasks, including decisions already displayed before upgrade. */
export const revisionOf = (t?: Agreement) => (t?.revision ? '@' + t.revision : '') + (t?.recovered ? '~' + t.recovered : '');

const progressQuestion = (words: string) =>
  /^(?:(?:请|帮我|看看|查一下|看一下|说说|汇报一下|现在|目前|今天|这个频道|这个任务|这件事|这项任务|的|任务)\s*)*(?:进度|进展|进度如何|进展如何|进度怎么样|进展怎么样|怎么样|怎么样了|做到哪了|做到哪一步了|完成了吗|做完了吗|有哪些任务|有什么成果|有哪些成果|有什么事等我决定|有哪些事等我定|还有什么问题|还有哪些问题(?:没(?:有)?解决)?|(?:预计)?还需要做哪些工作|还要多久|预计什么时候完成|还剩哪些工作|卡在哪里)[了呢吗？?。!！\s]*$/u.test(words);

// Only a sequence of status questions is read-only. Never drop an accompanying instruction.
export function progressOnly(words: string): boolean {
  const parts = words.split(/[，,。！？?!；;\n]+/u).map(part => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every(progressQuestion);
}

export function taskGoal(words: string, project: string, assignment: string): string {
  const bare = words.trim().replace(/[。！!，,\s]+$/u, '');
  const placeholder = bare === project || /^(?:好[的啊]?|可以[的啊]?|行|同意|确认|继续|开始[吧]?|嗯+|没问题|ok|yes)$/iu.test(bare);
  return placeholder && assignment.trim() ? assignment.trim() : words;
}

export interface Criterion {
  id: string;
  title: string;
  status: 'pending' | 'passed' | 'failed' | 'deferred' | 'manual';
  evidence?: string;
  worker?: string;
  stamp?: string;
}

export function promised(input: Record<string, unknown>) {
  const explicit = checklist(input.criteria);
  if (explicit.length) return explicit;
  const lines = text(input.outcome).split(/[；\n]+/).map(s => s.trim()).filter(Boolean);
  return lines.length > 1 && lines.length <= 32 && lines.every(s => s.length <= 240) ? checklist(lines) : [];
}

export function checklist(value: unknown, existing: Criterion[] = []): Criterion[] {
  const items = [...existing];
  for (const title of Array.isArray(value) ? value.map(x => text(x).trim()).filter(Boolean) : []) {
    if (items.some(item => item.title === title)) continue;
    if (title.length > 240 || items.length >= 32) throw new Error('验收项最多 32 项，每项最多 240 字');
    items.push({ id: 'A' + (items.length + 1), title, status: 'pending' });
  }
  return items;
}

export function decideItem(t: Agreement, id: string, defer: boolean) {
  const item = t.criteria?.find(c => c.id === id);
  if (!item || (item.status === 'deferred') === defer) return false;
  Object.assign(item, { status: defer ? 'deferred' : 'pending', stamp: undefined, evidence: undefined, worker: undefined });
  return true;
}

// Only explicit user instructions can remove a requirement. Ambiguous instructions stay in the conversation.
export function applyDecision(t: Agreement, words: string) {
  const ordinal = /^(?:先做前[一两二三四五六七八九十0-9]+[个项][，,]\s*)?第([一二三四五六七八九十]|[1-9]\d?)[个项](?:以后再说|先不做|延期|下次再做)[。！!]?$/u.exec(words.trim());
  if (ordinal) {
    const index = Number(ordinal[1]) || '零一二三四五六七八九十'.indexOf(ordinal[1]!);
    decideItem(t, 'A' + index, true);
    return;
  }
  const match = /^(?:请)?(延期|推迟|恢复|本次不做)\s*[：:]?\s*(.+?)[。！!]?$/u.exec(words.trim());
  if (!match) return;
  const found = t.criteria?.filter(c => c.id === match[2] || c.title === match[2]);
  if (found?.length === 1) decideItem(t, found[0]!.id, match[1] !== '恢复');
}

// Older plans sometimes put the final user action in the evidence checklist.
// Only a standalone acceptance step qualifies. Technical requirements stay mandatory.
const humanStep = (item: Criterion) => item.status !== 'deferred' &&
  /^(?:结果|成果|交付物)?(?:需|必须|等待|等|交|由|交给)?(?:用户|我)(?:手动|亲自|人工)?验收(?:通过)?(?:后才算完成|后才能完成|后完成)?[。！]?$/u.test(item.title);

export function acknowledge(t: Agreement, version: string, review?: Review) {
  const manual = t.criteria?.filter(humanStep) ?? [];
  if (!manual.length) return;
  t.confirm = true;
  for (const item of manual)
    Object.assign(item, { status: 'passed', evidence: '用户确认完成', stamp: version, worker: undefined });
  // Remove only the old generated message about the user step. Preserve any other evidence gaps.
  if (review?.turn === version && review.unconfirmed === '尚未通过：' + manual.map(item => item.title).join('、'))
    delete review.unconfirmed;
}

type Stamp = (worker?: string) => string;
export function currentCriteria(t: Agreement, stamp: Stamp): Criterion[] {
  return (t.criteria ?? []).map(item => humanStep(item) ? {id:item.id,title:item.title,status:'manual'}
    : item.status === 'deferred' || (item.stamp && item.stamp === stamp(item.worker))
    ? item : { id: item.id, title: item.title, status: 'pending' });
}

export function evaluate(t: Agreement, stamp: Stamp, checks: unknown, result: Review) {
  const items = currentCriteria(t, stamp);
  if (!items.length) return result;
  const submitted = Array.isArray(checks) ? checks.map(record) : [];
  for (const item of items) {
    if (item.status === 'manual') { t.confirm = true; continue; }
    if (item.status === 'deferred') continue;
    const results = submitted.filter(row => row.id === item.id);
    if (!results.length) continue;
    const row = results[0]!;
    const worker = text(row.conversation).trim() || undefined;
    const evidence = text(row.evidence).trim().slice(0, 500);
    const valid = results.length === 1 && !!stamp(worker) && !!evidence;
    Object.assign(item, { status: !valid ? 'pending' : row.status === 'passed' ? 'passed' : 'failed', evidence, worker, stamp: stamp(worker) });
  }
  t.criteria = items;
  const gaps = items.filter(c => c.status === 'pending' || c.status === 'failed');
  if (gaps.length) return { ...result, unconfirmed: [result.unconfirmed, '尚未通过：' + gaps.map(c => c.title).join('、')].filter(Boolean).join('。') };
  return result;
}
