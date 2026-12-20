// A backend's HTTP answer as the desktop reads it, kept apart from Electron so it can be tested on its own.

import { record, text } from './state.js';

/** The backend answered with an HTTP error: its `error` (or the status) as the message, the status kept. */
export class BackendHttpError extends Error {
  public constructor(public readonly status: number, message: string) { super(message); }
}

/** The JSON of an answer, or a BackendHttpError with the message the window has always shown. */
export async function readAnswer(response: Response): Promise<unknown> {
  const result: unknown = await response.json();
  if (!response.ok) throw new BackendHttpError(response.status, text(record(result).error) || 'Backend returned HTTP ' + response.status);
  return result;
}

/**
 * A call whose HTTP failure comes back as data: across Electron's IPC and contextBridge only an error's message survives,
 * so a window that needs the status (领航 telling "the backend has no such endpoint" from a passing failure) asks this way.
 * Anything that is not an HTTP answer (network, timeout, a body that is not JSON) is thrown as before.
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
