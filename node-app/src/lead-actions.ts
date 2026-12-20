import { createHash } from 'node:crypto';
import type { Intent, IntentAction, LeadItem } from './lead-types.js';

export type Destination = Pick<Intent,'conversationId'|'conversation'|'projectId'|'turnId'|'said'|'card'>;

export function fingerprint(value: unknown) {
  const json = JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  return createHash('sha256').update(json).digest('hex');
}

/** Index the existing append-only thread. Delivery is irreversible from
 * outbound onwards, even when neither the reply nor a receipt survived. */
export class Actions {
  private pending = new Map<string, Intent>();
  private sent = new Set<string>();
  private unknown = new Set<string>();
  uncertain(key:string) { return this.unknown.has(key); }
  private confirmed = new Set<string>();
  private answering = new Map<string,string>();

  key(origin: string, action: IntentAction, target: Destination, version: string, content?: unknown) {
    const {projectId,conversationId,turnId,card,said} = target;
    return origin+'#'+action+'#'+fingerprint({projectId,conversationId,turnId,card,said,version,content});
  }
  has(key:string) { return this.confirmed.has(key); }
  outstanding(key:string) { return this.pending.get(key); }

  replay(item: LeadItem) {
    if (item.type === 'intent') {
      this.pending.set(item.key,item);
      if (item.card) this.answering.set(item.card,item.key);
      return;
    }
    if (item.type === 'outbound' || item.type === 'unsettled') {
      this.sent.add(item.key);
      return;
    }
    const key = item.type === 'resolved' ? this.answering.get(item.ask)
      : item.type === 'did' || item.type === 'tool' || (item.type === 'ask' && item.kind === 'recheck') ? item.intent
      : item.type === 'note' ? item.settles : item.type === 'failed' ? item.key : undefined;
    if (!key) return;
    const intent = this.pending.get(key);
    if (intent?.card) this.answering.delete(intent.card);
    this.pending.delete(key);
    this.sent.delete(key);
    // A refused call may be tried again. An uncertain call must not.
    if (item.type === 'ask') this.unknown.add(key);
    else if (item.type !== 'failed') this.confirmed.add(key);
  }

  recover() {
    const ready = new Map<string,Intent>(), unknown: Intent[] = [];
    for (const item of this.pending.values()) {
      if (item.retry && !this.sent.has(item.key)) ready.set(item.origin,item);
      else unknown.push(item);
    }
    return {ready,unknown};
  }
}
