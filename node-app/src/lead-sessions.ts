// 领航's kept conversations on disk: lead/sessions/<name>/ holds pi's file of one (lead-engine.ts `session`): `main` (领航's own
// thread), `channel-…` and `task-…`. A task's is put away under lead/sessions/archive/<name>/ once the task is done and no run is
// going on in it, so nothing writes to it any more; a task opened again goes on from it, put back. Only the newest
// `ARCHIVED_KEPT` archived conversations are kept: older ones are deleted, from the archive only.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

/** How many archived conversations are kept. */
export const ARCHIVED_KEPT = 200;

/** The directory (under lead/sessions) of the conversation kept for a task or a channel: its id made safe for a path, and told apart by a hash. */
export const keptName = (kind: string, id: string): string => kind + '-' + id.replace(/[^\w-]/g, '_').slice(0, 60) + '-' + createHash('sha256').update(id).digest('hex').slice(0, 8);

export class KeptSessions {
  private readonly archive: string;
  /** `directory`: lead/sessions. */
  public constructor(private readonly directory: string, private readonly kept = ARCHIVED_KEPT) {
    this.archive = join(directory, 'archive');
  }

  /** Where the conversation kept under `name` is, while it is in use. */
  public path(name: string): string { return join(this.directory, name); }

  public archived(name: string): boolean { return existsSync(join(this.archive, name)); }

  /**
   * Puts the conversation away (nothing when there is none). Its files keep their modes (0600, in a 0700 directory); when it is
   * put away is its time in the archive. Returns the names deleted to keep the archive within its bound.
   */
  public shelve(name: string): string[] {
    const from = this.path(name);
    if (!existsSync(from)) return [];
    mkdirSync(this.archive, { recursive: true, mode: 0o700 });
    const to = join(this.archive, name);
    // (One left there by an earlier archive, when a run made the conversation anew since: the newer one is kept.)
    rmSync(to, { recursive: true, force: true });
    renameSync(from, to);
    const now = new Date();
    utimesSync(to, now, now);
    return this.prune();
  }

  /** Puts an archived conversation back where it is used, unless one is there already. Whether it is there now. */
  public restore(name: string): boolean {
    const to = this.path(name);
    if (existsSync(to)) return true;
    const from = join(this.archive, name);
    if (!existsSync(from)) return false;
    renameSync(from, to);
    return true;
  }

  /** Deletes the oldest archived conversations beyond the bound; their names. */
  public prune(): string[] {
    let names: string[];
    try { names = readdirSync(this.archive); } catch { return []; }
    if (names.length <= this.kept) return [];
    const aged = names.map(name => { try { return { name, at: statSync(join(this.archive, name)).mtimeMs }; } catch { return { name, at: 0 }; } })
      .sort((left, right) => right.at - left.at || left.name.localeCompare(right.name));
    const dropped = aged.slice(this.kept).map(item => item.name);
    for (const name of dropped) rmSync(join(this.archive, name), { recursive: true, force: true });
    return dropped;
  }
}
