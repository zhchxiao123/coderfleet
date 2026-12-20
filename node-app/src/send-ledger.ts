import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, record, text, type RecordValue } from './state.js';
import { SiteError } from './host-protocol.js';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// A lost HTTP reply must not start another worker, enqueue another follow-up or
// inject the same message twice. Persist references only. An interrupted write
// stays uncertain until reconciled, never implicitly resubmitted.
export class SendLedger {
  private readonly context = new AsyncLocalStorage<{ file: string; digest: string; sendId: string; recorded?: boolean }>();
  // Called synchronously once the durable object exists, before awaiting a
  // remote launch. Recovery can now return the original turn even if HTTP dies.
  record(id: string, delivered?: string) {
    const request = this.context.getStore();
    if (!request || request.recorded) return;
    const { file, digest, sendId } = request;
    atomicJSON(file, { digest, sendId, state: 'done', id, delivered });
    request.recorded = true;
  }
  commandId() {
    const request = this.context.getStore();
    if (request) return hash([request.file, request.sendId]).slice(0, 32);
  }
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly state: string) {}

  private path(device: string, id: string) {
    if (!/^[\w-]{8,128}$/.test(id)) throw new SiteError('发送编号无效', 400);
    return join(this.state, 'sends', hash([device, id]) + '.json');
  }
  get(device: string, id: string): RecordValue {
    const file = this.path(device, id);
    if (!existsSync(file)) throw new SiteError('未找到发送记录', 404);
    const { digest: _, ...result } = record(JSON.parse(readFileSync(file, 'utf8')));
    return result;
  }
  async send(device: string, path: string, input: RecordValue, run: () => Promise<unknown>, replay: (receipt: RecordValue) => unknown) {
    if (input.sendId === undefined) return run();
    const id = text(input.sendId),
      file = this.path(device, id);
    const digest = hash([path, Object.entries(input).sort(([a], [b]) => a.localeCompare(b))]);
    mkdirSync(join(this.state, 'sends'), { recursive: true, mode: 0o700 });
    if (existsSync(file)) {
      const receipt = record(JSON.parse(readFileSync(file, 'utf8')));
      if (receipt.digest !== digest) throw new SiteError('发送编号已用于其他内容', 409, 'SEND_CONFLICT');
      const active = this.pending.get(file);
      if (active) return active;
      if (receipt.state !== 'done') throw new SiteError('发送结果待核对，请查看 sends/' + id, 409, 'UNCERTAIN');
      return replay(receipt);
    }
    atomicJSON(file, { digest, state: 'pending', sendId: id }, true);
    const request = { file, digest, sendId: id, recorded: false };
    const work = Promise.resolve()
      .then(() => this.context.run(request, run))
      .then(
        (value) => {
          if (request.recorded) return value;
          const result = record(value);
          atomicJSON(file, {
            digest,
            state: 'done',
            sendId: id,
            delivered: result.delivered,
            id: result.id ?? record(result.turn).id ?? record(result.followUp).id,
          });
          return value;
        },
        (error) => {
          // Only re-open a request rejected before dispatch.
          if (!request.recorded && error.status >= 400 && error.status < 500 && error.code !== 'UNCERTAIN') unlinkSync(file);
          throw error;
        }
      )
      .finally(() => this.pending.delete(file));
    this.pending.set(file, work);
    return work;
  }
}
