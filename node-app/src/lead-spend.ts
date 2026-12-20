// What 领航 costs. Its model is paid by use, so every run of it (lead-engine.ts `Usage`) is added up: to the day it ended on,
// in the user's time zone, and to the task it was for. Kept in lead/spend.json, the latest `SPEND_DAYS` days of it; one
// synchronous read-modify-write per run, so runs that end at the same moment (lead.ts runs them in lanes) each leave theirs.
// The daily cap (`spendCap` in lead/state.json) is read against a day's total here; lead.ts decides what waits when it is reached.
import { mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, message, record } from './state.js';
import { zonedParts } from './timezone.js';
import type { Usage } from './lead-engine.js';

/** How many days are kept. */
export const SPEND_DAYS = 60;
/** The most the daily cap may be set to, in USD. */
export const SPEND_CAP_MAX = 10_000;

/** Runs added up. `usd` is what the priced ones cost; `unpriced` counts those whose cost is not known (their tokens are in). */
export interface Tally { runs: number; requests: number; input: number; output: number; cacheRead: number; cacheWrite: number; usd: number; unpriced: number }
/** A day's runs; `told`: the user was told that day that the cap was reached. */
interface Day extends Tally { told?: true }
/** A task's runs, all of them; `day`: the day of the last one (it is dropped with that day). */
interface TaskTally extends Tally { day: string }
interface Data { days: Record<string, Day>; tasks: Record<string, TaskTally> }

const empty = (): Tally => ({ runs: 0, requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, unpriced: 0 });
const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
const tally = (value: unknown): Tally => {
  const raw = record(value);
  return { runs: count(raw.runs), requests: count(raw.requests), input: count(raw.input), output: count(raw.output), cacheRead: count(raw.cacheRead), cacheWrite: count(raw.cacheWrite), usd: count(raw.usd), unpriced: count(raw.unpriced) };
};
const DAY = /^\d{4}-\d\d-\d\d$/;

/** The day a moment falls on in a zone, as `2026-12-14`. */
export function localDay(at: Date, zone: string): string {
  const parts = zonedParts(at, zone);
  return String(parts.year).padStart(4, '0') + '-' + String(parts.month).padStart(2, '0') + '-' + String(parts.day).padStart(2, '0');
}

/** Every token a tally counts, whatever kind. */
export const tokens = (of: Pick<Tally, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>): number => of.input + of.output + of.cacheRead + of.cacheWrite;

/** An amount as both Apps show it: `$0.42`, and below a cent what is left of it (`$0.0031`), never a rounded-away `$0.00`. */
export function usdText(amount: number): string {
  if (amount <= 0) return '$0';
  if (amount < 0.0001) return '不到 $0.0001';
  return '$' + (amount >= 0.01 ? amount.toFixed(2) : amount.toPrecision(2).replace(/0+$/, ''));
}

/** A count of tokens in a few characters: `820`, `1.2 万`, `340 万`. */
export function tokenText(amount: number): string {
  if (amount < 10_000) return String(Math.round(amount));
  const wan = amount / 10_000;
  return (wan < 100 ? wan.toFixed(1).replace(/\.0$/, '') : String(Math.round(wan))) + ' 万';
}

/**
 * The daily cap as the user gave it: a number of USD from 0 (no cap) to `SPEND_CAP_MAX`, kept to the cent. Throws what is
 * wrong with anything else, in words for the user.
 */
export function spendCapOf(value: unknown): number {
  const amount = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim().replace(/^\$/, '')) : NaN;
  if (!Number.isFinite(amount) || amount < 0 || amount > SPEND_CAP_MAX) throw new Error('每天的花费上限填 0 到 ' + SPEND_CAP_MAX + ' 之间的美元数，0 是不设上限');
  return Math.round(amount * 100) / 100;
}

export class LeadSpend {
  private readonly file: string;
  /** What the file holds, as last read or written here (this process is its only writer). */
  private data: Data | undefined;

  /** `zone`: the user's time zone now (it may be changed in the settings); a day is a day there. */
  public constructor(private readonly directory: string, private readonly zone: () => string) {
    this.file = join(directory, 'spend.json');
  }

  private read(): Data {
    let raw: Record<string, unknown> = {};
    let text = '';
    try { text = readFileSync(this.file, 'utf8'); } catch { /* nothing spent yet */ }
    if (text) {
      try { raw = record(JSON.parse(text)); }
      catch (error) {
        // Not what this wrote (edited by hand, a disk fault): counted from nothing, and the file is kept aside, never written over.
        console.error('Lead spend file unreadable, kept as spend.json.unreadable:', message(error));
        try { renameSync(this.file, this.file + '.unreadable'); } catch { /* it stays where it is */ }
      }
    }
    const days = Object.create(null) as Data['days'];
    for (const [day, value] of Object.entries(record(raw.days))) if (DAY.test(day)) days[day] = { ...tally(value), ...(record(value).told === true ? { told: true as const } : {}) };
    const tasks = Object.create(null) as Data['tasks'];
    for (const [id, value] of Object.entries(record(raw.tasks))) { const day = record(value).day; if (typeof day === 'string' && DAY.test(day)) tasks[id] = { ...tally(value), day }; }
    return { days, tasks };
  }

  /** One synchronous read-modify-write (no await between load and save); days past the latest `SPEND_DAYS` go, and tasks last run on one of them. */
  private update<T>(change: (data: Data) => T): T {
    const data = this.read();
    const result = change(data);
    const kept = Object.keys(data.days).sort().slice(-SPEND_DAYS);
    const oldest = kept[0] ?? '';
    for (const day of Object.keys(data.days)) if (day < oldest) delete data.days[day];
    for (const [id, task] of Object.entries(data.tasks)) if (task.day < oldest) delete data.tasks[id];
    mkdirSync(this.directory, { recursive: true });
    atomicJSON(this.file, data);
    this.data = data;
    return result;
  }

  private today(at: Date): string { return localDay(at, this.zone()); }

  /** Adds a run that just ended (`at`) to its day, and to its task when it was for one. */
  public add(usage: Usage, taskId = '', at = new Date()): void {
    const day = this.today(at);
    const into = (sum: Tally): void => {
      sum.runs += 1; sum.requests += usage.requests;
      sum.input += usage.input; sum.output += usage.output; sum.cacheRead += usage.cacheRead; sum.cacheWrite += usage.cacheWrite;
      if (usage.cost === null) sum.unpriced += 1; else sum.usd += usage.cost;
    };
    this.update(data => {
      into(data.days[day] ??= empty());
      if (taskId) { const task = data.tasks[taskId] ??= { ...empty(), day }; into(task); task.day = day; }
    });
  }

  /** What the day `at` falls on has added up to so far. */
  public day(at = new Date()): Tally & { day: string } {
    const day = this.today(at);
    const found: Day = (this.data ??= this.read()).days[day] ?? empty();
    const { told: _told, ...sum } = found;
    return { ...sum, day };
  }

  /** Daily totals for the most recent `count` days ending on `at`'s local day, oldest first (missing days filled with zeros). */
  public recentDays(count = 7, at = new Date()): (Tally & { day: string })[] {
    const n = Math.max(1, Math.min(SPEND_DAYS, Math.round(count)));
    const daysMap = (this.data ??= this.read()).days;
    const zone = this.zone();
    const out: (Tally & { day: string })[] = [];
    const seen = new Set<string>();
    for (let offset = n - 1; offset >= 0; offset -= 1) {
      const stamp = new Date(at.getTime() - offset * 86_400_000);
      const day = localDay(stamp, zone);
      if (seen.has(day)) continue;
      seen.add(day);
      const found = daysMap[day] ?? empty();
      const { told: _told, ...sum } = found as Day;
      out.push({ ...sum, day });
    }
    return out;
  }

  /** What a task's runs have added up to; none ran (or its record is too old to be kept): undefined. */
  public task(id: string): Tally | undefined {
    const found = (this.data ??= this.read()).tasks[id];
    if (!found) return undefined;
    const { day: _day, ...sum } = found;
    return sum;
  }

  /** Notes that the user is told today's cap is reached; false when they were told today already: it is said once a day. */
  public tell(at = new Date()): boolean {
    const day = this.today(at);
    if ((this.data ??= this.read()).days[day]?.told) return false;
    return this.update(data => {
      const today = data.days[day] ??= empty();
      if (today.told) return false;
      today.told = true;
      return true;
    });
  }
}
