// What 领航 may do by itself, cell by cell: a project (or every project, '') × a kind of thing (`GRANT_TYPES`). A cell is L1
// (it advises: the user gets a card with its view) unless the user made it L2 (it does it, leaves a line, the user may take it back
// with 改口). Kept in lead/state.json `grants`, apart from the free-text rules (approvals, merge limits), which stay as they are.
//
// Only the user raises a cell: in the 授权 grid on either App, on an upgrade card 领航 offers when the numbers say it is ready
// (`ready`), or on a card it proposes from their own words. Doing as advised many times never raises one by itself. A cell goes
// back to L1 by itself when the user took back too many of what it did there (`downgrade`): the safer way needs no asking.
// The fixed rules, approvals, merging, and anything outward stay outside every cell.
import { randomUUID } from 'node:crypto';
import { entries, record, text } from './state.js';

export const GRANT_TYPES = { answer: '回答它的问题', continue: '让它接着做', skip: '先不做', dispatch: '按打法往下派' } as const;
export type GrantType = keyof typeof GRANT_TYPES;
export const grantType = (value: unknown): GrantType | undefined => typeof value === 'string' && Object.hasOwn(GRANT_TYPES, value) ? value as GrantType : undefined;

/** One cell set by hand (or by a downgrade): `L2` it does it, `L1` it asks (a project held back from an every-project L2). */
export interface Grant {
  readonly id: string;
  readonly project: string;
  readonly type: GrantType;
  readonly level: 'L1' | 'L2';
  readonly since: string;
  /** An L2 that ends ('' never). */
  readonly expires: string;
  readonly lastUsed: string;
  /** `default`: what 领航 did by itself before cells existed, kept so nothing changed; `grid`, `card`: the user; `downgrade`: it went back by itself. */
  readonly source: 'default' | 'grid' | 'card' | 'downgrade';
  /** Why it is where it is, when that is not the user's click (a downgrade's numbers). */
  readonly reason?: string;
}

/**
 * Before cells existed 领航 went on looking or doing what the user had asked for, and left offers alone, by itself everywhere: those
 * two stay as every-project L2 cells the user can take back. Fixed ids, so reading an old state twice gives the same cells.
 */
export const DEFAULT_GRANTS: readonly Grant[] = [
  { id: 'g-continue', project: '', type: 'continue', level: 'L2', since: '', expires: '', lastUsed: '', source: 'default' },
  { id: 'g-skip', project: '', type: 'skip', level: 'L2', since: '', expires: '', lastUsed: '', source: 'default' },
];

export const grantId = (): string => 'g-' + randomUUID().slice(0, 8);

export function parseGrants(raw: unknown): Grant[] {
  if (!Array.isArray(raw)) return [...DEFAULT_GRANTS];
  return entries(raw).flatMap(item => {
    const type = grantType(item.type);
    const id = text(item.id);
    if (!type || !id) return [];
    const source = item.source === 'default' || item.source === 'card' || item.source === 'downgrade' ? item.source : 'grid';
    const reason = text(item.reason);
    return [{ id, project: text(item.project), type, level: item.level === 'L1' ? 'L1' : 'L2', since: text(item.since), expires: text(item.expires), lastUsed: text(item.lastUsed), source, ...(reason ? { reason } : {}) } satisfies Grant];
  });
}

/** A map of strings by cell (`declined`, `counted`), anything else dropped. */
export function parseStamps(raw: unknown): Record<string, string> {
  return Object.assign(Object.create(null) as Record<string, string>, Object.fromEntries(Object.entries(record(raw)).filter((entry): entry is [string, string] => typeof entry[1] === 'string')));
}

export const cellKey = (project: string, type: GrantType): string => project + '|' + type;
const live = (grant: Grant, now: number): boolean => grant.level === 'L1' || !grant.expires || Date.parse(grant.expires) > now;

/**
 * Where a cell stands: the project's own setting when it has a live one, else every project's L2, else L1. `grant`: the setting it
 * goes by (what an action in it cites), none for a plain L1.
 */
export function levelOf(grants: readonly Grant[], project: string, type: GrantType, now = Date.now()): { level: 'L1' | 'L2'; grant?: Grant } {
  const own = project ? grants.find(item => item.project === project && item.type === type && live(item, now)) : undefined;
  if (own) return { level: own.level, grant: own };
  const everywhere = grants.find(item => item.project === '' && item.type === type && item.level === 'L2' && live(item, now));
  return everywhere ? { level: 'L2', grant: everywhere } : { level: 'L1' };
}

/** One thing the user settled in a cell (a card with 领航's view), or one 领航 did there by itself: what the numbers are made of. */
export interface CellEvent { readonly at: string; readonly kind: 'decided' | 'did'; readonly agreed: boolean; readonly amended?: boolean }

export const READY = { days: 30, samples: 20, ratio: 0.9, recent: 10, declineDays: 30 } as const;
/** In the latest `DOWNGRADE.window` things done in a cell, this many taken back: it goes back to asking. */
export const DOWNGRADE = { window: 10, amended: 2 } as const;

/** How a cell's last 30 days went: of the user's own decisions, how many were as advised. */
export function statsOf(events: readonly CellEvent[], now = Date.now()): { agree: number; total: number } {
  const since = now - READY.days * 24 * 3600_000;
  const decided = events.filter(item => item.kind === 'decided' && Date.parse(item.at) >= since);
  return { agree: decided.filter(item => item.agreed).length, total: decided.length };
}

/** Enough to offer L2: 20 decisions in 30 days, nine in ten as advised, and nothing taken back in the latest ten things it did there. */
export function ready(events: readonly CellEvent[], now = Date.now()): boolean {
  const { agree, total } = statsOf(events, now);
  if (total < READY.samples || agree / total < READY.ratio) return false;
  const latest = events.filter(item => item.kind === 'did').sort((left, right) => left.at.localeCompare(right.at)).slice(-READY.recent);
  return !latest.some(item => item.amended);
}

/** Too much taken back of what it did in a cell: the numbers, said plainly, or '' when it may stay. */
export function downgrade(events: readonly CellEvent[]): string {
  const done = events.filter(item => item.kind === 'did').sort((left, right) => left.at.localeCompare(right.at)).slice(-DOWNGRADE.window);
  const taken = done.filter(item => item.amended).length;
  return taken >= DOWNGRADE.amended ? '近 ' + done.length + ' 次里你改口了 ' + taken + ' 次' : '';
}

export const scopeName = (project: string): string => project || '所有项目';
export const cellName = (project: string, type: GrantType): string => scopeName(project) + ' ×「' + GRANT_TYPES[type] + '」';

/** An expiry the user picked, in days from now ('' none); refused when it is not a sensible number. */
/** A date as the thread says it: month and day on this computer's clock (the Apps show the same), e.g. 12-10. */
export function monthDay(iso: string): string {
  const date = new Date(iso);
  return String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

export function expiresIn(days: unknown, now = Date.now()): string {
  if (days === undefined || days === null || days === '') return '';
  const value = Number(days);
  if (!Number.isInteger(value) || value < 1 || value > 365) throw new Error('期限要是 1 到 365 天');
  return new Date(now + value * 24 * 3600_000).toISOString();
}
