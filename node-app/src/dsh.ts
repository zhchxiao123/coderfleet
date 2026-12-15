// Account-owned Harness routes. Only the chosen route's env file is passed to docker exec.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Account } from './conf.js';
import { envKeys, WorkspaceError, writeText } from './workspace-files.js';

const protocols = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'];
interface Provider {
  id: string; name: string; api: string; baseURL: string; models: string[]; defaultModel: string;
}
interface Catalog { providers: Provider[]; defaultProvider: string }
const string = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const fail = (reason: string): never => { throw new WorkspaceError(reason); };

function directory(account: Account): string {
  if (account.type !== 'dsh' || account.auth !== 'env' || !account.providerDir) return fail('需要 DeepSeek Harness 账号');
  return account.providerDir;
}
// A fresh identity even when re-adding the same URL. Bind it to the destination so that
// editing providers.json in place cannot redirect an existing conversation or key.
function providerId(api: string, baseURL: string, nonce = randomBytes(8).toString('hex')): string {
  const checksum = createHash('sha256').update(JSON.stringify([nonce, api, baseURL])).digest('hex').slice(0, 16);
  return 'cf-' + nonce + checksum;
}
function keyFile(account: Account, id: string): string {
  if (!/^cf-[a-f0-9]{32}$/.test(id)) return fail('无效的提供商 ID');
  return join(directory(account), id + '.env');
}
export function catalog(account: Account): Catalog {
  const file = join(directory(account), 'providers.json');
  if (!existsSync(file)) return { providers: [], defaultProvider: 'official' };
  const data = JSON.parse(readFileSync(file, 'utf8')) as Catalog;
  if (data.defaultProvider === 'official' && data.providers[0] && !official(account)) data.defaultProvider = data.providers[0].id;
  return data;
}
function save(account: Account, data: Catalog): void {
  writeText(join(directory(account), 'providers.json'), JSON.stringify(data, null, 2) + '\n', 0o600);
}
function parse(input: Record<string, unknown>, previous?: Provider): Provider {
  const name = string(input.name), api = string(input.api);
  if (!name || name.length > 60 || /[\x00-\x1f]/.test(name)) fail('请填写提供商名称（最多 60 字）');
  if (!protocols.includes(api)) fail('请选择支持的 API 协议');
  const address = string(input.baseURL);
  if (address.length > 2048) fail('Base URL 最多 2048 字');
  let url: URL;
  try { url = new URL(address); } catch { return fail('请填写完整的 Base URL'); }
  if (!/^https?:\/\//i.test(address) || url.username || url.password || /[?#\s\\]/.test(address)) fail('Base URL 只能使用 HTTP(S)，不能包含账号、密钥、查询参数或片段');
  const baseURL = url.href.replace(/\/+$/, '');
  if (previous && (previous.baseURL !== baseURL || previous.api !== api)) fail('更换地址或协议请新建提供商，避免发送旧对话');
  if (!previous && url.protocol === 'http:' && input.allowHttp !== true) fail('HTTP 会明文传输密钥和对话，请确认使用 HTTP');
  const models = Array.isArray(input.models) ? input.models.map(string) : [];
  if (!models.length || models.length > 100 || models.some(id => !id || id.length > 140 || /[\s\x00-\x1f]/.test(id)) || new Set(models).size !== models.length) {
    fail('请填写 1 到 100 个不重复的模型 ID，每个最多 140 字，不能含空白');
  }
  const defaultModel = string(input.defaultModel) || models[0]!;
  if (!models.includes(defaultModel)) fail('默认模型必须在模型列表中');
  return { id: previous?.id ?? providerId(api, baseURL), name, api, baseURL, models, defaultModel };
}
export function saveProvider(account: Account, input: Record<string, unknown>, id?: string): void {
  const data = catalog(account);
  const previous = data.providers.find(p => p.id === id);
  if (id && !previous) fail('提供商不存在');
  const provider = parse(input, previous);
  if (data.providers.some(p => p.name === provider.name && p.id !== id)) fail('提供商名称已存在');
  const key = typeof input.apiKey === 'string' ? input.apiKey : '';
  if ((!previous && !key) || /[\s\0]/.test(key)) fail('请填写不含空白的 API Key');
  mkdirSync(directory(account), { recursive: true, mode: 0o700 });
  if (key) writeText(keyFile(account, provider.id), 'CF_MODEL_KEY=' + key + '\n', 0o600);
  if (previous) Object.assign(previous, provider);
  else data.providers.push(provider);
  if (input.makeDefault === true || (data.providers.length === 1 && !official(account))) data.defaultProvider = provider.id;
  save(account, data);
}
function official(account: Account): boolean { return envKeys(account).includes('DEEPSEEK_API_KEY'); }
export function removeProvider(account: Account, id: string): void {
  const data = catalog(account);
  if (!data.providers.some(p => p.id === id)) fail('提供商不存在');
  data.providers = data.providers.filter(p => p.id !== id);
  if (data.defaultProvider === id) data.defaultProvider = official(account) ? 'official' : data.providers[0]?.id ?? 'official';
  save(account, data);
  rmSync(keyFile(account, id), { force: true });
}
export function setDefaultProvider(account: Account, id: string): void {
  const data = catalog(account);
  if (id === 'official' ? !official(account) : !data.providers.some(p => p.id === id)) fail('提供商不可用');
  mkdirSync(directory(account), { recursive: true, mode: 0o700 });
  save(account, { ...data, defaultProvider: id });
}
export function harnessModels(account: Account) {
  const data = catalog(account);
  const choices = data.providers.flatMap(p => [p.defaultModel, ...p.models.filter(model => model !== p.defaultModel)]
    .map(model => ({ id: p.id + ':' + model, label: p.name + ' / ' + model })));
  if (official(account)) choices.unshift({ id: 'official', label: 'DeepSeek 官方' });
  return choices.sort((a, b) => Number(b.id.split(':')[0] === data.defaultProvider) - Number(a.id.split(':')[0] === data.defaultProvider));
}

// A blank model on a pre-upgrade turn always meant the official adapter. Never reinterpret it as today's default.
export function harnessSelection(account: Account, requested: string, previous?: string): string {
  const pinned = previous === undefined ? undefined : previous || 'official';
  const selected = requested || pinned || harnessModels(account)[0]?.id || 'official';
  if (pinned && selected.split(':')[0] !== pinned.split(':')[0]) fail('更换提供商请新建对话，避免发送旧对话内容');
  if (selected !== 'official' && !harnessModels(account).some(choice => choice.id === selected)) {
    fail('原提供商或模型不可用，请检查账号配置或新建对话');
  }
  return selected;
}

export function customLaunch(account: Account, selected: string) {
  const provider = catalog(account).providers.find(p => selected.startsWith(p.id + ':'));
  const model = selected.slice(selected.indexOf(':') + 1);
  if (!provider || !provider.models.includes(model)) return fail('提供商或模型不可用');
  const { id, api, baseURL, models } = provider;
  if (id !== providerId(api, baseURL, id.slice(3, 19))) fail('提供商地址或协议已变更，请新建提供商');
  const envFile = keyFile(account, id);
  if (!existsSync(envFile)) fail('请为提供商配置 API Key');
  return { envFile, route: JSON.stringify({ id, api, baseURL, models, model }) };
}
