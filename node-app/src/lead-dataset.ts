// A dataset produces only values, never action specs or markup. Both initial display and refresh compile the same projection.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { LeadError } from './lead-types.js';
import { compileRichUi, type RichUiBinding, type RichUiStaticLeafBlock } from './rich-ui.js';

export const DATA_BYTES = 1024 * 1024;
const MAX_ROWS = 10_000;
const invalid = (reason: string): never => { throw new LeadError(reason); };

export function decodeData(bytes: Uint8Array): string {
  if (bytes.length > DATA_BYTES) return invalid('数据超过 1 MiB，请先筛选');
  try { return new TextDecoder('utf8', { fatal: true }).decode(bytes); }
  catch { return invalid('数据需要 UTF-8 编码'); }
}

export function jsonRows(text: string, key?: string): unknown {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return invalid('数据不是完整的 JSON'); }
  if (!key) return value;
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return invalid('数据中缺少配置的数组');
  return (value as Record<string, unknown>)[key];
}

// CSV includes escaped quotes, commas and newlines in quoted fields. Reject malformed records instead of shifting columns.
function csvRows(text: string, columns: readonly string[]): unknown[] {
  const result: unknown[] = [];
  let header: string[] | undefined;
  let indexes: number[] = [];
  let row: string[] = [], field = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',' || ch === '\r' || ch === '\n') {
      if (ch !== ',' && !row.length && !field && !closed) continue;
      row.push(field);
      field = '';
      closed = false;
      if (row.length > 256) return invalid('CSV 超过 256 列');
      if (ch === ',') continue;
      if (!header) {
        header = row.map(s => s.trim());
        if (header.some(s => !s) || new Set(header).size !== header.length) return invalid('CSV 表头为空或重复');
        indexes = columns.map(col => header!.indexOf(col));
        if (indexes.includes(-1)) return invalid('CSV 缺少列 ' + columns[indexes.indexOf(-1)]);
      } else {
        if (row.length !== header.length) return invalid('CSV 第 ' + (result.length + 1) + ' 条数据列数不一致');
        if (result.length >= MAX_ROWS) return invalid('数据超过 10000 行，请先筛选');
        result.push(Object.fromEntries(columns.map((col, index) => [col, row[indexes[index]!]])));
      }
      row = [];
    } else if (closed) return invalid('CSV 引号后需要逗号或换行');
    else if (ch === '"') {
      if (field) return invalid('CSV 引号位置有误');
      quoted = true;
    } else field += ch;
  }
  if (quoted || !header) return invalid('CSV 缺少表头或引号未闭合');
  return result;
}

/** Caller resolves the path using the same visibility checks as file preview. Limit the read even if a writer appends. */
export function fileRows(file: string, binding: RichUiBinding): unknown {
  let text: string;
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) return invalid('只能绑定普通数据文件');
      if (stat.size > DATA_BYTES) return invalid('数据超过 1 MiB，请先筛选');
      const bytes = Buffer.alloc(stat.size + 1);
      const size = readSync(fd, bytes);
      if (size !== stat.size || stat.mtimeMs !== fstatSync(fd).mtimeMs) return invalid('文件正在更新，请稍后刷新');
      text = decodeData(bytes.subarray(0, size));
    } finally { closeSync(fd); }
  } catch (error) {
    if (error instanceof LeadError) throw error;
    return invalid('数据文件不可读');
  }
  return /\.csv$/i.test(binding.path!) ? csvRows(text, binding.columns) : jsonRows(text);
}

export function datasetBlocks(data: unknown, binding: RichUiBinding, limit: number): readonly RichUiStaticLeafBlock[] {
  if (!Array.isArray(data)) return invalid('数据需要是 JSON 对象数组或带表头的 CSV');
  if (data.length > MAX_ROWS) return invalid('数据超过 10000 行，请先筛选');
  if (!data.length) return [{ id: 'empty', type: 'callout', tone: 'neutral', text: '暂无数据，更新数据源后可刷新。' }];
  const { columns, chart, aggregate, unit = '' } = binding;
  const rows = data.map((row: unknown, i) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return invalid('第 ' + (i + 1) + ' 行需要是对象');
    return columns.map(col => {
      if (!Object.hasOwn(row, col)) return invalid('第 ' + (i + 1) + ' 行缺少列 ' + col);
      const v = (row as Record<string, unknown>)[col];
      if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) return invalid(col + ' 列需要标量值');
      if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) return invalid(col + ' 列数值超出范围');
      return String(v ?? '').trim();
    });
  });
  const visible = rows.slice(-limit);
  const items = [{ label: '总行数', value: String(rows.length) }];
  const blocks: unknown[] = [{ id: 'counts', type: 'metrics', items }];
  if (chart || aggregate) {
    const name = columns[1]!;
    const numbers = rows.map((row, i) => {
      const raw = row[1]!;
      const n = Number(raw);
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER || (chart && n < 0)) {
        return invalid('第 ' + (i + 1) + ' 行 ' + name + ' 需要' + (chart ? '非负' : '') + '数值');
      }
      return n;
    });
    if (aggregate) {
      const sum = numbers.reduce((a, b) => a + b, 0);
      const value = aggregate === 'avg' ? sum / numbers.length : sum;
      if (Math.abs(value) > Number.MAX_SAFE_INTEGER) return invalid('统计值超出安全范围');
      items.push({ label: name.slice(0, 40) + (aggregate === 'avg' ? ' · 全部平均' : ' · 全部合计'), value: (Number.isInteger(value) ? value : Number(value.toPrecision(15))) + unit });
    }
    if (chart) {
      const categories = visible.map(row => row[0]!);
      const values = numbers.slice(-limit);
      if (categories.some(c => !c || c.length > 24)) return invalid('图表标签需要 1–24 字');
      // A single point has no slope. It becomes a line on refresh when another row arrives.
      blocks.push(chart === 'line' && values.length >= 2
        ? { id: 'trend', type: 'chart', variant: 'line', title: name, unit, categories, series: [{ name, values }] }
        : { id: 'trend', type: 'chart', title: name, unit, items: categories.map((label, i) => ({ label, value: values[i] })) });
    }
  }
  const title = visible.length < rows.length ? '明细 · 末尾 ' + visible.length + ' 行' : '明细';
  blocks.push({ id: 'rows', type: 'table', title, columns, rows: visible, sortable: true });
  const compiled = compileRichUi({ blocks });
  if (!compiled.ok) return invalid(compiled.error);
  return compiled.ui.blocks.filter((b): b is RichUiStaticLeafBlock => b.type !== 'tabs' && b.type !== 'live');
}
