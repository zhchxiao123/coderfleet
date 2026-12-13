// Migration only. The old installer wrote a .coderfleet marker. Preserve those
// directories (including local edits) outside the CLI's skills search path.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export function retireBundledSkills(account: string, type: string): void {
  if (!['claude', 'codex', 'grok', 'antigravity'].includes(type)) return;
  const root = type === 'antigravity' ? join(account, 'config') : account;
  const source = join(root, 'skills');
  const backup = join(root, 'retired-coderfleet-skills');
  if (!existsSync(source) || !lstatSync(source).isDirectory() || (existsSync(backup) && !lstatSync(backup).isDirectory())) return;
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(source, entry.name);
    const mark = join(path, '.coderfleet');
    const dest = join(backup, entry.name);
    if (existsSync(dest) || !existsSync(mark) || !lstatSync(mark).isFile()) continue;
    if (!readFileSync(mark, 'utf8').startsWith('mattpocock ')) continue;
    mkdirSync(backup, { recursive: true, mode: 0o700 });
    renameSync(path, dest);
  }
}
