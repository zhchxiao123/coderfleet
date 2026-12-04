// 随 App 带的 skill: a pinned copy of third-party agent skills (template/skills/<set>/<name>/SKILL.md, each set with its
// LICENSE and a VERSION) put into an account's own skills directory before a turn of its runs. That directory is the
// account's CLI config in the container (~/.claude/skills, ~/.codex/skills, ~/.grok/skills, ~/.gemini/config/skills), so the agent finds them as its own.
//
// The backend never knows a skill by name: the 打法 files (playbooks.ts) say which to call, and keep their own steps
// for when one is not there. So this whole layer can be switched off (the BUNDLED_SKILLS setting) or dropped.
//
// What is not ours is never touched: a directory of the same name without our mark stays as it is, and an account that
// installed the same set as a plugin of its own gets nothing (it would have every skill twice).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Account types whose CLI reads skills from its config directory, and where in it (Antigravity: its global customization root). */
export const SKILL_DIRECTORIES: Readonly<Record<string, string>> = { claude: 'skills', codex: 'skills', grok: 'skills', antigravity: 'config/skills' };
/** In each directory we put there: the set and version it came from. */
const MARK = '.coderfleet';

const read = (path: string): string => { try { return readFileSync(path, 'utf8').trim(); } catch { return ''; } };
const directories = (path: string): string[] => { try { return readdirSync(path, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name).sort(); } catch { return []; } };

/** Whether the account installed this set itself as a plugin (its CLI then has the skills already). */
function ownPlugin(accountDirectory: string, set: string): boolean {
  return read(join(accountDirectory, 'plugins', 'installed_plugins.json')).includes(set + '-skills');
}

/**
 * Puts every set's skills into the account's `skills/` (host path of its config directory), or with `on` false takes
 * out the ones put there before. Returns what was written, removed and left alone, for the log and the tests.
 */
export function syncSkills(source: string, accountDirectory: string, on: boolean, directory = 'skills'): { written: string[]; removed: string[]; kept: string[] } {
  const target = join(accountDirectory, directory);
  const written: string[] = []; const removed: string[] = []; const kept: string[] = [];
  const wanted = new Map<string, { from: string; mark: string }>();
  if (on) {
    for (const set of directories(source)) {
      if (ownPlugin(accountDirectory, set)) continue;
      const version = read(join(source, set, 'VERSION'));
      for (const name of directories(join(source, set))) {
        if (existsSync(join(source, set, name, 'SKILL.md'))) wanted.set(name, { from: join(source, set, name), mark: set + ' ' + version });
      }
    }
  }
  // Ours from before that are no longer wanted (switched off, dropped from the set, or the account now has the plugin).
  for (const name of directories(target)) {
    if (!wanted.has(name) && existsSync(join(target, name, MARK))) { rmSync(join(target, name), { recursive: true, force: true }); removed.push(name); }
  }
  for (const [name, { from, mark }] of wanted) {
    const directory = join(target, name);
    if (existsSync(directory)) {
      const mine = existsSync(join(directory, MARK));
      // Someone else's skill of that name, or ours at this version already.
      if (!mine || read(join(directory, MARK)) === mark) { if (!mine) kept.push(name); continue; }
      rmSync(directory, { recursive: true, force: true });
    }
    mkdirSync(target, { recursive: true });
    cpSync(from, directory, { recursive: true });
    writeFileSync(join(directory, MARK), mark + '\n');
    written.push(name);
  }
  return { written, removed, kept };
}
