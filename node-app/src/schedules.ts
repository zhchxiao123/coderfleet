// 定时: things the service starts by itself at set times, each run in a new
// conversation of the project. Kept in the backend's own state directory
// (schedules.json) with the last runs of every item. Times are in the
// workspace's time zone (workspaceTimeZone); there is no cron syntax.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, entries, record, text } from './state.js';
import { systemTimeZone, zonedParts, zonedTime } from './timezone.js';

export class ScheduleError extends Error {}

/** `days`: 0 (Sunday) … 6 (Saturday), as Date.getDay(). */
export type Rule =
  | { readonly kind: 'daily'; readonly time: string }
  | { readonly kind: 'weekly'; readonly days: readonly number[]; readonly time: string }
  | { readonly kind: 'every'; readonly hours: number };

/**
 * starting → started (its conversation exists) | failed (it could not start);
 * skipped: the previous run was still going; missed: more than a day late.
 */
export type RunResult = 'starting' | 'started' | 'skipped' | 'failed' | 'missed';
export interface Run {
  readonly at: string;
  readonly result: RunResult;
  readonly conversationId?: string;
  readonly note?: string;
  /** Started with 立即跑一次, not by the clock. */
  readonly manual?: boolean;
}

export interface Schedule {
  readonly id: string;
  readonly projectId: string;
  /**
   * The account every run goes on, confirmed with the rest of what the schedule may do. '' on items written before it was kept:
   * those run as the account the project used last, and say so wherever they are shown.
   */
  readonly account: string;
  readonly prompt: string;
  readonly rule: Rule;
  /** 在独立分支上做: every run works in its own branch, is reviewed, and waits to be taken in. */
  readonly job: boolean;
  /** With `job`: 领航 may take a run's branch in by itself when it passes its gates; else every run's branch waits for the user. */
  readonly merge: boolean;
  readonly enabled: boolean;
  readonly createdAt: string;
  /** The next time the clock starts it. */
  readonly nextAt: string;
  /** Oldest first, at most MAX_RUNS. */
  readonly runs: readonly Run[];
}

export const MAX_RUNS = 20;
/** A run this late is not made up. */
export const MISSED_AFTER = 24 * 3600_000;
const MAX_ORIGINS = 500;
const HOUR = 3600_000;
const WEEKDAYS = '日一二三四五六';

const clock = (value: string): [number, number] => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  const hours = Number(match?.[1]); const minutes = Number(match?.[2]);
  if (!match || hours > 23 || minutes > 59) throw new ScheduleError('时间写成 HH:MM，例如 09:00');
  return [hours, minutes];
};
const padded = ([hours, minutes]: [number, number]): string => String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');

/** A rule from a request body or the saved file; throws ScheduleError when it is not one. */
export function parseRule(value: unknown): Rule {
  const raw = record(value);
  if (raw.kind === 'daily') return { kind: 'daily', time: padded(clock(text(raw.time))) };
  if (raw.kind === 'weekly') {
    const days = [...new Set(Array.isArray(raw.days) ? raw.days.map(Number) : [])].sort((left, right) => left - right);
    if (!days.length || !days.every(day => Number.isInteger(day) && day >= 0 && day <= 6)) throw new ScheduleError('每周至少选一天');
    return { kind: 'weekly', days, time: padded(clock(text(raw.time))) };
  }
  if (raw.kind === 'every') {
    const hours = Number(raw.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new ScheduleError('间隔是 1 到 168 之间的整小时数');
    return { kind: 'every', hours };
  }
  throw new ScheduleError('不认识的时间规则');
}

/**
 * The rule as the command line writes it: `daily 09:00`, `weekly 1,3 03:00`
 * (1 = Monday … 7 = Sunday) or `every 6`. Returns the rule and how many words it took.
 */
export function ruleFromWords(words: readonly string[]): { rule: Rule; used: number } {
  const [kind, first, second] = words;
  if (kind === 'daily' && first) return { rule: parseRule({ kind, time: first }), used: 2 };
  if (kind === 'weekly' && first && second) {
    const days = first.split(',').map(Number);
    if (!days.every(day => Number.isInteger(day) && day >= 1 && day <= 7)) throw new ScheduleError('星期写成 1 到 7（1 是周一，7 是周日），用逗号隔开');
    return { rule: parseRule({ kind, days: days.map(day => day % 7), time: second }), used: 3 };
  }
  if (kind === 'every' && first) return { rule: parseRule({ kind, hours: Number(first.replace(/h$/i, '')) }), used: 2 };
  throw new ScheduleError('时间规则写成：daily HH:MM | weekly 1,3 HH:MM | every <小时数>');
}

/** How a rule reads everywhere it is shown: 每天 09:00 · 每周一、三 03:00 · 每隔 6 小时. */
export function label(rule: Rule): string {
  if (rule.kind === 'daily') return '每天 ' + rule.time;
  if (rule.kind === 'every') return '每隔 ' + rule.hours + ' 小时';
  if (rule.days.length === 7) return '每天 ' + rule.time;
  // Monday first, Sunday last.
  const days = [...rule.days].sort((left, right) => (left || 7) - (right || 7));
  return '每周' + days.map(day => WEEKDAYS[day]).join('、') + ' ' + rule.time;
}

/** The first time after `from` the rule falls on, on the clock of `zone`. */
export function nextAfter(rule: Rule, from: Date, zone: string): Date {
  if (rule.kind === 'every') return new Date(from.getTime() + rule.hours * HOUR);
  const [hours, minutes] = clock(rule.time);
  const today = zonedParts(from, zone);
  for (let offset = 0; offset <= 7; offset += 1) {
    const weekday = new Date(Date.UTC(today.year, today.month - 1, today.day + offset)).getUTCDay();
    if (rule.kind === 'weekly' && !rule.days.includes(weekday)) continue;
    const day = zonedTime(zone, today.year, today.month, today.day + offset, hours, minutes);
    if (day.getTime() > from.getTime()) return day;
  }
  throw new ScheduleError('这个规则没有下一次');
}

/** The latest time the rule fell on between `due` (one such time) and `now`. */
function latestDue(rule: Rule, due: Date, now: Date, zone: string): Date {
  let latest = due;
  for (;;) {
    const next = nextAfter(rule, latest, zone);
    if (next.getTime() > now.getTime()) return latest;
    latest = next;
  }
}

/**
 * `zone`: the time zone the next times were counted in; files written before it was kept counted in the machine's own.
 * `origins`: conversation → the rule (as shown) of the schedule that started it; `sources`: conversation → that schedule's id.
 */
interface File { schedules: Schedule[]; origins: Record<string, string>; sources: Record<string, string>; zone: string }

export interface ScheduleInput { readonly projectId: string; readonly account: string; readonly prompt: string; readonly rule: Rule; readonly job: boolean; readonly merge: boolean }
export type SchedulePatch = Partial<ScheduleInput> & { enabled?: boolean };

/** What a schedule does and may do: changing any of it is confirmed again by the user (the rule and on/off are not). */
const SCOPE = ['projectId', 'account', 'prompt', 'job', 'merge'] as const;
const SCOPE_WORDS: Readonly<Record<typeof SCOPE[number], string>> = { projectId: '项目', account: '账号', prompt: '要做的事', job: '在独立分支上做', merge: '领航自己合并' };

/** The parts of what it does and may do that `patch` changes ([] when none): each needs the user's confirmation. */
export function scopeChanges(item: Schedule, patch: SchedulePatch): string[] {
  const next = withPatch(item, patch);
  return SCOPE.filter(key => next[key] !== item[key]).map(key => SCOPE_WORDS[key]);
}

/** `item` as `patch` would leave it (merge only with job). */
export function withPatch(item: Schedule, patch: SchedulePatch): Schedule {
  const next = { ...item, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) } as Schedule;
  return next.job ? next : { ...next, merge: false };
}

/** How the account a schedule runs on is told, also where the account is not known: one reading for every place. */
export interface ScopeFacts {
  /** The account's type, as shown (Claude, Codex…); '' when it is not in the project any more. */
  readonly accountType: string;
  /** Its auto mode still stops before what the fixed rules name (tasks.ts AUTO_KEEPS_FIXED_RULES). */
  readonly keepsFixedRules: boolean;
  /** The account a schedule without one runs as now. */
  readonly fallbackAccount: string;
  /** The next run, in the workspace's zone ('' when off). */
  readonly next: string;
  readonly zone: string;
}

/**
 * What the user confirms, line by line: the same words on 领航's card, the App's and the phone's sheet and the command line.
 * When it runs, what it does, where and as whom, how its work is taken in, what its tools may do, and that it keeps going.
 */
export function summary(item: Pick<Schedule, 'projectId' | 'account' | 'prompt' | 'rule' | 'job' | 'merge'>, facts: ScopeFacts): string[] {
  const account = item.account
    ? item.account + (facts.accountType ? '（' + facts.accountType + '）' : '（已经不在这个项目里，到点会跑不起来）')
    : '没指定（旧定时），用项目当时用的账号' + (facts.fallbackAccount ? '，现在是 ' + facts.fallbackAccount : '');
  return [
    '什么时候：' + label(item.rule) + (facts.next ? '，下次 ' + facts.next : '') + '（' + facts.zone + '）',
    '要做的事：' + item.prompt,
    '在哪做：项目 ' + item.projectId + '，账号 ' + account,
    item.job ? '怎么做：每次在自己的独立分支上做，做完由另一个 AI 独立复审' : '怎么做：直接在项目目录里做，不开分支、不经复审',
    item.job
      ? item.merge ? '合并：复审通过、改动不超过门槛、没删文件时，领航可以自己收下并合并；其余等你定' : '合并：领航不自己合并，每次都等你定'
      : '合并：没有合并这一步，改动直接留在项目目录里',
    facts.keepsFixedRules || !facts.accountType
      ? '工具：自动放行；固定规矩点名的操作（推送、合并、删除这类）仍会停下来等批准'
      : '工具：自动放行，这类账号（' + facts.accountType + '）在自动模式下不会停下来问',
    '到点就开一个新对话，反复触发，直到关掉或删除',
  ];
}

/** What became of a run, in the words and marks both Apps show: `tone` bad | warn, `dot` busy | waiting | running | failed, `link` opens its conversation. */
export function runOutcome(run: Run & { gone?: boolean; status?: string; job?: string }): { text: string; tone: string; dot: string; link: boolean } {
  const of = (text: string, more: { tone?: string; dot?: string; link?: boolean } = {}) => ({ text, tone: more.tone ?? '', dot: more.dot ?? '', link: more.link ?? false });
  if (run.result === 'skipped') return of('跳过了：上次还在做', { tone: 'warn' });
  if (run.result === 'missed') return of('错过了，没有补', { tone: 'warn' });
  if (run.result === 'starting') return of('正在开始…', { dot: 'busy' });
  if (run.result === 'failed') return of('没开始：' + (run.note || '出错了'), { tone: 'bad', dot: 'failed' });
  if (run.gone) return of('对话已删除');
  if (run.job) {
    const words: Record<string, string> = { working: '在做', waiting: '等你', review: '待验收', accepted: '已收下', discarded: '已丢弃' };
    const dots: Record<string, string> = { working: 'busy', waiting: 'waiting', review: 'running' };
    return of(words[run.job] ?? run.job, { link: true, dot: dots[run.job] ?? '', tone: run.job === 'waiting' ? 'warn' : '' });
  }
  if (run.status === 'done') return of('做完了', { link: true, dot: 'running' });
  if (run.status === 'failed') return of('失败了', { link: true, tone: 'bad', dot: 'failed' });
  if (run.status === 'cancelled') return of('被停下了', { link: true });
  return of('在做', { link: true, dot: 'busy' });
}

export class Schedules {
  private readonly path: string;

  /** `zone`: the workspace's time zone now (read again each time: it can change while the service runs). */
  public constructor(stateDirectory: string, private readonly zone: () => string = systemTimeZone) {
    mkdirSync(stateDirectory, { recursive: true });
    this.path = join(stateDirectory, 'schedules.json');
  }

  private read(): File {
    let raw: Record<string, unknown>;
    try { raw = record(JSON.parse(readFileSync(this.path, 'utf8'))); } catch { return { schedules: [], origins: {}, sources: {}, zone: this.knownZone() ?? '' }; }
    const schedules = entries(raw.schedules).flatMap((item): Schedule[] => {
      let rule: Rule;
      try { rule = parseRule(item.rule); } catch { return []; }
      return [{
        id: text(item.id), projectId: text(item.projectId), account: text(item.account), prompt: text(item.prompt), rule,
        job: item.job === true, merge: item.job === true && item.merge === true, enabled: item.enabled === true,
        createdAt: text(item.createdAt), nextAt: text(item.nextAt),
        runs: entries(item.runs).map((run): Run => ({
          at: text(run.at), result: text(run.result) as RunResult,
          ...(text(run.conversationId) ? { conversationId: text(run.conversationId) } : {}),
          ...(text(run.note) ? { note: text(run.note) } : {}), ...(run.manual === true ? { manual: true } : {}),
        })),
      }];
    });
    const map = (value: unknown): Record<string, string> => Object.fromEntries(Object.entries(record(value)).map(([id, entry]) => [id, text(entry)]));
    return { schedules, origins: map(raw.origins), sources: map(raw.sources), zone: text(raw.zone) || systemTimeZone() };
  }

  /**
   * The file with its next times on the workspace's clock. When the time zone changed since they were counted, every
   * rule counts its next time again from now, in the new zone (`every N 小时` keeps its own); nothing is made up for the
   * change. Returns whether it changed anything, for the caller to save.
   */
  private rezone(file: File, now: Date): boolean {
    const zone = this.knownZone();
    // config.conf names a zone nobody knows: the next times stay as they were counted (the Apps report the zone's problem);
    // creating or changing an item needs a zone and is refused until it is fixed.
    if (zone === null || file.zone === zone) return false;
    file.zone = zone;
    file.schedules = file.schedules.map(item => item.rule.kind === 'every' || !item.enabled ? item : { ...item, nextAt: nextAfter(item.rule, now, zone).toISOString() });
    return true;
  }

  /** The workspace's zone now, or null while config.conf names one that is not known. */
  private knownZone(): string | null {
    try { return this.zone(); } catch { return null; }
  }

  /** The file as it stands, saved first when a change of time zone moved its next times (one read-modify-write). */
  private current(): File {
    const file = this.read();
    if (this.rezone(file, new Date())) atomicJSON(this.path, file);
    return file;
  }

  /** One synchronous read-modify-write (no await between load and save). */
  private update<T>(change: (file: File) => T): T {
    const file = this.read();
    this.rezone(file, new Date());
    const result = change(file);
    atomicJSON(this.path, file);
    return result;
  }

  private static replace(file: File, id: string, change: (item: Schedule) => Schedule): Schedule | undefined {
    const index = file.schedules.findIndex(item => item.id === id);
    const current = file.schedules[index];
    if (!current) return undefined;
    const next = change(current);
    file.schedules[index] = { ...next, runs: next.runs.slice(-MAX_RUNS) };
    return file.schedules[index];
  }

  public list(): Schedule[] { return this.current().schedules; }
  public get(id: string): Schedule | undefined { return this.current().schedules.find(item => item.id === id); }
  /** Conversation → the rule (as shown) of the schedule that started it. */
  public origins(): Record<string, string> { return this.read().origins; }
  /** Conversation → the id of the schedule that started it (not on conversations started before it was kept). */
  public sources(): Record<string, string> { return this.read().sources; }

  public create(input: ScheduleInput, now = new Date()): Schedule {
    return this.update(file => {
      const item: Schedule = { ...input, merge: input.job && input.merge, id: randomUUID().replaceAll('-', '').slice(0, 8), enabled: true, createdAt: now.toISOString(),
        nextAt: nextAfter(input.rule, now, this.zone()).toISOString(), runs: [] };
      file.schedules.push(item);
      return item;
    });
  }

  /** A new rule, or turning it on again, counts the next time from now: nothing is made up for the time it was off. */
  public change(id: string, patch: SchedulePatch, now = new Date()): Schedule | undefined {
    return this.update(file => Schedules.replace(file, id, item => {
      const next = withPatch(item, patch);
      const restart = patch.rule !== undefined || (patch.enabled === true && !item.enabled);
      return restart ? { ...next, nextAt: nextAfter(next.rule, now, this.zone()).toISOString() } : next;
    }));
  }

  public remove(id: string): boolean {
    return this.update(file => {
      const before = file.schedules.length;
      file.schedules = file.schedules.filter(item => item.id !== id);
      return file.schedules.length < before;
    });
  }

  /**
   * What the clock has reached: every due item moves to its next time and gets a run —
   * missed when even its latest time is over a day ago, skipped while `busy` (its previous
   * run still going), else starting. Returns the starting ones for the caller to start.
   */
  public claimDue(now: Date, busy: (item: Schedule) => boolean): { id: string; at: string }[] {
    return this.update(file => {
      const starting: { id: string; at: string }[] = [];
      for (const item of [...file.schedules]) {
        const due = new Date(item.nextAt);
        if (!item.enabled || !(due.getTime() <= now.getTime())) continue;
        const latest = latestDue(item.rule, due, now, file.zone);
        const at = now.toISOString();
        const run: Run = now.getTime() - latest.getTime() > MISSED_AFTER ? { at, result: 'missed' }
          : busy(item) ? { at, result: 'skipped' } : { at, result: 'starting' };
        Schedules.replace(file, item.id, current => ({ ...current, nextAt: nextAfter(current.rule, latest, file.zone).toISOString(), runs: [...current.runs, run] }));
        if (run.result === 'starting') starting.push({ id: item.id, at });
      }
      return starting;
    });
  }

  /** 立即跑一次: a starting run that leaves the next time alone. */
  public begin(id: string, now = new Date()): string | undefined {
    const at = now.toISOString();
    return this.update(file => Schedules.replace(file, id, item => ({ ...item, runs: [...item.runs, { at, result: 'starting', manual: true }] }))) ? at : undefined;
  }

  /** How a starting run ended up; a started one marks its conversation with the rule. */
  public finish(id: string, at: string, outcome: { result: 'started'; conversationId: string } | { result: 'failed'; note: string }): void {
    this.update(file => {
      const item = Schedules.replace(file, id, current => ({
        ...current, runs: current.runs.map(run => run.at === at && run.result === 'starting' ? { ...run, ...outcome } : run),
      }));
      if (!item || outcome.result !== 'started') return;
      file.origins[outcome.conversationId] = label(item.rule);
      file.sources[outcome.conversationId] = item.id;
      for (const map of [file.origins, file.sources]) {
        const ids = Object.keys(map);
        for (const old of ids.slice(0, Math.max(0, ids.length - MAX_ORIGINS))) delete map[old];
      }
    });
  }

  /** After a restart: a run that was starting when the service stopped did not start. */
  public recover(): void {
    if (!this.list().some(item => item.runs.some(run => run.result === 'starting'))) return;
    this.update(file => {
      for (const item of [...file.schedules]) {
        Schedules.replace(file, item.id, current => ({
          ...current, runs: current.runs.map((run): Run => run.result === 'starting' ? { ...run, result: 'failed', note: '后台在它开始的时候停了' } : run),
        }));
      }
    });
  }
}
