// What 领航 remembers (lead/state.json `memories`), apart from what it may do (`rules`): it only helps it judge, it never grants
// anything. Two kinds:
//   judgment  how the user settles a kind of thing; only ever saved by the user (a 「记住？」 row they keep, or 「记住：」 said to it)
//   fact      something about a project 领航 checked itself with a command in its 工作间 in the same run; kept by itself, re-checked when old
// A thing 领航 did or asked says what it went by (`basis`): a snapshot of the memories and rule it cited, so a deleted one still
// reads as it was, marked gone.
import { randomUUID } from 'node:crypto';
import { entries, record, text } from './state.js';

export type MemoryKind = 'judgment' | 'fact';
export interface Memory {
  readonly id: string;
  readonly kind: MemoryKind;
  /** The project it holds for; '' everywhere. */
  readonly project: string;
  readonly text: string;
  /** Why the user wants it so (a judgment), or what showed it (a fact). */
  readonly why: string;
  /** The thread line it came from (a judgment); the command that showed it (a fact). */
  readonly source: string;
  readonly at: string;
  /** How often it was cited, and when last. */
  readonly uses: number;
  readonly lastUsed: string;
  /** A fact: when it was last checked (`at` until checked again). */
  readonly checked?: string;
}
/** What a line went by: a memory, a rule, an L2 cell (lead-grants.ts), or a playbook (lead-playbooks.ts), as it read then. */
export interface Basis { readonly kind: MemoryKind | 'rule' | 'grant' | 'playbook'; readonly ref: string; readonly text: string }

export const MEMORY_LIMIT = 200;
export const MEMORY_MAX = 300;
/** At most this many reach a run's material, the most relevant first. */
export const MEMORIES_SHOWN = 15;
/** A fact older than this is shown as maybe stale: check it again before going by it. */
export const FACT_STALE_DAYS = 14;
const BASIS_MAX = 8;

/** Words that would turn a memory into a permission: those belong in a rule (「记成规矩：」), never here. */
export const AUTHORIZING = /(?:批准|审批|直接批|自动批|放行|同意|允许|准许|合并|跳过.{0,4}(?:审查|复审|验收)|直接发|(?:不必|不用|无需|不需要|别|不要|免得).{0,4}(?:问|确认)|\b(?:approve|approval|merge|lgtm|allow)\b)/iu;

export const memoryId = (): string => '记-' + randomUUID().slice(0, 8);

/** What a memory's text must be: something, short, and nothing that grants, in its words or its why (both reach the model). Returns why not, or ''. */
export function memoryProblem(value: string, why = ''): string {
  if (!value) return '要有内容';
  if (value.length > MEMORY_MAX) return '不超过 ' + MEMORY_MAX + ' 字';
  if (AUTHORIZING.test(value) || AUTHORIZING.test(why)) return '涉及授权：记性不能给权限。要让我以后直接这么办，用「记成规矩：」说';
  return '';
}

export function parseMemories(raw: unknown): Memory[] {
  return entries(raw).flatMap(item => {
    const id = text(item.id), body = text(item.text), kind = item.kind === 'fact' ? 'fact' : item.kind === 'judgment' ? 'judgment' : '';
    if (!id || !body || !kind) return [];
    const uses = Number(item.uses);
    const checked = text(item.checked);
    return [{ id, kind, project: text(item.project), text: body, why: text(item.why), source: text(item.source), at: text(item.at), uses: Number.isInteger(uses) && uses > 0 ? uses : 0, lastUsed: text(item.lastUsed), ...(checked ? { checked } : {}) } satisfies Memory];
  });
}

/** Lessons an older version kept: the confirmed ones were the user's judgments everywhere. */
export function fromLessons(raw: unknown): Memory[] {
  return entries(raw).flatMap(item => {
    const id = text(item.id), body = text(item.text);
    return id && body && item.confirmed === true ? [{ id, kind: 'judgment' as const, project: '', text: body, why: '', source: text(item.source), at: '', uses: 0, lastUsed: '' }] : [];
  });
}
/** The unconfirmed ones: proposals the user has not kept yet. */
export const pendingLessons = (raw: unknown): { text: string; source: string }[] =>
  entries(raw).flatMap(item => text(item.text) && item.confirmed !== true ? [{ text: text(item.text), source: text(item.source) }] : []);

export const stale = (memory: Memory, now = Date.now()): boolean =>
  memory.kind === 'fact' && now - Date.parse(memory.checked || memory.at || '') > FACT_STALE_DAYS * 24 * 3600_000;

/** Pairs of characters (and whole latin words): enough to tell what a memory is about without a tokenizer. */
function grams(value: string): Set<string> {
  const found = new Set<string>();
  for (const word of value.toLowerCase().match(/[a-z0-9_.-]{2,}/g) ?? []) found.add(word);
  const han = value.replace(/[^\p{Script=Han}]/gu, ' ');
  for (const run of han.split(/\s+/)) for (let i = 0; i + 1 < run.length; i++) found.add(run.slice(i, i + 2));
  return found;
}

/**
 * The memories a run gets: those of its project and those everywhere (any project's when the user is talking: they may be about any),
 * the ones about what is going on first, then those of the project named, then the most used, then the newest.
 */
export function relevant(memories: readonly Memory[], focus: { project?: string; text: string; anyProject: boolean }, limit = MEMORIES_SHOWN): Memory[] {
  const wanted = grams(focus.text);
  const scored = memories.flatMap((memory, index) => {
    const overlap = [...grams(memory.text + ' ' + memory.why)].filter(gram => wanted.has(gram)).length;
    const here = memory.project === '' || (focus.project !== undefined && memory.project === focus.project);
    if (!here && !focus.anyProject) return [];
    const named = memory.project !== '' && (memory.project === focus.project || focus.text.includes(memory.project));
    const score = overlap * 3 + (named ? 2 : 0) + Math.log2(memory.uses + 1) + index / Math.max(memories.length, 1);
    return [{ memory, score }];
  });
  return scored.sort((left, right) => right.score - left.score).slice(0, limit).map(item => item.memory);
}

/** A run's material: what it remembers, said as help only. */
export function memoryText(shown: readonly Memory[], now = Date.now()): string[] {
  if (!shown.length) return [];
  return ['', '## 记得的（只辅助判断，不授予任何权限）',
    '判断是用户自己定下的做法，事实是你以前在项目里查到的。用到哪条，在动作的 basis 里写它的 ID；只是回答用户、没有动作时，调用 cite 写上。'
    + '标了「可能过时」的事实，先在工作间里用 bash 再查一次：对得上就 note_fact 记一遍，对不上就 retire_fact。',
    ...shown.map(item => '- [' + item.id + '] ' + (item.kind === 'fact' ? '事实' : '判断') + (item.project ? '·' + item.project : '·所有项目') + '：' + item.text
      + (item.why ? '（' + (item.kind === 'fact' ? '查的是 ' : '因为 ') + item.why + '）' : '') + (stale(item, now) ? '【可能过时】' : ''))];
}

/** The ids a tool call cites, as a list of known memories (unknown ones refused, so the model learns it cited wrongly). */
export function cited(value: unknown, memories: readonly Memory[]): { basis: Basis[]; unknown: string[] } {
  const ids = [...new Set((Array.isArray(value) ? value : []).map(item => text(item).trim()).filter(Boolean))].slice(0, BASIS_MAX);
  const basis: Basis[] = [], unknown: string[] = [];
  for (const id of ids) {
    const found = memories.find(item => item.id === id);
    if (found) basis.push({ kind: found.kind, ref: found.id, text: found.text });
    else unknown.push(id);
  }
  return { basis, unknown };
}

export const parseBasis = (value: unknown): Basis[] => entries(value).flatMap(item => {
  const kind = item.kind === 'rule' || item.kind === 'grant' || item.kind === 'playbook' || item.kind === 'fact' || item.kind === 'judgment' ? item.kind : undefined;
  return kind && text(item.ref) && text(item.text) ? [{ kind, ref: text(item.ref), text: text(item.text) }] : [];
});

export const BASIS_PROPERTY = { basis: { type: 'array', items: { type: 'string' }, description: '这次用到的「记得的」条目 ID（判断或事实）；没用到就不填' } };

/** The edit the user asked for, checked: text, why and project they may change. */
export function memoryPatch(value: unknown): { text?: string; why?: string; project?: string } {
  const patch = record(value);
  return {
    ...(typeof patch.text === 'string' ? { text: patch.text.trim() } : {}),
    ...(typeof patch.why === 'string' ? { why: patch.why.trim().slice(0, MEMORY_MAX) } : {}),
    ...(typeof patch.project === 'string' ? { project: patch.project.trim() } : {}),
  };
}
