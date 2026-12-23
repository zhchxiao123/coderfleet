// A single-use worker keeps parsing and compression off the backend event loop.
// Only the bytes already checked by previewFile cross the worker boundary.
import { Worker } from 'node:worker_threads';

let active = 0;
type Page = { pages: number; data: string } | { error: string };

export class PdfFile {
  readonly kind = 'pdf';
  readonly #bytes: Uint8Array<ArrayBuffer>;
  constructor(readonly name: string, readonly size: number, bytes: Uint8Array<ArrayBuffer>) {
    this.#bytes = bytes;
  }

  async render(requested: string | null) {
    const page = requested === null ? 1 : Number(requested);
    const meta = { kind: this.kind, name: this.name, size: this.size, mime: 'image/png', page };
    if (!Number.isSafeInteger(page) || page < 1) return { ...meta, error: 'PDF 页码无效。' };
    if (active >= 2) return { ...meta, error: '正在预览其他 PDF，请稍后重试。' };
    let worker: Worker | undefined;
    active++;
    try {
      const bytes = this.#bytes;
      worker = new Worker(new URL('./pdf-worker.js', import.meta.url), {
        workerData: { bytes, page }, transferList: [bytes.buffer],
        resourceLimits: { maxOldGenerationSizeMb: 96 },
      });
      const task = worker;
      const result = await new Promise<Page>((resolve, reject) => {
        const timeout = setTimeout(() => resolve({ error: 'PDF 渲染超时，请下载后查看。' }), 12_000);
        task.once('message', resolve);
        task.once('error', reject);
        task.once('exit', () => { clearTimeout(timeout); reject(new Error('PDF worker exited')); });
      });
      return { ...meta, ...result };
    } catch {
      return { ...meta, error: 'PDF 预览失败，请下载后查看。' };
    } finally {
      await worker?.terminate();
      active--;
    }
  }
}
