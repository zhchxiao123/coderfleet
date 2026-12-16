// What makes 领航 come to the user by itself, as far as code alone decides it: what a patrol of the tasks finds (no model is asked
// until something is found), the alarms 领航 sets for itself (闹钟), and when the daily brief (简报) is due. lead.ts gathers the
// facts, keeps the state (lead/state.json: `patrol`, `patrolled`, `alarms`, `briefAt`, `briefed`, `briefedAt`) and runs the model;
// nothing here reads a file or calls anything.
//
// An alarm is not a 定时 (schedules.ts): it opens no conversation and needs no card, it only brings 领航 back to the kept
// conversation it was set in (its own thread, a channel's, a task's) with the note it left, for one run. That run cannot open
// work, and alarms cannot be chained without end (`ALARM_CHAIN`): anything to be done again and again is a 定时, with its card.
import { randomUUID } from 'node:crypto';
import { ruleInput, ScheduleError } from './schedules.js';
import { entries, text } from './state.js';
import { shortZonedTime, zonedParts, zonedTime } from './timezone.js';
import type { ToolSpec } from './lead-engine.js';

/** How often the tasks are looked over. */
export const PATROL_EVERY_MS = 5 * 60_000;
/** A turn that still shows as running and has put out nothing for this long is looked at. */
export const QUIET_MS = 15 * 60_000;
/** A failed turn, a queued message, or a task all of whose conversations stopped: left alone this long, it is looked at. */
export const LEFT_MS = 10 * 60_000;
/** An account whose fullest window is used this much (percent) has nothing left for a turn that waits. */
export const QUOTA_OUT = 100;
/** How many findings are remembered as told (lead/state.json `patrolled`), oldest first. */
export const PATROLLED_KEPT = 300;

export type FindingKind = 'ci' | 'progress' | 'quiet' | 'failed' | 'queued' | 'quota' | 'idle';
/** One thing a patrol found. `key` names it as it stands now: the same key is told once; when what it is about changes, so does the key. */
export interface Finding { readonly key: string; readonly kind: FindingKind; readonly taskId: string; readonly conversationId: string; readonly text: string }

/** A conversation of a task, as the patrol reads it. */
export interface PatrolWorker {
  readonly id: string; readonly name: string; readonly status: string; readonly attention: boolean;
  /** 领航 follows it (dispatched or delegated, not kept by the user): only then is what happens in it 领航's to notice. */
  readonly delegated: boolean;
  /** It has branch work open: what stops there is the job's to settle. */
  readonly job: boolean;
  readonly investigation?: { id: string; since: string; issues: string[] };
  /** The user has it: a card about it is open, taken with 我去看, or waved off. */
  readonly card: boolean;
  readonly account: string;
  /** How full that account's fullest usage window is, in percent; null: not known. `others`: the project's other accounts. */
  readonly used: number | null;
  readonly others: readonly { readonly name: string; readonly used: number | null }[];
  /** Its newest turn when that one is over. */
  readonly last?: { readonly id: string; readonly status: string; readonly finishedAt: string };
  /** Its turn going on: when it last put out anything ('' = not known), and whether it waits for an approval or an answer. */
  readonly live?: { readonly id: string; readonly activityAt: string; readonly waiting: boolean };
  /** Messages that wait to be sent to it once it is free. */
  readonly queued: readonly { readonly id: string; readonly createdAt: string }[];
}
/** An active, unpaused task, as the patrol reads it. */
export interface PatrolTask {
  readonly id: string; readonly title: string;
  /** 领航 is on something of it already, or something of it waits its turn. */
  readonly busy: boolean;
  /** How its conversations stand now has been checked (an assessment for their latest turns, or 领航 read each of them), or it waits for the user to accept. */
  readonly assessed: boolean;
  readonly workers: readonly PatrolWorker[];
}

const minutes = (ms: number): number => Math.max(1, Math.round(ms / 60_000));
const ago = (at: string, now: number): number => { const time = Date.parse(at); return Number.isFinite(time) ? now - time : NaN; };
const usedText = (used: number | null): string => used === null ? '额度未知' : '已用 ' + used + '%';

/**
 * What is wrong with the tasks right now, by facts alone. A task 领航 is already on is left out whole (it is being looked at).
 *
 * - quiet: a turn shows as running and has put out nothing for `QUIET_MS` (told again each time that silence doubles);
 * - failed: a turn failed, nobody took it up and no card waits, for `LEFT_MS`;
 * - queued: a message waits to be sent to a conversation that is not running, for `LEFT_MS`;
 * - quota: a conversation waits to go on (a failed turn, a queued message) and its account has nothing left: told at once;
 * - idle: every conversation of the task stopped, no card waits, nobody checked the outcome, for `LEFT_MS`.
 *
 * `since`: from when what stops is 领航's to handle (it was switched on then): a turn that failed or a task that came to rest
 * before that is not found.
 */
export function findings(tasks: readonly PatrolTask[], now: number, since = ''): Finding[] {
  const found: Finding[] = [];
  for (const task of tasks) {
    const add = (kind: FindingKind, key: string, conversationId: string, words: string): void => { found.push({ key: kind + ':' + key, kind, taskId: task.id, conversationId, text: words }); };
    for (const worker of task.workers) {
      if (!worker.delegated) continue;
      const check = worker.investigation;
      if (check && worker.live && !worker.live.waiting && !worker.attention && !worker.card
          && ago(check.since, now) >= QUIET_MS) {
        add('progress', task.id + ':' + worker.id + ':' + check.id, worker.id,
          '「' + worker.name + '」仍在排查 ' + check.issues.join('、').slice(0,120) + '，' + minutes(ago(check.since, now)) + ' 分钟未交回新验证结果。先查复现和证据，不重复派活。');
      }
      if (task.busy) continue;
      const named = '对话「' + worker.name + '」（ID ' + worker.id + '）';
      const full = worker.used !== null && worker.used >= QUOTA_OUT;
      const room = worker.others.filter(item => item.used === null || item.used < QUOTA_OUT).map(item => item.name + '（' + usedText(item.used) + '）');
      const quota = '它用的账号 ' + worker.account + ' 额度用满了（' + worker.used + '%）；' + (room.length ? '这个项目里还有：' + room.join('、') : '这个项目里没有别的账号可换');
      const live = worker.live;
      if (live) {
        const silent = live.waiting || worker.attention ? NaN : ago(live.activityAt, now);
        // (Told again when the silence has doubled: 15 minutes, 30, an hour…: a turn hung for good is not forgotten.)
        if (silent >= QUIET_MS) add('quiet', live.id + ':' + live.activityAt + ':' + Math.floor(Math.log2(silent / QUIET_MS)), worker.id,
          named + '这一轮还显示在跑，但已经 ' + minutes(silent) + ' 分钟没有任何输出和工具动静' + (full ? '；' + quota : ''));
        continue;
      }
      const failed = worker.last?.status === 'failed' && !worker.card && worker.last.finishedAt > since ? worker.last : undefined;
      const waiting = worker.queued[0];
      if (full && (failed || waiting)) {
        add('quota', worker.id + ':' + worker.account + ':' + (failed?.id ?? waiting?.id ?? ''), worker.id,
          named + (failed ? '上一轮失败了' : '有 ' + worker.queued.length + ' 条排队的消息没发出去') + '，要往下做，但' + quota);
        continue;
      }
      if (failed && ago(failed.finishedAt, now) >= LEFT_MS) add('failed', failed.id, worker.id,
        named + '上一轮失败了，已经 ' + minutes(ago(failed.finishedAt, now)) + ' 分钟没人接手，也没有卡片在等用户');
      if (waiting && ago(waiting.createdAt, now) >= LEFT_MS) add('queued', worker.id + ':' + waiting.id, worker.id,
        named + '有 ' + worker.queued.length + ' 条排队的消息 ' + minutes(ago(waiting.createdAt, now)) + ' 分钟了还没发出去（它现在没有在跑）');
    }
    // Every conversation of it stopped cleanly (a failed one is its own finding), nothing waits anywhere, nobody checked the outcome.
    if (task.busy) continue;
    const stopped = task.workers.length > 0 && task.workers.some(worker => worker.delegated)
      && task.workers.every(worker => !worker.live && !worker.attention && !worker.job && !worker.card && !worker.queued.length && worker.last?.status === 'done');
    const latest = Math.max(...task.workers.map(worker => Date.parse(worker.last?.finishedAt ?? '')));
    if (stopped && !task.assessed && now - latest >= LEFT_MS && latest > (Date.parse(since) || 0)) add('idle', task.id + ':' + task.workers.map(worker => worker.id + '@' + worker.last?.id).join('|'), '',
      '这件任务的 ' + task.workers.length + ' 个对话都停下了（最后一个停在 ' + minutes(now - latest) + ' 分钟前），没有卡片在等用户，也还没有核对结论：现在没有人在推进');
  }
  return found;
}

// ── 闹钟 ───────────────────────────────────────────────

/**
 * An alarm 领航 set for itself. `session`: the kept conversation it was set in and comes back to (lead/sessions/<session>), with the
 * channel or task that one is of; `chain`: how many alarms in a row led to it (0: set in a run the user or an event started).
 */
export interface Alarm {
  readonly id: string; readonly at: string; readonly note: string; readonly setAt: string;
  readonly session: string; readonly channel?: string; readonly taskId?: string; readonly chain: number;
}
/** How many alarms may wait at once. */
export const ALARMS_MAX = 20;
/** The furthest an alarm may be set (the soonest is a 定时's: a minute, schedules.ts). */
export const ALARM_FARTHEST_MS = 7 * 24 * 3600_000;
export const ALARM_NOTE_MAX = 500;
/** An alarm's run may set the next one this many times in a row, no more: what repeats is a 定时, which the user confirms. */
export const ALARM_CHAIN = 3;
const TOO_FAR = '闹钟最多定到 7 天以后：更远的事，告诉用户建一个定时';
/** A refusal the model (or the user) is told as it is. */
export class PatrolError extends Error {}

export function parseAlarms(value: unknown): Alarm[] {
  return entries(value).flatMap(item => {
    const alarm: Alarm = { id: text(item.id), at: text(item.at), note: text(item.note), setAt: text(item.setAt), session: text(item.session),
      ...(text(item.channel) ? { channel: text(item.channel) } : {}), ...(text(item.taskId) ? { taskId: text(item.taskId) } : {}),
      chain: Number.isInteger(item.chain) && (item.chain as number) > 0 ? item.chain as number : 0 };
    return alarm.id && alarm.session && Number.isFinite(Date.parse(alarm.at)) ? [alarm] : [];
  });
}

/**
 * The alarm wake_me asks for, checked: `minutes` from now or `at` (a clock reading in `zone`, `2026-12-15T09:00`), one of the
 * two; a note of what to look at; within the bounds; room left among `waiting`. Throws PatrolError saying which it is not.
 */
export function newAlarm(input: Record<string, unknown>, where: Pick<Alarm, 'session' | 'channel' | 'taskId' | 'chain'>, waiting: readonly Alarm[], now: number, zone: string): Alarm {
  const note = text(input.note).trim();
  if (!note) throw new PatrolError('note 要写到时候看什么');
  if (note.length > ALARM_NOTE_MAX) throw new PatrolError('note 最多 ' + ALARM_NOTE_MAX + ' 个字');
  if (where.chain > ALARM_CHAIN) throw new PatrolError('闹钟已经一个接一个定了 ' + ALARM_CHAIN + ' 次，不能再接着定：要反复做的事，告诉用户建一个定时');
  if (waiting.length >= ALARMS_MAX) throw new PatrolError('已经有 ' + ALARMS_MAX + ' 个闹钟在等，不能再定：先用 cancel_alarm 取消用不着的');
  const given = (key: string): boolean => input[key] !== undefined && input[key] !== null && input[key] !== '' && input[key] !== 0;
  if (given('minutes') === given('at')) throw new PatrolError('minutes 和 at 写一个：几分钟以后，或一个时间（如 2026-12-15T09:00）');
  let at: number;
  // The moment is read as a one-time 定时's is (schedules.ts): the same forms, the same soonest.
  try { at = Date.parse((ruleInput({ kind: 'once', ...(given('minutes') ? { inMinutes: input.minutes } : { at: input.at }) }, zone, new Date(now)) as { at: string }).at); }
  catch (error) {
    if (error instanceof ScheduleError && error.message.includes('30 天')) throw new PatrolError(TOO_FAR);
    throw new PatrolError(error instanceof ScheduleError ? error.message.replace('inMinutes、inHours', 'minutes') : 'at 要写成能读的时间，例如 2026-12-15T09:00');
  }
  if (at - now > ALARM_FARTHEST_MS) throw new PatrolError(TOO_FAR);
  return { id: randomUUID().replaceAll('-', '').slice(0, 8), at: new Date(at).toISOString(), note, setAt: new Date(now).toISOString(), ...where };
}

/** An alarm in a line, for the model's list. */
export const alarmLine = (alarm: Alarm, zone: string): string => alarm.id + ' · ' + shortZonedTime(new Date(alarm.at), zone) + ' · ' + alarm.note;

const str = { type: 'string' };
/** The tools a run sets, lists and cancels its alarms with. */
export const WAKE_TOOLS: readonly ToolSpec[] = [
  { name: 'wake_me', description: '给自己定一个闹钟：到时候你会在这同一个地方被叫醒一次，带着你现在写的 note，回来看一眼（比如「20 分钟后看测试跑完没有」）。只叫醒你自己，不开对话、不发消息；最早 1 分钟后，最晚 7 天后。要反复做、或到点要开工的事不用它：那是定时（要用户确认）。',
    parameters: { type: 'object', properties: {
      minutes: { type: 'integer', description: '几分钟以后（和 at 二选一）' },
      at: { ...str, description: '具体时间，按工作区时区，如 2026-12-15T09:00（和 minutes 二选一）' },
      note: { ...str, description: '到时候要看什么、为什么，写给那时的自己：一两句话，写清是哪个对话或哪件任务' } }, required: ['note'] } },
  { name: 'list_alarms', description: '列出你定了还没到的闹钟：ID、时间、当时记的 note。', parameters: { type: 'object', properties: {}, required: [] } },
  { name: 'cancel_alarm', description: '取消一个还没到的闹钟。', parameters: { type: 'object', properties: { id: { ...str, description: '闹钟 ID（list_alarms 里的）' } }, required: ['id'] } },
];
export const WAKE_NAMES: ReadonlySet<string> = new Set(WAKE_TOOLS.map(item => item.name));

// ── 简报 ───────────────────────────────────────────────

/** 简报时间 everywhere it is not set: 09:00 in the workspace's zone. */
export const BRIEF_AT = '09:00';
export const BRIEF_SAID = '简报时间写成 09:00 这样的时间；留空就是不发';
/** `HH:MM` (as written, with two digits each), '' for off; undefined when it is neither. */
export function briefTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const found = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!value.trim()) return '';
  if (!found || Number(found[1]) > 23 || Number(found[2]) > 59) return undefined;
  return (found[1] as string).padStart(2, '0') + ':' + found[2];
}

/** The day a moment falls on in the zone, `2026-12-14`. */
export function dayOf(now: number, zone: string): string {
  const parts = zonedParts(new Date(now), zone);
  return parts.year + '-' + String(parts.month).padStart(2, '0') + '-' + String(parts.day).padStart(2, '0');
}

/** The moment today's brief is due (the zone's clock reads `briefAt`); NaN when briefs are off. */
export function briefMoment(briefAt: string, now: number, zone: string): number {
  const found = /^(\d{2}):(\d{2})$/.exec(briefAt);
  if (!found) return NaN;
  const parts = zonedParts(new Date(now), zone);
  return zonedTime(zone, parts.year, parts.month, parts.day, Number(found[1]), Number(found[2])).getTime();
}

/**
 * The day a brief is due for now, or '': today's time has come, today's has not been written (`briefed`), and 领航 was on
 * before that time (`since`: switched on later, its first brief is tomorrow's). Only ever today's: after days of being down,
 * one brief is written, not one for each day missed.
 */
export function briefDue(state: { readonly briefAt: string; readonly briefed: string; readonly since: string }, now: number, zone: string): string {
  const moment = briefMoment(state.briefAt, now, zone);
  const today = dayOf(now, zone);
  if (!(now >= moment) || state.briefed === today) return '';
  return Date.parse(state.since) <= moment ? today : '';
}

/** What the brief is written from, gathered in code. */
export interface BriefFacts {
  /** Since when (the last brief, or a day ago), as the zone's clock reads it. */
  readonly since: string;
  readonly done: readonly string[];
  readonly did: number;
  readonly cards: readonly string[];
  readonly accept: readonly string[];
  readonly remember: number;
  readonly suggested: readonly string[];
  readonly running: readonly string[];
  readonly later: readonly string[];
  readonly accounts: readonly { readonly name: string; readonly used: number | null }[];
}
/** Whether there is anything to write a brief about: account usage alone is not worth one. */
export const briefWorth = (facts: BriefFacts): boolean =>
  facts.done.length + facts.did + facts.cards.length + facts.accept.length + facts.remember + facts.suggested.length + facts.running.length + facts.later.length > 0;

const SHOWN = 12;
const listed = (title: string, items: readonly string[]): string[] => items.length
  ? [title + '（' + items.length + '）：', ...items.slice(0, SHOWN).map(item => '- ' + item), ...(items.length > SHOWN ? ['- …还有 ' + (items.length - SHOWN) + ' 件'] : [])]
  : [title + '：没有'];
/** The facts as the model reads them. */
export function briefText(facts: BriefFacts): string {
  return [
    '从 ' + facts.since + ' 到现在：',
    ...listed('用户确认完成的任务', facts.done),
    '你自己替用户办的事：' + facts.did + ' 件',
    '', '等用户的：',
    ...listed('等用户回的卡片', facts.cards),
    ...listed('等用户验收的任务', facts.accept),
    ...(facts.remember ? ['等用户点的「记住？」：' + facts.remember + ' 条'] : []),
    ...listed('你提议、用户还没定的任务', facts.suggested),
    '', '手上的：',
    ...listed('正在做的任务', facts.running),
    ...listed('放在「稍后」的任务', facts.later),
    '', '各账号额度：' + (facts.accounts.map(item => item.name + ' ' + usedText(item.used)).join('、') || '没有账号'),
  ].join('\n');
}
