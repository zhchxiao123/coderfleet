import { randomUUID } from 'node:crypto';
import { AUTHORIZING } from './lead-files.js';
import { text } from './state.js';
import type { LeadProject } from './lead-types.js';
import { NEARLY_FULL } from './lead-work.js';

export interface Lesson {
  id: string;
  version: string;
  source: string;
  project: string;
  text: string;
  account?: string;
  model?: string;
  match?: string;
}

export function changeLessons(all: Lesson[], task: { project: string; id: string }, project: LeadProject | undefined, input: Record<string, unknown>) {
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
