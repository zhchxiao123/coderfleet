// 一次性续聊: at a set time, send one message into an existing conversation and
// remove the item. Separate from 定时 (schedules.ts), which always opens a new
// conversation. At most one pending item per conversation (a later create replaces).
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, entries, record, text } from './state.js';

export class ContinuationError extends Error {}

export type ContinuationAuthor = 'agent' | 'lead' | 'user';

export interface Continuation {
  readonly id: string;
  readonly conversationId: string;
  readonly projectId: string;
  /** Words sent when it fires; DEFAULT_TEXT when the creator left it empty. */
  readonly text: string;
  /** When it fires (ISO). */
  readonly at: string;
  readonly createdAt: string;
  readonly createdBy: ContinuationAuthor;
  /** The conversation that created it (agent tools); absent for lead/user. */
  readonly sourceConversationId?: string;
}

export const DEFAULT_TEXT = '到点了，按约定接着做。';
/** Soonest a continuation may fire after it is saved. */
export const MIN_DELAY_MS = 60_000;
/** Furthest a continuation may be set ahead. */
export const MAX_DELAY_MS = 7 * 24 * 3600_000;
const MAX_TEXT = 4000;

export interface ContinuationCreate {
  readonly conversationId: string;
  readonly projectId: string;
  readonly text?: string;
  readonly at: string;
  readonly createdBy: ContinuationAuthor;
  readonly sourceConversationId?: string;
}

const clipText = (value: unknown): string => {
  const body = text(value).trim();
  if ([...body].length > MAX_TEXT) throw new ContinuationError('续聊的话最多 ' + MAX_TEXT + ' 个字');
  return body;
};

/**
 * Turns tool/API when-fields into an absolute `at`. Accepts one of `at` (ISO), `inMinutes`, `inHours`.
 * Throws ContinuationError when missing, unreadable, too soon, or too far.
 */
export function parseWhen(input: Readonly<Record<string, unknown>>, now = new Date()): Date {
  const rawAt = text(input.at).trim();
  const hasMinutes = input.inMinutes !== undefined && input.inMinutes !== null && input.inMinutes !== '';
  const hasHours = input.inHours !== undefined && input.inHours !== null && input.inHours !== '';
  const kinds = [rawAt ? 'at' : '', hasMinutes ? 'inMinutes' : '', hasHours ? 'inHours' : ''].filter(Boolean);
  if (kinds.length === 0) throw new ContinuationError('要写什么时候续：at（ISO）、inMinutes 或 inHours，三选一');
  if (kinds.length > 1) throw new ContinuationError('at、inMinutes、inHours 只能填一个');
  let at: Date;
  if (rawAt) {
    at = new Date(rawAt);
    if (Number.isNaN(at.getTime())) throw new ContinuationError('at 要写成能读的时间（ISO）');
  } else if (hasMinutes) {
    const minutes = Number(input.inMinutes);
    if (!Number.isInteger(minutes) || minutes < 1) throw new ContinuationError('inMinutes 要写成至少 1 的整数');
    at = new Date(now.getTime() + minutes * 60_000);
  } else {
    const hours = Number(input.inHours);
    if (!Number.isInteger(hours) || hours < 1) throw new ContinuationError('inHours 要写成至少 1 的整数');
    at = new Date(now.getTime() + hours * 3600_000);
  }
  const delay = at.getTime() - now.getTime();
  if (delay < MIN_DELAY_MS) throw new ContinuationError('续聊至少要 ' + (MIN_DELAY_MS / 60_000) + ' 分钟以后');
  if (delay > MAX_DELAY_MS) throw new ContinuationError('续聊最多设到 ' + (MAX_DELAY_MS / (24 * 3600_000)) + ' 天以后');
  return at;
}

/** Words that will be sent: trimmed creator text, else DEFAULT_TEXT. */
export function wakeText(value: unknown): string {
  return clipText(value) || DEFAULT_TEXT;
}

interface File { continuations: Continuation[] }

export class Continuations {
  private readonly path: string;

  public constructor(stateDirectory: string) {
    mkdirSync(stateDirectory, { recursive: true });
    this.path = join(stateDirectory, 'continuations.json');
  }

  private read(): File {
    if (!existsSync(this.path)) return { continuations: [] };
    try {
      const raw = record(JSON.parse(readFileSync(this.path, 'utf8')));
      return {
        continuations: entries(raw.continuations).flatMap(item => {
          const id = text(item.id);
          const conversationId = text(item.conversationId);
          const projectId = text(item.projectId);
          const at = text(item.at);
          const createdAt = text(item.createdAt);
          const createdBy = text(item.createdBy);
          if (!id || !conversationId || !projectId || !at || !createdAt) return [];
          if (createdBy !== 'agent' && createdBy !== 'lead' && createdBy !== 'user') return [];
          const source = text(item.sourceConversationId);
          return [{
            id, conversationId, projectId, text: wakeText(item.text), at, createdAt, createdBy,
            ...(source ? { sourceConversationId: source } : {}),
          }];
        }),
      };
    } catch { return { continuations: [] }; }
  }

  private update<T>(change: (file: File) => T): T {
    const file = this.read();
    const result = change(file);
    atomicJSON(this.path, { continuations: file.continuations });
    return result;
  }

  public list(): Continuation[] {
    return this.read().continuations.slice().sort((left, right) => left.at.localeCompare(right.at));
  }

  public get(id: string): Continuation | undefined {
    return this.read().continuations.find(item => item.id === id);
  }

  public forConversation(conversationId: string): Continuation | undefined {
    return this.read().continuations.find(item => item.conversationId === conversationId);
  }

  /**
   * Saves one continuation. If the conversation already has one, replaces it and returns
   * `{ item, replaced: previous }`.
   */
  public create(input: ContinuationCreate): { item: Continuation; replaced?: Continuation } {
    const text_ = wakeText(input.text);
    const at = text(input.at);
    if (!at || Number.isNaN(new Date(at).getTime())) throw new ContinuationError('续聊时间无效');
    return this.update(file => {
      const index = file.continuations.findIndex(item => item.conversationId === input.conversationId);
      const replaced = index >= 0 ? file.continuations[index] : undefined;
      const item: Continuation = {
        id: randomUUID().replaceAll('-', '').slice(0, 12),
        conversationId: input.conversationId,
        projectId: input.projectId,
        text: text_,
        at,
        createdAt: new Date().toISOString(),
        createdBy: input.createdBy,
        ...(input.sourceConversationId ? { sourceConversationId: input.sourceConversationId } : {}),
      };
      if (index >= 0) file.continuations[index] = item;
      else file.continuations.push(item);
      return { item, ...(replaced ? { replaced } : {}) };
    });
  }

  public remove(id: string): Continuation | undefined {
    return this.update(file => {
      const index = file.continuations.findIndex(item => item.id === id);
      if (index < 0) return undefined;
      const [item] = file.continuations.splice(index, 1);
      return item;
    });
  }

  public removeForConversation(conversationId: string): Continuation | undefined {
    return this.update(file => {
      const index = file.continuations.findIndex(item => item.conversationId === conversationId);
      if (index < 0) return undefined;
      const [item] = file.continuations.splice(index, 1);
      return item;
    });
  }

  /**
   * Due items (at <= now), oldest first; removes them from the file in the same write so a crash
   * after claim cannot fire twice. Caller must send or report failure for each.
   */
  public claimDue(now = new Date()): Continuation[] {
    const stamp = now.toISOString();
    return this.update(file => {
      const due = file.continuations.filter(item => item.at <= stamp).sort((left, right) => left.at.localeCompare(right.at));
      if (!due.length) return [];
      const taken = new Set(due.map(item => item.id));
      file.continuations = file.continuations.filter(item => !taken.has(item.id));
      return due;
    });
  }
}
