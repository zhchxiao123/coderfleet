// Streamed file download to disk with progress, speed, idle timeout, cancellation, and legacy JSON fallback.
// Kept apart from Electron so it can be unit-tested directly.
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { BackendHttpError } from './backend-call.js';
import { record, text } from './state.js';

export interface DownloadProgress {
  readonly received: number;
  readonly total: number | null;
  readonly speed: number;
}

export interface StreamDownloadOptions {
  /** Opens the HTTP response for the download request; receives an AbortSignal that fires on cancel or idle timeout. */
  readonly open: (signal: AbortSignal) => Promise<Response>;
  /** Final destination path on disk. Written via an adjacent temporary part file and atomically renamed on success. */
  readonly targetPath: string;
  /** Caller cancellation signal. */
  readonly signal?: AbortSignal;
  /** Throttled progress callback (bytes received, total bytes if known, smoothed bytes/sec). */
  readonly onProgress?: (progress: DownloadProgress) => void;
  /** Abort if no bytes arrive for this long (default 60s). */
  readonly idleTimeoutMs?: number;
  /** Minimum interval between intermediate progress events (default 100ms). */
  readonly reportIntervalMs?: number;
}

export class DownloadCanceledError extends Error {
  constructor() { super('已取消下载'); }
}

function writeChunk(stream: ReturnType<typeof createWriteStream>, chunk: Uint8Array): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => { stream.off('drain', onDrain); reject(error); };
    const onDrain = () => { stream.off('error', onError); resolve(); };
    stream.once('error', onError);
    if (stream.write(chunk)) {
      stream.off('error', onError);
      resolve();
    } else {
      stream.once('drain', onDrain);
    }
  });
}

function closeStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => { stream.off('finish', onFinish); reject(error); };
    const onFinish = () => { stream.off('error', onError); resolve(); };
    stream.once('error', onError);
    stream.once('finish', onFinish);
    stream.end();
  });
}

/**
 * Streams a file response to `targetPath` via a sibling `.cfpart-*` file, reporting progress and speed.
 * Gracefully handles older backends that ignore `?download=1` and reply with `{ name, data: base64 }` JSON.
 */
export async function streamToFile(options: StreamDownloadOptions): Promise<{ size: number }> {
  const { open, targetPath, signal, onProgress, idleTimeoutMs = 60_000, reportIntervalMs = 100 } = options;
  if (signal?.aborted) throw new DownloadCanceledError();

  const tmpPath = targetPath + '.cfpart-' + randomBytes(6).toString('hex');
  const controller = new AbortController();
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  let writer: ReturnType<typeof createWriteStream> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let rejectAbort: ((error: Error) => void) | undefined;
  const abortedPromise = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
  // Prevent unhandled rejection when abort happens outside an awaited race.
  abortedPromise.catch(() => {});

  const abortNow = () => {
    controller.abort();
    const err = timedOut ? new Error('下载超时，连接长时间没有数据传输') : new DownloadCanceledError();
    rejectAbort?.(err);
    void reader?.cancel().catch(() => {});
  };

  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => { timedOut = true; abortNow(); }, idleTimeoutMs);
    }
  };
  const clearIdle = () => {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
  };
  const onAbort = () => abortNow();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    armIdle();
    const response = await Promise.race([open(controller.signal), abortedPromise]);
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

    // Error response or legacy JSON payload ({ name, size, data: base64 }).
    if (!response.ok || contentType.includes('application/json')) {
      armIdle();
      const rawText = await Promise.race([response.text(), abortedPromise]);
      clearIdle();
      let parsed: unknown;
      try { parsed = JSON.parse(rawText); } catch { parsed = null; }
      if (!response.ok) {
        const errorMessage = text(record(parsed).error) || 'Backend returned HTTP ' + response.status;
        throw new BackendHttpError(response.status, errorMessage);
      }
      const data = text(record(parsed).data);
      if (!data && record(parsed).size !== 0) {
        throw new Error('后端返回的文件内容格式异常');
      }
      const bytes = Buffer.from(data, 'base64');
      await writeFile(tmpPath, bytes);
      onProgress?.({ received: bytes.length, total: bytes.length, speed: 0 });
      await rename(tmpPath, targetPath);
      return { size: bytes.length };
    }

    const headerLen = Number(response.headers.get('content-length'));
    const total = Number.isFinite(headerLen) && headerLen >= 0 && response.headers.get('content-length') !== null ? headerLen : null;

    if (!response.body) {
      await writeFile(tmpPath, Buffer.alloc(0));
      onProgress?.({ received: 0, total: total ?? 0, speed: 0 });
      await rename(tmpPath, targetPath);
      return { size: 0 };
    }

    writer = createWriteStream(tmpPath);
    reader = response.body.getReader();

    let received = 0;
    let lastReportAt = Date.now();
    let sampleAt = lastReportAt;
    let sampleBytes = 0;
    let speed = 0;

    onProgress?.({ received: 0, total, speed: 0 });

    while (true) {
      armIdle();
      const { done, value } = await Promise.race([reader.read(), abortedPromise]);
      if (done) break;
      if (signal?.aborted) throw new DownloadCanceledError();
      if (value && value.byteLength > 0) {
        await writeChunk(writer, value);
        received += value.byteLength;
        const now = Date.now();
        const elapsed = now - sampleAt;
        if (elapsed >= 350) {
          const instant = ((received - sampleBytes) * 1000) / elapsed;
          speed = speed > 0 ? speed * 0.65 + instant * 0.35 : instant;
          sampleAt = now;
          sampleBytes = received;
        }
        if (now - lastReportAt >= reportIntervalMs) {
          lastReportAt = now;
          onProgress?.({ received, total, speed });
        }
      }
    }
    clearIdle();

    if (total !== null && received !== total) {
      throw new Error('下载不完整，请重试');
    }

    await closeStream(writer);
    writer = undefined;
    reader = undefined;

    onProgress?.({ received, total: total ?? received, speed });
    await rename(tmpPath, targetPath);
    return { size: received };
  } catch (error) {
    clearIdle();
    if (reader) void reader.cancel().catch(() => {});
    if (writer) {
      writer.destroy();
      await new Promise<void>(resolve => writer!.once('close', resolve)).catch(() => {});
    }
    await rm(tmpPath, { force: true }).catch(() => {});
    if (signal?.aborted || error instanceof DownloadCanceledError) throw new DownloadCanceledError();
    if (timedOut) throw new Error('下载超时，连接长时间没有数据传输');
    throw error;
  } finally {
    clearIdle();
    signal?.removeEventListener('abort', onAbort);
  }
}
