// 定时: things the service starts by itself at set times, each run in a new
// conversation of the project. Kept in the backend's own state directory with
// the last runs of every item. Times are in the workspace's time zone
// (workspaceTimeZone); there is no cron syntax.
//
// Two files. schedules.json holds the items without a 先检查 (check), as every
// version wrote it; schedules-checked.json holds the ones with one, so a version
// that knows nothing of checks never sees them and never runs one without its
// check (nor loses it when it rewrites schedules.json). The rule that keeps
// this true while an item moves between the files (see `save`): whatever an
// older version can read of an item with a check is switched off.
//
// A third file, schedules-continue.json, holds what older versions would get
// wrong: a 定时 that goes on an existing conversation (`conversationId`) and one
// made to fire once (rule `once`). Such an item is `extended` from its creation
// and stays in that file whatever is changed later, so it never moves.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHECK_WHERE, type CheckOutcome } from './schedule-check.js';
import { atomicJSON, entries, record, text } from './state.js';
import { shortZonedTime, systemTimeZone, zonedParts, zonedTime } from './timezone.js';

export class ScheduleError extends Error {}

/** `days`: 0 (Sunday) … 6 (Saturday), as Date.getDay(). */
export type Rule =
  | { readonly kind: 'daily'; readonly time: string }
  | { readonly kind: 'weekly'; readonly days: readonly number[]; readonly time: string }
  | { readonly kind: 'every'; readonly hours: number }
  /** Once, at `at` (ISO); switched off after it fires. */
  | { readonly kind: 'once'; readonly at: string };

/**
 * checking (its 先检查 runs) → starting | held (exit 1: not this time, no conversation) | failed (the check went wrong);
 * starting → started (its conversation exists) | failed (it could not start);
 * skipped: the previous run was still going; missed: more than a day late.
 */
export type RunResult = 'checking' | 'starting' | 'started' | 'held' | 'skipped' | 'failed' | 'missed';
/* A run on an existing conversation is `started` with that conversation; `queued` when its message waits in the conversation's queue. */
export interface Run {
  readonly at: string;
  readonly result: RunResult;
  readonly conversationId?: string;
  readonly note?: string;
  /** Started with 立即跑一次, not by the clock. */
  readonly manual?: boolean;
  /** When it failed (`at` is the time it was due; a check or a start takes a while): what the Apps' notifications place. */
  readonly failedAt?: string;
  /** What its 先检查 ran and printed. */
  readonly check?: CheckOutcome;
  /** held runs by the clock in a row are kept as one: how many, and when the first was (`at`: the latest). */
  readonly count?: number;
  readonly firstAt?: string;
  /** On an existing conversation: its message waits in that conversation's queue (it was busy, or waiting on the user). */
  readonly queued?: boolean;
}

export interface Schedule {
  readonly id: string;
  /**
   * What the user calls it, shown in its place in every list; '' when none (items written before it was kept, or left
   * empty): shown then by `scheduleName`. Never part of what a run is told, nor of what the user confirms.
   */
  readonly title: string;
  readonly projectUid?: string;
  readonly hostId?: string;
  readonly projectId: string;
  /**
   * 接着某个对话: every run sends its prompt into this conversation instead of opening a new one ('' for a new one each run).
   * Fixed once created; its project and account are the conversation's, and it never works on a branch of its own.
   */
  readonly conversationId: string;
  /** Kept in schedules-continue.json (see the top of this file): set at creation, never changed. */
  readonly extended: boolean;
  /**
   * The account every run goes on, confirmed with the rest of what the schedule may do. '' on items written before it was kept:
   * those run as the account the project used last, and say so wherever they are shown.
   */
  readonly account: string;
  readonly prompt: string;
  /** 先检查: a shell command run before each run, in a container of its own (schedule-check.ts); '' when none. */
  readonly check: string;
  readonly rule: Rule;
  /**
   * 在独立分支上做: every run works in its own branch and stops there, the user's own: merged or dropped on their word in its
   * conversation. (Files of older versions may say `merge`, 领航 taking it in by itself: read as nothing now.)
   */
  readonly job: boolean;
  readonly enabled: boolean;
  readonly createdAt: string;
  /** The next time the clock starts it. */
  readonly nextAt: string;
  /** Oldest first, at most MAX_RUNS. */
  readonly runs: readonly Run[];
}

export const MAX_RUNS = 50;
/** How many of the latest runs the list shows as marks. */
export const RECENT_RUNS = 7;
/** A run this late is not made up. */
export const MISSED_AFTER = 24 * 3600_000;
/** The soonest and furthest a `once` may be set, from when it is saved. */
export const ONCE_MIN_MS = 60_000;
export const ONCE_MAX_MS = 30 * 24 * 3600_000;
/** A `once` that is over (off, its time this long ago) leaves the list. */
export const ONCE_KEPT_MS = 7 * 24 * 3600_000;
const MAX_ORIGINS = 500;
/** The longest title, in characters. */
export const TITLE_MAX = 60;
/** How long the stand-in for a missing title may be, in characters (… included). */
const STAND_IN_MAX = 32;
const HOUR = 3600_000;
const WEEKDAYS = '日一二三四五六';

const clock = (value: string): [number, number] => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  const hours = Number(match?.[1]); const minutes = Number(match?.[2]);
  if (!match || hours > 23 || minutes > 59) throw new ScheduleError('时间写成 HH:MM，例如 09:00');
  return [hours, minutes];
};
const padded = ([hours, minutes]: [number, number]): string => String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');

/** A title as saved: on one line, trimmed; throws ScheduleError when it is too long. */
export function parseTitle(value: unknown): string {
  const title = text(value).replace(/\s+/g, ' ').trim();
  if ([...title].length > TITLE_MAX) throw new ScheduleError('标题最多 ' + TITLE_MAX + ' 个字');
  return title;
}

/**
 * How a 定时 is named wherever it is shown (both Apps, 领航, notifications, the command line): its title, else a short stand-in
 * from its prompt (the first clause, links by their last part, clipped), so a long prompt is never shown as a title. The prompt
 * itself is left as it is.
 */
export function scheduleName(item: { readonly title?: string; readonly prompt: string }): string {
  const title = (item.title ?? '').replace(/\s+/g, ' ').trim();
  if (title) return title;
  const link = (url: string): string => {
    try {
      const parsed = new URL(url);
      return parsed.pathname.split('/').filter(Boolean).at(-1) || parsed.hostname;
    } catch { return url; }
  };
  const plain = item.prompt.replace(/https?:\/\/[^\s，。、；！？）」』"'<>]+/g, link);
  const clause = plain.split(/[\n。！？；!?;，,：:]/).map(part => part.replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  if (!clause) return '未命名定时';
  const characters = [...clause];
  return characters.length > STAND_IN_MAX ? characters.slice(0, STAND_IN_MAX - 1).join('') + '…' : clause;
}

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
  if (raw.kind === 'once') {
    const at = new Date(text(raw.at));
    if (Number.isNaN(at.getTime())) throw new ScheduleError('「一次」要写上什么时候');
    return { kind: 'once', at: at.toISOString() };
  }
  throw new ScheduleError('不认识的时间规则');
}

/** `2026-12-11T09:00` / `2026-12-11 09:00[:ss]`: a clock reading with no offset, read on the workspace's clock. */
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/**
 * A rule as a request or a tool writes it, for a create or a change. `once` takes one of `at` (ISO; without an offset a
 * clock reading in `zone`, as the Apps' date-time field sends it), `inMinutes`, `inHours`, at least a minute and at most
 * 30 days ahead of `now`. Throws ScheduleError when it is not one.
 */
export function ruleInput(value: unknown, zone: string, now = new Date()): Rule {
  const raw = record(value);
  if (raw.kind !== 'once') return parseRule(value);
  const given = (key: string): boolean => raw[key] !== undefined && raw[key] !== null && raw[key] !== '';
  const kinds = ['at', 'inMinutes', 'inHours'].filter(given);
  if (kinds.length !== 1) throw new ScheduleError('「一次」写上什么时候：at、inMinutes、inHours 三选一');
  let at: Date;
  if (given('at')) {
    const local = LOCAL_TIME.exec(text(raw.at).trim());
    at = local ? zonedTime(zone, ...(local.slice(1, 6).map(Number) as [number, number, number, number, number])) : new Date(text(raw.at));
    if (Number.isNaN(at.getTime())) throw new ScheduleError('at 要写成能读的时间，例如 2026-12-11T09:00');
  } else {
    const minutes = given('inMinutes') ? Number(raw.inMinutes) : Number(raw.inHours) * 60;
    if (!Number.isInteger(minutes) || minutes < 1) throw new ScheduleError('inMinutes、inHours 要写成至少 1 的整数');
    at = new Date(now.getTime() + minutes * 60_000);
  }
  const ahead = at.getTime() - now.getTime();
  if (ahead < ONCE_MIN_MS) throw new ScheduleError('至少要 1 分钟以后');
  if (ahead > ONCE_MAX_MS) throw new ScheduleError('最多设到 30 天以后');
  return { kind: 'once', at: at.toISOString() };
}

/** `at` as the zone's clock reads it, `2026-12-11T09:00`: what the Apps' date-time field shows and sends back. */
export function localReading(at: Date, zone: string): string {
  const parts = zonedParts(at, zone);
  const two = (value: number): string => String(value).padStart(2, '0');
  return parts.year + '-' + two(parts.month) + '-' + two(parts.day) + 'T' + two(parts.hour) + ':' + two(parts.minute);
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

/** How a rule reads everywhere it is shown: 每天 09:00 · 每周一、三 03:00 · 每隔 6 小时 · 一次 12-11 09:00 (on `zone`'s clock). */
export function label(rule: Rule, zone = systemTimeZone()): string {
  if (rule.kind === 'once') {
    try { return '一次 ' + shortZonedTime(new Date(rule.at), zone); } catch { return '一次 ' + rule.at; }
  }
  if (rule.kind === 'daily') return '每天 ' + rule.time;
  if (rule.kind === 'every') return '每隔 ' + rule.hours + ' 小时';
  if (rule.days.length === 7) return '每天 ' + rule.time;
  // Monday first, Sunday last.
  const days = [...rule.days].sort((left, right) => (left || 7) - (right || 7));
  return '每周' + days.map(day => WEEKDAYS[day]).join('、') + ' ' + rule.time;
}

/** The first time after `from` the rule falls on, on the clock of `zone`. */
export function nextAfter(rule: Rule, from: Date, zone: string): Date {
  if (rule.kind === 'once') {
    const at = new Date(rule.at);
    if (at.getTime() > from.getTime()) return at;
    throw new ScheduleError('这个时间已经过了，换一个时间');
  }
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
  if (rule.kind === 'once') return due;
  let latest = due;
  for (;;) {
    const next = nextAfter(rule, latest, zone);
    if (next.getTime() > now.getTime()) return latest;
    latest = next;
  }
}

/**
 * Both files as one. `zone`: the time zone the next times were counted in; files written before it was kept counted in the
 * machine's own. `origins`: conversation → the rule (as shown) of the schedule that started it; `sources`: conversation →
 * that schedule's id (both in schedules.json). `stored`: the ids schedules-checked.json held when read; `repair`: the files
 * as read are part way through a move (`save` finishes it).
 */
interface File { schedules: Schedule[]; origins: Record<string, string>; sources: Record<string, string>; zone: string; stored: Set<string>; repair: boolean }

export interface ScheduleInput { readonly projectUid?: string; readonly hostId?: string; readonly title?: string; readonly conversationId?: string; readonly projectId: string; readonly account: string; readonly prompt: string; readonly check: string; readonly rule: Rule; readonly job: boolean }
export type SchedulePatch = Partial<ScheduleInput> & { enabled?: boolean };

/**
 * The fields of a create or change, from the arguments of a `schedule` tool (领航's and a conversation's: agent-tools.ts):
 * `text` is the prompt, `project` the project. Only what is there; checked as any request is.
 */
export function toolFields(input: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (input.title !== undefined) fields.title = text(input.title);
  if (input.project !== undefined) fields.projectId = text(input.project);
  if (input.account !== undefined) fields.account = text(input.account);
  if (input.text !== undefined) fields.prompt = text(input.text);
  if (input.check !== undefined) fields.check = text(input.check);
  if (input.rule !== undefined) fields.rule = input.rule;
  if (input.conversation !== undefined) fields.conversation = text(input.conversation);
  for (const key of ['job', 'enabled']) if (typeof input[key] === 'boolean') fields[key] = input[key];
  return fields;
}

/** What a schedule does and may do: changing any of it is confirmed again by the user (the title, the rule and on/off are not). */
const SCOPE = ['projectId', 'account', 'prompt', 'check', 'job'] as const;
const SCOPE_WORDS: Readonly<Record<typeof SCOPE[number], string>> = { projectId: '项目', account: '账号', prompt: '要做的事', check: '先检查', job: '在独立分支上做' };

/** The parts of what it does and may do that `patch` changes ([] when none): each needs the user's confirmation. */
export function scopeChanges(item: Schedule, patch: SchedulePatch): string[] {
  const next = withPatch(item, patch);
  return SCOPE.filter(key => next[key] !== item[key]).map(key => SCOPE_WORDS[key]);
}

/** `item` as `patch` would leave it (one on an existing conversation never works on a branch). */
export function withPatch(item: Schedule, patch: SchedulePatch): Schedule {
  const next = { ...item, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) } as Schedule;
  return next.conversationId ? { ...next, job: false } : next;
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
  /** The name of the conversation it goes on ('' for a new one each run, or when that conversation is gone). */
  readonly conversation?: string;
}

/**
 * What the user confirms, line by line: the same words on 领航's card, the App's and the phone's sheet and the command line.
 * When it runs, what it does, where and as whom, how its work is taken in, what its tools may do, and that it keeps going.
 */
export function summary(item: Pick<Schedule, 'projectId' | 'account' | 'prompt' | 'rule' | 'job'> & { check?: string; conversationId?: string }, facts: ScopeFacts): string[] {
  const account = item.account
    ? item.account + (facts.accountType ? '（' + facts.accountType + '）' : '（已经不在这个项目里，到点会跑不起来）')
    : '没指定（旧定时），用项目当时用的账号' + (facts.fallbackAccount ? '，现在是 ' + facts.fallbackAccount : '');
  const once = item.rule.kind === 'once';
  const tools = facts.keepsFixedRules || !facts.accountType
    ? '工具：自动放行；固定规矩点名的操作（推送、合并、删除这类）仍会停下来等批准'
    : '工具：自动放行，这类账号（' + facts.accountType + '）在自动模式下不会停下来问';
  const when = '什么时候：' + label(item.rule, facts.zone) + (facts.next && !once ? '，下次 ' + facts.next : '') + '（' + facts.zone + '）';
  const check = item.check ? ['先检查：' + item.check + '（' + CHECK_WHERE + '）；退出 0 才' + (item.conversationId ? '发' : '开对话') + '，退出 1 这次不做也不通知，别的退出码或超时算出错'] : [];
  if (item.conversationId) {
    return [
      when, ...check,
      '到点发的话：' + item.prompt,
      '在哪做：接着对话「' + (facts.conversation || item.conversationId) + '」（项目 ' + item.projectId + '，账号 ' + account + '）',
      '怎么做：发到这个对话里接着做；它那时正忙或在等你，就排在它的队列里，轮到再发',
      tools,
      once ? '只触发这一次，发出后就关掉' : '到点就往这个对话发一条，反复触发，直到关掉或删除',
    ];
  }
  return [
    when, ...check,
    '要做的事：' + item.prompt,
    '在哪做：项目 ' + item.projectId + '，账号 ' + account,
    item.job ? '怎么做：每次在自己的独立分支上做，做完停在分支上，等你在那个对话里说合并或丢掉；领航不合并它' : '怎么做：直接在项目目录里做，不开分支，改动直接留在项目目录里',
    tools,
    once ? '到点开一个新对话，只触发这一次' : '到点就开一个新对话，反复触发，直到关掉或删除',
  ];
}

/**
 * What became of a run, in the words and marks both Apps show: `tone` bad | warn, `dot` busy | waiting | running | failed, `link` opens its conversation.
 * `waiting`: its check waits for a free place; `since`: when the first of the held runs it stands for was, as shown.
 */
export function runOutcome(run: Run & { gone?: boolean; status?: string; job?: string; waiting?: boolean; since?: string }): { text: string; tone: string; dot: string; link: boolean } {
  const of = (text: string, more: { tone?: string; dot?: string; link?: boolean } = {}) => ({ text, tone: more.tone ?? '', dot: more.dot ?? '', link: more.link ?? false });
  if (run.result === 'checking') return of(run.waiting ? '等待检查…' : '正在检查…', { dot: 'busy' });
  if (run.result === 'held') return of((run.count ?? 1) > 1 ? '条件没满足 ×' + run.count + (run.since ? '（最早 ' + run.since + '）' : '') + '，没开对话' : '条件没满足，没开对话');
  if (run.result === 'skipped') return of('跳过了：上次还在做', { tone: 'warn' });
  if (run.result === 'missed') return of('错过了，没有补', { tone: 'warn' });
  if (run.result === 'starting') return of('正在开始…', { dot: 'busy' });
  if (run.result === 'failed') return of('没开始：' + (run.note || '出错了'), { tone: 'bad', dot: 'failed' });
  if (run.gone) return of('对话已删除');
  if (run.queued) return of('已排进对话的队列', { link: true });
  // Its branch closed: how. Open, it reads as the conversation does.
  if (run.job === 'merged' || run.job === 'dropped') return of(run.job === 'merged' ? '分支已合并' : '分支已丢掉', { link: true });
  if (run.status === 'done') return of('做完了', { link: true, dot: 'running' });
  if (run.status === 'failed') return of('失败了', { link: true, tone: 'bad', dot: 'failed' });
  if (run.status === 'cancelled') return of('被停下了', { link: true });
  return of('在做', { link: true, dot: 'busy' });
}

export class Schedules {
  private readonly path: string;
  private readonly checkedPath: string;
  private readonly continuePath: string;

  /** `zone`: the workspace's time zone now (read again each time: it can change while the service runs). */
  public constructor(stateDirectory: string, private readonly zone: () => string = systemTimeZone) {
    mkdirSync(stateDirectory, { recursive: true });
    this.path = join(stateDirectory, 'schedules.json');
    this.checkedPath = join(stateDirectory, 'schedules-checked.json');
    this.continuePath = join(stateDirectory, 'schedules-continue.json');
  }

  private static load(path: string): Record<string, unknown> | undefined {
    try { return record(JSON.parse(readFileSync(path, 'utf8'))); } catch { return undefined; }
  }

  /**
   * An item as saved. In schedules.json one with a `check` is one on its way into schedules-checked.json: saved there
   * switched off, its own on/off in `on`.
   */
  private static item(item: Record<string, unknown>, inPlain: boolean, extended = false): Schedule | undefined {
    let rule: Rule;
    try { rule = parseRule(item.rule); } catch { return undefined; }
    const check = text(item.check).trim();
    const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
    return {
      projectUid:text(item.projectUid)||undefined, hostId:text(item.hostId)||undefined,
      id: text(item.id), title: text(item.title), conversationId: extended ? text(item.conversationId) : '', extended, projectId: text(item.projectId), account: text(item.account), prompt: text(item.prompt), check, rule,
      job: item.job === true, enabled: inPlain && check ? item.on === true : item.enabled === true,
      createdAt: text(item.createdAt), nextAt: text(item.nextAt),
      runs: entries(item.runs).map((run): Run => {
        const checked = run.check && typeof run.check === 'object' ? record(run.check) : undefined;
        return {
          at: text(run.at), result: text(run.result) as RunResult,
          ...(text(run.conversationId) ? { conversationId: text(run.conversationId) } : {}),
          ...(text(run.note) ? { note: text(run.note) } : {}), ...(run.manual === true ? { manual: true } : {}),
          ...(text(run.failedAt) ? { failedAt: text(run.failedAt) } : {}),
          ...(checked ? { check: { command: text(checked.command), exitCode: number(checked.exitCode), ms: number(checked.ms) ?? 0, timedOut: checked.timedOut === true, output: text(checked.output) } } : {}),
          ...(number(run.count) && (number(run.count) as number) > 1 ? { count: number(run.count) as number, firstAt: text(run.firstAt) } : {}),
          ...(run.queued === true ? { queued: true } : {}),
        };
      }),
    };
  }

  /**
   * Both files as one list, oldest first. Where an item is in both (a move cut short): the copy in schedules.json wins
   * when it has no check (its check was being taken off), the one in schedules-checked.json when it has (it was being put on).
   */
  private read(): File {
    const plain = Schedules.load(this.path);
    const checked = Schedules.load(this.checkedPath);
    const continued = Schedules.load(this.continuePath);
    const extended = entries(continued?.schedules).flatMap(item => Schedules.item(item, false, true) ?? []);
    const map = (value: unknown): Record<string, string> => Object.fromEntries(Object.entries(record(value)).map(([id, entry]) => [id, text(entry)]));
    const inChecked = entries(checked?.schedules).flatMap(item => Schedules.item(item, false) ?? []).map(item => ({ ...item, check: item.check || '' }));
    const stored = new Set(inChecked.map(item => item.id));
    const inPlain = entries(plain?.schedules).flatMap(item => Schedules.item(item, true) ?? []);
    const plainOnly = new Set(inPlain.filter(item => !item.check).map(item => item.id));
    let repair = false;
    const schedules: Schedule[] = [];
    for (const item of inPlain) {
      if (item.check) { repair = true; if (stored.has(item.id)) continue; }
      if (!item.check && stored.has(item.id)) repair = true;
      schedules.push(item);
    }
    for (const item of inChecked) if (!plainOnly.has(item.id)) schedules.push(item);
    schedules.push(...extended);
    schedules.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    if (!plain && !checked && !continued) return { schedules: [], origins: {}, sources: {}, zone: this.knownZone() ?? '', stored, repair: false };
    return { schedules, origins: map(plain?.origins), sources: map(plain?.sources), zone: text(plain?.zone) || systemTimeZone(), stored, repair };
  }

  /**
   * Writes both files so that an older version never reads an item with a check switched on, whenever this stops:
   * 1. schedules.json: the items without a check, and every item with one that schedules-checked.json does not hold yet,
   *    switched off (its check and own on/off kept, for `read` to finish the move with);
   * 2. schedules-checked.json: the items with a check;
   * 3. schedules.json again without the ones of step 1, once they are in schedules-checked.json.
   * An item whose check is taken off is in schedules.json (step 1) before it leaves schedules-checked.json (step 2).
   */
  public onChange?: () => void;
  private save(file: File): void {
    const extended = file.schedules.filter(item => item.extended);
    const plain = file.schedules.filter(item => !item.check && !item.extended);
    const checked = file.schedules.filter(item => item.check && !item.extended);
    if (extended.length || existsSync(this.continuePath)) atomicJSON(this.continuePath, { schedules: extended });
    const moving = checked.filter(item => !file.stored.has(item.id)).map(item => ({ ...item, enabled: false, on: item.enabled }));
    const head = { origins: file.origins, sources: file.sources, zone: file.zone };
    atomicJSON(this.path, { schedules: [...plain, ...moving], ...head });
    if (checked.length || existsSync(this.checkedPath)) atomicJSON(this.checkedPath, { schedules: checked });
    if (moving.length) atomicJSON(this.path, { schedules: plain, ...head });
    file.stored = new Set(checked.map(item => item.id));
    this.onChange?.();
    file.repair = false;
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
    file.schedules = file.schedules.map(item => item.rule.kind === 'every' || item.rule.kind === 'once' || !item.enabled ? item : { ...item, nextAt: nextAfter(item.rule, now, zone).toISOString() });
    return true;
  }

  /** The workspace's zone now, or null while config.conf names one that is not known. */
  private knownZone(): string | null {
    try { return this.zone(); } catch { return null; }
  }

  /** The file as it stands, saved first when a change of time zone moved its next times (one read-modify-write). */
  private current(): File {
    const file = this.read();
    if (this.rezone(file, new Date()) || file.repair) this.save(file);
    return file;
  }

  /** One synchronous read-modify-write (no await between load and save). */
  private update<T>(change: (file: File) => T): T {
    const file = this.read();
    this.rezone(file, new Date());
    const result = change(file);
    this.save(file);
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

  /**
   * The names of 定时 an older version let 领航 merge by itself (`merge` on one working on a branch), as the files hold them
   * still: read once at start, to be told of (lead.ts `noteOldScheduleMerges`), then `forgetMerges`. Any save drops the field.
   */
  public oldMerges(): string[] {
    // (One being moved between the two files is in both: told of once.)
    const found = new Map([this.path, this.checkedPath].flatMap(path => entries(Schedules.load(path)?.schedules))
      .filter(item => item.job === true && item.merge === true).map(item => [text(item.id), text(item.title).trim() || text(item.prompt).trim().slice(0, 40) || text(item.id)] as const));
    return [...found.values()];
  }
  /** The files written without the older `merge` field (`oldMerges`), so it is not told of again. */
  public forgetMerges(): void { if (this.oldMerges().length) this.update(() => undefined); }

  public list(): Schedule[] { return this.current().schedules; }
  public get(id: string): Schedule | undefined { return this.current().schedules.find(item => item.id === id); }
  /** Conversation → the rule (as shown) of the schedule that started it. */
  public origins(): Record<string, string> { return this.read().origins; }
  /** Conversation → the id of the schedule that started it (not on conversations started before it was kept). */
  public sources(): Record<string, string> { return this.read().sources; }

  public create(input: ScheduleInput, now = new Date()): Schedule {
    return this.update(file => {
      const conversationId = input.conversationId ?? '';
      const item: Schedule = { ...input, title: (input.title ?? '').trim(), check: input.check.trim(), conversationId, extended: Boolean(conversationId) || input.rule.kind === 'once',
        job: input.job && !conversationId, id: randomUUID().replaceAll('-', '').slice(0, 8), enabled: true, createdAt: now.toISOString(),
        nextAt: nextAfter(input.rule, now, this.zone()).toISOString(), runs: [] };
      file.schedules.push(item);
      return item;
    });
  }

  /** A new rule, or turning it on again, counts the next time from now: nothing is made up for the time it was off. */
  public change(id: string, patch: SchedulePatch, now = new Date()): Schedule | undefined {
    return this.update(file => Schedules.replace(file, id, item => {
      const next = withPatch(item, patch);
      // conversationId and extended are fixed at creation.
      Object.assign(next, { conversationId: item.conversationId, extended: item.extended });
      const restart = patch.rule !== undefined || (patch.enabled === true && !item.enabled);
      return restart ? { ...next, nextAt: nextAfter(next.rule, now, this.zone()).toISOString() } : next;
    }));
  }

  /** Every 定时 that goes on `conversationId` (it was deleted): they cannot run any more. */
  public removeForConversation(conversationId: string): number {
    return this.update(file => {
      const before = file.schedules.length;
      file.schedules = file.schedules.filter(item => item.conversationId !== conversationId);
      return before - file.schedules.length;
    });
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
   * run still going), else checking (with a check) or starting. Returns those for the caller to start.
   */
  public claimDue(now: Date, busy: (item: Schedule) => boolean): { id: string; at: string }[] {
    return this.update(file => {
      const starting: { id: string; at: string }[] = [];
      // A `once` long over leaves the list.
      file.schedules = file.schedules.filter(item => item.enabled || item.rule.kind !== 'once' || now.getTime() - Date.parse(item.rule.at) < ONCE_KEPT_MS);
      for (const item of [...file.schedules]) {
        const due = new Date(item.nextAt);
        if (!item.enabled || !(due.getTime() <= now.getTime())) continue;
        const latest = latestDue(item.rule, due, now, file.zone);
        const at = now.toISOString();
        const run: Run = now.getTime() - latest.getTime() > MISSED_AFTER ? { at, result: 'missed' }
          : busy(item) ? { at, result: 'skipped' } : { at, result: item.check ? 'checking' : 'starting' };
        // A `once` is switched off once it has fired (its time stays, shown as when it was).
        Schedules.replace(file, item.id, current => current.rule.kind === 'once' ? { ...current, enabled: false, runs: [...current.runs, run] }
          : { ...current, nextAt: nextAfter(current.rule, latest, file.zone).toISOString(), runs: [...current.runs, run] });
        if (run.result === 'starting' || run.result === 'checking') starting.push({ id: item.id, at });
      }
      return starting;
    });
  }

  /** 立即跑一次: a run (checking first when it has a check) that leaves the next time alone. */
  public begin(id: string, now = new Date()): string | undefined {
    const at = now.toISOString();
    return this.update(file => Schedules.replace(file, id, item => ({ ...item, runs: [...item.runs, { at, result: item.check ? 'checking' : 'starting', manual: true }] }))) ? at : undefined;
  }

  /**
   * How the check of the run claimed as `at` came out: passed, the run goes on starting; held, no conversation (a held
   * run by the clock right after another is counted into that one); error, the run failed with `note`.
   */
  public checked(id: string, at: string, check: CheckOutcome, verdict: 'passed' | 'held' | 'error', note = ''): void {
    this.update(file => Schedules.replace(file, id, item => {
      const index = item.runs.findIndex(run => run.at === at && run.result === 'checking');
      const run = item.runs[index];
      if (!run) return item;
      const runs = [...item.runs];
      if (verdict === 'passed') runs[index] = { ...run, result: 'starting', check };
      else if (verdict === 'error') runs[index] = { ...run, result: 'failed', note, check, failedAt: new Date().toISOString() };
      else {
        const before = runs[index - 1];
        if (!run.manual && before?.result === 'held' && !before.manual && index === runs.length - 1) {
          runs.splice(index - 1, 2, { ...before, at: run.at, check, count: (before.count ?? 1) + 1, firstAt: before.firstAt || before.at });
        } else runs[index] = { ...run, result: 'held', check };
      }
      return { ...item, runs };
    }));
  }

  /** How a starting run ended up; a started one marks its conversation with the rule. */
  public finish(id: string, at: string, outcome: { result: 'started'; conversationId: string; queued?: boolean } | { result: 'failed'; note: string }): void {
    this.update(file => {
      const item = Schedules.replace(file, id, current => ({
        ...current, runs: current.runs.map(run => run.at === at && (run.result === 'starting' || run.result === 'checking')
          ? { ...run, ...outcome, ...(outcome.result === 'failed' ? { failedAt: new Date().toISOString() } : {}) } : run),
      }));
      // A conversation it only went on was not started by it: no mark.
      if (!item || outcome.result !== 'started' || item.conversationId) return;
      file.origins[outcome.conversationId] = label(item.rule);
      file.sources[outcome.conversationId] = item.id;
      for (const map of [file.origins, file.sources]) {
        const ids = Object.keys(map);
        for (const old of ids.slice(0, Math.max(0, ids.length - MAX_ORIGINS))) delete map[old];
      }
    });
  }

  /** After a restart: a run that was checking or starting when the service stopped did not start. */
  public recover(): void {
    if (!this.list().some(item => item.runs.some(run => run.result === 'starting' || run.result === 'checking'))) return;
    const failedAt = new Date().toISOString();
    this.update(file => {
      for (const item of [...file.schedules]) {
        Schedules.replace(file, item.id, current => ({
          ...current, runs: current.runs.map((run): Run => run.result === 'starting' ? { ...run, result: 'failed', note: '后台在它开始的时候停了', failedAt }
            : run.result === 'checking' ? { ...run, result: 'failed', note: '后台在检查的时候停了', failedAt } : run),
        }));
      }
    });
  }
}
