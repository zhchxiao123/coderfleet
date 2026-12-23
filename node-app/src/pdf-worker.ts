import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { crc32, deflateSync } from 'node:zlib';
import type { PDFiumLibrary as Library } from '@hyzyla/pdfium';

// PNG with one unfiltered RGBA scanline per row. No native image dependency.
function png(width: number, height: number, data: Uint8Array): string {
  function chunk(type: string, bytes: Buffer) {
    const out = Buffer.alloc(12 + bytes.length);
    out.writeUInt32BE(bytes.length);
    out.write(type, 4, 'ascii');
    out.set(bytes, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  const stride = 4 * width;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 3 })), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

async function render(bytes: Uint8Array, page: number) {
  const { PDFiumLibrary } = await import(new URL('./vendor/pdfium/index.esm.js', import.meta.url).href) as { PDFiumLibrary: typeof Library };
  const library = await PDFiumLibrary.init({
    // Worker heap limits exclude WASM linear memory. Bound PDFium's allocations too.
    instantiateWasm(imports, ready) {
      const module = new WebAssembly.Module(readFileSync(new URL('./vendor/pdfium/pdfium.wasm', import.meta.url)));
      const env = imports.env!;
      const resize = env.emscripten_resize_heap;
      if (typeof resize !== 'function') throw new Error('Missing PDFium heap hook');
      env.emscripten_resize_heap = (size: number) => {
        if ((size >>> 0) > 192 * 1024 * 1024) throw new Error('PDF memory limit');
        return resize(size);
      };
      ready(new WebAssembly.Instance(module, imports), module);
    },
  });
  const document = await library.loadDocument(bytes);
  const pages = document.getPageCount();
  if (!pages || page > pages) return { error: 'PDF 页码无效或文件已损坏。' };
  const source = document.getPage(page - 1);
  const { originalWidth: w, originalHeight: h } = source.getOriginalSize();
  const scale = 1800 / Math.max(w, h);
  const width = Math.round(w * scale), height = Math.round(h * scale);
  if (!(width >= 1 && height >= 1 && width <= 1800 && height <= 1800)) return { error: 'PDF 页面尺寸异常，无法预览。' };
  const image = await source.render({ width, height });
  return { pages, data: png(width, height, image.data) };
}

// The entire instance (document, page and WASM memory) dies with this worker.
render(workerData.bytes, workerData.page).then(result => parentPort!.postMessage(result), error => {
  const reason = String(error);
  parentPort!.postMessage({ error: /password|security scheme/i.test(reason) ? 'PDF 已加密，无法预览。'
    : /memory limit/.test(reason) ? 'PDF 页面过于复杂，超出预览限制。' : 'PDF 已损坏或格式不受支持，无法预览。' });
});
