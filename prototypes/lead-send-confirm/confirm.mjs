// PROTOTYPE — throwaway. Question: does the "unconfirmed mid-turn message" model of PR 2.2a
// never lose a message silently and never deliver it twice, through the cases a review found
// (queue full, user sends again meanwhile, user stops, accepted-but-unread, backend restart)?
//
// Pure: no I/O. `world` is what the backend can observe on disk; `book` is what 2.2a persists.
// The `awaiting` list is kept apart from the follow-up queue (its own key in follow-ups.json),
// so none of followUps.list()'s readers (drain, busy, closable, job review, stop) ever see it.

export const MAX_FOLLOW_UPS = 5; // follow-ups.ts:20

/** One message whose mid-turn delivery timed out (tasks.ts:510), waiting for proof either way. */
// { id: commandId, conv, turn, text, status, note }
// status: 'awaiting' | 'delivered' | 'queued' | 'needs_user'

/**
 * Whether the model read a message it accepted, from the turn's event log (tasks/<id>.log, kept on disk and
 * replayed on reload). Not from turn.heldMessages: those carry no command id and are emptied when the turn
 * finishes (tasks.ts:359) and on reload (store.ts:217). The worker logs `coderfleet_message_accepted` with
 * `request_id` = the command id (claude-worker.ts:176); the model reads it when the next main-session
 * `message_start` begins (tasks.ts:237-239, sub-agents' events carry parent_tool_use_id and do not count).
 */
export function readInLog(log, commandId) {
  const at = log.findIndex(e => e.type === 'coderfleet_message_accepted' && e.request_id === commandId);
  if (at < 0) return null; // no accepted event logged (yet)
  return log.slice(at + 1).some(e => e.type === 'stream_event' && e.event === 'message_start' && !e.parent_tool_use_id);
}

/** What can be read from disk: the turn's mailbox, its record and its event log. */
export function observe(world, rec) {
  const turn = world.turns[rec.turn];
  const box = turn.mailbox[rec.id] ?? {};
  return {
    reply: box.reply ?? null,            // 'accepted' | 'rejected' | null   (replies/<id>.json)
    claimed: Boolean(box.claimed),        // started/<id>.json, written before any agent effect (control.ts:150-154)
    read: readInLog(turn.log ?? [], rec.id), // true / false / null (accepted event not in the log)
    turnOver: !turn.running,              // turn record finished, worker exited
    stoppedByUser: Boolean(turn.stoppedByUser),
  };
}

/**
 * The verdict for one awaiting record. Only two things prove "not delivered": a rejected reply,
 * or the turn over with no claim. A claim without a reply, or an accepted message the model never
 * read before the turn ended, is unknown: the user decides, nothing is resent by itself.
 */
export function verdict(o) {
  // Accepted is only "handed to the SDK" (queued_in_sdk); delivered means the model started reading after it.
  // An accepted reply with no accepted event in the log cannot be placed: unknown once the turn is over.
  if (o.reply === 'accepted') return o.read ? 'delivered' : !o.turnOver ? 'wait' : o.read === false ? 'unread' : 'unknown';
  if (o.reply === 'rejected') return 'not_delivered';
  if (o.claimed) return o.turnOver ? 'unknown' : 'wait';
  return o.turnOver ? 'not_delivered' : 'wait';
}

/** One pass of the main loop over the book: settles what can be settled. Returns the next book. */
export function settle(book, world) {
  const queue = structuredClone(book.queue);
  const awaiting = book.awaiting.map(rec => {
    if (rec.status !== 'awaiting') return rec;
    const o = observe(world, rec);
    const v = verdict(o);
    if (v === 'wait') return rec;
    if (v === 'delivered') return { ...rec, status: 'delivered', note: '已送达' };
    if (v === 'unread') return { ...rec, status: 'needs_user', note: '对方收下了但这一轮结束前没读到，要不要重发' };
    if (v === 'unknown') return { ...rec, status: 'needs_user', note: '可能已被读到，看一眼再决定要不要重发' };
    // not_delivered
    if (o.stoppedByUser) return { ...rec, status: 'needs_user', note: '你停下了这一轮，这句没发出去，要重发吗' };
    const list = queue[rec.conv] ??= [];
    if (list.some(item => item.from === rec.id)) return { ...rec, status: 'queued', note: '已排到下一轮' }; // once only
    if (list.length >= MAX_FOLLOW_UPS) return { ...rec, status: 'needs_user', note: '排队满了，这句没发出去，要重发吗' };
    // In the order the user wrote: after what was queued before it, ahead of what was sent after it.
    const at = list.findIndex(item => item.seq > rec.seq);
    list.splice(at < 0 ? list.length : at, 0, { id: 'f-' + rec.id, from: rec.id, seq: rec.seq, text: rec.text });
    return { ...rec, status: 'queued', note: '上一轮没收到，已按原来的先后排到下一轮' };
  });
  return { queue, awaiting };
}

/**
 * The user sends another message to `conv`. Older awaiting records of that conversation are settled
 * first; while one still waits, the new message is queued behind instead of opening a new turn, so
 * the order the user wrote in is kept.
 */
export function userSends(book, world, conv, text, id) {
  const next = settle(book, world);
  const seq = 1 + Math.max(0, ...next.awaiting.map(rec => rec.seq ?? 0), ...Object.values(next.queue).flat().map(item => item.seq ?? 0));
  const running = Object.values(world.turns).some(turn => turn.conv === conv && turn.running);
  const waiting = next.awaiting.some(rec => rec.conv === conv && rec.status === 'awaiting');
  // Found by this prototype: settling may have just queued the older message while the conversation is
  // idle; sendMessage (server.ts:710) would start a new turn ahead of it. Anything queued goes first.
  const queued = (next.queue[conv] ?? []).length > 0;
  // Found in review: while an older message is unconfirmed, a new one must not go into the running turn
  // either, or it could arrive before the older one if that is later queued. It waits in the queue.
  if (waiting || queued) {
    const list = next.queue[conv] ??= [];
    if (list.length >= MAX_FOLLOW_UPS) return { book: next, delivery: '409 排队满了 (as today)' };
    list.push({ id: 'f-' + id, seq, text });
    return { book: next, delivery: 'queued behind the unconfirmed one' + (running ? ' (not into the running turn)' : '') };
  }
  if (running) return { book: next, delivery: 'message-or-queue (as today)' };
  return { book: next, delivery: 'new turn' };
}

/** The user presses ✕ on a needs_user record, or 重发 (sent as a brand-new message by the caller). */
export function userResolves(book, id, how) {
  return { ...book, awaiting: book.awaiting.map(rec => rec.id === id && rec.status === 'needs_user' ? { ...rec, status: how === 'resend' ? 'resent' : 'dismissed' } : rec) };
}
