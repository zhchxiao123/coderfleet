// 打法: a way of doing a kind of work the user keeps (lead/state.json `playbooks`): when to use it, its steps, what each step must
// show to count as done (验收), and the steps after which the user looks before it goes on (停点). Written like a SKILL.md, sent along
// with the work. Only the user saves one (a 「存成打法？」 row they keep: dictated by them, or a draft 领航 offers when it saw the same
// steps done more than once); a change is a new version, and an older one can be brought back (as a newer version, so vN only grows).
//
// A conversation 领航 opened along a playbook (`playing`) gets the whole playbook in its first message and is told to do step 1;
// each later step is sent alone, naming the playbook. A step goes out by itself only where the user made 「按打法往下派」 L2
// (lead-grants.ts), the step before it is no stop point, and the account has room; otherwise it is a card. A playbook grants nothing:
// approvals, merging and pushing go by the fixed rules whatever its steps say.
import { randomUUID } from 'node:crypto';
import { entries, record, text } from './state.js';

export interface PlaybookStep { readonly text: string; readonly check: string; readonly stop: boolean }
export interface PlaybookVersion {
  readonly v: number;
  readonly at: string;
  /** What changed in it ('' the first), as the user or 领航 put it. */
  readonly note: string;
  readonly when: string;
  readonly steps: readonly PlaybookStep[];
}
export interface Playbook {
  readonly id: string;
  readonly name: string;
  /** The project it is for; '' every project. */
  readonly project: string;
  /** `user`: they dictated it; `lead`: 领航 offered it from what it saw. Either way they saved it. */
  readonly source: 'user' | 'lead';
  /** Every version, oldest first: the last is the one in use. */
  readonly versions: readonly PlaybookVersion[];
  readonly uses: number;
  readonly lastUsed: string;
  /** At most this many conversations along it at once. */
  readonly maxOpen: number;
}
/** What a draft is (a 「存成打法？」 row): a new playbook, or the next version of one (`replaces`). */
export interface PlaybookDraft {
  readonly name: string;
  readonly project: string;
  readonly when: string;
  readonly steps: readonly PlaybookStep[];
  readonly replaces?: string;
  /** The version it was written against (`replaces`): saving it is refused once the playbook has moved on, so nothing newer is overwritten. */
  readonly base?: number;
  readonly note?: string;
}
/** Where a conversation along a playbook is: the step last sent (1 = the first); `held`: the user took a step back with 改口, so the next one is theirs to send. */
export interface Playing { readonly playbook: string; readonly version: number; readonly step: number; readonly held?: true }
/** A playbook and step a line or card is about. */
export interface Play { readonly id: string; readonly name: string; readonly version: number; readonly step: number }

export const PLAYBOOK_LIMITS = { name: 40, when: 300, steps: 20, step: 500, check: 300, playbooks: 50, versions: 30 } as const;
export const MAX_OPEN = { default: 3, min: 1, max: 10 } as const;
/** An account this full (or billed by use) takes no next step by itself: the user says when. */
export const QUOTA_STOP = 90;

export const playbookId = (): string => '打-' + randomUUID().slice(0, 8);
export const current = (playbook: Playbook): PlaybookVersion => playbook.versions.at(-1) as PlaybookVersion;
export const playbookName = (name: string, version: number): string => '〔' + name + ' v' + version + '〕';

function parseSteps(raw: unknown): PlaybookStep[] {
  return entries(raw).flatMap(item => {
    const body = text(item.text).trim();
    return body ? [{ text: body, check: text(item.check).trim(), stop: item.stop === true }] : [];
  });
}

export function parsePlaybooks(raw: unknown): Playbook[] {
  return entries(raw).flatMap(item => {
    const id = text(item.id), name = text(item.name);
    const versions = entries(item.versions).flatMap(entry => {
      const v = Number(entry.v), steps = parseSteps(entry.steps);
      return Number.isInteger(v) && v > 0 && steps.length ? [{ v, at: text(entry.at), note: text(entry.note), when: text(entry.when), steps }] : [];
    });
    if (!id || !name || !versions.length) return [];
    const uses = Number(item.uses), maxOpen = Number(item.maxOpen);
    return [{ id, name, project: text(item.project), source: item.source === 'lead' ? 'lead' : 'user', versions, uses: Number.isInteger(uses) && uses > 0 ? uses : 0, lastUsed: text(item.lastUsed),
      maxOpen: Number.isInteger(maxOpen) && maxOpen >= MAX_OPEN.min && maxOpen <= MAX_OPEN.max ? maxOpen : MAX_OPEN.default } satisfies Playbook];
  });
}

export function parsePlaying(raw: unknown): Record<string, Playing> {
  return Object.assign(Object.create(null) as Record<string, Playing>, Object.fromEntries(Object.entries(record(raw)).flatMap(([conversation, value]) => {
    const item = record(value), version = Number(item.version), step = Number(item.step);
    return text(item.playbook) && Number.isInteger(version) && Number.isInteger(step) && step > 0 ? [[conversation, { playbook: text(item.playbook), version, step, ...(item.held === true ? { held: true as const } : {}) }] as const] : [];
  })));
}

/** A draft as the model or an App gave it, checked; throws with what is wrong, in the user's words. */
export function draftOf(input: Record<string, unknown>): PlaybookDraft {
  const name = text(input.name).trim(), when = text(input.when).trim();
  if (!name) throw new Error('打法要有名字');
  if (name.length > PLAYBOOK_LIMITS.name || /[〔〕<>\n]/u.test(name)) throw new Error('名字不超过 ' + PLAYBOOK_LIMITS.name + ' 字，不带〔〕<> 和换行');
  if (when.length > PLAYBOOK_LIMITS.when) throw new Error('「什么时候用」不超过 ' + PLAYBOOK_LIMITS.when + ' 字');
  const steps = Array.isArray(input.steps) ? input.steps.map(item => {
    const step = typeof item === 'string' ? { text: item } : record(item);
    return { text: text(step.text).trim(), check: text(step.check).trim(), stop: step.stop === true };
  }) : [];
  if (!steps.length || steps.length > PLAYBOOK_LIMITS.steps) throw new Error('打法要有 1 到 ' + PLAYBOOK_LIMITS.steps + ' 步');
  if (steps.some(step => !step.text)) throw new Error('每一步都要写做什么');
  if (steps.some(step => step.text.length > PLAYBOOK_LIMITS.step || step.check.length > PLAYBOOK_LIMITS.check)) throw new Error('每一步不超过 ' + PLAYBOOK_LIMITS.step + ' 字，验收不超过 ' + PLAYBOOK_LIMITS.check + ' 字');
  const replaces = text(input.replaces).trim(), note = text(input.note).trim().slice(0, 200), base = Number(input.base);
  return { name, project: text(input.project).trim(), when, steps, ...(replaces ? { replaces } : {}), ...(replaces && Number.isInteger(base) ? { base } : {}), ...(note ? { note } : {}) };
}

/** A playbook's versions with one more: the oldest dropped past the limit, except those a conversation still goes along (`inUse`). */
export function withVersion(versions: readonly PlaybookVersion[], added: PlaybookVersion, inUse: ReadonlySet<number>): PlaybookVersion[] {
  const all = [...versions, added];
  const keep = new Set(all.slice(-PLAYBOOK_LIMITS.versions).map(item => item.v));
  return all.filter(item => keep.has(item.v) || inUse.has(item.v));
}

/** The playbook whole, as its first message carries it and the model reads it. */
export function playbookText(name: string, version: PlaybookVersion): string {
  return '<打法 ' + name + ' v' + version.v + '>\n' + (version.when ? '什么时候用：' + version.when + '\n' : '')
    + version.steps.map((step, index) => (index + 1) + '. ' + step.text + (step.check ? '\n   验收：' + step.check : '') + (step.stop ? '\n   （停点：做完这一步停下，用户看过再往下）' : '')).join('\n')
    + '\n</打法>';
}

/** The first message of a conversation along a playbook: what to do, the playbook, and to do step 1 only. */
export function firstMessage(name: string, version: PlaybookVersion, words: string): string {
  const first = version.steps[0] as PlaybookStep;
  return '按' + playbookName(name, version.v) + '做：' + words + '\n\n' + playbookText(name, version)
    + '\n\n现在只做第 1 步：' + first.text + (first.check ? '\n验收：' + first.check : '') + '\n做完说明验收结果，然后停下，等下一步。';
}

/** A later step: that step alone, pointing back at the first message. */
export function stepMessage(name: string, version: PlaybookVersion, step: number): string {
  const item = version.steps[step - 1] as PlaybookStep;
  return '按' + playbookName(name, version.v) + '做第 ' + step + ' 步：' + item.text + (item.check ? '\n验收：' + item.check : '')
    + '\n做完说明验收结果，然后停下。完整打法见第一条消息。';
}

/** The playbook a name or id stands for in a project: the project's own first, then one for every project. */
export function findPlaybook(playbooks: readonly Playbook[], project: string, named: string): Playbook | undefined {
  const value = named.trim();
  const fits = playbooks.filter(item => item.project === project || item.project === '');
  return fits.find(item => item.id === value) ?? fits.find(item => item.project === project && item.name === value) ?? fits.find(item => item.name === value);
}
