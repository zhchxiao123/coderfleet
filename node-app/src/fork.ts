// Forking a conversation at a finished turn (Claude, Codex, Antigravity, Grok):
// the fork branches the source session into a new session, shows the earlier
// turns read-only, and shares the project files (nothing is rolled back).
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { record, text, type Conversation, type ConversationFork, type Turn } from './state.js';

export class ForkError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Account types whose conversations can be forked. Single source of truth for backend, desktop and phone. */
export const FORKABLE_TYPES: ReadonlySet<string> = new Set(['claude', 'codex', 'grok', 'antigravity']);

const turnTime = (value: Turn): number => Date.parse(value.finishedAt ?? value.createdAt) || 0;

function orderedTurns(turns: readonly Turn[]): Turn[] {
  return [...turns].sort((a, b) => turnTime(a) - turnTime(b) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * Whether `ownTurns` has any non-review turn after `turnId` (including an active or queued turn).
 * Used when an agent (Grok) or a legacy turn without a native fork point can only fork from the latest state of the session.
 */
export function hasLaterTurns(ownTurns: readonly Turn[], turnId: string): boolean {
  const ordered = orderedTurns(ownTurns.filter(item => item.role !== 'review'));
  const index = ordered.findIndex(item => item.id === turnId);
  return index < 0 || index < ordered.length - 1;
}

/** Whether a turn can be forked in the UI and API. */
export function isTurnForkable(turn: Turn, ownTurns: readonly Turn[], inherited = false): boolean {
  if (inherited || turn.status !== 'done' || !turn.sessionId || turn.role === 'review') return false;
  if (!FORKABLE_TYPES.has(turn.type ?? '')) return false;
  if (turn.type === 'claude') return true;
  if (turn.type === 'grok') return !hasLaterTurns(ownTurns, turn.id);
  // Codex and Antigravity can fork any turn that recorded a native fork point; older turns without one only if latest.
  return Boolean(turn.forkPoint) || !hasLaterTurns(ownTurns, turn.id);
}

/** Native per-turn fork point written by a worker (`coderfleet_fork_point`) to the turn log. */
export function forkPointFromLog(turn: Turn, log: string): string {
  let point = '';
  for (const line of log.split('\n')) {
    let event: Record<string, unknown>;
    try { event = record(JSON.parse(line)); } catch { continue; }
    if (event.type === 'system' && event.subtype === 'coderfleet_fork_point' && event.task_id === turn.id) {
      const value = text(event.point);
      if (value) point = value;
    }
  }
  return point;
}

/** The last top-level assistant message of a successful turn (completed_turn_checkpoint). */
export function checkpoint(turn: Turn, log: string): string {
  if (turn.type !== 'claude' || turn.status !== 'done') throw new ForkError('只能从已完成的 Claude 回答分叉');
  if (!turn.sessionId) throw new ForkError('这轮回答没有会话记录，无法分叉');
  let last: Record<string, unknown> | undefined;
  let successful = false;
  for (const line of log.split('\n')) {
    let event: Record<string, unknown>;
    try { event = record(JSON.parse(line)); } catch { continue; }
    if (event.parent_tool_use_id || event.session_id !== turn.sessionId) continue;
    if (event.type === 'assistant') last = event;
    else if (event.type === 'result') successful = event.subtype === 'success' && event.is_error !== true;
  }
  if (!successful || !last) throw new ForkError('日志里没有完整的成功回答，无法定位分叉点');
  const content = record(last.message).content;
  if (!Array.isArray(content)) throw new ForkError('日志里的回复结构不完整，无法定位分叉点');
  if (content.some(block => record(block).type === 'tool_use')) throw new ForkError('不能在还没结束的工具调用处分叉');
  const uuid = text(last.uuid);
  if (!UUID.test(uuid)) throw new ForkError('旧日志缺少消息 ID，无法分叉');
  return uuid;
}

/** The account's Claude transcript of a session: accounts/<name>/projects/<dir>/<session>.jsonl. */
export function transcript(workspace: string, account: string, sessionId: string): string | undefined {
  if (!UUID.test(sessionId) || !/^[\w.-]+$/.test(account)) return undefined;
  const root = join(workspace, 'accounts', account, 'projects');
  let found: string[] = [];
  try {
    found = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())
      .map(entry => join(root, entry.name, sessionId + '.jsonl'))
      .filter(path => existsSync(path));
  } catch { return undefined; }
  return found.length === 1 ? found[0] : undefined;
}

/**
 * Builds the fork of `source` at `turn`. `ownTurns` are the source's turns;
 * the fork inherits the source's own inherited turns plus its finished turns up
 * to and including `turn`.
 */
export function forkOf(workspace: string, source: Conversation, ownTurns: readonly Turn[], turn: Turn, log: string, id: string, name: string, checkedOnSite=false): Conversation {
  if (!FORKABLE_TYPES.has(source.type ?? '')) throw new ForkError('这个类型的对话暂不支持分叉');
  if (turn.conversationId !== source.id || (source.account && turn.account !== source.account)) throw new ForkError('这轮回答不属于这个对话或账号');
  if (turn.role === 'review') throw new ForkError('不能从复审回答分叉');
  if (turn.status !== 'done') throw new ForkError('只能从已完成的回答分叉');
  if (!turn.sessionId) throw new ForkError('这轮回答没有会话记录，无法分叉');

  let messageUuid = '';
  let targetSessionId = '';
  if (source.type === 'claude') {
    messageUuid = checkpoint(turn, log);
    if (!checkedOnSite) checkTranscript(workspace, turn.account ?? '', turn.sessionId, messageUuid);
    targetSessionId = randomUUID();
  } else if (source.type === 'grok') {
    if (hasLaterTurns(ownTurns, turn.id)) throw new ForkError('Grok 当前只支持从最新一轮已完成回答分叉');
  } else {
    // Codex (turnId) and Antigravity (messageId): fork any turn with a recorded point; legacy turns without one only if latest.
    messageUuid = turn.forkPoint || forkPointFromLog(turn, log);
    if (!messageUuid && hasLaterTurns(ownTurns, turn.id)) {
      throw new ForkError('这轮旧回答缺少分叉点记录，只能从最新一轮分叉');
    }
  }

  const inherited = [...(source.fork?.inherited_task_ids ?? [])];
  for (const item of orderedTurns(ownTurns)) {
    if (!['done', 'failed', 'cancelled'].includes(item.status)) continue;
    inherited.push(item.id);
    if (item.id === turn.id) break;
  }
  const fork: ConversationFork = {
    source_conversation_id: source.id, source_task_id: turn.id, source_session_id: turn.sessionId, message_uuid: messageUuid,
    target_session_id: targetSessionId, inherited_task_ids: inherited, model: turn.model ?? turn.requestedModel ?? '',
  };
  return {
    id, projectUid:source.projectUid,hostId:source.hostId,projectId: source.projectId, name: name.trim().slice(0, 100) || source.name + ' · 分叉', createdAt: new Date().toISOString(),
    account: source.account, type: source.type, project: source.project, fork,
  };
}

export function checkTranscript(workspace:string, account:string, sessionId:string, uuid:string) {
  const path = transcript(workspace, account, sessionId);
  if (!path) throw new ForkError('找不到这个会话的 Claude 记录，无法分叉');
  if (!readFileSync(path, 'utf8').split('\n').some(line => { try { return record(JSON.parse(line)).uuid === uuid; } catch { return false; } })) {
    throw new ForkError('分叉点不在 Claude 会话记录里，无法分叉');
  }
}
