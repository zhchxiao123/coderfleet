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
