// Private, operator-configured read-only sources. Only their names and public column names reach the model.
// Never accept a URL, SQL, credentials or substitutions from present_ui or a refresh request.
import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_BYTES, decodeData, jsonRows } from './lead-dataset.js';
import { LeadError } from './lead-types.js';
import { validColumns } from './rich-ui.js';

type Source = { columns: string[] } & (
  | { kind: 'https'; url: string; rowsKey?: string }
  | { kind: 'sqlite'; database: string; select: string }
);

function sources(directory: string): Map<string, Source> {
  const file = join(directory, 'data-sources.json');
  const entries = new Map<string, Source>();
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return entries;
    if (!stat.isFile() || stat.size > 65536) throw new Error();
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    for (const [name, source] of Object.entries<Source>(parsed)) {
      if (!/^[\w.:-]{1,96}$/.test(name) || !validColumns(source.columns) || entries.size >= 32) throw new Error();
      if (source.kind === 'https') {
        const url = new URL(source.url);
        if (url.protocol !== 'https:' || url.username || url.password || (source.rowsKey !== undefined && typeof source.rowsKey !== 'string')) throw new Error();
      } else if (source.kind === 'sqlite') {
        if (!isAbsolute(source.database) || typeof source.select !== 'string' || !/^\s*SELECT\s/i.test(source.select)) throw new Error();
      } else throw new Error();
      entries.set(name, source);
    }
    return entries;
  } catch { throw new LeadError('领航 data-sources.json 配置有误'); }
}

export function datasetHint(directory: string): string {
  try {
    const catalog = Array.from(sources(directory), ([name, { columns }]) => ({ name, columns }));
    return catalog.length ? ' 可绑定的数据源及允许列名：' + JSON.stringify(catalog) : '';
  } catch { return ' 本机 data-sources.json 配置有误，暂时只能绑定文件。'; }
}

const TIMEOUT_MS = 5000;

async function apiRows(source: Extract<Source, { kind: 'https' }>): Promise<unknown> {
  const response = await fetch(source.url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/json' } });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new LeadError('数据接口返回 HTTP ' + response.status);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > DATA_BYTES) throw new LeadError('数据接口返回超过 1 MiB');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return jsonRows(decodeData(Buffer.concat(chunks)), source.rowsKey);
}

// Isolate synchronous SQLite work and enforce a wall-clock deadline even for a costly view.
function sqliteRows(source: Extract<Source, { kind: 'sqlite' }>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [fileURLToPath(new URL('./lead-sqlite.js', import.meta.url))], {
      timeout: TIMEOUT_MS, maxBuffer: DATA_BYTES, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }, (err, stdout) => {
      if (err) reject(new LeadError('只读查询失败、超时或结果超过 1 MiB'));
      else {
        try { resolve(jsonRows(stdout)); } catch (error) { reject(error); }
      }
    });
    child.stdin?.on('error', () => reject(new LeadError('只读查询未启动')));
    child.stdin?.end(JSON.stringify({ database: source.database, select: source.select }));
  });
}

export class NamedDatasets {
  private readonly pending = new Map<string, Promise<unknown>>();

  async read(directory: string, name: string, columns: readonly string[]): Promise<unknown> {
    const source = sources(directory).get(name);
    if (!source || columns.some(col => !source.columns.includes(col))) throw new LeadError('数据源未配置或列未开放');
    const key = JSON.stringify([name, source]);
    const loading = this.pending.get(key);
    if (loading) return loading;
    if (this.pending.size >= 4) throw new LeadError('同时读取的数据源过多，请稍后刷新');
    const request = source.kind === 'https' ? apiRows(source) : sqliteRows(source);
    this.pending.set(key, request);
    try { return await request; }
    catch (error) {
      if (error instanceof LeadError) throw error;
      throw new LeadError('读取数据源失败，请检查连接和配置');
    } finally { this.pending.delete(key); }
  }
}
