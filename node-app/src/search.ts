// Full-text search over conversation messages: a SQLite FTS5 index (Node's own
// node:sqlite, trigram tokenizer) kept in <state>/search/index.db. The index is
// derived from the workspace's turn records and logs only: it can be deleted at
// any time and is rebuilt from them. Turns are read one at a time in small
// batches, so building it over years of history never holds the backend up.
//
// A query is a literal, case-insensitive substring per word (words separated by
// spaces must all be in the same message). Words of three characters or more go
// through the trigram index; shorter ones (common in Chinese: 登录, 库) cannot,
// and are matched with LIKE on the same rows.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { Turn } from './state.js';

/** Bumped whenever the tables or what goes into them change: an index of another version is rebuilt. */
const SCHEMA_VERSION = 1;
/** How long one batch of indexing may keep the event loop, in ms (a single very large log can take longer). */
const BATCH_MS = 25;
/** Pause between batches, so requests are served while history is indexed. */
const BATCH_GAP_MS = 5;
/** How often turns written by others (the Python service, another process) are looked for. */
const RECONCILE_MS = 30_000;
/** Words of a query; more are ignored. */
const MAX_WORDS = 8;
export const SEARCH_PAGE = 20;
export const SEARCH_PAGE_MAX = 50;

export type SearchRole = 'user' | 'assistant';

/** One message of a turn as it is searched. */
export interface SearchMessage { readonly role: SearchRole; readonly seq: number; readonly text: string }

/**
 * What of a turn is searched: the user's message (unless the service wrote it: a review, accepting,
 * or an older version's check rounds), messages the user sent while it ran, and the answer.
 */
export function turnMessages(turn: Turn): SearchMessage[] {
  const messages: SearchMessage[] = [];
  if (!turn.role && !turn.checkRound && turn.prompt.trim()) messages.push({ role: 'user', seq: 0, text: turn.prompt });
  for (const [index, block] of (turn.blocks ?? []).entries()) {
    if (block.kind === 'user' && block.text.trim()) messages.push({ role: 'user', seq: index + 1, text: block.text });
  }
  if (turn.answer.trim()) messages.push({ role: 'assistant', seq: (turn.blocks?.length ?? 0) + 1, text: turn.answer });
  return messages;
}

/** Where the index reads turns from (the workspace store). */
export interface SearchSource {
  /** Every finished turn, with a key that changes when its record or log does. */
  finishedTurnStamps(): { id: string; key: string }[];
  /** The turn, read without being kept. */
  readTurn(id: string): Turn | undefined;
}

/** A conversation the caller may see and asked to search: its name is searched too. */
export interface SearchCandidate {
  readonly id: string;
  readonly name: string;
  readonly projectId: string;
  readonly updatedAt: string;
}

export interface SearchQuery {
  readonly q: string;
  /** The conversations searched (the ones the caller may see and asked for). */
  readonly conversations: readonly SearchCandidate[];
  readonly limit: number;
  readonly cursor?: string;
}

export interface SearchSnippet { readonly text: string; readonly highlights: [number, number][] }

/** The latest message of a conversation that matches, and how many of its messages match. */
export interface SearchMessageHit {
  readonly turnId: string;
  readonly role: SearchRole;
  readonly hits: number;
  readonly snippet: SearchSnippet;
}

/**
 * A conversation that matches: by its name or project and/or by what was said in it (`message`). `title` marks
 * the words in its name, whenever there are any (also when only a message matched). Results come in three ranks
 * (see titleRank): the name is the query, the name has every word, the rest; within a rank the latest first by
 * `at`: the time of its latest matching message, or for a name or project that matches the time the conversation
 * last changed.
 */
export interface SearchHit {
  readonly conversationId: string;
  readonly at: string;
  readonly title?: { readonly highlights: [number, number][] };
  readonly message?: SearchMessageHit;
}

export interface SearchProgress { readonly done: number; readonly total: number }

export interface SearchResult {
  readonly hits: SearchHit[];
  /** The cursor of the next page, or '' when this is the last. */
  readonly next: string;
  /** Set while history is still being indexed: the hits are incomplete. */
  readonly indexing?: SearchProgress;
}

export class SearchError extends Error {}

/**
 * Lower case as searches compare it, the one rule for queries, names, highlights and short words: JS's
 * toLowerCase, with final sigma (ς) as σ, as SQLite's trigram index folds it (and as a phone's Dart does not).
 */
export const foldCase = (text: string): string => text.toLowerCase().replace(/ς/g, 'σ');

/** The query split into the words it searches for; '' and blanks give none. */
export function searchWords(q: string): string[] {
  return [...new Set(foldCase(q.trim()).split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);
}

/** A few lines around the first match, with every word's matches marked (UTF-16 offsets, as JS and Dart count). */
export function snippet(body: string, words: readonly string[], before = 40, length = 160): SearchSnippet {
  const lower = foldCase(body);
  // toLowerCase can change a string's length (rare letters); offsets then come from the original.
  const haystack = lower.length === body.length ? lower : body;
  const first = Math.min(...words.map(word => haystack.indexOf(word)).filter(index => index >= 0), body.length);
  let start = Math.max(0, first === body.length ? 0 : first - before);
  let end = Math.min(body.length, start + length);
  // Do not cut a surrogate pair in half.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(body[start] ?? '')) start--;
  if (end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1] ?? '')) end--;
  const prefix = start > 0 ? '…' : '';
  const suffix = end < body.length ? '…' : '';
  const text = prefix + body.slice(start, end).replace(/\s+/g, ' ') + suffix;
  // Offsets of matches in `text` (whitespace runs collapsed above; find them again in the result).
  return { text, highlights: highlights(text, words) };
}

/** Where `words` are in `text`, case-insensitive, merged where they touch (UTF-16 offsets). */
export function highlights(text: string, words: readonly string[]): [number, number][] {
  const lower = foldCase(text);
  const shown = lower.length === text.length ? lower : text;
  const ranges: [number, number][] = [];
  for (const word of words) {
    for (let index = shown.indexOf(word); index >= 0; index = shown.indexOf(word, index + word.length)) ranges.push([index, index + word.length]);
  }
  ranges.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

/**
 * Whether a conversation's name or project has every word (each in one of them, case-insensitive). The one
 * rule for names: the search here and the phone's list filter (GET conversations/changes?q=) both use it.
 */
export function titleMatches(item: { readonly name: string; readonly projectId: string }, words: readonly string[]): boolean {
  const name = foldCase(item.name), project = foldCase(item.projectId);
  return words.every(word => name.includes(word) || project.includes(word));
}

type Rank = 0 | 1 | 2;

/**
 * How well a conversation's name matches the query's `words` (searchWords), the first key results are ordered by:
 * 0 the name is the words (case and runs of blanks aside), 1 the name has every word, 2 anything else that
 * matched (a message, its project).
 */
export function titleRank(name: string, words: readonly string[]): Rank {
  const folded = foldCase(name);
  if (!words.length || !words.every(word => folded.includes(word))) return 2;
  return folded.trim().split(/\s+/).join(' ') === words.join(' ') ? 0 : 1;
}

/** A conversation found, as results are ordered: its rank, then its key (the latest first), then its id. */
interface Ranked { readonly rank: Rank; readonly key: string; readonly id: string }

/** Ranked before ranked: < 0 when `left` comes first. */
const rankedOrder = (left: Ranked, right: Ranked): number =>
  left.rank - right.rank || (left.key < right.key ? 1 : left.key > right.key ? -1 : left.id < right.id ? 1 : left.id > right.id ? -1 : 0);

type Cursor = [rank: Rank, key: string, conversationId: string];

const encodeCursor = (item: Ranked): string => Buffer.from(JSON.stringify([item.rank, item.key, item.id] satisfies Cursor)).toString('base64url');

function decodeCursor(cursor: string): Cursor {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(value) && value.length === 3 && [0, 1, 2].includes(value[0]) && typeof value[1] === 'string' && typeof value[2] === 'string') return value as Cursor;
  } catch { /* below */ }
  throw new SearchError('Invalid cursor');
}

/** Python wrote times as 2026-11-01T08:00:00+00:00, this service as …Z: one form, so they sort together. */
function sortableTime(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : value;
}

/** A short word whose letters have case beyond ASCII (LIKE folds ASCII only): matched on the body folded by JS. */
const needsFold = (word: string): boolean => /[^\x00-\x7f]/.test(word) && word.toUpperCase() !== word;
const escapeLike = (word: string): string => word.replace(/[\\%_]/g, match => '\\' + match);
const phrase = (word: string): string => '"' + word.replace(/"/g, '""') + '"';

interface Statements {
  readonly deleteTurn: StatementSync;
  readonly insert: StatementSync;
  readonly setTurn: StatementSync;
  readonly forgetTurn: StatementSync;
}

/**
 * The index and the work that keeps it current. `open` never throws: when SQLite
 * cannot be used the index reports why (`unavailable`) and searches are refused.
 */
export class SearchIndex {
  private db?: DatabaseSync;
  private statements?: Statements;
  /** Indexed turns and the key each had when read. */
  private readonly known = new Map<string, string>();
  /** Turns to read (new or changed), with the key each had when the workspace was last compared. */
  private queue: string[] = [];
  private queuedKeys = new Map<string, string>();
  private total = 0;
  private timer?: NodeJS.Timeout;
  private closed = false;
  /** A turn finished while history was being read: compare again as soon as that is done. */
  private dirty = false;
  /** Why the index cannot be used ('' while it can). */
  public unavailable = '';

  private constructor(private readonly path: string, private readonly source: SearchSource) {}

  /** Opens (or creates, or rebuilds) the index in `directory` and starts bringing it up to date. */
  public static async open(directory: string, source: SearchSource): Promise<SearchIndex> {
    const index = new SearchIndex(join(directory, 'index.db'), source);
    let sqlite: typeof import('node:sqlite') | undefined;
    try { sqlite = await import('node:sqlite'); } catch (error) {
      index.unavailable = 'node:sqlite is not available in this Node.js (' + (error instanceof Error ? error.message : String(error)) + ')';
      return index;
    }
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      index.connect(sqlite);
      // Compared at once, so a search right after the start already knows what is still to be read.
      index.reconcile();
    } catch (error) {
      index.unavailable = 'The search index could not be opened: ' + (error instanceof Error ? error.message : String(error));
      return index;
    }
    index.schedule(0, false);
    return index;
  }

  /** Opens the file; one of another version, or that cannot be read, is deleted and made again. */
  private connect(sqlite: typeof import('node:sqlite')): void {
    for (let attempt = 0; ; attempt++) {
      try {
        const db = new sqlite.DatabaseSync(this.path);
        const version = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
        if (version !== SCHEMA_VERSION) {
          const empty = !(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' LIMIT 1").get());
          if (!empty) { db.close(); throw new Error('schema version ' + version); }
          db.exec(`
            PRAGMA journal_mode = WAL;
            CREATE TABLE docs (id INTEGER PRIMARY KEY, turn_id TEXT NOT NULL, conversation_id TEXT NOT NULL, role TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL);
            CREATE INDEX docs_turn ON docs (turn_id);
            CREATE INDEX docs_conversation ON docs (conversation_id, at);
            CREATE VIRTUAL TABLE docs_fts USING fts5 (body, content = 'docs', content_rowid = 'id', tokenize = 'trigram');
            CREATE TRIGGER docs_insert AFTER INSERT ON docs BEGIN INSERT INTO docs_fts (rowid, body) VALUES (new.id, new.body); END;
            CREATE TRIGGER docs_delete AFTER DELETE ON docs BEGIN INSERT INTO docs_fts (docs_fts, rowid, body) VALUES ('delete', old.id, old.body); END;
            CREATE TABLE turns (turn_id TEXT PRIMARY KEY, key TEXT NOT NULL);
            PRAGMA user_version = ${SCHEMA_VERSION};
          `);
        }
        db.exec('PRAGMA synchronous = NORMAL');
        // Lower case as JS (and Dart) make it, for short words LIKE alone would miss (Ä, Я, Σ).
        db.function('fold', { deterministic: true }, (value: unknown) => foldCase(String(value ?? '')));
        this.db = db;
        this.statements = {
          deleteTurn: db.prepare('DELETE FROM docs WHERE turn_id = ?'),
          insert: db.prepare('INSERT INTO docs (turn_id, conversation_id, role, seq, at, body) VALUES (?, ?, ?, ?, ?, ?)'),
          setTurn: db.prepare('INSERT INTO turns (turn_id, key) VALUES (?, ?) ON CONFLICT (turn_id) DO UPDATE SET key = excluded.key'),
          forgetTurn: db.prepare('DELETE FROM turns WHERE turn_id = ?'),
        };
        this.known.clear();
        for (const row of db.prepare('SELECT turn_id, key FROM turns').all() as { turn_id: string; key: string }[]) this.known.set(row.turn_id, row.key);
        return;
      } catch (error) {
        if (attempt > 0) throw error;
        console.error('Search index rebuilt:', error instanceof Error ? error.message : error);
        this.removeFiles();
      }
    }
  }

  private removeFiles(): void {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(this.path + suffix, { force: true });
  }

  /** Throws the index away and builds it again from the workspace (after SQLite reported it damaged). */
  public async rebuild(): Promise<void> {
    if (this.closed) return;
    this.stop();
    this.unavailable = 'the index is being rebuilt';
    try { this.db?.close(); } catch { /* already unusable */ }
    this.db = undefined;
    this.removeFiles();
    try {
      this.connect(await import('node:sqlite'));
      this.reconcile();
      this.unavailable = '';
      this.schedule(0, false);
    } catch (error) {
      this.unavailable = 'The search index could not be rebuilt: ' + (error instanceof Error ? error.message : String(error));
    }
  }

  /** A turn finished here: look at it (and anything else changed) soon. */
  public notify(): void {
    this.dirty = true;
    if (!this.closed && this.db && !this.queue.length) this.schedule(500, true);
  }

  /** History read so far, while it is not all read. */
  public progress(): SearchProgress | undefined {
    return this.queue.length ? { done: this.total - this.queue.length, total: this.total } : undefined;
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delay: number, reconcile: boolean): void {
    this.stop();
    this.timer = setTimeout(() => this.work(reconcile), delay);
    this.timer.unref();
  }

  private work(reconcile: boolean): void {
    this.timer = undefined;
    if (this.closed || !this.db) return;
    try {
      if (reconcile) { this.dirty = false; this.reconcile(); }
      this.batch(BATCH_MS);
    } catch (error) {
      if (this.damaged(error)) { void this.rebuild(); return; }
      console.error('Search index:', error instanceof Error ? error.message : error);
    }
    if (this.closed || !this.db) return;
    if (this.queue.length) this.schedule(BATCH_GAP_MS, false);
    else this.schedule(this.dirty ? 0 : RECONCILE_MS, true);
  }

  /** Compares the workspace with what is indexed: queues new and changed turns, drops the ones gone. */
  public reconcile(): void {
    const db = this.db, statements = this.statements;
    if (!db || !statements) return;
    const stamps = this.source.finishedTurnStamps();
    const present = new Set<string>();
    const queue: string[] = [];
    const keys = new Map<string, string>();
    for (const { id, key } of stamps) {
      present.add(id);
      if (this.known.get(id) !== key) { queue.push(id); keys.set(id, key); }
    }
    const gone = [...this.known.keys()].filter(id => !present.has(id));
    if (gone.length) {
      db.exec('BEGIN');
      try {
        for (const id of gone) { statements.deleteTurn.run(id); statements.forgetTurn.run(id); this.known.delete(id); }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    this.queue = queue;
    this.queuedKeys = keys;
    this.total = stamps.length;
  }

  /** Reads queued turns for about `budget` ms, in one transaction. */
  public batch(budget: number): void {
    const db = this.db, statements = this.statements;
    if (!db || !statements || !this.queue.length) return;
    const started = performance.now();
    db.exec('BEGIN');
    try {
      while (this.queue.length && performance.now() - started < budget) {
        const id = this.queue.shift() as string;
        const key = this.queuedKeys.get(id);
        this.queuedKeys.delete(id);
        statements.deleteTurn.run(id);
        const turn = key === undefined ? undefined : this.source.readTurn(id);
        if (!turn || key === undefined) { statements.forgetTurn.run(id); this.known.delete(id); continue; }
        for (const message of turnMessages(turn)) {
          statements.insert.run(id, turn.conversationId, message.role, message.seq, sortableTime(turn.createdAt), message.text);
        }
        statements.setTurn.run(id, key);
        this.known.set(id, key);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Reads everything still queued now (tests; a small workspace). */
  public drain(): void {
    this.reconcile();
    while (this.queue.length) this.batch(1_000);
  }

  private damaged(error: unknown): boolean {
    const code = (error as { errcode?: number } | undefined)?.errcode;
    // SQLITE_CORRUPT (11) and SQLITE_NOTADB (26), with or without extended bits.
    return code !== undefined && [11, 26].includes(code & 0xff);
  }

  /**
   * Conversations whose name or project has every word of `q`, or with a message that has them all, by rank and
   * then the latest first (see SearchHit). One page of `limit`; `cursor` is the `next` of the page before.
   */
  public search(query: SearchQuery): SearchResult {
    const db = this.db;
    if (!db) throw new SearchError(this.unavailable || 'The search index is closed');
    const words = searchWords(query.q);
    if (!words.length) throw new SearchError('Nothing to search for');
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const limit = Math.max(1, Math.min(query.limit, SEARCH_PAGE_MAX));
    const long = words.filter(word => [...word].length >= 3);
    const short = words.filter(word => [...word].length < 3);
    const conditions = ['conversation_id IN (SELECT value FROM json_each(?))'];
    const parameters: string[] = [JSON.stringify(query.conversations.map(item => item.id))];
    if (long.length) { conditions.push('id IN (SELECT rowid FROM docs_fts WHERE docs_fts MATCH ?)'); parameters.push(long.map(phrase).join(' ')); }
    for (const word of short) { conditions.push((needsFold(word) ? 'fold(body)' : 'body') + " LIKE ? ESCAPE '\\'"); parameters.push('%' + escapeLike(word) + '%'); }
    // With max(), SQLite takes the other columns from the row that has it: each conversation's latest match. The key
    // is the turn's time, then the message's place in it, so of one turn the later message (the answer) is the one shown.
    const sql = `SELECT conversation_id, id, turn_id, role, max(at || ' ' || printf('%08d', seq)) AS last, count(*) AS hits FROM docs
      WHERE ${conditions.join(' AND ')} GROUP BY conversation_id`;
    let rows: { conversation_id: string; id: number; turn_id: string; role: SearchRole; last: string; hits: number }[];
    try {
      rows = db.prepare(sql).all(...parameters) as typeof rows;
    } catch (error) {
      if (this.damaged(error)) void this.rebuild();
      throw error;
    }
    const messages = new Map(rows.map(row => [row.conversation_id, row]));
    // Every match, keyed as the messages are: a name's key sorts after any message of the same moment.
    const found: Ranked[] = [];
    for (const item of query.conversations) {
      const title = titleMatches(item, words);
      const message = messages.get(item.id)?.last ?? '';
      if (!title && !message) continue;
      const named = title ? sortableTime(item.updatedAt) + ' 99999999' : '';
      found.push({ id: item.id, key: named > message ? named : message, rank: titleRank(item.name, words) });
    }
    // By rank, then the latest first; of one moment the larger id first, so the order is always the same.
    found.sort(rankedOrder);
    const start = after ? found.findIndex(item => rankedOrder(item, { rank: after[0], key: after[1], id: after[2] }) > 0) : 0;
    const page = start < 0 ? [] : found.slice(start, start + limit + 1);
    const shown = page.slice(0, limit);
    const names = new Map(query.conversations.map(item => [item.id, item.name]));
    const body = db.prepare('SELECT body FROM docs WHERE id = ?');
    const hits = shown.map((item): SearchHit => {
      const row = messages.get(item.id);
      const name = highlights(names.get(item.id) ?? '', words);
      const message = row ? { turnId: row.turn_id, role: row.role, hits: Number(row.hits), snippet: snippet(String((body.get(row.id) as { body: string } | undefined)?.body ?? ''), words) } : undefined;
      return {
        conversationId: item.id,
        at: item.key.slice(0, item.key.lastIndexOf(' ')),
        ...(name.length ? { title: { highlights: name } } : {}),
        ...(message ? { message } : {}),
      };
    });
    const last = shown.at(-1);
    return {
      hits,
      next: page.length > limit && last ? encodeCursor(last) : '',
      ...(this.queue.length ? { indexing: this.progress() } : {}),
    };
  }

  public close(): void {
    this.closed = true;
    this.stop();
    try { this.db?.close(); } catch { /* already closed */ }
    this.db = undefined;
  }
}
