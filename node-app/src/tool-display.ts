// Normalizes heterogeneous CLI tool calls (Claude Code, Codex, Antigravity/ACP, OpenCode, etc.)
// into one shared display shape for both desktop and mobile conversation views.
import type { Tool } from './state.js';

export type ToolKind = 'read' | 'search' | 'edit' | 'command' | 'web' | 'agent' | 'other';

export interface ToolDiffStat {
  readonly added: number;
  readonly removed: number;
}

export interface ToolDisplay {
  readonly kind: ToolKind;
  readonly target?: string;
  readonly diff?: ToolDiffStat;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const stripWorkspace = (value: string): string =>
  value.trim().replace(/^\/workspace\//, '').replace(/^\.\//, '');

const cleanLine = (value: string): string =>
  value.replace(/\s+/g, ' ').trim().slice(0, 160);

const SHELL_WRAPPER_RE = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh\s+-[a-z]*c\s+([\s\S]+)$/i;

/** Unwraps `bash -lc '...'` / `/bin/sh -c "..."` wrappers (e.g. Codex Shell) so the real command is visible. */
export function unwrapShellCommand(command: string): string {
  const trimmed = command.trim();
  const match = SHELL_WRAPPER_RE.exec(trimmed);
  if (!match) return cleanLine(trimmed);
  let inner = (match[1] ?? '').trim();
  if ((inner.startsWith("'") && inner.endsWith("'")) || (inner.startsWith('"') && inner.endsWith('"'))) {
    inner = inner.slice(1, -1).trim();
  }
  return cleanLine(inner || trimmed);
}

const AGENT_RE = /^(agent|task|subagent|invoke_subagent)\b/i;
const EDIT_RE = /^(edit|write|create|patch|update|replace|multiedit|notebookedit|apply_patch|edit_file|write_file|edit files|replace_file_content|multi_replace_file_content)\b/i;
const WEB_RE = /^(web|websearch|webfetch|search_web|fetch_url|read_url_content|browse)\b/i;
const SEARCH_RE = /^(grep|glob|search|find|list|ls|ripgrep|rg|find_by_name|list_dir|grep_search|codebase_search)\b/i;
const READ_RE = /^(read|file|view|cat|open|read_file|view_file)\b/i;
const CMD_RE = /^(bash|shell|terminal|run|exec|run_command|command)\b/i;
const GENERIC_CMD_NAME_RE = /^(bash|shell|terminal|run_command|run|exec|command)$/i;
const SHELL_HEAD_RE = /^(?:rtk\s+)?(?:cd\s+\S+\s*&&\s*)?(?:ls|find|rg|grep|fd|tree|git|npm|pnpm|yarn|npx|flutter|dart|cargo|go|python3?|node|bash|sh|cat|head|tail|sed|awk|docker|pytest|make|curl|wget|mkdir|rm|mv|cp|chmod|touch|echo|env|which|ps|kill)\b/i;

function isReadOnlySearchCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || /[<>]|-i\b|-delete\b|-exec\b|\brm\b|\bmv\b|\bcp\b|\btee\b/.test(trimmed)) return false;
  const parts = trimmed.split(/\s*(?:&&|\|\||;|\|)\s*/).filter(Boolean);
  if (!parts.length) return false;
  return parts.every(part => {
    const stripped = part.replace(/^rtk\s+/i, '').trim();
    return /^(?:ls|find|rg|grep|egrep|fgrep|fd|tree|sort|head|tail|wc|uniq|cut|tr)\b/i.test(stripped);
  });
}

function linesOf(value: string): string[] {
  if (!value) return [];
  const normalized = value.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Counts changed lines between two snippets after stripping identical prefix and suffix lines. */
export function countTextDiff(before: string, after: string): ToolDiffStat {
  const oldLines = linesOf(before);
  const newLines = linesOf(after);
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start += 1;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return { added: newEnd - start, removed: oldEnd - start };
}

function countUnifiedDiff(diffText: string): ToolDiffStat {
  let added = 0;
  let removed = 0;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed };
}

function extractDiff(raw: Record<string, unknown>): ToolDiffStat | undefined {
  let added = 0;
  let removed = 0;
  if (typeof raw.old_string === 'string' || typeof raw.new_string === 'string') {
    const stat = countTextDiff(text(raw.old_string), text(raw.new_string));
    added += stat.added;
    removed += stat.removed;
  } else if (typeof raw.Target === 'string' || typeof raw.Replacement === 'string') {
    const stat = countTextDiff(text(raw.Target), text(raw.Replacement));
    added += stat.added;
    removed += stat.removed;
  } else if (Array.isArray(raw.edits)) {
    for (const item of raw.edits) {
      const edit = record(item);
      const stat = countTextDiff(text(edit.old_string ?? edit.Target), text(edit.new_string ?? edit.Replacement));
      added += stat.added;
      removed += stat.removed;
    }
  } else if (typeof raw.patch === 'string') {
    const stat = countUnifiedDiff(raw.patch);
    added += stat.added;
    removed += stat.removed;
  } else if (Array.isArray(raw.changes)) {
    for (const item of raw.changes) {
      const change = record(item);
      if (typeof change.diff === 'string') {
        const stat = countUnifiedDiff(change.diff);
        added += stat.added;
        removed += stat.removed;
      } else if (typeof change.content === 'string') {
        added += linesOf(change.content).length;
      }
    }
  } else if (typeof raw.content === 'string' || typeof raw.Content === 'string') {
    added += linesOf(text(raw.content ?? raw.Content)).length;
  }
  return added > 0 || removed > 0 ? { added, removed } : undefined;
}

function extractCommand(raw: Record<string, unknown>): string {
  const value = raw.command ?? raw.cmd ?? raw.CommandLine;
  if (Array.isArray(value)) return unwrapShellCommand(value.map(text).join(' '));
  return unwrapShellCommand(text(value));
}

function extractFile(raw: Record<string, unknown>): string {
  for (const key of ['file_path', 'filePath', 'path', 'Path', 'notebook_path', 'TargetFile', 'AbsolutePath']) {
    const value = text(raw[key]).trim();
    if (value) return stripWorkspace(value);
  }
  if (Array.isArray(raw.changes)) {
    const paths = raw.changes.map(item => stripWorkspace(text(record(item).path))).filter(Boolean);
    if (paths.length) return paths.join(', ');
  }
  return '';
}

function stripTitlePrefix(title: string): string {
  return stripWorkspace(title.replace(/^(?:file|read|edit|write|view|open|create|patch|update)\s+/i, '').trim());
}

/** Classifies a tool call and extracts a normalized target and optional diff stats for UI rendering. */
export function describeTool(tool: Pick<Tool, 'title' | 'detail' | 'input'>, hasChildren = false): ToolDisplay {
  const inputObj = record(tool.input);
  const raw = inputObj.rawInput && typeof inputObj.rawInput === 'object' && !Array.isArray(inputObj.rawInput)
    ? record(inputObj.rawInput)
    : inputObj;
  const title = (tool.title || '').trim();
  const detail = stripWorkspace(tool.detail || '');
  const file = extractFile(raw);
  const command = extractCommand(raw);
  const query = cleanLine(text(raw.query ?? raw.Query ?? raw.pattern ?? raw.Pattern));
  const url = cleanLine(text(raw.url ?? raw.Url));
  const description = cleanLine(text(raw.description ?? raw.Description ?? raw.Role));

  const hasEditInput =
    typeof raw.old_string === 'string' || typeof raw.new_string === 'string' ||
    typeof raw.Target === 'string' || typeof raw.Replacement === 'string' ||
    Array.isArray(raw.edits) || typeof raw.patch === 'string' ||
    Array.isArray(raw.changes) ||
    ((typeof raw.content === 'string' || typeof raw.Content === 'string') && Boolean(file));

  let kind: ToolKind;
  if (hasChildren || AGENT_RE.test(title)) {
    kind = 'agent';
  } else if (hasEditInput || EDIT_RE.test(title)) {
    kind = 'edit';
  } else if (WEB_RE.test(title) || /"\s+on\s+Web$/i.test(title) || (Boolean(url) && !file && !command)) {
    kind = 'web';
  } else if (SEARCH_RE.test(title)) {
    kind = 'search';
  } else if (READ_RE.test(title)) {
    kind = 'read';
  } else if (command || CMD_RE.test(title) || SHELL_HEAD_RE.test(title) || SHELL_WRAPPER_RE.test(title)) {
    const cmdText = command || unwrapShellCommand(detail) || (GENERIC_CMD_NAME_RE.test(title) ? '' : unwrapShellCommand(title));
    kind = isReadOnlySearchCommand(cmdText) ? 'search' : 'command';
  } else if (file) {
    kind = 'read';
  } else {
    kind = 'other';
  }

  let target = '';
  if (kind === 'read' || kind === 'edit') {
    target = file || detail || (READ_RE.test(title) || EDIT_RE.test(title) ? stripTitlePrefix(title) : '');
  } else if (kind === 'command') {
    target = command || unwrapShellCommand(detail) || (GENERIC_CMD_NAME_RE.test(title) ? '' : unwrapShellCommand(title));
  } else if (kind === 'search') {
    target = command || query || unwrapShellCommand(detail) || file || (SEARCH_RE.test(title) ? cleanLine(title) : unwrapShellCommand(title));
  } else if (kind === 'web') {
    target = query || url || detail || cleanLine(title.replace(/\s+on\s+Web$/i, '').replace(/^"(.*)"$/, '$1'));
  } else if (kind === 'agent') {
    target = description || detail || (AGENT_RE.test(title) ? '' : cleanLine(title));
  } else {
    target = detail || file || command || query || url;
  }

  const normalizedTarget = cleanLine(target);
  const diff = kind === 'edit' ? extractDiff(raw) : undefined;

  return {
    kind,
    ...(normalizedTarget ? { target: normalizedTarget } : {}),
    ...(diff ? { diff } : {}),
  };
}
