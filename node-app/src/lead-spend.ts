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

/** Runs added up. `usd` is what the priced ones cost; `unpriced` counts those whose cost is not known (their tokens are in); `usageMissing`/`usagePartial` count runs with missing or incomplete token reporting. */
export interface Tally { runs: number; requests: number; input: number; output: number; cacheRead: number; cacheWrite: number; usd: number; unpriced: number; usageMissing: number; usagePartial: number }
/** A day's runs; `told`: the user was told that day that the cap was reached. */
interface Day extends Tally { told?: true }
/** A task's runs, all of them; `day`: the day of the last one (it is dropped with that day). */
interface TaskTally extends Tally { day: string }
interface Data { days: Record<string, Day>; tasks: Record<string, TaskTally> }

export type UsageInput = Pick<Usage, 'requests' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cost'> &
  Partial<Pick<Usage, 'completeness' | 'missingRequests' | 'partialRequests'>>;

/** Aggregate token reporting completeness: 'none' (no runs), 'complete', 'partial' (some runs missing/incomplete), or 'missing' (unknown — never 0). */
export type TallyUsageStatus = 'none' | 'complete' | 'partial' | 'missing';

/** Authoritative token summary shared by GET /v1/lead (`spend`, `board.tasks[].usage`) and Rich UI `spend_trends`. */
export interface UsageSummary {
  readonly status: TallyUsageStatus;
  /** Total reported tokens; null when status is 'missing' so unknown usage is never disguised as 0. */
  readonly total: number | null;
  readonly input: number | null;
  readonly output: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly runs: number;
  readonly requests: number;
  readonly missingRuns: number;
  readonly partialRuns: number;
  /** Short authoritative summary (e.g. '1.2 万 token', '已记录 1.2 万 token（1 次缺失）', '用量未知', or '' when none). */
  readonly text: string;
  /** Authoritative input/output/cache breakdown line (or missing-usage note, or '' when none). */
  readonly detail: string;
}

const empty = (): Tally => ({ runs: 0, requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, unpriced: 0, usageMissing: 0, usagePartial: 0 });
const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
const tally = (value: unknown): Tally => {
  const raw = record(value);
  return {
    runs: count(raw.runs), requests: count(raw.requests),
    input: count(raw.input), output: count(raw.output), cacheRead: count(raw.cacheRead), cacheWrite: count(raw.cacheWrite),
    usd: count(raw.usd), unpriced: count(raw.unpriced),
    usageMissing: count(raw.usageMissing), usagePartial: count(raw.usagePartial),
  };
};
const DAY = /^\d{4}-\d\d-\d\d$/;

/** The day a moment falls on in a zone, as `2026-12-14`. */
export function localDay(at: Date, zone: string): string {
  const parts = zonedParts(at, zone);
  return String(parts.year).padStart(4, '0') + '-' + String(parts.month).padStart(2, '0') + '-' + String(parts.day).padStart(2, '0');
}

/** Every token a tally counts, whatever kind. */
export const tokens = (of: Pick<Tally, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>): number => of.input + of.output + of.cacheRead + of.cacheWrite;

/** Sums multiple tallies (e.g. a multi-day window) into one aggregate tally. */
export function sumTallies(items: readonly Tally[]): Tally {
  const out = empty();
  for (const item of items) {
    out.runs += item.runs; out.requests += item.requests;
    out.input += item.input; out.output += item.output; out.cacheRead += item.cacheRead; out.cacheWrite += item.cacheWrite;
    out.usd += item.usd; out.unpriced += item.unpriced;
    out.usageMissing += item.usageMissing; out.usagePartial += item.usagePartial;
  }
  return out;
}

/** Completeness status of a tally; runs with zero recorded tokens are always tagged 'missing', never 'complete'. */
export function usageStatusOf(sum: Pick<Tally, 'runs' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'usageMissing' | 'usagePartial'>): TallyUsageStatus {
  if (sum.runs <= 0) return 'none';
  if (tokens(sum) <= 0) return 'missing';
  return sum.usageMissing > 0 || sum.usagePartial > 0 ? 'partial' : 'complete';
}

/** Human-readable count of missing/partial runs ('' when all runs were complete). */
export function usageGapText(sum: Pick<Tally, 'usageMissing' | 'usagePartial'>): string {
  const parts: string[] = [];
  if (sum.usageMissing > 0) parts.push(`${sum.usageMissing} 次缺失`);
  if (sum.usagePartial > 0) parts.push(`${sum.usagePartial} 次不完整`);
  return parts.join('、');
}

/** Input / output / cache breakdown line shared by desktop, mobile, and Rich UI. */
export function tokenBreakdownText(sum: Pick<Tally, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>): string {
  const cache = sum.cacheRead + sum.cacheWrite;
  const cachePart = cache > 0
    ? `缓存读 ${tokenText(sum.cacheRead)} · 缓存写 ${tokenText(sum.cacheWrite)}`
    : '缓存 0';
  return `输入 ${tokenText(sum.input)} · 输出 ${tokenText(sum.output)} · ${cachePart}`;
}

/** Builds the canonical token summary for a day, window, or task. */
export function usageSummary(sum: Tally): UsageSummary {
  const status = usageStatusOf(sum);
  if (status === 'none') {
    return { status, total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, runs: 0, requests: 0, missingRuns: 0, partialRuns: 0, text: '', detail: '' };
  }
  if (status === 'missing') {
    const missingRuns = sum.usageMissing > 0 ? sum.usageMissing : sum.runs;
    return {
      status, total: null, input: null, output: null, cacheRead: null, cacheWrite: null,
      runs: sum.runs, requests: sum.requests, missingRuns, partialRuns: sum.usagePartial,
      text: '用量未知', detail: '上游未返回 token 用量',
    };
  }
  const total = tokens(sum);
  if (status === 'partial') {
    const gap = usageGapText(sum);
    return {
      status, total, input: sum.input, output: sum.output, cacheRead: sum.cacheRead, cacheWrite: sum.cacheWrite,
      runs: sum.runs, requests: sum.requests, missingRuns: sum.usageMissing, partialRuns: sum.usagePartial,
      text: `已记录 ${tokenText(total)} token（${gap}）`,
      detail: `${tokenBreakdownText(sum)}（部分上报缺失）`,
    };
  }
  return {
    status, total, input: sum.input, output: sum.output, cacheRead: sum.cacheRead, cacheWrite: sum.cacheWrite,
    runs: sum.runs, requests: sum.requests, missingRuns: 0, partialRuns: 0,
    text: `${tokenText(total)} token`,
    detail: tokenBreakdownText(sum),
  };
}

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
  public add(usage: UsageInput, taskId = '', at = new Date()): void {
    const day = this.today(at);
    const runStatus = usage.completeness ?? (tokens(usage) <= 0 ? 'missing' : 'complete');
    const into = (sum: Tally): void => {
      sum.runs += 1; sum.requests += usage.requests;
      sum.input += usage.input; sum.output += usage.output; sum.cacheRead += usage.cacheRead; sum.cacheWrite += usage.cacheWrite;
      if (runStatus === 'missing') sum.usageMissing += 1;
      else if (runStatus === 'partial') sum.usagePartial += 1;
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
