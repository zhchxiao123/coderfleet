// Project name / alias discovery and context matching for 领航.
// Only uses verifiable metadata from the project itself (projects.conf aliases, directory name,
// README heading, package.json name, git remote repo name, or a single-project channel name).
// Never guesses or matches ambiguous / partial words.
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface MatchableProject {
  readonly id: string;
  readonly aliases?: readonly string[];
}

const GENERIC_ALIASES = new Set([
  'workspace', 'workspaces', 'repo', 'repos', 'repository', 'project', 'projects',
  'src', 'source', 'code', 'app', 'apps', 'home', 'root', 'main', 'master',
  'readme', 'overview', 'introduction', 'docs', 'doc', 'documentation', 'index',
  'getting started', 'table of contents', 'about', 'changelog', 'license',
  'untitled', 'temp', 'tmp', 'test', 'tests', 'demo', 'example', 'examples',
]);

const ALIAS_CACHE_TTL_MS = 30_000;
const ALIAS_CACHE_MAX = 256;
const aliasCache = new Map<string, { at: number; aliases: readonly string[] }>();

function readHead(filePath: string, maxBytes = 2048): string {
  if (!existsSync(filePath)) return '';
  let fd = -1;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const bytes = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytes).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd >= 0) try { closeSync(fd); } catch { /* ignore */ }
  }
}

function cleanAlias(raw: string): string {
  let value = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  value = value.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim();
  if (value.length < 2 || value.length > 40) return '';
  if (GENERIC_ALIASES.has(value.toLowerCase())) return '';
  return value;
}

function readmeAliases(projectPath: string): string[] {
  const content = readHead(join(projectPath, 'README.md')) || readHead(join(projectPath, 'readme.md'));
  if (!content) return [];
  const match = /^#\s+(.+)$/m.exec(content);
  if (!match) return [];
  const heading = cleanAlias(match[1] ?? '');
  if (!heading) return [];
  const out = [heading];
  const sep = /\s+(?:[-—–|]|::)\s+|[:：]\s*/u.exec(heading);
  if (sep && sep.index >= 2) {
    const prefix = cleanAlias(heading.slice(0, sep.index));
    if (prefix) out.push(prefix);
  }
  return out;
}

function packageAlias(projectPath: string): string {
  const content = readHead(join(projectPath, 'package.json'));
  if (!content) return '';
  const match = /"name"\s*:\s*"([^"]+)"/.exec(content);
  if (!match) return '';
  const name = (match[1] ?? '').replace(/^@[^/]+\//, '');
  return cleanAlias(name);
}

function gitRemoteAlias(projectPath: string): string {
  const content = readHead(join(projectPath, '.git', 'config'), 4096);
  if (!content) return '';
  const remote = /\[remote\s+"origin"\]([\s\S]*?)(?:\n\[|$)/.exec(content);
  const block = remote ? remote[1]! : content;
  const url = /^\s*url\s*=\s*(\S+)/m.exec(block)?.[1] ?? '';
  if (!url) return '';
  const tail = url.replace(/\/+$/, '').split(/[/:]/).at(-1) ?? '';
  return cleanAlias(tail.replace(/\.git$/i, ''));
}

/**
 * Verifiable aliases for a workspace project, in priority order, deduplicated case-insensitively
 * and excluding the project's own ID. Cached briefly so polling costs no extra disk reads.
 */
export function projectAliases(
  projectPath: string,
  projectId: string,
  record?: Readonly<Record<string, string>>,
): string[] {
  const configured = [record?.ALIAS ?? '', record?.ALIASES ?? ''].filter(Boolean).join(',');
  const cacheKey = projectPath + '\0' + projectId + '\0' + configured;
  const now = Date.now();
  const cached = aliasCache.get(cacheKey);
  if (cached && now - cached.at < ALIAS_CACHE_TTL_MS) return [...cached.aliases];

  const seen = new Set<string>([projectId.trim().toLowerCase()]);
  const result: string[] = [];
  const add = (candidate: string): void => {
    const cleaned = cleanAlias(candidate);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(cleaned);
  };

  if (configured) {
    for (const part of configured.split(/[,，、;；]+/)) add(part);
  }
  if (projectPath) {
    for (const heading of readmeAliases(projectPath)) add(heading);
    add(packageAlias(projectPath));
    add(gitRemoteAlias(projectPath));
    add(basename(projectPath));
  }

  if (aliasCache.size >= ALIAS_CACHE_MAX) aliasCache.clear();
  aliasCache.set(cacheKey, { at: now, aliases: result });
  return result;
}

export function clearProjectAliasCache(): void {
  aliasCache.clear();
}

const ASCII_TOKEN = /^[A-Za-z0-9_.-]+$/;
const ASCII_WORDS = /^[A-Za-z0-9_.\s-]+$/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMatchesTerm(text: string, tokens: ReadonlySet<string>, term: string): boolean {
  const trimmed = term.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (ASCII_TOKEN.test(trimmed)) return tokens.has(lower);
  if (ASCII_WORDS.test(trimmed)) {
    const parts = trimmed.split(/[\s_-]+/).filter(Boolean).map(escapeRegex);
    if (!parts.length) return false;
    return new RegExp('(?<![A-Za-z0-9_.-])' + parts.join('[\\s_-]+') + '(?![A-Za-z0-9_.-])', 'i').test(text);
  }
  return trimmed.length >= 2 && text.toLowerCase().includes(lower);
}

/**
 * Resolves a project string (e.g. from start_work's `project` input) to a project ID.
 * Matches exact ID, case-insensitive unique ID, or case-insensitive unique alias.
 */
export function resolveProjectInput(requested: string, projects: readonly MatchableProject[]): string {
  const trimmed = requested.trim();
  if (!trimmed) return '';
  const exact = projects.find(p => p.id === trimmed);
  if (exact) return exact.id;
  const lower = trimmed.toLowerCase();
  const byId = projects.filter(p => p.id.toLowerCase() === lower);
  if (byId.length === 1) return byId[0]!.id;
  const byAlias = projects.filter(p => (p.aliases ?? []).some(alias => alias.trim().toLowerCase() === lower));
  if (byAlias.length === 1) return byAlias[0]!.id;
  return '';
}

/**
 * Finds all projects explicitly referenced in user text by project ID (word-bounded, case-insensitive)
 * or by a unique alias belonging to exactly one eligible project.
 */
export function matchMentionedProjects(text: string, projects: readonly MatchableProject[]): { id: string; matched: string }[] {
  if (!text.trim() || !projects.length) return [];
  const tokens = new Set((text.match(/[A-Za-z0-9_.-]+/g) ?? []).map(token => token.toLowerCase()));
  const aliasOwners = new Map<string, Set<string>>();
  for (const project of projects) {
    for (const alias of project.aliases ?? []) {
      const key = alias.trim().toLowerCase();
      if (!key) continue;
      let owners = aliasOwners.get(key);
      if (!owners) { owners = new Set(); aliasOwners.set(key, owners); }
      owners.add(project.id);
    }
  }
  const found: { id: string; matched: string }[] = [];
  for (const project of projects) {
    if (textMatchesTerm(text, tokens, project.id)) {
      found.push({ id: project.id, matched: project.id });
      continue;
    }
    const hit = (project.aliases ?? []).find(alias => {
      const key = alias.trim().toLowerCase();
      return (aliasOwners.get(key)?.size ?? 0) === 1 && textMatchesTerm(text, tokens, alias);
    });
    if (hit) found.push({ id: project.id, matched: hit });
  }
  return found;
}
