import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, identifier, record, text } from './state.js';
import { Uncertain } from './execution.js';
import type { Lifecycle } from './lifecycle.js';

export interface Receipt {
  id: string;
  status: 'unknown' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  operation?: string;
}

// Never persist request bodies, query strings, command output or error messages.
// The lifecycle may finish after the socket closes, or before the handler returns.
export class ManagementReceipts {
  constructor(
    private readonly directory: string,
    private readonly lifecycle: Lifecycle
  ) {
    lifecycle.onFinished = ({ id, status }) => {
      try {
        atomicJSON(this.file('result', id), { status });
      } catch {
        // Missing evidence must keep the request unresolved after restart.
        console.error('无法保存执行机管理结果', id);
      }
    };
  }

  private file(prefix: string, id: string) {
    return join(this.directory, prefix + '-' + identifier(id) + '.json');
  }

  async run(id: string, action: () => Promise<unknown>) {
    const path = this.file('request', id);
    if (existsSync(path)) throw new Uncertain('管理请求已登记，请查询原请求');
    atomicJSON(path, { id, status: 'unknown' }, true);
    let result;
    try {
      result = await action();
    } catch (error) {
      if (!(error instanceof Uncertain)) atomicJSON(path, { id, status: 'failed' });
      throw error;
    }
    const value = record(result);
    const operation = text(record(value.operation).id ?? value.id);
    try {
      atomicJSON(path, this.lifecycle.operation(operation) ? { id, operation, status: 'running' } : { id, status: 'succeeded' });
    } catch {
      throw new Uncertain('管理结果未能保存，请核对现场');
    }
    return result;
  }

  lookup(ids: unknown): Receipt[] {
    if (!Array.isArray(ids)) return [];
    return ids.map((id) => {
      const path = this.file('request', identifier(id));
      if (!existsSync(path)) return { id, status: 'unknown' };
      const receipt: Receipt = JSON.parse(readFileSync(path, 'utf8'));
      if (receipt.operation) {
        const result = this.file('result', receipt.operation);
        receipt.status =
          this.lifecycle.operation(receipt.operation)?.status ??
          (existsSync(result) ? JSON.parse(readFileSync(result, 'utf8')).status : 'unknown');
      }
      return receipt;
    });
  }
}
