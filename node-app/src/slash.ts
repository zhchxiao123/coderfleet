// Claude Code's slash commands in a conversation. A message that starts with `/name` goes to
// Claude Code as typed, and Claude Code runs it as a command (built-in ones, the project's and
// the account's own, Skills). The rules here are the same for the desktop App, the phone and
// every other sender: what counts as a command, which ones are refused, and the list a
// composer offers.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, entries, record, text } from './state.js';

export interface SlashCommand {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string;
}

/** Account types whose agent runs slash commands. For the others a leading `/` is plain text. */
export const SLASH_TYPES: ReadonlySet<string> = new Set(['claude']);

/**
 * Commands that do not work in a conversation, and what to do instead.
 * `clear`: Claude Code starts another session and never reports the turn finished.
 * `model`: each turn starts Claude Code with the model picked in the composer, so it would not last.
 */
export const UNAVAILABLE: Readonly<Record<string, string>> = {
  clear: '在这里不能用 /clear，开一个新对话就是清空上下文。',
  model: '在这里不能用 /model，模型在输入框下面选。',
};

const MAX_DESCRIPTION = 200;
const MAX_COMMANDS = 400;

/** The command a message invokes (`/name` at its very start), or ''. */
export function slashName(prompt: string): string {
  return /^\/([\w][\w:.-]*)(?=\s|$)/.exec(prompt)?.[1] ?? '';
}

/**
 * Why this message cannot be sent as a slash command, or '' when it can (or is not one).
 * Claude Code only reads a command from a message that is nothing but text starting with it:
 * with an attachment, or with text put before it, the model gets `/name` as words.
 */
export function slashRefusal(prompt: string, options: { images: number; jobStart: boolean }): string {
  const name = slashName(prompt);
  if (!name) return '';
  const unavailable = UNAVAILABLE[name];
  if (unavailable) return unavailable;
  if (options.images) return '斜杠命令不能带附件：/' + name + ' 会被当成普通文字。去掉附件，或者把命令和附件分两条发。';
  if (options.jobStart) return '「做完为止」的第一条消息不能是斜杠命令，先用一句话说清要做什么。';
  return '';
}

/** What a worker reported, cut down to what a composer shows; one entry per name. */
export function normalizeCommands(value: unknown): SlashCommand[] {
  const seen = new Set<string>();
  const list: SlashCommand[] = [];
  for (const item of entries(value)) {
    const name = text(item.name);
    if (!name || slashName('/' + name) !== name || seen.has(name) || list.length >= MAX_COMMANDS) continue;
    seen.add(name);
    const description = text(item.description).replace(/\s+/g, ' ').trim();
    list.push({ name, description: description.length > MAX_DESCRIPTION ? description.slice(0, MAX_DESCRIPTION - 1) + '…' : description, argumentHint: text(item.argumentHint).slice(0, 80) });
  }
  return list;
}

/** The commands a composer offers: without the refused ones and Claude Code's internal ones. */
export function offered(commands: readonly SlashCommand[]): SlashCommand[] {
  return commands.filter(command => !UNAVAILABLE[command.name] && !command.name.startsWith('_'));
}

/**
 * The commands each account has in each project, as its last turn there reported them
 * (they depend on the project's `.claude/` and on the account's own Skills and plugins).
 * Kept in the backend's state directory; nothing is listed before an account's first turn in a project.
 */
export class SlashCommands {
  private readonly path: string;

  public constructor(stateDirectory: string) {
    mkdirSync(stateDirectory, { recursive: true });
    this.path = join(stateDirectory, 'slash-commands.json');
  }

  private read(): Record<string, unknown> {
    try { return record(JSON.parse(readFileSync(this.path, 'utf8'))); } catch { return {}; }
  }

  private static key(account: string, project: string): string { return account + '\n' + project; }

  public list(account: string, project: string): SlashCommand[] {
    return normalizeCommands(this.read()[SlashCommands.key(account, project)]);
  }

  /** One synchronous read-modify-write; the file is left alone when nothing changed. */
  public save(account: string, project: string, commands: unknown): void {
    const next = normalizeCommands(commands);
    if (!next.length) return;
    const all = this.read();
    const key = SlashCommands.key(account, project);
    if (JSON.stringify(normalizeCommands(all[key])) === JSON.stringify(next)) return;
    all[key] = next;
    atomicJSON(this.path, all);
  }
}
