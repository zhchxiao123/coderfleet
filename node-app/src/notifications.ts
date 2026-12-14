// System notifications of the desktop App: a conversation waits for an
// approval or an answer, finished, or failed. The App's main process
// long-polls the selected backend's conversation list and compares each answer
// with the previous one; the phone App does the same in mobile/lib/src/notifications.dart.
import { setTimeout as sleep } from 'node:timers/promises';
import { entries, record, text } from './state.js';

export interface ConversationSummary {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly status: string;
  readonly attention: boolean;
  readonly turns: number;
  /** 轮到谁, the backend's one reading (server.ts conversationList): 'you' | 'ai' | ''; `says` what it waits for. */
  readonly turn: string;
  readonly says: string;
}

/** `schedule`: a 定时's run did not start (no conversation: `conversation.id` is ''; `schedule` says which and why). */
export type EventKind = 'attention' | 'done' | 'failed' | 'schedule' | 'task' | 'lead';
/** A 定时 whose latest run by the clock did not start, as the change feed lists it (`scheduleFailures`). */
export interface ScheduleFailure { readonly id: string; readonly at: string; readonly projectId: string; readonly label: string; readonly prompt: string; readonly note: string;
  /** How the 定时 is shown (its title, or a short stand-in); '' from a backend older than titles. */
  readonly name: string }
export interface ConversationEvent { readonly kind: EventKind; readonly conversation: ConversationSummary; readonly schedule?: ScheduleFailure; readonly task?: TaskNotice; readonly lead?: LeadNotice }

export interface TaskNotice {
  id: string; version: string; title: string; verdict: string; conversations: string[];
}
export function taskNotices(value: unknown): TaskNotice[] {
  return entries(value).map(t => ({
    id:text(t.id), version:text(t.version), title:text(t.title), verdict:text(t.verdict),
    conversations:Array.isArray(t.conversations) ? t.conversations.map(text).filter(Boolean) : [],
  })).filter(t => t.id && t.version && ['ready','blocked','gap'].includes(t.verdict));
}
export function taskEvents(previous: TaskNotice[], current: TaskNotice[]): ConversationEvent[] {
  const before = new Map(previous.map(t => [t.id, t]));
  return current.filter(t => {
    const old = before.get(t.id);
    return old?.version !== t.version || old.verdict !== t.verdict;
  }).map(task => ({
    kind:'task', task,
    conversation:{id:'', projectId:'', name:task.title, status:'', attention:false, turns:0, turn:'', says:''},
  }));
}

/** Something 领航 said unasked, as the change feed lists it (`leadNotices`): the day's brief, what a patrol or an alarm of its own turned up. */
export interface LeadNotice { readonly id: string; readonly kind: string; readonly text: string }
const LEAD_TITLES: Readonly<Record<string, string>> = { brief: '领航 · 今日简报', patrol: '领航 · 巡查发现', alarm: '领航 · 闹钟到了' };
export function leadNotices(value: unknown): LeadNotice[] {
  return entries(value).map(item => ({ id: text(item.id), kind: text(item.kind), text: text(item.text) })).filter(item => item.id && item.text);
}
/** What it said since the previous answer: each once. */
export function leadEvents(previous: readonly LeadNotice[], current: readonly LeadNotice[]): ConversationEvent[] {
  const seen = new Set(previous.map(item => item.id));
  return current.filter(item => !seen.has(item.id)).map(lead => ({
    kind: 'lead' as const, lead,
    conversation: { id: '', projectId: '', name: LEAD_TITLES[lead.kind] ?? '领航', status: '', attention: false, turns: 0, turn: '', says: '' },
  }));
}

export function scheduleFailures(value: unknown): ScheduleFailure[] {
  return entries(value).map(item => ({ id: text(item.id), at: text(item.at), projectId: text(item.projectId), label: text(item.label), name: text(item.name), prompt: text(item.prompt), note: text(item.note) }))
    .filter(item => item.id && item.at);
}

/** Runs that did not start since the previous answer: each once. */
export function scheduleEvents(previous: readonly ScheduleFailure[], current: readonly ScheduleFailure[]): ConversationEvent[] {
  const seen = new Set(previous.map(item => item.id + '@' + item.at));
  return current.filter(item => !seen.has(item.id + '@' + item.at)).map(schedule => ({
    kind: 'schedule' as const, schedule,
    conversation: { id: '', projectId: schedule.projectId, name: '定时没开始：' + schedule.label, status: 'failed', attention: false, turns: 0, turn: '', says: '' },
  }));
}

/** A turn runs, starts or waits in the queue. */
export const ACTIVE: ReadonlySet<string> = new Set(['queued', 'starting', 'running']);
const LABELS: Readonly<Record<EventKind, string>> = { attention: '等你批准或回答', done: '已完成', failed: '失败了', schedule: '没开始', task: '等你查看', lead: '有话对你说' };

export function summaries(value: unknown): ConversationSummary[] {
  return entries(value).map(item => ({
    id: text(item.id), projectId: text(item.projectId), name: text(item.name), status: text(item.status),
    attention: item.attention === true, turns: typeof item.turns === 'number' ? item.turns : 0, turn: text(item.turn), says: text(item.says),
  })).filter(item => item.id);
}

/** What changed between two lists that deserves a notification; conversations new in `current` are skipped. */
export function conversationEvents(previous: readonly ConversationSummary[], current: readonly ConversationSummary[]): ConversationEvent[] {
  const before = new Map(previous.map(item => [item.id, item]));
  const events: ConversationEvent[] = [];
  for (const conversation of current) {
    const old = before.get(conversation.id);
    if (!old) continue;
    if (conversation.attention && !old.attention) { events.push({ kind: 'attention', conversation }); continue; }
    // A turn ended, or a new one started and ended between two answers.
    if (!ACTIVE.has(old.status) && conversation.turns <= old.turns) continue;
    if (conversation.status === 'done' || conversation.status === 'failed') events.push({ kind: conversation.status, conversation });
  }
  return events;
}

export function notificationText(event: ConversationEvent): { title: string; body: string } {
  if (event.task) return {title:'领航 · ' + (event.task.verdict === 'ready' ? '等你验收' : event.task.verdict === 'gap' ? '待补充' : '待确认'), body:event.task.title};
  if (event.lead) return { title: event.conversation.name, body: event.lead.text.slice(0, 140) };
  if (event.schedule) return { title: event.conversation.name, body: (event.schedule.name || event.schedule.prompt.replace(/\s+/g, ' ').slice(0, 60)) + ' · ' + event.schedule.note.slice(0, 120) };
  return { title: event.conversation.name, body: event.conversation.projectId + ' · ' + LABELS[event.kind] };
}

export interface WatchOptions {
  /** GET conversations/changes?since=…&wait=… on the watched backend. */
  readonly changes: (since: string, wait: number) => Promise<unknown>;
  readonly onEvent: (event: ConversationEvent) => void;
  /** Each list as it comes (the menu-bar icon shows it); null when a request failed, until one answers again. */
  readonly onList?: (conversations: readonly ConversationSummary[] | null) => void;
  readonly signal: AbortSignal;
  readonly wait?: number;
}

/** Long-polls until `signal` aborts. The first answer is the baseline; errors back off from 2 s to 60 s. */
export async function watchConversations({ changes, onEvent, onList, signal, wait = 25_000 }: WatchOptions): Promise<void> {
  let etag = '';
  let previous: ConversationSummary[] | undefined;
  let failures: ScheduleFailure[] = [];
  let notices: TaskNotice[] = [];
  let said: LeadNotice[] = [];
  let delay = 2_000;
  while (!signal.aborted) {
    try {
      const answer = record(await changes(etag, previous ? wait : 0));
      if (signal.aborted) return;
      delay = 2_000;
      if (answer.unchanged === true) continue;
      etag = text(answer.etag);
      const current = summaries(answer.conversations);
      const failed = scheduleFailures(answer.scheduleFailures);
      const next = taskNotices(answer.taskNotices);
      const says = leadNotices(answer.leadNotices);
      if (previous) {
        const tasks = taskEvents(notices, next);
        const covered = new Set(tasks.flatMap(event => event.task!.conversations));
        for (const event of conversationEvents(previous, current)) {
          if (event.kind !== 'done' || !covered.has(event.conversation.id)) onEvent(event);
        }
        for (const event of [...tasks, ...scheduleEvents(failures, failed), ...leadEvents(said, says)]) onEvent(event);
      }
      notices = next;
      said = says;
      onList?.(current);
      previous = current;
      failures = failed;
    } catch {
      if (signal.aborted) return;
      onList?.(null);
      // Asked again from scratch, so the list comes back at once when the backend does.
      etag = '';
      await sleep(delay, undefined, { signal }).catch(() => undefined);
      delay = Math.min(delay * 2, 60_000);
    }
  }
}
