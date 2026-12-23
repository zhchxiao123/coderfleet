// Outbound reminders are independent of the Apps' change feeds. Only management
// connections may change the destination. Neither secret is ever returned.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, record, text, type RecordValue } from './state.js';
import { WorkspaceError } from './workspace-files.js';
import { taskNotices } from './notifications.js';
import type { Ask } from './lead-types.js';

interface Destination { enabled: boolean; url: string; token: string }
export interface Notice {
  route?: 'lead' | 'task' | 'schedule';
  review?: { turn: string; request: string };
  key: string; label: string; name: string; id: string }
interface Conversation {
  id: string; name: string; turn: string; status: string; turnId: string;
  approvable?: boolean; attention: boolean; waitingId: string; lead: boolean;
}

export function reminders(conversations: Conversation[], tasks: unknown,
  cards: readonly Pick<Ask, 'id' | 'kind' | 'conversationId' | 'turnId' | 'conversation' | 'title' | 'permissionId'>[],
  failures: { id: string; at: string; name: string }[]): Notice[] {
  const out: Notice[] = [];
  const labels: Record<string, string> = { ready: '等你验收', blocked: '任务卡住了', gap: '任务待补充' };
  for (const t of taskNotices(tasks)) {
    out.push({ route: 'task', key: 'task:' + t.id + ':' + t.version + ':' + t.verdict, id: t.id, name: t.title, label: labels[t.verdict] ?? '任务待确认' });
  }
  for (const card of cards) {
    const label = card.kind === 'failed' ? '对话失败' : card.kind === 'budget' ? '任务预算用完了'
      : card.kind === 'approval' || card.kind === 'tool' || card.permissionId?.startsWith('helper-') ? '等你批准'
      : card.kind === 'question' ? '等你回答' : '等你确认';
    const key = card.kind === 'failed' ? 'failed:' + card.turnId
      : card.permissionId ? 'wait:' + card.conversationId + ':' + card.turnId + ':' + card.permissionId : 'card:' + card.id;
    out.push({ key, label, route: card.conversationId ? undefined : 'lead',
      review: label === '等你批准' && card.turnId && card.permissionId && card.conversationId ? { turn: card.turnId, request: card.id } : undefined,
      id: card.conversationId || card.id, name: card.conversation || card.title || '' });
  }
  for (const c of conversations) {
    if (c.turn !== 'you') continue;
    if (c.attention) {
      // A followed conversation's wait is already represented by its card.
      if (!c.lead && c.waitingId) out.push({
        review: c.approvable ? { turn: c.turnId, request: c.waitingId } : undefined,
        key: 'wait:' + c.id + ':' + c.turnId + ':' + c.waitingId, label: '等你批准或回答', name: c.name, id: c.id });
    } else if (c.status === 'failed' && c.turnId) {
      out.push({ key: 'failed:' + c.turnId, label: '对话失败', name: c.name, id: c.id });
    }
  }
  for (const f of failures) out.push({ route: 'schedule', key: 'schedule:' + f.id + ':' + f.at, label: '定时没开始', name: f.name, id: f.id });
  return out;
}

function destination(input: RecordValue, previous: Destination): Destination {
  if (typeof input.enabled !== 'boolean') throw new WorkspaceError('请选择是否启用通知');
  const replacement = text(input.url).trim();
  const url = replacement || previous.url;
  // Never forward an existing token to a replacement address.
  const token = replacement || input.token !== undefined ? text(input.token).trim() : previous.token;
  if (!url && !input.enabled && !token) return { enabled: false, url: '', token: '' };
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new WorkspaceError('请填写完整的 ntfy 主题地址'); }
  if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1')) ||
      parsed.username || parsed.password || parsed.search || parsed.hash || !/^\/[\w-]{1,64}$/.test(parsed.pathname)) {
    throw new WorkspaceError('请填写 HTTPS 地址，路径只含主题名，勿带账号或参数');
  }
  if (token && !/^[A-Za-z0-9._~-]{1,512}$/.test(token)) throw new WorkspaceError('令牌格式不对，只填令牌本身');
  return { enabled: input.enabled, url: parsed.href, token };
}

// A title can itself be pasted shell input. Drop suspicious titles wholesale,
// before shortening. Never include commands, answers, prompts, errors or links.
function bodyOf(item: Notice, target: Destination): string {
  const name = item.name.trim();
  const hidden = [target.token, new URL(target.url).pathname.slice(1)].some(s => s && name.includes(s));
  const safe = !hidden && /^[\p{L}\p{N} ·，。！？、（）()_-]+$/u.test(name) &&
    !/key|密码|密钥|令牌|口令|验证码|凭据|token|auth|bearer|secret|pass|credential|basic|sk-|gh[pousr]_|cfd_|[a-z0-9_-]{18}|\d{6}/i.test(name);
  const id = /^[\w-]+$/.test(item.id) ? ' #' + item.id.slice(0, 8) : '';
  return '领航 · ' + item.label + (safe ? ' · ' + [...name].slice(0, 36).join('') : '') + id;
}

export class LeadNotifications {
  private readonly path: string;
  private target: Destination = { enabled: false, url: '', token: '' };
  private seen = new Set<string>();
  private readonly pending = new Map<string, Notice>();
  private scanTimer?: NodeJS.Timeout;
  private sendTimer?: NodeJS.Timeout;
  private sending?: AbortController;
  private last = '';
  private next = 0;

  constructor(directory: string, private readonly snapshot: () => Notice[], private readonly apple?: { readonly active: boolean; scan(items: Notice[]): void }) {
    this.path = join(directory, 'lead-notifications.json');
    if (!existsSync(this.path)) return;
    try {
      this.target = destination(record(JSON.parse(readFileSync(this.path, 'utf8'))), this.target);
      if (this.target.enabled) this.seen = new Set(this.snapshot().map(item => item.key));
    } catch {
      this.target.enabled = false;
      this.last = '配置读取失败，请重新保存';
    }
  }

  view() {
    const { enabled, url, token } = this.target;
    return { enabled, configured: !!url, hasToken: !!token, last: this.last };
  }

  save(input: RecordValue) {
    const target = destination(input, this.target);
    if (target.enabled === this.target.enabled && target.url === this.target.url && target.token === this.target.token) return this.view();
    const baseline = target.enabled ? this.snapshot() : [];
    atomicJSON(this.path, target);
    this.reset();
    this.target = target;
    if (this.apple?.active) this.changed();
    this.last = '';
    this.seen = new Set(baseline.map(item => item.key));
    return this.view();
  }

  // Coalesce a burst of writes. A queued wait that disappeared before its
  // slot (answered on another device) no longer deserves a notification.
  changed() {
    if ((!this.target.enabled && !this.apple?.active) || this.scanTimer) return;
    this.scanTimer = setTimeout(() => {
      this.scanTimer = undefined;
      try {
        const current = this.snapshot();
        this.apple?.scan(current);
        if (!this.target.enabled) return;
        const live = new Set(current.map(item => item.key));
        for (const key of this.pending.keys()) if (!live.has(key)) this.pending.delete(key);
        for (const item of current) if (!this.seen.has(item.key)) this.pending.set(item.key, item);
        if (this.seen.size > live.size + 2048) this.seen = new Set([...this.seen].filter(key => live.has(key)));
        this.drain();
      } catch { this.last = '读取待办失败'; }
    }, 500).unref();
  }

  private drain() {
    if (this.sending || this.sendTimer || !this.pending.size) return;
    const delay = this.next - Date.now();
    if (delay > 0) {
      this.sendTimer = setTimeout(() => { this.sendTimer = undefined; this.drain(); }, delay).unref();
      return;
    }
    const item = this.pending.values().next().value!;
    this.pending.delete(item.key);
    this.seen.add(item.key);
    const target = this.target;
    const controller = this.sending = new AbortController();
    this.next = Date.now() + 3000;
    void this.publish(target, item, controller.signal).then(ok => {
      if (this.sending !== controller) return;
      this.sending = undefined;
      this.last = ok ? '已送达 ntfy' : '发送失败，请检查地址、令牌和网络';
      this.drain();
    });
  }

  private async publish(target: Destination, item: Notice, signal: AbortSignal): Promise<boolean> {
    try {
      const response = await fetch(target.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        headers: { Title: 'CoderFleet', ...(target.token ? { Authorization: 'Bearer ' + target.token } : {}) },
        body: bodyOf(item, target),
      });
      await response.body?.cancel();
      return response.ok;
    } catch { return false; } // No transport exceptions or response bodies in logs or API responses.
  }

  close() {
    this.target.enabled = false;
    this.reset();
  }

  private reset() {
    clearTimeout(this.scanTimer);
    clearTimeout(this.sendTimer);
    this.scanTimer = this.sendTimer = undefined;
    this.sending?.abort();
    this.sending = undefined;
    this.pending.clear();
  }
}
