// 规矩、记忆、打法: what 领航 goes by, as three texts in its home (<state directory>/lead/home/, `/lead` in its 工作间) that the user
// reads and edits whole on either App:
//   rules.md             规矩: one a line, in the user's own words
//   memory.md            记忆: what was kept to help it judge, under a heading for where it holds (所有项目, a project, a channel, a task)
//   playbooks/<slug>.md  打法: how a kind of work is done; its first heading is its name
// A text only helps 领航 judge. What it may do by itself is decided in lead.ts, which reads a rule from here only while the file is
// as the user last saved it (`sealed` there).
//
// Every write is one synchronous read-check-write of a whole file (0600, renamed into place). A save names the version it was
// written against and is refused when the file changed meanwhile, so one App never overwrites the other's edit or a line 领航 added.
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { entries, record, text } from './state.js';

/** How long each text may be, in characters. Rules and memory go to the model whole, so these are also what a run may carry of them. */
export const KNOWLEDGE_LIMITS = { rules: 8_000, memory: 16_000, playbook: 8_000, playbooks: 50, name: 40 } as const;
export type KnowledgeKind = 'rules' | 'memory';
const KIND_NAMES: Record<KnowledgeKind | 'playbook', string> = { rules: '规矩', memory: '记忆', playbook: '打法' };
const FILES: Record<KnowledgeKind, string> = { rules: 'rules.md', memory: 'memory.md' };

/** A refusal the user reads as it is. */
export class FilesError extends Error {}
/** A text as it is kept; `version`: what a save is checked against ('' when there is no file yet). */
export interface Kept { readonly text: string; readonly version: string }
export interface PlaybookFile extends Kept { readonly slug: string; readonly title: string }

/** Words that would turn a memory into a permission: those belong in 规矩, never in 记忆. */
export const AUTHORIZING = /(?:批准|审批|直接批|自动批|放行|同意|允许|准许|合并|跳过.{0,4}(?:审查|复审|验收)|直接发|(?:不必|不用|无需|不需要|别|不要|免得).{0,4}(?:问|确认)|\b(?:approve|approval|merge|lgtm|allow)\b)/iu;

export const versionOf = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);
/** A text as it is stored: unix line ends, one newline at its end (none when empty). */
export const stored = (value: string): string => { const body = value.replace(/\r\n?/g, '\n').replace(/\s+$/u, ''); return body ? body + '\n' : ''; };
/** One line of a list: what was said, on one line. */
const oneLine = (value: string): string => value.replace(/\s*\n\s*/g, ' ').trim();

/** The rules a text holds: each line that says something (headings apart), without its list mark. */
export function rulesOf(value: string): string[] {
  const found = value.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'))
    .map(line => line.replace(/^(?:[-*+•]|\d+[.)、])\s+/u, '').trim()).filter(Boolean);
  return [...new Set(found)];
}
/** What a rule is cited by: its words, so a line that was edited is another rule. */
export const ruleId = (value: string): string => 'r' + createHash('sha256').update(value).digest('hex').slice(0, 6);

/** The heading a memory goes under, by where it holds. */
export const SECTION = {
  all: '## 所有项目',
  project: (id: string): string => '## 项目 ' + id,
  channel: (name: string): string => '## 频道「' + oneLine(name) + '」',
  task: (title: string): string => '## 任务「' + oneLine(title) + '」',
} as const;

/** `body` with `line` added at the end of the section `heading` opens (a new section at the end when there is none). */
export function addUnder(body: string, heading: string, line: string): string {
  const lines = stored(body).split('\n');
  if (lines.at(-1) === '') lines.pop();
  const at = lines.findIndex(item => item.trim() === heading);
  if (at < 0) return stored([...lines, ...(lines.length ? [''] : []), heading, line].join('\n'));
  let end = lines.findIndex((item, index) => index > at && /^##\s/u.test(item));
  if (end < 0) end = lines.length;
  let into = end;
  while (into > at + 1 && !(lines[into - 1] ?? '').trim()) into -= 1;
  return stored([...lines.slice(0, into), line, ...(end < lines.length ? [''] : []), ...lines.slice(end)].join('\n'));
}

/** The playbook an interface change is checked by: what has to be shown and looked at. Code holds one fact of it (lead-progress.ts `uiChecked`). */
export const UI_PLAYBOOK = '界面改动';
/**
 * The playbooks a workspace starts with (`LeadFiles.seed`): each written once, the user's from then on to edit or delete.
 * 界面改动 carries what code used to judge by the wording of a goal: an interface change is accepted on screenshots of it running.
 */
export const SEEDED_PLAYBOOKS: readonly { readonly name: string; readonly text: string }[] = [{ name: UI_PLAYBOOK, text: `# ${UI_PLAYBOOK}

什么时候用：这件事会改用户看得到的界面（桌面 App、手机 App、网页）。

1. 派活时把要求写进交代里：改完要把界面真的跑起来，交回这一轮实际运行的截图；有设计稿或原型的，逐项说明和它的差异。
2. 桌面和手机两端都要改的，两端各交各的截图和实际操作结果；哪一端没跑、没测到，要写明。
3. 核对时打开这一轮交回的截图自己看，不凭文件名，也不凭「已验证」「通过」这类话；有设计稿或原型的，对着它一项项比。
4. 看过截图、对得上，界面这一项才算通过。拿不到截图就照实写「未确认」，说清缺哪一端的，不算通过。

程序只把一道关：这一轮确实打开过截图，才能把界面记成「看过」。其余照上面做，你可以按自己的习惯改。
` }];

/** A playbook's name: the first heading of its text, else its first line. */
export const titleOf = (value: string): string => {
  const lines = value.split('\n').map(line => line.trim()).filter(Boolean);
  const heading = lines.find(line => /^#\s+\S/u.test(line));
  return (heading ? heading.replace(/^#\s+/u, '') : lines[0] ?? '').slice(0, KNOWLEDGE_LIMITS.name).trim();
};
/** The file a playbook of that name is kept in: its letters and digits (of any script), the rest as `-`. */
export const slugOf = (name: string): string => name.normalize('NFC').replace(/[^\p{L}\p{N}_]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, KNOWLEDGE_LIMITS.name).replace(/-+$/g, '');

export class LeadFiles {
  private writes = 0;
  public constructor(private readonly home: string) {}

  private path(kind: KnowledgeKind): string { return join(this.home, FILES[kind]); }
  private get playbookDirectory(): string { return join(this.home, 'playbooks'); }

  private readFile(path: string): Kept {
    try { const body = readFileSync(path, 'utf8'); return { text: body, version: versionOf(body) }; }
    catch (error) { if (record(error).code === 'ENOENT') return { text: '', version: '' }; throw error; }
  }

  private writeFile(path: string, body: string): Kept {
    const directory = join(path, '..');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = path + '.' + randomUUID() + '.tmp';
    writeFileSync(temporary, body, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { renameSync(temporary, path); }
    finally { try { unlinkSync(temporary); } catch (error) { if (record(error).code !== 'ENOENT') throw error; } }
    this.writes += 1;
    return { text: body, version: versionOf(body) };
  }

  /** Whether the texts are there: false until they were first written (from what an older version kept, or the defaults). */
  public get written(): boolean { return this.readFile(this.path('rules')).version !== ''; }

  /**
   * What changes whenever any of the texts does: every write here counts, and the files' own times tell of a write from outside
   * (a playbook rewritten in place from outside is not seen: a save against it is still refused). Cheap enough for every view.
   */
  public stamp(): string {
    return this.writes + '-' + [this.path('rules'), this.path('memory'), this.playbookDirectory].map(path => { try { const stat = statSync(path); return stat.mtimeMs + '.' + stat.size; } catch { return '0'; } }).join('-');
  }

  public read(kind: KnowledgeKind): Kept { return this.readFile(this.path(kind)); }

  /**
   * The user's save of a whole text. `base`: the version they edited (undefined: not checked, for what is written before anyone
   * could have read it); refused when the file is another by now, or the text is too long.
   */
  public save(kind: KnowledgeKind, value: string, base?: string): Kept {
    const body = stored(value);
    const now = this.read(kind);
    if (base !== undefined && base !== now.version) throw new FilesError('「' + KIND_NAMES[kind] + '」刚被改过（另一台设备，或领航自己加了一条）：这次没存。先看最新的，再把你的改动加上去');
    if (body.length > KNOWLEDGE_LIMITS[kind]) throw new FilesError('「' + KIND_NAMES[kind] + '」最多 ' + KNOWLEDGE_LIMITS[kind] + ' 字，现在 ' + body.length + ' 字：精简后再存');
    return this.writeFile(this.path(kind), body);
  }

  /** One more line (a list item), under `heading` when given; refused when the text would get too long. */
  public add(kind: KnowledgeKind, value: string, heading = ''): Kept {
    const [first = '', ...rest] = value.trim().split('\n').map(line => line.trimEnd());
    if (!first.trim()) throw new FilesError('要有内容');
    const line = ['- ' + first.trim(), ...rest.map(item => '  ' + item.trim())].join('\n');
    const now = this.read(kind).text;
    const body = heading ? addUnder(now, heading, line) : stored(stored(now) + line);
    if (body.length > KNOWLEDGE_LIMITS[kind]) throw new FilesError('「' + KIND_NAMES[kind] + '」写满了（最多 ' + KNOWLEDGE_LIMITS[kind] + ' 字）：先到「规矩」页里精简，再加这条');
    return this.writeFile(this.path(kind), body);
  }

  /** Every playbook, by name. A file that cannot be read as one (no name) is left out. */
  public playbooks(): PlaybookFile[] {
    let names: string[];
    try { names = readdirSync(this.playbookDirectory); } catch { return []; }
    return names.filter(name => name.endsWith('.md') && !name.startsWith('.')).flatMap(name => {
      const kept = this.readFile(join(this.playbookDirectory, name));
      const slug = name.slice(0, -3);
      return kept.version ? [{ slug, title: titleOf(kept.text) || slug, ...kept }] : [];
    }).sort((left, right) => left.title.localeCompare(right.title, 'zh'));
  }

  /** The playbook a name stands for: its file's name or its title. */
  public playbook(named: string): PlaybookFile | undefined {
    const value = named.trim();
    const all = this.playbooks();
    return all.find(item => item.slug === value) ?? all.find(item => item.title === value);
  }

  /**
   * Keeps a playbook: a new one (`slug` '': named by its text's first heading) or a change of one. `base`, always given: the
   * version the change was made on ('' for a new one: refused when a playbook of that name is there already), so nothing the
   * user wrote is replaced unseen.
   */
  public savePlaybook(input: { slug?: string; text: string; base: string }): PlaybookFile {
    const body = stored(input.text);
    const title = titleOf(body);
    if (!title) throw new FilesError('打法要有名字：第一行写「# 名字」');
    if (body.length > KNOWLEDGE_LIMITS.playbook) throw new FilesError('一套打法最多 ' + KNOWLEDGE_LIMITS.playbook + ' 字，现在 ' + body.length + ' 字：精简后再存');
    const slug = input.slug?.trim() || slugOf(title);
    if (!slug || slug !== slugOf(slug)) throw new FilesError('打法的名字里要有字或数字');
    const all = this.playbooks();
    const found = all.find(item => item.slug === slug);
    if (input.base !== (found?.version ?? '')) {
      throw new FilesError(found ? (input.base ? '这套打法刚被改过：这次没存。先看最新的，再把你的改动加上去' : '已经有一套打法叫「' + found.title + '」了：改那一套，或换个名字') : '这套打法已经删了：这次没存');
    }
    if (all.some(item => item.slug !== slug && item.title === title)) throw new FilesError('已经有一套打法叫「' + title + '」了：换个名字');
    if (!found && all.length >= KNOWLEDGE_LIMITS.playbooks) throw new FilesError('打法最多 ' + KNOWLEDGE_LIMITS.playbooks + ' 套，先删掉不用的');
    return { slug, title, ...this.writeFile(join(this.playbookDirectory, slug + '.md'), body) };
  }

  /** Deletes a playbook; `base` as for `save`. */
  public removePlaybook(slug: string, base: string): void {
    const found = this.playbooks().find(item => item.slug === slug);
    if (!found) throw new FilesError('这套打法已经不在了');
    if (base !== found.version) throw new FilesError('这套打法刚被改过：没删。先看最新的');
    unlinkSync(join(this.playbookDirectory, slug + '.md'));
    this.writes += 1;
  }

  /**
   * Writes each of `playbooks` once: one named here before (seeded.json beside the home, not in it: the user never sees it)
   * is never written again, so what the user changed or deleted stays as they left it; one whose name is already taken is
   * left alone too. Nothing before the texts are there (`written`): a home being set up is `initialize`'s.
   */
  public seed(playbooks: readonly { readonly name: string; readonly text: string }[]): void {
    if (!this.written) return;
    const marker = join(dirname(this.home), 'seeded.json');
    let done: string[] = [];
    try { const kept: unknown = JSON.parse(readFileSync(marker, 'utf8')); if (Array.isArray(kept)) done = kept.filter((item): item is string => typeof item === 'string'); }
    catch (error) { if (record(error).code !== 'ENOENT') throw error; }
    const fresh = playbooks.filter(item => !done.includes(item.name));
    if (!fresh.length) return;
    const all = this.playbooks();
    for (const item of fresh) {
      const slug = slugOf(item.name);
      if (slug && all.length < KNOWLEDGE_LIMITS.playbooks && !all.some(found => found.slug === slug || found.title === item.name)) this.writeFile(join(this.playbookDirectory, slug + '.md'), stored(item.text));
    }
    this.writeFile(marker, JSON.stringify([...done, ...fresh.map(item => item.name)]) + '\n');
  }

  /**
   * Writes the texts for the first time, from what an older version kept in lead/state.json and lead/board.json (`carried`).
   * Playbooks and memory first, the rules last: `written` turns true only when all of it is there, so a crash half way starts over.
   */
  public initialize(from: Carried): Kept {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    try { chmodSync(this.home, 0o700); } catch { /* not ours to change: the files are 0600 anyway */ }
    const taken = new Set<string>();
    for (const playbook of from.playbooks) {
      let slug = slugOf(playbook.name) || 'playbook';
      for (let n = 2; taken.has(slug); n += 1) slug = (slugOf(playbook.name) || 'playbook') + '-' + n;
      taken.add(slug);
      this.writeFile(join(this.playbookDirectory, slug + '.md'), stored(playbook.text));
    }
    this.writeFile(this.path('memory'), stored(from.memory));
    return this.writeFile(this.path('rules'), stored(from.rules));
  }
}

// ── What an older version kept, carried over ──

/** The three texts as `initialize` writes them. */
export interface Carried { readonly rules: string; readonly memory: string; readonly playbooks: readonly { readonly name: string; readonly text: string }[] }
/** Where the channel a note was kept for is called what, and the tasks' titles: lead-board.ts knows. */
export interface CarriedNotes { readonly channels: readonly { readonly name: string; readonly project?: string; readonly note: string }[]; readonly tasks: readonly { readonly title: string; readonly note: string }[] }

const day = (stamp: string): string => /^\d{4}-\d{2}-\d{2}/u.test(stamp) ? stamp.slice(0, 10) : '';

/** A playbook an older version kept (its version in use), as a text: name, when to use it, its steps as a numbered list. */
export function playbookText(input: { name: string; project?: string; when?: string; steps: readonly { text: string; check?: string; stop?: boolean }[] }): string {
  return ['# ' + oneLine(input.name), '',
    ...(input.when ? ['什么时候用：' + oneLine(input.when)] : []), ...(input.project ? ['只用于项目：' + input.project] : []), ...(input.when || input.project ? [''] : []),
    ...input.steps.map((step, index) => (index + 1) + '. ' + oneLine(step.text) + (step.check ? '\n   验收：' + oneLine(step.check) : '') + (step.stop ? '\n   停点：做完这一步先停下，等我看过再往下' : '')),
  ].join('\n') + '\n';
}

/** An older playbook (lead/state.json `playbooks`) or a draft of one (a 存成打法？ row), read leniently: undefined when it has no name or steps. */
export function oldPlaybook(raw: unknown): { name: string; text: string } | undefined {
  const item = record(raw);
  const version = entries(item.versions).at(-1) ?? item;
  const steps = entries(version.steps).flatMap(step => text(step.text).trim() ? [{ text: text(step.text), check: text(step.check), stop: step.stop === true }] : []);
  const name = text(item.name).trim();
  return name && steps.length ? { name, text: playbookText({ name, project: text(item.project), when: text(version.when), steps }) } : undefined;
}

/**
 * Everything the user had in the older shapes, as the three texts, nothing left out: every rule of theirs (the fixed ones are code,
 * not text); every memory under the heading of where it held, with why and how it was found; lessons an older version drew;
 * every channel's and task's note under its own heading; every playbook's version in use.
 */
export function carried(state: Record<string, unknown>, notes: CarriedNotes, defaults: readonly string[], builtIn: ReadonlySet<string>): Carried {
  const lessons: string[] = [];
  const rules = Array.isArray(state.rules) ? entries(state.rules).flatMap(item => {
    const id = text(item.id), body = oneLine(text(item.text));
    if (!id || !body || item.fixed === true || builtIn.has(id)) return [];
    // What an older version drew from the user's corrections and kept among the rules: it never let 领航 act, so it is memory.
    if (id.startsWith('经验-')) { lessons.push(body); return []; }
    return [body];
  }) : [...defaults];
  const sections = new Map<string, string[]>();
  const under = (heading: string, line: string): void => { sections.set(heading, [...sections.get(heading) ?? [], line]); };
  for (const lesson of lessons) under(SECTION.all, '- ' + lesson);
  const memories: Record<string, unknown>[] = Array.isArray(state.memories) ? entries(state.memories)
    : entries(state.lessons).filter(item => item.confirmed === true).map(item => ({ ...item, kind: 'judgment' }));
  for (const item of memories) {
    const body = oneLine(text(item.text));
    if (!body) continue;
    const why = oneLine(text(item.why)), project = text(item.project).trim();
    const checked = day(text(item.checked) || text(item.at));
    under(project ? SECTION.project(project) : SECTION.all, item.kind === 'fact'
      ? '- 查到的事实：' + body + (why || checked ? '（' + [why ? '查的是 ' + why : '', checked ? checked + ' 查的' : ''].filter(Boolean).join('，') + '）' : '')
      : '- ' + body + (why ? '（因为：' + why + '）' : ''));
  }
  for (const channel of notes.channels) if (channel.note.trim()) under(channel.project ? SECTION.project(channel.project) : SECTION.channel(channel.name), channel.note.trim());
  for (const task of notes.tasks) if (task.note.trim()) under(SECTION.task(task.title), task.note.trim());
  // 所有项目 first, then projects, channels and tasks as they came.
  const ordered = [...sections.entries()].sort(([left], [right]) => Number(right === SECTION.all) - Number(left === SECTION.all));
  return {
    rules: rules.map(rule => '- ' + rule).join('\n'),
    memory: ordered.map(([heading, lines]) => heading + '\n' + lines.join('\n')).join('\n\n'),
    playbooks: entries(state.playbooks).flatMap(item => { const found = oldPlaybook(item); return found ? [found] : []; }),
  };
}
