// What 领航 did in each run of the model, kept so the user can see how it got to what the thread
// says: the event, what the model wrote between its tool calls, each call with its input and
// (clipped) output, and the outcome. Thinking is not kept (the model runs without it), nor the
// material it was given.
//
// In the backend's state directory, next to the thread and as private as it:
// lead/runs/<YYYY-MM-DD>.jsonl  one run a line (UTC day it started), only appended to
// Days older than RUNS_KEPT_DAYS are deleted, then the oldest days while all of them are over RUNS_KEPT_SIZE.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const RUNS_KEPT_DAYS = 30;
export const RUNS_KEPT_SIZE = 50 * 1024 * 1024;
/** Runs in one page of `list`. */
const RUNS_PAGE = 50;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

export type RunOutcome = 'acted' | 'ask' | 'seen' | 'none' | 'error';
/** `at`: milliseconds from the run's start. */
export type RunStep = { readonly kind: 'text'; readonly at: number; readonly text: string; /** After its last tool call: what it ended on. */ readonly final?: true }
  | {
    readonly kind: 'tool'; readonly at: number; readonly ms: number; readonly name: string;
    readonly input: Record<string, unknown>;
    /** What the call gave back, clipped; `size` is its whole length. */
    readonly output: string; readonly size: number;
    /** Why a command was not run: a fixed rule, or not on the allowlist of commands that only look and check (lead-commands.ts). */
    readonly blocked?: string;
  };
export interface RunTrigger {
  readonly type: 'permission' | 'finished' | 'job' | 'user';
  /** The event's key (the user's words: `u:<thread item id>`). */
  readonly key: string;
  readonly conversationId?: string; readonly conversation?: string; readonly projectId?: string;
  /** The user's words in the thread. */
  readonly item?: string;
  /** What it was about, in a line. */
  readonly text: string;
}
export interface LeadRun {
  readonly id: string;
  readonly startedAt: string; readonly endedAt: string; readonly ms: number;
  readonly trigger: RunTrigger;
  readonly outcome: RunOutcome; readonly error?: string;
  /** Thread items it wrote. */
  readonly items: readonly string[];
  readonly steps: readonly RunStep[];
}

export class LeadRuns {
  public constructor(private readonly directory: string, private readonly limits = { days: RUNS_KEPT_DAYS, size: RUNS_KEPT_SIZE }) {}

  public add(run: LeadRun): void {
    mkdirSync(this.directory, { recursive: true });
    appendFileSync(join(this.directory, run.startedAt.slice(0, 10) + '.jsonl'), JSON.stringify(run) + '\n', { mode: 0o600 });
    this.prune();
  }

  public get(id: string): LeadRun | undefined {
    for (const day of this.days().reverse()) {
      const found = this.read(day).find(run => run.id === id);
      if (found) return found;
    }
    return undefined;
  }

  /** The latest runs that started before `before` (an ISO time; '' for now), newest first, without their steps. */
  public list(before = ''): { runs: (Omit<LeadRun, 'steps'> & { steps: number })[]; more: boolean } {
    const runs: (Omit<LeadRun, 'steps'> & { steps: number })[] = [];
    for (const day of this.days().reverse()) {
      if (before && day > before.slice(0, 10)) continue;
      for (const run of this.read(day).reverse()) {
        if (before && run.startedAt >= before) continue;
        if (runs.length === RUNS_PAGE) return { runs, more: true };
        runs.push({ ...run, steps: run.steps.length });
      }
    }
    return { runs, more: false };
  }

  /** Deletes the days past keeping, oldest first; never today's. */
  public prune(now = new Date()): void {
    const oldest = new Date(now.getTime() - this.limits.days * 86_400_000).toISOString().slice(0, 10);
    const days = this.days();
    for (const day of days.filter(item => item < oldest)) rmSync(join(this.directory, day + '.jsonl'), { force: true });
    const kept = days.filter(item => item >= oldest).map(day => ({ day, size: statSync(join(this.directory, day + '.jsonl')).size }));
    let total = kept.reduce((sum, item) => sum + item.size, 0);
    while (total > this.limits.size && kept.length > 1) {
      const first = kept.shift() as { day: string; size: number };
      rmSync(join(this.directory, first.day + '.jsonl'), { force: true });
      total -= first.size;
    }
  }

  /** The days kept, oldest first. */
  private days(): string[] {
    let names: string[] = [];
    try { names = readdirSync(this.directory); } catch { /* none yet */ }
    return names.flatMap(name => DAY_FILE.exec(name)?.[1] ?? []).sort();
  }

  private read(day: string): LeadRun[] {
    let raw = '';
    try { raw = readFileSync(join(this.directory, day + '.jsonl'), 'utf8'); } catch { return []; }
    return raw.split('\n').flatMap(line => {
      if (!line.trim()) return [];
      // A line cut off by a crash is skipped, as in the thread.
      try { return [JSON.parse(line) as LeadRun]; } catch { return []; }
    });
  }
}
