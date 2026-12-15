import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Account } from './conf.js';

export function writeText(path: string, content: string, mode = 0o644): void {
  const temporary = path + '.' + process.pid + '.' + Date.now() + '.tmp';
  writeFileSync(temporary, content, { encoding: 'utf8', mode });
  renameSync(temporary, path);
}

export class WorkspaceError extends Error {}

/** Environment variable names in an env-auth account's file. Values are never returned. */
export function envKeys(account: Account): string[] {
  if (account.auth !== 'env' || !existsSync(account.envFile)) return [];
  return readFileSync(account.envFile, 'utf8').split('\n').flatMap(line => {
    const trimmed = line.trim();
    const index = trimmed.indexOf('=');
    return trimmed && !trimmed.startsWith('#') && index > 0 ? [trimmed.slice(0, index).trim()] : [];
  });
}
