// Browsing a project's files from the App (the Python Web UI's 文件 panel):
// one directory level at a time, a read-only preview, and the raw file
// for saving. Every path stays inside the project directory, symlinks included.
import { PdfFile } from './pdf.js';
import type { ServerResponse } from 'node:http';
import { closeSync, createReadStream, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, join, relative, sep } from 'node:path';

export class FileAccessError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface FileEntry { name: string; path: string; isDir: boolean; size: number | null; modified: number | null }

/** Like the Python service (_FILES_SKIP), plus CoderFleet's own worker directory. */
const SKIP = new Set(['.coderfleet-tasks', '.git', '__pycache__', 'node_modules', '.DS_Store', '.mypy_cache', '.ruff_cache']);
const IMAGES: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
};
const VIDEOS: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.ogv': 'video/ogg', '.mkv': 'video/x-matroska', '.3gp': 'video/3gpp',
};
const TEXT_LIMIT = 512 * 1024;
const PDF_LIMIT = 20 * 1024 * 1024;
const HTML_LIMIT = 10 * 1024 * 1024;
const RAW_LIMIT = 50 * 1024 * 1024;

/** The real path of `rel` under `root`; rejects anything that leaves it. */
export function resolveInside(root: string, rel: string): { base: string; target: string } {
  let base: string;
  try { base = realpathSync(root); } catch { throw new FileAccessError(404, '项目目录不存在'); }
  if (rel.includes('\0')) throw new FileAccessError(400, '路径不合法');
  let target: string;
  try { target = realpathSync(join(base, rel)); } catch { throw new FileAccessError(404, '文件不存在'); }
  if (target !== base && !target.startsWith(base + sep)) throw new FileAccessError(403, '路径不合法');
  return { base, target };
}

export function listFiles(root: string, rel = ''): FileEntry[] {
  const { base, target } = resolveInside(root, rel);
  if (!statSync(target).isDirectory()) throw new FileAccessError(400, '不是目录');
  const entries: FileEntry[] = [];
  let names: string[] = [];
  try { names = readdirSync(target); } catch { return entries; }
  for (const name of names) {
    if (SKIP.has(name)) continue;
    const full = join(target, name);
    try {
      // A symlink is listed by what it points to, and only when that stays inside.
      const link = lstatSync(full).isSymbolicLink();
      const real = link ? realpathSync(full) : full;
      if (link && real !== base && !real.startsWith(base + sep)) continue;
      const stat = statSync(real);
      entries.push({ name, path: relative(base, full).split(sep).join('/'), isDir: stat.isDirectory(), size: stat.isDirectory() ? null : stat.size, modified: stat.mtimeMs });
    } catch { /* vanished or unreadable */ }
  }
  return entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

export type Preview =
  | PdfFile
  | { kind: 'text'; name: string; size: number; content: string; truncated: boolean }
  | { kind: 'image'; name: string; size: number; mime: string; data: string }
  | { kind: 'video'; name: string; size: number; mime: string }
  | { kind: 'binary'; name: string; size: number };

// Native players request a single byte range, including open-ended and suffix ranges when seeking.
function videoRange(range: string, size: number): [number, number] | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!match) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? [start, end] : undefined;
}

/** A response body, never JSON. Only constructed after the same path and access checks as a preview. */
export class VideoStream {
  constructor(readonly target: string, readonly size: number, readonly mime: string) {}

  send(response: ServerResponse, range?: string): void {
    const span = range === undefined ? [0, this.size - 1] as const : videoRange(range, this.size);
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (!span) {
      response.writeHead(416, { 'Content-Range': 'bytes */' + this.size }).end();
      return;
    }
    const [start, end] = span;
    if (range !== undefined) response.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + this.size);
    response.writeHead(range === undefined ? 200 : 206, { 'Content-Type': this.mime, 'Content-Length': end - start + 1 });
    if (!this.size) { response.end(); return; }
    const stream = createReadStream(this.target, { start, end });
    response.once('close', () => stream.destroy());
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  }
}

/** Safe RFC 5987 + ASCII fallback Content-Disposition header value for a file download. */
export function contentDisposition(name: string): string {
  const clean = basename(name).replace(/[\r\n\0]/g, '') || 'download';
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download';
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** A streamed binary file download (no 50 MB cap), constructed only after path and access checks. */
export class FileStream {
  constructor(readonly target: string, readonly size: number, readonly name: string) {}

  send(response: ServerResponse): void {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Disposition', contentDisposition(this.name));
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': this.size });
    if (!this.size) { response.end(); return; }
    const stream = createReadStream(this.target);
    response.once('close', () => stream.destroy());
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  }
}

// Read no more than the checked length, even if the file grows after stat.
function pdfFile(target: string, name: string, size: number): PdfFile {
  if (size > PDF_LIMIT) throw new FileAccessError(413, 'PDF 超过 20 MB，无法预览，可下载后查看');
  const bytes = new Uint8Array(size);
  const fd = openSync(target, 'r');
  try {
    let offset = 0;
    while (offset < size) {
      const count = readSync(fd, bytes, offset, size - offset, offset);
      if (!count) throw new FileAccessError(400, 'PDF 读取不完整，请重试');
      offset += count;
    }
  } finally { closeSync(fd); }
  return new PdfFile(name, size, bytes);
}

/** A PDF for page rendering, video metadata (or its stream), text (first 512 KB, or complete HTML up to 10 MB), an image, or an unrecognized binary. */
export function previewFile(root: string, rel: string, stream = false): Preview | VideoStream {
  const { target } = resolveInside(root, rel);
  const stat = statSync(target);
  if (!stat.isFile()) throw new FileAccessError(400, '不是文件');
  const name = basename(target);
  const extension = extname(name).toLowerCase();
  const video = VIDEOS[extension];
  if (video) return stream ? new VideoStream(target, stat.size, video) : { kind: 'video', name, size: stat.size, mime: video };
  if (stream) throw new FileAccessError(415, '不支持这种视频格式');
  if (extension === '.pdf' || /\.pdf$/i.test(rel)) return pdfFile(target, name, stat.size);
  const mime = IMAGES[extension];
  if (mime && stat.size <= 20 * 1024 * 1024) return { kind: 'image', name, size: stat.size, mime, data: readFileSync(target).toString('base64') };
  // A partial HTML document is source only. Keep that fallback small, even for a huge file.
  const limit = /\.html?$/i.test(name) && stat.size <= HTML_LIMIT ? HTML_LIMIT : TEXT_LIMIT;
  const head = Buffer.alloc(Math.min(stat.size, limit));
  const fd = openSync(target, 'r');
  try { readSync(fd, head, 0, head.length, 0); } finally { closeSync(fd); }
  // Some uploads have no extension. Check the signature before the text/binary heuristic.
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return pdfFile(target, name, stat.size);
  if (head.subarray(0, 1024).includes(0)) return { kind: 'binary', name, size: stat.size };
  return { kind: 'text', name, size: stat.size, content: head.toString('utf8'), truncated: stat.size > limit };
}

/** The whole file as a binary stream (no 50 MB limit), for downloading with progress. */
export function downloadFile(root: string, rel: string, displayName?: string): FileStream {
  const { target } = resolveInside(root, rel);
  const stat = statSync(target);
  if (!stat.isFile()) throw new FileAccessError(400, '不是文件');
  return new FileStream(target, stat.size, displayName || basename(target));
}

/** The whole file (up to 50 MB), as base64 JSON for legacy callers and thumbnails. */
export function rawFile(root: string, rel: string): { name: string; size: number; data: string } {
  const { target } = resolveInside(root, rel);
  const stat = statSync(target);
  if (!stat.isFile()) throw new FileAccessError(400, '不是文件');
  if (stat.size > RAW_LIMIT) throw new FileAccessError(413, '文件超过 50 MB，请在项目目录里直接打开');
  return { name: basename(target), size: stat.size, data: readFileSync(target).toString('base64') };
}

/** A path as an agent names it (/workspace/a.txt, ./a.txt), relative to the project. */
export const sentPath = (raw: string): string => raw.trim().replace(/^\/workspace\//, '').replace(/^\.\//, '');

/**
 * The files an answer offers: its <!-- CF_SEND: path --> markers, relative to the
 * project. A marker quoted in code is text, not a file (as the App shows it).
 */
export function sentFiles(answer: string): string[] {
  const code = [...answer.matchAll(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g)].map(match => [match.index, match.index + match[0].length] as const);
  return [...answer.matchAll(/<!--\s*CF_SEND:\s*([^>]+?)\s*-->/g)]
    .filter(match => !code.some(([start, end]) => match.index >= start && match.index < end))
    .map(match => sentPath(match[1] as string));
}

/** A file an answer offered, for the phone or desktop to save whole, stream (`download`), or (`preview`) show as the file panel does: only what `sentFiles` names. */
export function sentFile(root: string, answer: string, raw: string, mode: boolean | 'video' | 'download' = false): Preview | VideoStream | FileStream | { name: string; size: number; data: string } {
  const path = sentPath(raw);
  if (!path || !sentFiles(answer).includes(path)) throw new FileAccessError(404, '这轮回答没有发送这个文件');
  if (mode === 'download') return downloadFile(root, path);
  return mode ? previewFile(root, path, mode === 'video') : rawFile(root, path);
}
