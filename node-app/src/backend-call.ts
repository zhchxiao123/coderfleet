// A backend's HTTP answer as the desktop reads it, kept apart from Electron so it can be tested on its own.

import { record, text } from './state.js';

/** The backend answered with an HTTP error: its `error` (or the status) as the message, the status kept. */
export class BackendHttpError extends Error {
  public constructor(public readonly status: number, message: string) { super(message); }
}

/** A proxy may return an empty body or an error page even after a write reached the backend. */
export async function readAnswer(response: Response, method = 'GET'): Promise<unknown> {
  let result: unknown;
  try { result = await response.json(); }
  catch (error) {
    // Keep network failures intact for LinkedAddresses. Never display fragments of a malformed reply.
    if (!(error instanceof SyntaxError)) throw error;
    const message = '后端返回的内容为空或格式异常（HTTP ' + response.status + '）'
      + (method === 'GET' ? '' : '，请先确认操作结果再重试。');
    if (!response.ok) throw new BackendHttpError(response.status, message);
    throw new Error(message);
  }
  if (!response.ok) throw new BackendHttpError(response.status, text(record(result).error) || 'Backend returned HTTP ' + response.status);
  return result;
}

/**
 * A call whose HTTP failure comes back as data: across Electron's IPC and contextBridge only an error's message survives,
 * so a window that needs the status (领航 telling "the backend has no such endpoint" from a passing failure) asks this way.
 * Network errors, timeouts and unreadable success replies are thrown as before.
 */
export type CallAnswer = { ok: true; data: unknown } | { ok: false; status: number; error: string };
export async function answerOf(run: () => Promise<unknown>): Promise<CallAnswer> {
  try { return { ok: true, data: await run() }; }
  catch (error) {
    if (error instanceof BackendHttpError) return { ok: false, status: error.status, error: error.message };
    throw error;
  }
}

/**
 * Whether the window may send this call to a backend (the backend authorizes and validates it further): a versioned API
 * path with no `..` in it; in the query what URLSearchParams and encodeURIComponent write (a space as `+`, `*` as is)
 * and raw `/`, and `..` only inside a word (a search for "a..b"), never as a path segment (`?path=../x`).
 */
export function apiPathAllowed(method: string, path: string): boolean {
  if (method === 'PATCH') return /^\/v1\/hosts\/[\w-]+$/.test(path);
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return false;
  const at = path.indexOf('?');
  const route = at < 0 ? path : path.slice(0, at), query = at < 0 ? '' : path.slice(at + 1);
  return /^\/v1\/[\w./%-]*$/.test(route) && !route.includes('..')
    && /^[\w./?=&%+*~!'()-]*$/.test(query) && !/(^|[/=&?])\.\.([/&]|$)/.test(query);
}

/** A video element may request only the streaming form of a file the UI could preview. */
export function videoPath(preview: string): string | undefined {
  const path = '/v1/' + preview;
  if (!apiPathAllowed('GET', path)) return undefined;
  if (/^projects\/[\w.-]+\/files\/preview\?path=[^&]+$/.test(preview)) return path + '&preview=video';
  if (/^(?:lead|projects\/[\w.-]+)\/uploads\/[a-f0-9]{16}[-.][\w.%-]*\?preview=1$/.test(preview)) return path.slice(0, -1) + 'video';
  return undefined;
}

/** A file download may request only the streaming form of the six file-read routes. */
export function downloadPath(route: string): string | undefined {
  const clean = route.replace(/^\/v1\//, '');
  const path = '/v1/' + clean;
  if (!apiPathAllowed('GET', path)) return undefined;
  const allowed = /^projects\/[\w.-]+\/files\/raw\?path=[^&]+(?:&download=1)?$/.test(clean)
    || /^turns\/[\w-]+\/files\?path=[^&]+(?:&download=1)?$/.test(clean)
    || /^(?:lead|projects\/[\w.-]+)\/uploads\/[a-f0-9]{16}(?:[-.%][\w.%-]*)?(?:\?download=1)?$/i.test(clean)
    || /^lead\/(?:files|archive)\?path=[^&]+(?:&(?:raw|download)=1)*$/.test(clean);
  if (!allowed) return undefined;
  if (/(?:[?&])download=1(?:&|$)/.test(path)) return path;
  return path + (path.includes('?') ? '&' : '?') + 'download=1';
}
