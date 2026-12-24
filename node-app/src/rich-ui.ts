// Declarative Intelligent UI IR for 领航: a closed set of high-signal engineering primitives
// compiled and validated once on the backend, then rendered natively on desktop (DOM/SVG) and
// mobile (Flutter Widgets/CustomPainter) with zero arbitrary JavaScript execution.
import type { ToolSpec } from './lead-engine.js';

export type RichUiTone = 'neutral' | 'info' | 'good' | 'warn' | 'bad';
export type RichUiActionStyle = 'default' | 'primary';
export type RichUiTimelineStatus = 'done' | 'active' | 'pending' | 'blocked' | 'failed';
export type RichUiLiveSource =
  | 'accounts_quota'
  | 'pending_decisions'
  | 'project_tasks'
  | 'branch_changes'
  | 'schedules_status'
  | 'spend_trends'
  | 'dataset';
export type RichUiLiveTaskStatus = 'wait' | 'run' | 'done' | 'held' | 'all';
export type RichUiChartVariant = 'bar' | 'line' | 'stacked';

export type RichUiAction =
  | { readonly kind: 'conversation'; readonly label: string; readonly conversationId: string; readonly style?: RichUiActionStyle }
  | { readonly kind: 'task'; readonly label: string; readonly taskId: string; readonly style?: RichUiActionStyle }
  | { readonly kind: 'ask'; readonly label: string; readonly askId: string; readonly style?: RichUiActionStyle }
  | { readonly kind: 'draft'; readonly label: string; readonly text: string; readonly style?: RichUiActionStyle };

export interface RichUiMetricItem {
  readonly label: string;
  readonly value: string;
  readonly delta?: string;
  readonly tone?: RichUiTone;
  readonly note?: string;
  /** Optional 0–100 progress bar shown beneath the value (great for quota or completion rate). */
  readonly progress?: number;
}

export interface RichUiGridCard {
  readonly title: string;
  readonly badge?: string;
  readonly tone?: RichUiTone;
  readonly items?: readonly { readonly label: string; readonly value: string }[];
  readonly body?: string;
  readonly actions?: readonly RichUiAction[];
}

export interface RichUiDiffHunk {
  readonly kind: 'same' | 'removed' | 'added';
  readonly text: string;
}

export interface RichUiChartItem {
  readonly label: string;
  readonly value: number;
  readonly ratio: number;
  readonly display: string;
  readonly tone?: RichUiTone;
  readonly note?: string;
}

export interface RichUiChartSeries {
  readonly name: string;
  readonly tone?: RichUiTone;
  /** Non-negative values aligned with `categories`; `null` marks an unknown/missing point (rendered as a gap, never 0). */
  readonly values: readonly (number | null)[];
}

export interface RichUiChartStackSegment {
  readonly label: string;
  readonly value: number;
  readonly ratio: number;
  readonly tone?: RichUiTone;
}

export interface RichUiChartStack {
  readonly label: string;
  readonly totalDisplay?: string;
  readonly segments: readonly RichUiChartStackSegment[];
}

export interface RichUiChartBlock {
  readonly id: string;
  readonly type: 'chart';
  readonly title?: string;
  readonly variant?: RichUiChartVariant;
  readonly unit?: string;
  readonly max: number;
  /** Present for `bar` (default) charts. */
  readonly items?: readonly RichUiChartItem[];
  /** Present for `line` charts. */
  readonly categories?: readonly string[];
  readonly series?: readonly RichUiChartSeries[];
  /** Present for `stacked` charts. */
  readonly stacks?: readonly RichUiChartStack[];
}

export interface RichUiChecklistItem {
  readonly id: string;
  readonly label: string;
  readonly checked: boolean;
  readonly note?: string;
}

export interface RichUiTimelineItem {
  readonly id: string;
  readonly title: string;
  readonly status: RichUiTimelineStatus;
  readonly meta?: string;
  readonly detail?: string;
}

export interface RichUiShowWhen {
  readonly field: string;
  readonly equals: string | boolean;
}

export type RichUiDecisionField =
  | { readonly id: string; readonly kind: 'single'; readonly label: string; readonly options: readonly string[]; readonly defaultValue?: string; readonly required?: boolean; readonly note?: string; readonly showWhen?: RichUiShowWhen }
  | { readonly id: string; readonly kind: 'multi'; readonly label: string; readonly options: readonly string[]; readonly defaultValues?: readonly string[]; readonly note?: string; readonly showWhen?: RichUiShowWhen }
  | { readonly id: string; readonly kind: 'toggle'; readonly label: string; readonly defaultValue?: boolean; readonly note?: string; readonly showWhen?: RichUiShowWhen }
  | { readonly id: string; readonly kind: 'text'; readonly label: string; readonly placeholder?: string; readonly defaultValue?: string; readonly note?: string; readonly showWhen?: RichUiShowWhen }
  | { readonly id: string; readonly kind: 'number'; readonly label: string; readonly min: number; readonly max: number; readonly step: number; readonly defaultValue: number; readonly unit?: string; readonly note?: string; readonly showWhen?: RichUiShowWhen };

export interface RichUiEstimateTerm {
  readonly field: string;
  readonly weight?: number;
  readonly whenEquals?: string | boolean;
  readonly add?: number;
}

export interface RichUiEstimate {
  readonly label: string;
  readonly unit?: string;
  readonly tone?: RichUiTone;
  readonly decimals?: number;
  readonly formula: {
    readonly op: 'linear' | 'product';
    readonly base?: number;
    readonly terms: readonly RichUiEstimateTerm[];
  };
}

export interface RichUiBinding {
  readonly name?: string;
  readonly path?: string;
  readonly conversationId?: string;
  readonly columns: readonly string[];
  readonly chart?: 'line' | 'bar';
  readonly aggregate?: 'sum' | 'avg';
  readonly unit?: string;
}

export interface RichUiLiveQuery {
  readonly binding?: RichUiBinding;
  readonly source: RichUiLiveSource;
  readonly title?: string;
  readonly projectId?: string;
  readonly status?: RichUiLiveTaskStatus;
  readonly days?: number;
  readonly limit: number;
}

export type RichUiAtomicLeafBlock =
  | { readonly id: string; readonly type: 'metrics'; readonly title?: string; readonly items: readonly RichUiMetricItem[] }
  | { readonly id: string; readonly type: 'grid'; readonly title?: string; readonly columns: 2 | 3; readonly cards: readonly RichUiGridCard[] }
  | {
      readonly id: string; readonly type: 'diff'; readonly title?: string;
      readonly beforeLabel: string; readonly afterLabel: string;
      readonly before: string; readonly after: string;
      readonly hunks: readonly RichUiDiffHunk[];
      readonly addedCount: number; readonly removedCount: number;
    }
  | RichUiChartBlock
  | {
      readonly id: string; readonly type: 'table'; readonly title?: string;
      readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[];
      readonly sortable: boolean;
      readonly filterColumn?: number;
      readonly rowActions?: readonly (readonly RichUiAction[] | null)[];
    }
  | { readonly id: string; readonly type: 'checklist'; readonly title?: string; readonly items: readonly RichUiChecklistItem[]; readonly submitLabel?: string; readonly submitPrefix?: string }
  | { readonly id: string; readonly type: 'timeline'; readonly title?: string; readonly items: readonly RichUiTimelineItem[] }
  | { readonly id: string; readonly type: 'code'; readonly title?: string; readonly language?: string; readonly filename?: string; readonly content: string }
  | { readonly id: string; readonly type: 'callout'; readonly tone: RichUiTone; readonly title?: string; readonly text: string }
  | { readonly id: string; readonly type: 'actions'; readonly items: readonly RichUiAction[] }
  | { readonly id: string; readonly type: 'decision'; readonly title?: string; readonly fields: readonly RichUiDecisionField[]; readonly submitLabel: string; readonly submitPrefix?: string; readonly estimates?: readonly RichUiEstimate[] }
  | { readonly id: string; readonly type: 'diagram'; readonly title?: string; readonly caption?: string; readonly source: string };

export interface RichUiMasterDetailItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly tone?: RichUiTone;
  readonly blocks: readonly RichUiAtomicLeafBlock[];
}

export interface RichUiMasterDetailBlock {
  readonly id: string;
  readonly type: 'master_detail';
  readonly title?: string;
  readonly layout?: 'split' | 'stacked';
  readonly items: readonly RichUiMasterDetailItem[];
}

export type RichUiStaticLeafBlock = RichUiAtomicLeafBlock | RichUiMasterDetailBlock;

export interface RichUiLiveBlock extends RichUiLiveQuery {
  readonly id: string;
  readonly type: 'live';
  readonly title: string;
  readonly resolvedAt: string;
  readonly blocks: readonly RichUiStaticLeafBlock[];
}

export type RichUiLeafBlock = RichUiStaticLeafBlock | RichUiLiveBlock;

export interface RichUiTab {
  readonly id: string;
  readonly label: string;
  readonly badge?: string;
  readonly blocks: readonly RichUiLeafBlock[];
}

export type RichUiBlock = RichUiLeafBlock | { readonly id: string; readonly type: 'tabs'; readonly title?: string; readonly tabs: readonly RichUiTab[] };

export interface RichUiSpec {
  readonly version: 1;
  readonly title?: string;
  readonly subtitle?: string;
  readonly blocks: readonly RichUiBlock[];
  /** Backend-computed plain-text summary shared across desktop copy, mobile copy, and fallback rendering. */
  readonly summary?: string;
}

export interface ResolvedRichUiLive {
  readonly title?: string;
  readonly resolvedAt?: string;
  readonly blocks: readonly RichUiStaticLeafBlock[];
}

export interface CompileRichUiOptions {
  /** Authoritative resolver for host-backed `live` blocks. */
  readonly resolveLive?: (query: RichUiLiveQuery) => ResolvedRichUiLive;
}

export type CompileRichUiResult =
  | { readonly ok: true; readonly ui: RichUiSpec; readonly fallbackText: string; readonly hints: readonly string[] }
  | { readonly ok: false; readonly error: string };

const TONES = new Set<RichUiTone>(['neutral', 'info', 'good', 'warn', 'bad']);
const TIMELINE_STATUSES = new Set<RichUiTimelineStatus>(['done', 'active', 'pending', 'blocked', 'failed']);
export const LIVE_SOURCES: ReadonlySet<RichUiLiveSource> = new Set([
  'accounts_quota',
  'pending_decisions',
  'project_tasks',
  'branch_changes',
  'schedules_status',
  'spend_trends',
  'dataset',
]);
const LIVE_TASK_STATUSES = new Set<RichUiLiveTaskStatus>(['wait', 'run', 'done', 'held', 'all']);
export const LIVE_DEFAULT_TITLES: Readonly<Record<RichUiLiveSource, string>> = {
  accounts_quota: '账号池实时额度',
  pending_decisions: '待你拍板',
  project_tasks: '任务实况',
  branch_changes: '开放分支变更审查',
  schedules_status: '定时任务实况',
  spend_trends: '近期 Token 与花费趋势',
  dataset: '数据明细',
};

const MAX_BLOCKS = 16;
const MAX_NESTED_BLOCKS = 8;
const MAX_ITEMS = 24;
const MAX_MASTER_DETAIL_ITEMS = 20;
const MAX_TABLE_COLS = 10;
const MAX_TABLE_ROWS = 40;
const MAX_DIFF_LINES = 120;
const MAX_CODE_CHARS = 8000;
const MAX_DIAGRAM_CHARS = 6000;
const MAX_DECISION_FIELDS = 12;
const MAX_DECISION_OPTIONS = 12;
const MAX_DECISION_ESTIMATES = 6;
const ID_SAFE = /^[A-Za-z0-9._:-]{1,96}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.replace(/\r\n?/g, '\n').trim();
  return trimmed.length > max ? trimmed.slice(0, max - 1) + '…' : trimmed;
}

function cleanMultiline(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\r\n?/g, '\n');
  return normalized.length > max ? normalized.slice(0, max - 1) + '…' : normalized;
}

function sanitizeMermaid(raw: string): string {
  return raw
    .replace(/%%\{[\s\S]*?\}%%/g, '')
    .split('\n')
    .filter(line => !/^\s*click\s+\S+\s+(?:href|call)\b/i.test(line))
    .join('\n')
    .trim();
}

function toneOf(value: unknown, fallback: RichUiTone = 'neutral'): RichUiTone {
  return typeof value === 'string' && TONES.has(value as RichUiTone) ? value as RichUiTone : fallback;
}

function styleOf(value: unknown): RichUiActionStyle | undefined {
  return value === 'primary' ? 'primary' : value === 'default' ? 'default' : undefined;
}

function parseAction(raw: unknown, path: string): RichUiAction | string {
  if (!isRecord(raw)) return `${path} 必须是对象`;
  const kind = raw.kind;
  const label = cleanText(raw.label, 48);
  if (!label) return `${path}.label 不能为空`;
  const style = styleOf(raw.style);
  if (kind === 'conversation') {
    const conversationId = cleanText(raw.conversationId ?? raw.id, 96);
    if (!ID_SAFE.test(conversationId)) return `${path}.conversationId 无效`;
    return { kind: 'conversation', label, conversationId, ...(style ? { style } : {}) };
  }
  if (kind === 'task') {
    const taskId = cleanText(raw.taskId ?? raw.id, 96);
    if (!ID_SAFE.test(taskId)) return `${path}.taskId 无效`;
    return { kind: 'task', label, taskId, ...(style ? { style } : {}) };
  }
  if (kind === 'ask') {
    const askId = cleanText(raw.askId ?? raw.id, 96);
    if (!ID_SAFE.test(askId)) return `${path}.askId 无效`;
    return { kind: 'ask', label, askId, ...(style ? { style } : {}) };
  }
  if (kind === 'draft') {
    const text = cleanText(raw.text, 600);
    if (!text) return `${path}.text 不能为空`;
    return { kind: 'draft', label, text, ...(style ? { style } : {}) };
  }
  return `${path}.kind 仅支持 conversation、task、ask 或 draft`;
}

function parseActionsList(raw: unknown, path: string, max = 6): RichUiAction[] | string {
  if (!Array.isArray(raw) || !raw.length) return `${path} 至少需要一个动作`;
  if (raw.length > max) return `${path} 最多 ${max} 个动作`;
  const out: RichUiAction[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const parsed = parseAction(raw[i], `${path}[${i}]`);
    if (typeof parsed === 'string') return parsed;
    out.push(parsed);
  }
  return out;
}

const DATASET_FIELDS = new Set(['name', 'path', 'conversationId', 'columns', 'chart', 'aggregate', 'unit']);
export function validColumns(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_TABLE_COLS && new Set(value).size === value.length
    && value.every(v => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= 48 && !/[\x00-\x1f]/.test(v));
}

/** Keep only the data reference and projection. No connection settings, executable expressions or raw rows. */
function parseBinding(raw: unknown, path: string): RichUiBinding | string {
  if (!isRecord(raw) || Object.keys(raw).some(k => !DATASET_FIELDS.has(k))) return path + ' 仅支持 ' + [...DATASET_FIELDS].join('、');
  const { name, path: file, conversationId, columns, chart, aggregate, unit } = raw;
  if (!validColumns(columns)) return path + '.columns 需要 1–10 个不重复的列名';
  if (chart !== undefined && chart !== 'line' && chart !== 'bar') return path + '.chart 仅支持 line、bar';
  if (aggregate !== undefined && aggregate !== 'sum' && aggregate !== 'avg') return path + '.aggregate 仅支持 sum、avg';
  if ((chart || aggregate) && columns.length < 2) return path + ' 第一列为标签，第二列为数值';
  if (unit !== undefined && (typeof unit !== 'string' || unit.length > 16)) return path + '.unit 最多 16 字';
  const view = { columns, chart, aggregate, unit } as const;
  if (name !== undefined) {
    if (typeof name !== 'string' || !ID_SAFE.test(name) || file !== undefined || conversationId !== undefined) return path + '.name 必须是单独的已配置数据源名';
    return { name, ...view };
  }
  if (typeof file !== 'string' || file.length > 512 || /[\\\x00-\x1f]/.test(file) || file.split('/').some(p => p === '.' || p === '..')
    || !/\.(csv|json)$/i.test(file)) return path + '.path 需要有效的 CSV 或 JSON 文件路径';
  if (conversationId !== undefined && (typeof conversationId !== 'string' || !ID_SAFE.test(conversationId))) return path + '.conversationId 无效';
  return { path: file, conversationId, ...view };
}

/** Shared validator for host-backed `live` block queries (used by both `present_ui` compiler and `POST /api/lead/ui/live`). */
export function parseLiveQuery(raw: unknown, path = 'live'): RichUiLiveQuery | string {
  if (!isRecord(raw)) return `${path} 必须是对象`;
  const source = cleanText(raw.source, 40) as RichUiLiveSource;
  if (!LIVE_SOURCES.has(source)) {
    return `${path}.source 仅支持 ${[...LIVE_SOURCES].join('、')}`;
  }
  const title = cleanText(raw.title, 80);
  if (source === 'dataset') {
    const binding = parseBinding(raw.binding, path + '.binding');
    if (typeof binding === 'string') return binding;
    const limit = raw.limit ?? 20;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20) return path + '.limit 需要 1–20 的整数';
    return { source, binding, limit, ...(title ? { title } : {}) };
  }
  const projectId = cleanText(raw.projectId ?? raw.project, 96);
  if (projectId && !ID_SAFE.test(projectId)) return `${path}.projectId 无效`;
  const rawStatus = cleanText(raw.status, 16) as RichUiLiveTaskStatus;
  const status = rawStatus && LIVE_TASK_STATUSES.has(rawStatus) ? rawStatus : undefined;
  const daysNum = typeof raw.days === 'number' && Number.isFinite(raw.days) ? Math.round(raw.days) : undefined;
  const days = daysNum !== undefined ? Math.max(3, Math.min(30, daysNum)) : undefined;
  const limitNum = typeof raw.limit === 'number' && Number.isFinite(raw.limit) ? Math.round(raw.limit) : 8;
  const limit = Math.max(1, Math.min(20, limitNum));
  return {
    source,
    ...(title ? { title } : {}),
    ...(projectId ? { projectId } : {}),
    ...(status ? { status } : {}),
    ...(days !== undefined ? { days } : {}),
    limit,
  };
}

/** Stable cache key for a parsed live query, used when pre-resolving async live sources before compilation. */
export function liveQueryKey(query: RichUiLiveQuery): string {
  return JSON.stringify([query.source, query.projectId ?? '', query.status ?? '', query.days ?? '', query.limit, query.title ?? '', query.binding]);
}

/** Collects all valid `live` queries inside raw `present_ui` input (top-level and inside `tabs`) for async pre-resolution. */
export function collectLiveQueries(raw: unknown): RichUiLiveQuery[] {
  if (!isRecord(raw) || !Array.isArray(raw.blocks)) return [];
  const out: RichUiLiveQuery[] = [];
  const seen = new Set<string>();
  const add = (candidate: unknown): void => {
    if (!isRecord(candidate) || candidate.type !== 'live') return;
    const parsed = parseLiveQuery(candidate);
    if (typeof parsed === 'string') return;
    const key = liveQueryKey(parsed);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(parsed);
  };
  for (const block of raw.blocks.slice(0, MAX_BLOCKS)) {
    if (!isRecord(block)) continue;
    if (block.type === 'live') add(block);
    else if (block.type === 'tabs' && Array.isArray(block.tabs)) {
      for (const tab of block.tabs.slice(0, 6)) {
        if (!isRecord(tab) || !Array.isArray(tab.blocks)) continue;
        for (const child of tab.blocks.slice(0, MAX_NESTED_BLOCKS)) add(child);
      }
    }
  }
  return out;
}

/**
 * Line-level LCS diff computed once on the backend so desktop and mobile show identical hunks
 * without duplicating diff logic on both clients.
 */
export function computeLineDiff(beforeText: string, afterText: string): { hunks: RichUiDiffHunk[]; addedCount: number; removedCount: number } {
  const before = beforeText === '' ? [] : beforeText.split('\n').slice(0, MAX_DIFF_LINES);
  const after = afterText === '' ? [] : afterText.split('\n').slice(0, MAX_DIFF_LINES);
  const m = before.length;
  const n = after.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const next = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j -= 1) {
      row[j] = before[i] === after[j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!);
    }
  }
  const hunks: RichUiDiffHunk[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (before[i] === after[j]) {
      hunks.push({ kind: 'same', text: before[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      hunks.push({ kind: 'removed', text: before[i]! });
      removedCount += 1;
      i += 1;
    } else {
      hunks.push({ kind: 'added', text: after[j]! });
      addedCount += 1;
      j += 1;
    }
  }
  while (i < m) { hunks.push({ kind: 'removed', text: before[i++]! }); removedCount += 1; }
  while (j < n) { hunks.push({ kind: 'added', text: after[j++]! }); addedCount += 1; }
  return { hunks, addedCount, removedCount };
}

function parseNonNegativeNumber(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : Number.NaN;
  if (typeof raw !== 'string') return Number.NaN;
  const cleaned = raw.trim().replace(/^[$€¥£+]/, '').replace(/,/g, '').replace(/(?:%|ms|kb|mb|gb|tb|s|次|条|个|项)$/i, '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return Number.NaN;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.NaN;
}

function parseProgress(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = parseNonNegativeNumber(raw);
  if (Number.isNaN(num)) return undefined;
  return Math.round(Math.min(100, Math.max(0, num)) * 10) / 10;
}

function timelineStatusOf(value: unknown): RichUiTimelineStatus {
  return typeof value === 'string' && TIMELINE_STATUSES.has(value as RichUiTimelineStatus)
    ? value as RichUiTimelineStatus
    : 'pending';
}

function parseShowWhen(raw: unknown, path: string): RichUiShowWhen | undefined | string {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) return `${path}.showWhen 必须是对象`;
  const field = cleanText(raw.field, 96);
  if (!ID_SAFE.test(field)) return `${path}.showWhen.field 无效`;
  if (typeof raw.equals === 'boolean') return { field, equals: raw.equals };
  if (typeof raw.equals === 'string') {
    const eq = cleanText(raw.equals, 64);
    if (!eq) return `${path}.showWhen.equals 不能为空`;
    return { field, equals: eq };
  }
  return `${path}.showWhen.equals 必须是字符串或布尔值`;
}

function parseDecisionField(raw: unknown, index: number, path: string): RichUiDecisionField | string {
  if (!isRecord(raw)) return `${path} 必须是对象`;
  const kind = raw.kind;
  const label = cleanText(raw.label, 80);
  if (!label) return `${path}.label 不能为空`;
  const id = ID_SAFE.test(String(raw.id ?? '')) ? String(raw.id) : `f${index}`;
  const note = cleanText(raw.note, 140);
  const showWhen = parseShowWhen(raw.showWhen, path);
  if (typeof showWhen === 'string') return showWhen;

  if (kind === 'single' || kind === 'multi') {
    if (!Array.isArray(raw.options)) return `${path}.options 必须是数组`;
    const options = [...new Set(raw.options.slice(0, MAX_DECISION_OPTIONS).map(opt => cleanText(String(opt ?? ''), 48)).filter(Boolean))];
    if (options.length < 2) return `${path}.options 至少需要 2 个不重复选项`;
    if (kind === 'single') {
      const def = cleanText(raw.defaultValue, 48);
      const defaultValue = def && options.includes(def) ? def : undefined;
      return {
        id, kind: 'single', label, options,
        ...(defaultValue ? { defaultValue } : {}),
        ...(raw.required === true ? { required: true } : {}),
        ...(note ? { note } : {}),
        ...(showWhen ? { showWhen } : {}),
      };
    }
    const defs = Array.isArray(raw.defaultValues)
      ? raw.defaultValues.map(item => cleanText(String(item ?? ''), 48)).filter(item => options.includes(item))
      : [];
    return {
      id, kind: 'multi', label, options,
      ...(defs.length ? { defaultValues: [...new Set(defs)] } : {}),
      ...(note ? { note } : {}),
      ...(showWhen ? { showWhen } : {}),
    };
  }
  if (kind === 'toggle') {
    return {
      id, kind: 'toggle', label, defaultValue: raw.defaultValue === true,
      ...(note ? { note } : {}),
      ...(showWhen ? { showWhen } : {}),
    };
  }
  if (kind === 'text') {
    const placeholder = cleanText(raw.placeholder, 80);
    const defaultValue = cleanText(raw.defaultValue, 200);
    return {
      id, kind: 'text', label,
      ...(placeholder ? { placeholder } : {}),
      ...(defaultValue ? { defaultValue } : {}),
      ...(note ? { note } : {}),
      ...(showWhen ? { showWhen } : {}),
    };
  }
  if (kind === 'number') {
    const min = typeof raw.min === 'number' && Number.isFinite(raw.min) ? raw.min : 0;
    const max = typeof raw.max === 'number' && Number.isFinite(raw.max) ? raw.max : 100;
    if (max <= min) return `${path}.max 必须大于 min`;
    const rawStep = typeof raw.step === 'number' && Number.isFinite(raw.step) && raw.step > 0 ? raw.step : 1;
    const step = Math.min(rawStep, max - min);
    const rawDef = typeof raw.defaultValue === 'number' && Number.isFinite(raw.defaultValue) ? raw.defaultValue : min;
    const defaultValue = Math.min(max, Math.max(min, rawDef));
    const unit = cleanText(raw.unit, 16);
    return {
      id, kind: 'number', label, min, max, step, defaultValue,
      ...(unit ? { unit } : {}),
      ...(note ? { note } : {}),
      ...(showWhen ? { showWhen } : {}),
    };
  }
  return `${path}.kind 仅支持 single、multi、toggle、text 或 number`;
}

function parseDecisionEstimates(raw: unknown, fieldIds: ReadonlySet<string>, path: string): RichUiEstimate[] | undefined | string {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return `${path}.estimates 必须是数组`;
  const out: RichUiEstimate[] = [];
  for (const [index, entry] of raw.slice(0, MAX_DECISION_ESTIMATES).entries()) {
    const ep = `${path}.estimates[${index}]`;
    if (!isRecord(entry)) return `${ep} 必须是对象`;
    const label = cleanText(entry.label, 48);
    if (!label) return `${ep}.label 不能为空`;
    if (!isRecord(entry.formula)) return `${ep}.formula 必须是对象`;
    const op = entry.formula.op === 'product' ? 'product' : 'linear';
    const base = typeof entry.formula.base === 'number' && Number.isFinite(entry.formula.base)
      ? entry.formula.base
      : (op === 'product' ? 1 : 0);
    if (!Array.isArray(entry.formula.terms) || !entry.formula.terms.length) return `${ep}.formula.terms 至少需要 1 项`;
    const terms: RichUiEstimateTerm[] = [];
    for (const [ti, rawTerm] of entry.formula.terms.slice(0, 10).entries()) {
      const tp = `${ep}.formula.terms[${ti}]`;
      if (!isRecord(rawTerm)) return `${tp} 必须是对象`;
      const field = cleanText(rawTerm.field, 96);
      if (!fieldIds.has(field)) return `${tp}.field 引用了不存在的字段 ${field}`;
      const weight = typeof rawTerm.weight === 'number' && Number.isFinite(rawTerm.weight) ? rawTerm.weight : undefined;
      const add = typeof rawTerm.add === 'number' && Number.isFinite(rawTerm.add) ? rawTerm.add : undefined;
      let whenEquals: string | boolean | undefined;
      if (typeof rawTerm.whenEquals === 'boolean') whenEquals = rawTerm.whenEquals;
      else if (typeof rawTerm.whenEquals === 'string') whenEquals = cleanText(rawTerm.whenEquals, 64);
      terms.push({
        field,
        ...(weight !== undefined ? { weight } : {}),
        ...(whenEquals !== undefined ? { whenEquals } : {}),
        ...(add !== undefined ? { add } : {}),
      });
    }
    const unit = cleanText(entry.unit, 16);
    const tone = entry.tone !== undefined ? toneOf(entry.tone) : undefined;
    const decimals = typeof entry.decimals === 'number' && Number.isFinite(entry.decimals)
      ? Math.max(0, Math.min(4, Math.round(entry.decimals)))
      : undefined;
    out.push({
      label,
      ...(unit ? { unit } : {}),
      ...(tone ? { tone } : {}),
      ...(decimals !== undefined ? { decimals } : {}),
      formula: { op, base, terms },
    });
  }
  return out.length ? out : undefined;
}

/** Safe, deterministic declarative estimator shared by backend verification and mirrored identically on desktop & mobile. */
export function evaluateDecisionEstimates(
  estimates: readonly RichUiEstimate[],
  values: Readonly<Record<string, unknown>>,
): { label: string; value: number; display: string; tone?: RichUiTone }[] {
  return estimates.map(est => {
    const { op, base = op === 'product' ? 1 : 0, terms } = est.formula;
    let acc = base;
    for (const term of terms) {
      const rawVal = values[term.field];
      if (term.whenEquals !== undefined) {
        if (rawVal === term.whenEquals) {
          if (op === 'product') acc *= (term.weight ?? 1);
          else acc += (term.add ?? term.weight ?? 0);
        }
        continue;
      }
      const num = typeof rawVal === 'number' && Number.isFinite(rawVal)
        ? rawVal
        : Array.isArray(rawVal) ? rawVal.length
        : rawVal === true ? 1
        : 0;
      if (op === 'product') acc *= (num * (term.weight ?? 1) + (term.add ?? 0));
      else acc += num * (term.weight ?? 1) + (term.add ?? 0);
    }
    const decimals = est.decimals ?? (Math.abs(acc) < 10 && !Number.isInteger(acc) ? 2 : 0);
    const rounded = Number(acc.toFixed(decimals));
    const formatted = decimals > 0 ? rounded.toFixed(decimals) : String(Math.round(rounded));
    const display = est.unit ? (est.unit.startsWith('$') || est.unit.startsWith('¥') ? `${est.unit}${formatted}` : `${formatted}${est.unit}`) : formatted;
    return { label: est.label, value: rounded, display, ...(est.tone ? { tone: est.tone } : {}) };
  });
}

function parseChartBlock(raw: Record<string, unknown>, id: string, title: string, path: string): RichUiChartBlock | string {
  const unit = cleanText(raw.unit, 16);
  const rawVariant = cleanText(raw.variant, 16);
  const variant: RichUiChartVariant =
    rawVariant === 'line' || (!rawVariant && Array.isArray(raw.series)) ? 'line'
    : rawVariant === 'stacked' || (!rawVariant && Array.isArray(raw.stacks)) ? 'stacked'
    : 'bar';

  if (variant === 'line') {
    if (!Array.isArray(raw.categories) || raw.categories.length < 2) return `${path}.categories 至少需要 2 个横轴点`;
    const categories = raw.categories.slice(0, 30).map(item => cleanText(String(item ?? ''), 24));
    if (categories.some(c => !c)) return `${path}.categories 不能有空标签`;
    if (!Array.isArray(raw.series) || !raw.series.length) return `${path}.series 至少需要 1 条折线`;
    const series: RichUiChartSeries[] = [];
    let highest = 0;
    for (const [index, entry] of raw.series.slice(0, 4).entries()) {
      if (!isRecord(entry)) return `${path}.series[${index}] 必须是对象`;
      const name = cleanText(entry.name, 48);
      if (!name) return `${path}.series[${index}].name 不能为空`;
      if (!Array.isArray(entry.values) || entry.values.length !== categories.length) {
        return `${path}.series[${index}].values 长度必须与 categories 一致（${categories.length}）`;
      }
      const values: (number | null)[] = [];
      let nonNullCount = 0;
      for (const [vi, rawV] of entry.values.entries()) {
        if (rawV === null) {
          values.push(null);
          continue;
        }
        const v = parseNonNegativeNumber(rawV);
        if (Number.isNaN(v)) return `${path}.series[${index}].values[${vi}] 必须是非负数字或 null`;
        if (v > highest) highest = v;
        nonNullCount += 1;
        values.push(v);
      }
      if (!nonNullCount) return `${path}.series[${index}].values 至少需要 1 个有效数值`;
      const tone = entry.tone !== undefined ? toneOf(entry.tone) : undefined;
      series.push({ name, ...(tone ? { tone } : {}), values });
    }
    const maxParsed = parseNonNegativeNumber(raw.max);
    const maxInput = !Number.isNaN(maxParsed) && maxParsed > 0 ? maxParsed : 0;
    const peak = Math.max(maxInput, highest, 1);
    return {
      id, type: 'chart', variant: 'line',
      ...(title ? { title } : {}), ...(unit ? { unit } : {}),
      max: peak, categories, series,
    };
  }

  if (variant === 'stacked') {
    if (!Array.isArray(raw.stacks) || !raw.stacks.length) return `${path}.stacks 至少需要 1 组堆叠条`;
    const stacks: RichUiChartStack[] = [];
    let maxTotal = 0;
    for (const [index, entry] of raw.stacks.slice(0, 16).entries()) {
      if (!isRecord(entry)) return `${path}.stacks[${index}] 必须是对象`;
      const label = cleanText(entry.label, 64);
      if (!label) return `${path}.stacks[${index}].label 不能为空`;
      if (!Array.isArray(entry.segments) || !entry.segments.length) return `${path}.stacks[${index}].segments 至少需要 1 段`;
      const rawSegs: { label: string; value: number; tone?: RichUiTone }[] = [];
      let sum = 0;
      for (const [si, seg] of entry.segments.slice(0, 8).entries()) {
        if (!isRecord(seg)) return `${path}.stacks[${index}].segments[${si}] 必须是对象`;
        const segLabel = cleanText(seg.label, 40);
        const val = parseNonNegativeNumber(seg.value);
        if (!segLabel || Number.isNaN(val)) return `${path}.stacks[${index}].segments[${si}] 需要有效的 label 和非负数字 value`;
        sum += val;
        const tone = seg.tone !== undefined ? toneOf(seg.tone) : undefined;
        rawSegs.push({ label: segLabel, value: val, ...(tone ? { tone } : {}) });
      }
      if (sum > maxTotal) maxTotal = sum;
      const denom = sum > 0 ? sum : 1;
      const segments: RichUiChartStackSegment[] = rawSegs.map(seg => ({
        ...seg,
        ratio: Number((seg.value / denom).toFixed(4)),
      }));
      const totalDisplay = cleanText(entry.totalDisplay, 32) || (unit ? `${Number(sum.toFixed(2))}${unit}` : String(Number(sum.toFixed(2))));
      stacks.push({ label, totalDisplay, segments });
    }
    return {
      id, type: 'chart', variant: 'stacked',
      ...(title ? { title } : {}), ...(unit ? { unit } : {}),
      max: Math.max(maxTotal, 1), stacks,
    };
  }

  // Default: bar chart
  if (!Array.isArray(raw.items) || !raw.items.length) return `${path}.items 至少需要 1 项`;
  const parsedItems: { label: string; value: number; display: string; tone?: RichUiTone; note?: string }[] = [];
  for (const [index, entry] of raw.items.slice(0, MAX_ITEMS).entries()) {
    if (!isRecord(entry)) return `${path}.items[${index}] 必须是对象`;
    const label = cleanText(entry.label, 64);
    const value = parseNonNegativeNumber(entry.value);
    if (!label || Number.isNaN(value)) return `${path}.items[${index}] 需要有效的 label 和非负数字 value`;
    const rawDisplay = typeof entry.value === 'string' ? cleanText(entry.value, 32) : '';
    const display = cleanText(entry.display, 32) || rawDisplay || (unit ? `${value}${unit}` : String(value));
    const tone = entry.tone !== undefined ? toneOf(entry.tone) : undefined;
    const note = cleanText(entry.note, 80);
    parsedItems.push({ label, value, display, ...(tone ? { tone } : {}), ...(note ? { note } : {}) });
  }
  const maxParsed = parseNonNegativeNumber(raw.max);
  const maxInput = !Number.isNaN(maxParsed) && maxParsed > 0 ? maxParsed : 0;
  const peak = Math.max(maxInput, ...parsedItems.map(item => item.value), 1);
  const items: RichUiChartItem[] = parsedItems.map(item => ({
    ...item,
    ratio: Math.min(1, Math.max(0, Number((item.value / peak).toFixed(4)))),
  }));
  return { id, type: 'chart', ...(title ? { title } : {}), ...(unit ? { unit } : {}), max: peak, items };
}

function parseAtomicLeafBlock(raw: unknown, id: string, path: string, hints: string[]): RichUiAtomicLeafBlock | string {
  if (!isRecord(raw)) return `${path} 必须是对象`;
  const type = raw.type;
  const title = cleanText(raw.title, 80);

  if (type === 'metrics') {
    if (!Array.isArray(raw.items) || !raw.items.length) return `${path}.items 至少需要 1 项`;
    const items: RichUiMetricItem[] = [];
    for (const [index, entry] of raw.items.slice(0, 8).entries()) {
      if (!isRecord(entry)) return `${path}.items[${index}] 必须是对象`;
      const label = cleanText(entry.label, 48);
      const value = cleanText(String(entry.value ?? ''), 48);
      if (!label || !value) return `${path}.items[${index}] 需要 label 和 value`;
      if (value.length > 20 && !entry.note) hints.push('metrics.value 建议保持简短数值，补充说明放 note 字段');
      const delta = cleanText(entry.delta, 32);
      const note = cleanText(entry.note, 80);
      const tone = entry.tone !== undefined ? toneOf(entry.tone) : undefined;
      const progress = parseProgress(entry.progress);
      items.push({
        label,
        value,
        ...(delta ? { delta } : {}),
        ...(tone ? { tone } : {}),
        ...(note ? { note } : {}),
        ...(progress !== undefined ? { progress } : {}),
      });
    }
    return { id, type: 'metrics', ...(title ? { title } : {}), items };
  }

  if (type === 'grid') {
    if (!Array.isArray(raw.cards) || !raw.cards.length) return `${path}.cards 至少需要 1 张卡片`;
    const columns: 2 | 3 = raw.columns === 3 ? 3 : 2;
    const cards: RichUiGridCard[] = [];
    for (const [index, entry] of raw.cards.slice(0, 6).entries()) {
      if (!isRecord(entry)) return `${path}.cards[${index}] 必须是对象`;
      const cardTitle = cleanText(entry.title, 64);
      if (!cardTitle) return `${path}.cards[${index}].title 不能为空`;
      const badge = cleanText(entry.badge, 32);
      const tone = entry.tone !== undefined ? toneOf(entry.tone) : undefined;
      const body = cleanText(entry.body, 400);
      const items = Array.isArray(entry.items)
        ? entry.items.slice(0, 10).flatMap(item => {
            if (!isRecord(item)) return [];
            const label = cleanText(item.label, 48);
            const value = cleanText(String(item.value ?? ''), 120);
            return label && value ? [{ label, value }] : [];
          })
        : [];
      let actions: RichUiAction[] | undefined;
      if (entry.actions !== undefined) {
        const parsed = parseActionsList(entry.actions, `${path}.cards[${index}].actions`);
        if (typeof parsed === 'string') return parsed;
        actions = parsed;
      }
      if (!items.length && !body && !actions?.length) return `${path}.cards[${index}] 至少需要 items、body 或 actions 之一`;
      cards.push({
        title: cardTitle,
        ...(badge ? { badge } : {}),
        ...(tone ? { tone } : {}),
        ...(items.length ? { items } : {}),
        ...(body ? { body } : {}),
        ...(actions?.length ? { actions } : {}),
      });
    }
    return { id, type: 'grid', ...(title ? { title } : {}), columns, cards };
  }

  if (type === 'diff') {
    const before = cleanMultiline(raw.before, 6000);
    const after = cleanMultiline(raw.after, 6000);
    if (!before && !after) return `${path} 需要 before 或 after`;
    const beforeLabel = cleanText(raw.beforeLabel, 32) || '原文';
    const afterLabel = cleanText(raw.afterLabel, 32) || '改后';
    const { hunks, addedCount, removedCount } = computeLineDiff(before, after);
    return { id, type: 'diff', ...(title ? { title } : {}), beforeLabel, afterLabel, before, after, hunks, addedCount, removedCount };
  }

  if (type === 'chart') {
    return parseChartBlock(raw, id, title, path);
  }

  if (type === 'table') {
    if (!Array.isArray(raw.columns) || !raw.columns.length) return `${path}.columns 至少需要 1 列`;
    const rawCols = raw.columns.slice(0, MAX_TABLE_COLS).map(col => cleanText(String(col ?? ''), 48));
    if (rawCols.some(col => !col)) return `${path}.columns 不能有空表头`;
    if (!Array.isArray(raw.rows) || !raw.rows.length) return `${path}.rows 至少需要 1 行`;
    const rawRows: string[][] = [];
    for (const [index, row] of raw.rows.slice(0, MAX_TABLE_ROWS).entries()) {
      if (Array.isArray(row)) {
        rawRows.push(rawCols.map((_, colIndex) => cleanText(String(row[colIndex] ?? ''), 200)));
      } else if (isRecord(row)) {
        rawRows.push(rawCols.map(col => cleanText(String(row[col] ?? ''), 200)));
      } else {
        return `${path}.rows[${index}] 必须是数组或对象`;
      }
    }
    // Auto-polish: strip columns that are completely empty across every row (while keeping at least 1 column).
    const keepIdx = rawCols.map((_, colIdx) => colIdx).filter(colIdx => rawRows.some(row => row[colIdx]));
    const activeIdx = keepIdx.length ? keepIdx : rawCols.map((_, colIdx) => colIdx);
    const columns = activeIdx.map(colIdx => rawCols[colIdx]!);
    const rows = rawRows.map(row => activeIdx.map(colIdx => row[colIdx]!));
    if (columns.length > 6) hints.push('表格超过 6 列在窄屏和手机上较拥挤，建议精简为 3–5 列');
    const sortable = raw.sortable !== false;

    let filterColumn: number | undefined;
    if (typeof raw.filterColumn === 'number' && Number.isInteger(raw.filterColumn) && raw.filterColumn >= 0 && raw.filterColumn < rawCols.length) {
      const remapped = activeIdx.indexOf(raw.filterColumn);
      if (remapped >= 0) filterColumn = remapped;
    }

    let rowActions: (RichUiAction[] | null)[] | undefined;
    if (Array.isArray(raw.rowActions)) {
      const parsedActions: (RichUiAction[] | null)[] = [];
      let hasAny = false;
      for (let i = 0; i < rows.length; i += 1) {
        const entry = raw.rowActions[i];
        if (!entry || (Array.isArray(entry) && !entry.length)) {
          parsedActions.push(null);
          continue;
        }
        const list = Array.isArray(entry) ? entry : [entry];
        const parsed = parseActionsList(list, `${path}.rowActions[${i}]`, 3);
        if (typeof parsed === 'string') return parsed;
        parsedActions.push(parsed);
        hasAny = true;
      }
      if (hasAny) rowActions = parsedActions;
    }

    return {
      id, type: 'table', ...(title ? { title } : {}), columns, rows, sortable,
      ...(filterColumn !== undefined ? { filterColumn } : {}),
      ...(rowActions ? { rowActions } : {}),
    };
  }

  if (type === 'checklist') {
    if (!Array.isArray(raw.items) || !raw.items.length) return `${path}.items 至少需要 1 项`;
    const items: RichUiChecklistItem[] = [];
    for (const [index, entry] of raw.items.slice(0, MAX_ITEMS).entries()) {
      if (!isRecord(entry)) return `${path}.items[${index}] 必须是对象`;
      const label = cleanText(entry.label, 140);
      if (!label) return `${path}.items[${index}].label 不能为空`;
      const itemId = ID_SAFE.test(String(entry.id ?? '')) ? String(entry.id) : `c${index}`;
      const note = cleanText(entry.note, 120);
      items.push({ id: itemId, label, checked: entry.checked === true, ...(note ? { note } : {}) });
    }
    const submitLabel = cleanText(raw.submitLabel, 36);
    const submitPrefix = cleanText(raw.submitPrefix, 120);
    return { id, type: 'checklist', ...(title ? { title } : {}), items, ...(submitLabel ? { submitLabel } : {}), ...(submitPrefix ? { submitPrefix } : {}) };
  }

  if (type === 'timeline') {
    if (!Array.isArray(raw.items) || !raw.items.length) return `${path}.items 至少需要 1 个节点`;
    const items: RichUiTimelineItem[] = [];
    for (const [index, entry] of raw.items.slice(0, MAX_ITEMS).entries()) {
      if (!isRecord(entry)) return `${path}.items[${index}] 必须是对象`;
      const itemTitle = cleanText(entry.title, 120);
      if (!itemTitle) return `${path}.items[${index}].title 不能为空`;
      const itemId = ID_SAFE.test(String(entry.id ?? '')) ? String(entry.id) : `tl${index}`;
      const status = timelineStatusOf(entry.status);
      const meta = cleanText(entry.meta, 64);
      const detail = cleanText(entry.detail, 260);
      items.push({ id: itemId, title: itemTitle, status, ...(meta ? { meta } : {}), ...(detail ? { detail } : {}) });
    }
    return { id, type: 'timeline', ...(title ? { title } : {}), items };
  }

  if (type === 'code') {
    const content = cleanMultiline(raw.content ?? raw.code, MAX_CODE_CHARS).replace(/\n+$/, '');
    if (!content.trim()) return `${path}.content 不能为空`;
    const language = cleanText(raw.language ?? raw.lang, 32);
    const filename = cleanText(raw.filename ?? raw.path, 120);
    return { id, type: 'code', ...(title ? { title } : {}), ...(language ? { language } : {}), ...(filename ? { filename } : {}), content };
  }

  if (type === 'callout') {
    const text = cleanText(raw.text, 600);
    if (!text) return `${path}.text 不能为空`;
    return { id, type: 'callout', tone: toneOf(raw.tone, 'info'), ...(title ? { title } : {}), text };
  }

  if (type === 'actions') {
    const parsed = parseActionsList(raw.items, `${path}.items`);
    if (typeof parsed === 'string') return parsed;
    return { id, type: 'actions', items: parsed };
  }

  if (type === 'decision') {
    if (!Array.isArray(raw.fields) || !raw.fields.length) return `${path}.fields 至少需要 1 个决策项`;
    const fields: RichUiDecisionField[] = [];
    for (const [index, entry] of raw.fields.slice(0, MAX_DECISION_FIELDS).entries()) {
      const parsed = parseDecisionField(entry, index, `${path}.fields[${index}]`);
      if (typeof parsed === 'string') return parsed;
      fields.push(parsed);
    }
    const fieldIds = new Set(fields.map(f => f.id));
    for (const field of fields) {
      if (field.showWhen && !fieldIds.has(field.showWhen.field)) {
        return `${path}.fields(${field.id}).showWhen 引用了不存在的字段 ${field.showWhen.field}`;
      }
      if (field.showWhen && field.showWhen.field === field.id) {
        return `${path}.fields(${field.id}).showWhen 不能引用自身`;
      }
    }
    const estimates = parseDecisionEstimates(raw.estimates, fieldIds, path);
    if (typeof estimates === 'string') return estimates;
    const submitLabel = cleanText(raw.submitLabel, 36) || '确认拍板';
    const submitPrefix = cleanText(raw.submitPrefix, 120);
    return {
      id, type: 'decision', ...(title ? { title } : {}), fields, submitLabel,
      ...(submitPrefix ? { submitPrefix } : {}),
      ...(estimates ? { estimates } : {}),
    };
  }

  if (type === 'diagram') {
    const rawSource = cleanMultiline(raw.source ?? raw.mermaid ?? raw.content, MAX_DIAGRAM_CHARS);
    const source = sanitizeMermaid(rawSource);
    if (!source) return `${path}.source 不能为空`;
    const caption = cleanText(raw.caption, 160);
    return { id, type: 'diagram', ...(title ? { title } : {}), ...(caption ? { caption } : {}), source };
  }

  return `${path}.type 不支持：${String(type ?? '')}`;
}

function parseStaticLeafBlock(raw: unknown, id: string, path: string, hints: string[]): RichUiStaticLeafBlock | string {
  if (!isRecord(raw)) return `${path} 必须是对象`;
  if (raw.type === 'master_detail') {
    const title = cleanText(raw.title, 80);
    const layout = raw.layout === 'stacked' ? 'stacked' : 'split';
    if (!Array.isArray(raw.items) || raw.items.length < 1) return `${path}.items 至少需要 1 项`;
    const items: RichUiMasterDetailItem[] = [];
    for (const [index, entry] of raw.items.slice(0, MAX_MASTER_DETAIL_ITEMS).entries()) {
      const ip = `${path}.items[${index}]`;
      if (!isRecord(entry)) return `${ip} 必须是对象`;
      const itemTitle = cleanText(entry.title, 80);
      if (!itemTitle) return `${ip}.title 不能为空`;
      const itemId = ID_SAFE.test(String(entry.id ?? '')) ? String(entry.id) : `md${index}`;
      const subtitle = cleanText(entry.subtitle, 100);
      const badge = cleanText(entry.badge, 32);
      const tone = entry.tone !== undefined ? toneOf(entry.tone) : undefined;
      if (!Array.isArray(entry.blocks) || !entry.blocks.length) return `${ip}.blocks 至少需要 1 个详情块`;
      const blocks: RichUiAtomicLeafBlock[] = [];
      for (const [ci, child] of entry.blocks.slice(0, MAX_NESTED_BLOCKS).entries()) {
        if (isRecord(child) && (child.type === 'tabs' || child.type === 'live' || child.type === 'master_detail')) {
          return `${ip}.blocks[${ci}] 不支持嵌套 ${String(child.type)}`;
        }
        const childId = isRecord(child) && ID_SAFE.test(String(child.id ?? '')) ? String(child.id) : `${id}-${itemId}-${ci}`;
        const parsed = parseAtomicLeafBlock(child, childId, `${ip}.blocks[${ci}]`, hints);
        if (typeof parsed === 'string') return parsed;
        blocks.push(parsed);
      }
      items.push({
        id: itemId,
        title: itemTitle,
        ...(subtitle ? { subtitle } : {}),
        ...(badge ? { badge } : {}),
        ...(tone ? { tone } : {}),
        blocks,
      });
    }
    return { id, type: 'master_detail', ...(title ? { title } : {}), layout, items };
  }
  return parseAtomicLeafBlock(raw, id, path, hints);
}

function parseLeafBlock(raw: unknown, id: string, path: string, hints: string[], options?: CompileRichUiOptions): RichUiLeafBlock | string {
  if (!isRecord(raw)) return `${path} 必须是对象`;
  if (raw.type === 'live') {
    const query = parseLiveQuery(raw, path);
    if (typeof query === 'string') return query;
    if (options?.resolveLive) {
      const resolved = options.resolveLive(query);
      return {
        id,
        type: 'live',
        ...query,
        title: cleanText(resolved.title, 80) || query.title || LIVE_DEFAULT_TITLES[query.source],
        resolvedAt: resolved.resolvedAt || new Date().toISOString(),
        blocks: resolved.blocks,
      };
    }
    if (Array.isArray(raw.blocks) && raw.blocks.length) {
      const childBlocks: RichUiStaticLeafBlock[] = [];
      for (const [childIdx, child] of raw.blocks.slice(0, MAX_NESTED_BLOCKS).entries()) {
        if (isRecord(child) && (child.type === 'tabs' || child.type === 'live')) {
          return `${path}.blocks[${childIdx}] 不支持嵌套 ${String(child.type)}`;
        }
        const childId = isRecord(child) && ID_SAFE.test(String(child.id ?? '')) ? String(child.id) : `${id}-l${childIdx}`;
        const parsed = parseStaticLeafBlock(child, childId, `${path}.blocks[${childIdx}]`, hints);
        if (typeof parsed === 'string') return parsed;
        childBlocks.push(parsed);
      }
      return {
        id,
        type: 'live',
        ...query,
        title: query.title || LIVE_DEFAULT_TITLES[query.source],
        resolvedAt: cleanText(raw.resolvedAt, 40) || new Date().toISOString(),
        blocks: childBlocks,
      };
    }
    return `${path} 需要后端实况数据源`;
  }
  return parseStaticLeafBlock(raw, id, path, hints);
}

function parseBlock(raw: unknown, index: number, hints: string[], options?: CompileRichUiOptions): RichUiBlock | string {
  const path = `blocks[${index}]`;
  if (!isRecord(raw)) return `${path} 必须是对象`;
  const id = ID_SAFE.test(String(raw.id ?? '')) ? String(raw.id) : `b${index}`;
  if (raw.type === 'tabs') {
    const title = cleanText(raw.title, 80);
    if (!Array.isArray(raw.tabs) || raw.tabs.length < 2) return `${path}.tabs 至少需要 2 个页签`;
    const tabs: RichUiTab[] = [];
    for (const [tabIndex, entry] of raw.tabs.slice(0, 6).entries()) {
      if (!isRecord(entry)) return `${path}.tabs[${tabIndex}] 必须是对象`;
      const label = cleanText(entry.label, 36);
      if (!label) return `${path}.tabs[${tabIndex}].label 不能为空`;
      const tabId = ID_SAFE.test(String(entry.id ?? '')) ? String(entry.id) : `t${tabIndex}`;
      const badge = cleanText(entry.badge, 24);
      if (!Array.isArray(entry.blocks) || !entry.blocks.length) return `${path}.tabs[${tabIndex}].blocks 至少需要 1 个块`;
      const blocks: RichUiLeafBlock[] = [];
      for (const [childIndex, child] of entry.blocks.slice(0, MAX_NESTED_BLOCKS).entries()) {
        if (isRecord(child) && child.type === 'tabs') return `${path}.tabs[${tabIndex}].blocks[${childIndex}] 不支持嵌套 tabs`;
        const childId = isRecord(child) && ID_SAFE.test(String(child.id ?? '')) ? String(child.id) : `${id}-${tabId}-${childIndex}`;
        const parsed = parseLeafBlock(child, childId, `${path}.tabs[${tabIndex}].blocks[${childIndex}]`, hints, options);
        if (typeof parsed === 'string') return parsed;
        blocks.push(parsed);
      }
      tabs.push({ id: tabId, label, ...(badge ? { badge } : {}), blocks });
    }
    return { id, type: 'tabs', ...(title ? { title } : {}), tabs };
  }
  return parseLeafBlock(raw, id, path, hints, options);
}

/** Validates, normalizes, and precomputes a declarative Rich UI spec into safe client IR + plain-text fallback. */
export function compileRichUi(raw: unknown, options?: CompileRichUiOptions): CompileRichUiResult {
  if (!isRecord(raw)) return { ok: false, error: '视图参数必须是对象' };
  if (!Array.isArray(raw.blocks) || !raw.blocks.length) return { ok: false, error: 'blocks 至少需要 1 个原语块' };
  if (raw.blocks.length > MAX_BLOCKS) return { ok: false, error: `blocks 最多 ${MAX_BLOCKS} 个` };
  const title = cleanText(raw.title, 80);
  const subtitle = cleanText(raw.subtitle, 160);
  const hints: string[] = [];
  const blocks: RichUiBlock[] = [];
  for (let i = 0; i < raw.blocks.length; i += 1) {
    const parsed = parseBlock(raw.blocks[i], i, hints, options);
    if (typeof parsed === 'string') return { ok: false, error: parsed };
    blocks.push(parsed);
  }
  const base: RichUiSpec = { version: 1, ...(title ? { title } : {}), ...(subtitle ? { subtitle } : {}), blocks };
  const fallbackText = richUiSummary(base);
  const summary = fallbackText.length > 3000 ? fallbackText.slice(0, 2999) + '…' : fallbackText;
  const ui: RichUiSpec = summary ? { ...base, summary } : base;
  return { ok: true, ui, fallbackText, hints: [...new Set(hints)] };
}

const TIMELINE_MARK: Record<RichUiTimelineStatus, string> = {
  done: '✓',
  active: '●',
  pending: '○',
  blocked: '!',
  failed: '✕',
};

function summarizeAtomicLeaf(block: RichUiAtomicLeafBlock): string {
  const head = 'title' in block && block.title ? `${block.title}：` : '';
  switch (block.type) {
    case 'metrics':
      return head + block.items.map(item =>
        `${item.label} ${item.value}${item.delta ? ` (${item.delta})` : ''}${item.progress !== undefined ? ` [${item.progress}%]` : ''}`
      ).join(' · ');
    case 'grid':
      return (head ? `${head}\n` : '') + block.cards.map(card => {
        const parts = [card.title + (card.badge ? ` [${card.badge}]` : '')];
        if (card.items?.length) parts.push(card.items.map(item => `${item.label}: ${item.value}`).join('，'));
        if (card.body) parts.push(card.body);
        return '- ' + parts.join(' — ');
      }).join('\n');
    case 'diff':
      return `${head}${block.beforeLabel} → ${block.afterLabel} (+${block.addedCount} / -${block.removedCount})`;
    case 'chart': {
      if (block.variant === 'line' && block.series?.length) {
        return (head ? `${head}\n` : '') + block.series.map(s =>
          `- ${s.name}: ${s.values.map((v, i) => `${block.categories?.[i] ?? i}=${v === null ? '未知' : `${v}${block.unit ?? ''}`}`).join(', ')}`
        ).join('\n');
      }
      if (block.variant === 'stacked' && block.stacks?.length) {
        return (head ? `${head}\n` : '') + block.stacks.map(st =>
          `- ${st.label} (${st.totalDisplay ?? ''}): ${st.segments.map(seg => `${seg.label} ${seg.value}${block.unit ?? ''}`).join(' + ')}`
        ).join('\n');
      }
      return (head ? `${head}\n` : '') + (block.items ?? []).map(item => `- ${item.label}: ${item.display}`).join('\n');
    }
    case 'table':
      return (head ? `${head}\n` : '') + `${block.columns.join(' | ')}\n` + block.rows.map(row => row.join(' | ')).join('\n');
    case 'checklist': {
      const done = block.items.filter(item => item.checked).length;
      return `${head}(${done}/${block.items.length})\n` + block.items.map(item => `- [${item.checked ? 'x' : ' '}] ${item.label}`).join('\n');
    }
    case 'timeline':
      return (head ? `${head}\n` : '') + block.items.map(item =>
        `- [${TIMELINE_MARK[item.status]}] ${item.title}${item.meta ? ` (${item.meta})` : ''}${item.detail ? ` — ${item.detail}` : ''}`
      ).join('\n');
    case 'code': {
      const meta = [block.filename, block.language].filter(Boolean).join(' · ');
      const label = head || (meta ? `${meta}：\n` : '');
      return `${label}\`\`\`${block.language ?? ''}\n${block.content}\n\`\`\``;
    }
    case 'callout':
      return `${head}${block.text}`;
    case 'actions':
      return block.items.map(item => `[${item.label}]`).join(' ');
    case 'decision':
      return (head ? `${head}\n` : '') + block.fields.map(field => {
        if (field.kind === 'single' || field.kind === 'multi') return `- ${field.label}（${field.options.join(' / ')}）`;
        if (field.kind === 'toggle') return `- ${field.label}（默认：${field.defaultValue ? '是' : '否'}）`;
        if (field.kind === 'number') return `- ${field.label}（${field.min}–${field.max}${field.unit ?? ''}，默认 ${field.defaultValue}）`;
        return `- ${field.label}`;
      }).join('\n');
    case 'diagram':
      return `${head}${block.caption ? block.caption + '\n' : ''}\`\`\`mermaid\n${block.source}\n\`\`\``;
  }
}

function summarizeStaticLeaf(block: RichUiStaticLeafBlock): string {
  if (block.type === 'master_detail') {
    const head = block.title ? `${block.title}：\n` : '';
    return head + block.items.map(item => {
      const header = `• ${item.title}${item.badge ? ` [${item.badge}]` : ''}${item.subtitle ? ` — ${item.subtitle}` : ''}`;
      const detail = item.blocks.map(summarizeAtomicLeaf).filter(Boolean).join('\n');
      return detail ? `${header}\n${detail}` : header;
    }).join('\n');
  }
  return summarizeAtomicLeaf(block);
}

function summarizeLeaf(block: RichUiLeafBlock): string {
  if (block.type === 'live') {
    const inner = block.blocks.map(summarizeStaticLeaf).filter(Boolean).join('\n');
    return `${block.title}（实况）：${inner ? '\n' + inner : ''}`;
  }
  return summarizeStaticLeaf(block);
}

/** Lossless readable summary used for copying, search fallback, and older clients that do not render `ui`. */
export function richUiSummary(ui: RichUiSpec): string {
  const lines: string[] = [];
  if (ui.title) lines.push(ui.title + (ui.subtitle ? ` — ${ui.subtitle}` : ''));
  for (const block of ui.blocks) {
    if (block.type === 'tabs') {
      if (block.title) lines.push(block.title);
      for (const tab of block.tabs) {
        lines.push(`[${tab.label}]`);
        for (const child of tab.blocks) lines.push(summarizeLeaf(child));
      }
    } else {
      lines.push(summarizeLeaf(block));
    }
  }
  return lines.filter(Boolean).join('\n\n');
}

/** Tool specification shared with 领航 (`lead-tools.ts`). */
export const PRESENT_UI: ToolSpec = {
  name: 'present_ui',
  description:
    '为本轮回复附加一块交互式结构化视图（桌面与手机均原生渲染，无需手写 HTML）。' +
    '适合：多文件分支审查（master_detail + diff）、舰队/定时/花费/任务/配额/待决实况驾驶舱（优先用 live 块避免手抄数字）、多维折线与堆叠图表（chart）、带条件联动与实时参数推演的多题拍板（decision）、带状态筛选胶囊和行内操作按钮的表格（table）、架构/流程图（diagram）、对比卡、时间线、代码摘录或可回流检查清单。' +
    '普通一两句话能说清的问答不要调用。调用后再配一两句简洁结论即可，不要把视图里的表格和指标用纯文本重复抄一遍。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '视图标题，简短明确' },
      subtitle: { type: 'string', description: '副标题或范围说明，可省略' },
      blocks: {
        type: 'array',
        description:
          '原语块数组（1–16 个）。每个块有 type：' +
          'live（宿主实况块，零幻觉且支持一键刷新：source "accounts_quota"|"pending_decisions"|"project_tasks"|"branch_changes"|"schedules_status"|"spend_trends", title?, projectId?, status?, days?(3-30), limit?）、' +
          'live 自定义数据：{type:"live",source:"dataset",title?,limit?:1–20,binding:{path 或 name,conversationId?,columns:["月份","销售额"],chart?:"line"|"bar",aggregate?:"sum"|"avg",unit?:"万"}}。' +
          'path 照抄用户 /lead/uploads/ 附件或 /lead/deliverables/ 成果的 CSV/JSON 路径，对话附件或已发文件另填 conversationId。name 仅用已配置数据源名。' +
          '按原顺序展示末尾 limit 行（默认 20），第一列作标签，第二列为绘图的非负数字和全量统计值，其余列仅展示。单纯表格省略 chart 和 aggregate。不要填 URL、SQL 或数据行。' +
          'master_detail（主从联动工作台，适合多文件审查/多分支对比：title?, layout? "split"|"stacked", items[{id?,title,subtitle?,badge?,tone?,blocks:[...]}]）、' +
          'decision（条件联动拍板与实时推演表单：title?, submitLabel?, submitPrefix?, fields[{id?,kind:"single"|"multi"|"toggle"|"text"|"number",label,options?,defaultValue?,defaultValues?,min?,max?,step?,unit?,required?,placeholder?,note?,showWhen?:{field,equals}}], estimates?:[{label,unit?,tone?,decimals?,formula:{op:"linear"|"product",base?,terms:[{field,weight?,whenEquals?,add?}]}}]）、' +
          'diagram（安全 Mermaid 架构/流程图，桌面原生缩放 SVG、手机原生流程图绘制：title?, caption?, source）、' +
          'chart（多维原生图表：variant? "bar"|"line"|"stacked", unit?, max?, items?(bar), categories?&series?(line), stacks?(stacked)）、' +
          'table（支持搜索、排序、状态快速筛选胶囊与行内操作按钮：columns[], rows[][], sortable?, filterColumn?, rowActions?）、' +
          'metrics（关键指标卡：items[{label,value,delta?,tone?,note?,progress?(0-100)}]）、' +
          'grid（多列对比卡：columns 2|3, cards[{title,badge?,tone?,items?[{label,value}],body?,actions?}]）、' +
          'tabs（页签切换：tabs[{id?,label,badge?,blocks:[...]}]）、' +
          'diff（前后对比：before,after,beforeLabel?,afterLabel?）、' +
          'checklist（可勾选清单，可带 submitLabel 回流所选：items[{id?,label,checked?,note?}], submitLabel?, submitPrefix?）、' +
          'timeline（阶段时间线：items[{id?,title,status:"done"|"active"|"pending"|"blocked"|"failed",meta?,detail?}]）、' +
          'code（结构化代码/命令块：title?,language?,filename?,content）、' +
          'callout（高亮提示：tone info|good|warn|bad,title?,text）、' +
          'actions（原生动作按钮：items[{kind:"conversation"|"task"|"ask"|"draft",label,conversationId?|taskId?|askId?|text?,style?:"default"|"primary"}]）。' +
          'tone 可选 neutral|info|good|warn|bad。',
        items: { type: 'object' },
      },
    },
    required: ['blocks'],
  },
};
