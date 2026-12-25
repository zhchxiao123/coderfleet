import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  createReadStream,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import type { WorkspaceProject } from './conf.js';
import { CHUNK } from './execution.js';
import type { Fleet } from './hosts.js';
import { contentDisposition, FileStream, resolveInside, VideoStream } from './files.js';
import { identifier, text, type RecordValue } from './state.js';
import { SiteError } from './host-protocol.js';

export const isUpload = (name: string) => /^[a-f0-9]{16}[-.][\p{L}\p{N}_.-]{0,120}$/u.test(name) && !name.includes('..');

export async function transfer(fleet: Fleet, p: WorkspaceProject, file: string, source: string) {
  const key = randomBytes(16).toString('hex');
  const hash = createHash('sha256');
  let offset = 0;
  for await (const bytes of createReadStream(source, { highWaterMark: CHUNK })) {
    hash.update(bytes);
    await fleet.call(p, 'upload', { file, key, offset, data: bytes.toString('base64') });
    offset += bytes.length;
  }
  await fleet.call(p, 'upload', { file, key, offset, digest: hash.digest('hex') });
  return '/workspace/.coderfleet-uploads/' + file;
}

export class Transfers {
  private uploads = new Map<string, { file: string; tmp: string; offset: number; hash: ReturnType<typeof createHash> }>();
  private downloads = new Map<string, { fd: number; size: number; stamp: number }>();
  close() {
    for (const item of this.uploads.values()) rmSync(item.tmp, { force: true });
    for (const item of this.downloads.values()) closeSync(item.fd);
    this.uploads.clear();
    this.downloads.clear();
  }
  upload(p: WorkspaceProject, input: RecordValue) {
    const key = identifier(input.key),
      name = text(input.file);
    if (!isUpload(name)) throw new SiteError('无效的附件名');
    const dir = join(p.path, '.coderfleet-uploads');
    mkdirSync(dir, { recursive: true });
    if (lstatSync(dir).isSymbolicLink()) throw new SiteError('上传目录不能是链接');
    const file = join(dir, name);
    let state = this.uploads.get(key);
    if (!state && input.offset === 0 && this.uploads.size < 16) {
      const tmp = join(dir, '.' + key + '.part');
      writeFileSync(tmp, '', { flag: 'wx', mode: 0o600 });
      state = { file, tmp, offset: 0, hash: createHash('sha256') };
      this.uploads.set(key, state);
    }
    if (!state || state.file !== file || input.offset !== state.offset) throw new SiteError('附件传输位置不一致');
    if (input.digest) {
      this.uploads.delete(key);
      if (state.hash.digest('hex') !== input.digest || !state.offset) {
        rmSync(state.tmp, { force: true });
        throw new SiteError('附件校验失败');
      }
      renameSync(state.tmp, file);
      return;
    }
    const bytes = Buffer.from(text(input.data), 'base64');
    if (bytes.length > CHUNK || state.offset + bytes.length > 500 * 1024 * 1024) throw new SiteError('附件太大');
    appendFileSync(state.tmp, bytes);
    state.hash.update(bytes);
    state.offset += bytes.length;
  }
  offer(path: string, options?: string | { mime?: string; name?: string; download?: boolean }) {
    if (this.downloads.size >= 32) throw new SiteError('正在传输的文件过多');
    const fd = openSync(path, 'r');
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      closeSync(fd);
      throw new SiteError('不是文件');
    }
    const key = randomBytes(16).toString('hex');
    this.downloads.set(key, { fd, size: stat.size, stamp: stat.mtimeMs });
    const meta = typeof options === 'string' ? { mime: options } : options ?? {};
    return { streamKey: key, size: stat.size, ...(meta.mime ? { mime: meta.mime } : {}), ...(meta.name ? { name: meta.name } : {}), ...(meta.download ? { download: true } : {}) };
  }
  result(item: unknown) {
    if (item instanceof VideoStream) return this.offer(item.target, { mime: item.mime });
    if (item instanceof FileStream) return this.offer(item.target, { name: item.name, download: true });
    return item;
  }
  read(input: RecordValue) {
    const key = identifier(input.key);
    const state = this.downloads.get(key);
    if (!state) throw new SiteError('文件已关闭');
    if (input.close) {
      closeSync(state.fd);
      this.downloads.delete(key);
      return;
    }
    const stat = fstatSync(state.fd);
    if (stat.size !== state.size || stat.mtimeMs !== state.stamp) throw new SiteError('传输期间文件已变更');
    const offset = Number(input.offset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= state.size) throw new SiteError('文件位置错误');
    const buffer = Buffer.alloc(Math.min(CHUNK, state.size - offset));
    const size = readSync(state.fd, buffer, 0, buffer.length, offset);
    if (size !== buffer.length) throw new SiteError('文件读取不完整');
    return { data: buffer.toString('base64'), offset, digest: createHash('sha256').update(buffer).digest('hex') };
  }
  evidence(p: WorkspaceProject, input: RecordValue) {
    const root = resolveInside(p.path, '.coderfleet-work/' + identifier(input.job)).target;
    const path = text(input.path);
    const target = resolveInside(root, path).target;
    if (lstatSync(join(root, path)).isSymbolicLink()) throw new SiteError('不归档链接');
    return this.offer(target);
  }
}

export interface Download {
  streamKey: string;
  size: number;
  mime?: string;
  name?: string;
  download?: boolean;
}

/** Streams a remote execution host's offered file directly to the HTTP response (no local temp copy or size cap). */
export async function streamRemote(fleet: Fleet, id: string, download: Download, response: ServerResponse): Promise<void> {
  const { streamKey: key, size } = download;
  let closed = false;
  const onClose = () => { closed = true; };
  response.once('close', onClose);
  try {
    if (!Number.isSafeInteger(size) || size < 0) throw new SiteError('文件大小异常');
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Disposition', contentDisposition(download.name || 'download'));
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size });
    if (!size) { response.end(); return; }
    for (let offset = 0; offset < size && !closed && !response.destroyed; ) {
      const chunk = await fleet.read(id, { key, offset });
      if (closed || response.destroyed) break;
      const bytes = Buffer.from(chunk.data, 'base64');
      if (chunk.offset !== offset || createHash('sha256').update(bytes).digest('hex') !== chunk.digest)
        throw new SiteError('文件块校验失败');
      if (!bytes.length || offset + bytes.length > size) throw new SiteError('文件传输中断');
      if (!response.write(bytes)) {
        await new Promise<void>(resolve => {
          const done = () => { response.off('drain', done); response.off('close', done); response.off('error', done); resolve(); };
          response.once('drain', done);
          response.once('close', done);
          response.once('error', done);
        });
      }
      offset += bytes.length;
    }
    if (!closed && !response.destroyed) response.end();
  } catch (error) {
    if (!response.headersSent) throw error;
    response.destroy();
  } finally {
    response.off('close', onClose);
    await fleet.read(id, { key, close: true }).catch(() => {});
  }
}

export async function receive(fleet: Fleet, id: string, download: Download, file: string, max: number) {
  const { streamKey: key, size } = download;
  try {
    if (!Number.isSafeInteger(size) || size < 0 || size > max) throw new SiteError('文件太大');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '', { mode: 0o600, flag: 'wx' });
    for (let offset = 0; offset < size; ) {
      const chunk = await fleet.read(id, { key, offset });
      const bytes = Buffer.from(chunk.data, 'base64');
      if (chunk.offset !== offset || createHash('sha256').update(bytes).digest('hex') !== chunk.digest)
        throw new SiteError('文件块校验失败');
      if (!bytes.length || offset + bytes.length > size) throw new SiteError('文件传输中断');
      appendFileSync(file, bytes);
      offset += bytes.length;
    }
  } finally {
    await fleet.read(id, { key, close: true }).catch(() => {});
  }
}
