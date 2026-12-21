import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { record, text, message, type RecordValue } from './state.js';
import { Uncertain } from './execution.js';

// The Linux bundle contains dist/vendor only. Use the same copy in the desktop build.
export interface Socket extends EventEmitter {
  readyState: number;
  bufferedAmount: number;
  send(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping(): void;
}
const ws = createRequire(import.meta.url)('./vendor/ws') as {
  new (url: string, options: RecordValue): Socket;
  WebSocketServer: new (options: RecordValue) => {
    handleUpgrade(r: IncomingMessage, s: Duplex, h: Buffer, done: (socket: Socket) => void): void;
  };
};
export const PROTOCOL = 1;
const limits = { perMessageDeflate: false, maxPayload: 1024 * 1024 };
export const acceptor = () => new ws.WebSocketServer({ ...limits, noServer: true });
export const connect = (address: string, token: string) =>
  new ws(address, { ...limits, handshakeTimeout: 10000, headers: { authorization: 'Bearer ' + token } });
export function endpoint(value: string): URL {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
  )
    throw new Error('执行机需要 HTTPS 地址，只有回环隧道可以使用 HTTP');
  url.pathname = url.pathname.replace(/\/+$/, '') + '/v1/hosts/';
  return url;
}

export class SiteError extends Error {
  constructor(
    message: string,
    readonly status = 409,
    readonly code = 'SITE_UNAVAILABLE'
  ) {
    super(message);
  }
}

// Framing is independent of worker log offsets. Reassembly is scoped to one
// connection and one request, with a bounded number of in-flight chunks.
const MAX = 80 * 1024 * 1024;
const FRAME = 256 * 1024;
const urgent = (op: string) => ['control', 'stop', 'helperDecide'].includes(op);
export class Channel {
  private readonly pending = new Map<string, { done: (x: unknown) => void; fail: (error: Error) => void }>();
  private readonly fragments = new Map<string, Buffer[]>();
  private size = 0;
  private last = Date.now();
  private closed = false;
  private readonly timer: NodeJS.Timeout;
  constructor(
    readonly socket: Socket,
    readonly session: string,
    private readonly handle?: (op: string, input: RecordValue) => Promise<unknown>
  ) {
    const alive = () => {
      this.last = Date.now();
    };
    this.timer = setInterval(() => {
      if (Date.now() - this.last > 30000) this.close();
      else if (socket.readyState === 1) socket.ping();
    }, 10000);
    this.timer.unref();
    socket.on('pong', alive);
    socket.on('message', (data: Buffer) => {
      alive();
      try {
        this.receive(data);
      } catch {
        this.close();
      }
    });
    socket.on('error', () => this.close());
    socket.once('close', () => this.close());
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    for (const p of this.pending.values()) p.fail(new Uncertain('执行机连接中断，操作结果待核对'));
    this.pending.clear();
    this.fragments.clear();
    this.socket.terminate();
  }
  private async send(id: string, payload: RecordValue, priority = false) {
    const bytes = Buffer.from(JSON.stringify({ ...payload, session: this.session, id }));
    if (bytes.length > MAX) throw new SiteError('响应过大，请分块读取');
    for (let i = 0; i < bytes.length; i += FRAME) {
      // Keep one frame of socket capacity free for control traffic, including its replies.
      while (!this.closed && this.socket.bufferedAmount > (priority ? 4 : 3) * FRAME) await new Promise((r) => setTimeout(r, 5));
      if (this.closed) throw new Uncertain('连接中断');
      this.socket.send(Buffer.concat([Buffer.from(id + (i + FRAME >= bytes.length ? '!' : '+')), bytes.subarray(i, i + FRAME)]));
      if (bytes.length > FRAME) await new Promise((r) => setImmediate(r));
    }
  }
  private receive(data: Buffer) {
    const id = data.subarray(0, 36).toString();
    if (!/^[a-f0-9-]{36}$/.test(id) || data.length < 38 || data.length > FRAME + 37 || (data[36] !== 43 && data[36] !== 33))
      throw new Error('Bad frame');
    const parts = this.fragments.get(id) ?? [];
    if (parts.length >= MAX / FRAME || (data[36] === 43 && data.length !== FRAME + 37)) throw new Error('Bad fragment');
    parts.push(data.subarray(37));
    this.size += data.length - 37;
    if (this.size > MAX * 2 || this.fragments.size > 128) throw new Error('Frame limit');
    if (data[36] === 43) {
      this.fragments.set(id, parts);
      return;
    }
    this.fragments.delete(id);
    const bytes = Buffer.concat(parts);
    this.size -= bytes.length;
    const packet = record(JSON.parse(bytes.toString()));
    if (packet.session !== this.session || packet.id !== id) throw new Error('Wrong session');
    if (!this.handle) {
      const p = this.pending.get(id);
      if (!p) return;
      if (packet.error)
        p.fail(packet.uncertain ? new Uncertain(text(packet.error)) : new SiteError(text(packet.error), Number(packet.status) || 409));
      else p.done(packet.result);
      return;
    }
    const priority = urgent(text(packet.op));
    if (!Number.isFinite(packet.expires) || Number(packet.expires) < Date.now()) {
      void this.send(id, { error: '操作已过期' }).catch(() => this.close());
      return;
    }
    void this.handle(text(packet.op), record(packet.input))
      .then((result) => this.send(id, { result }, priority))
      .catch((error) =>
        this.send(id, { error: message(error), status: record(error).status, uncertain: error instanceof Uncertain }, priority).catch(() =>
          this.close()
        )
      );
  }
  call<T>(op: string, input: RecordValue = {}, timeout = 30000): Promise<T> {
    if (this.closed) throw new SiteError('执行机离线');
    if (this.pending.size >= (urgent(op) ? 128 : 120)) throw new SiteError('执行机当前繁忙');
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const clear = () => {
        clearTimeout(timer);
        this.pending.delete(id);
      };
      const timer = setTimeout(() => {
        clear();
        reject(new Uncertain('等待执行机超时，操作结果待核对'));
      }, timeout);
      this.pending.set(id, {
        done: (x) => {
          clear();
          resolve(x as T);
        },
        fail: (error) => {
          clear();
          reject(error);
        },
      });
      this.send(id, { op, input, expires: Date.now() + timeout }, urgent(op)).catch((error) => {
        clear();
        reject(error);
      });
    });
  }
}
