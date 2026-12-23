// An APNs token is a delivery address, never a CoderFleet credential.
import { createHash } from 'node:crypto';
import type { Notice } from './lead-notifications.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJSON, entries, text, type RecordValue } from './state.js';
import { WorkspaceError } from './workspace-files.js';

interface Subscription {
  device: string;
  profile: string;
  token: string;
  environment: 'production' | 'development';
}
export type ApplePush = (subscription: Subscription, payload: string, collapse: string) => Promise<'accepted' | 'invalid' | 'failed'>;

function subscription(device: string, input: RecordValue): Subscription {
  const { environment } = input;
  const token = text(input.token).toLowerCase(), profile = text(input.profile);
  if (!/^[a-f0-9]{12}$/.test(device) || !/^(?:[a-f0-9]{2}){16,256}$/.test(token) ||
      !/^[\w-]{1,64}$/.test(profile) || (environment !== 'production' && environment !== 'development')) {
    throw new WorkspaceError('无效的 Apple 推送注册信息');
  }
  return { device, token, environment, profile };
}

export class Apns {
  private readonly file: string;
  private readonly subscribers = new Map<string, Subscription>();
  private readonly last = new Map<string,string>();

  private readonly seen = new Map<string, Set<string>>();

  constructor(directory: string, private readonly send: ApplePush | undefined,
    private readonly snapshot: () => Notice[], private readonly paired: () => Set<string>) {
    this.file = join(directory, 'apns-devices.json');
    if (!existsSync(this.file)) return;
    try {
      for (const row of entries(JSON.parse(readFileSync(this.file,'utf8')))) {
        const sub = subscription(text(row.device), row);
        this.subscribers.set(sub.device, sub);
      }
      if (this.active) {
        const baseline = this.snapshot().map(n => n.key);
        for (const device of this.subscribers.keys()) this.seen.set(device,new Set(baseline));
      }
    } catch { this.subscribers.clear(); }
  }

  status(device: string) {
    return { available: !!this.send, enabled: this.subscribers.has(device), last: this.last.get(device) ?? '' };
  }

  register(device: string, input: RecordValue) {
    if (!this.send) throw new WorkspaceError('后端尚未配置 APNs 密钥');
    const sub = subscription(device,input);
    const old = this.subscribers.get(device);
    if (old?.token === sub.token && old.profile === sub.profile && old.environment === sub.environment) return this.status(device);
    const baseline = new Set(this.snapshot().map(n => n.key));
    const next = [...this.subscribers.values()].filter(s => s.device !== device && (s.environment !== sub.environment || s.token !== sub.token));
    atomicJSON(this.file, [...next,sub]);
    for (const s of this.subscribers.values()) if (!next.includes(s)) this.forget(s.device);
    this.subscribers.set(device,sub);
    this.seen.set(device,baseline);
    return this.status(device);
  }

  private forget(device: string) {
    this.subscribers.delete(device);
    this.last.delete(device);
    this.seen.delete(device);
  }

  remove(device: string) {
    if (this.subscribers.has(device)) {
      atomicJSON(this.file, [...this.subscribers.values()].filter(s => s.device !== device));
      this.forget(device);
    }
    return this.status(device);
  }

  get active() { return !!this.send && this.subscribers.size > 0; }

  scan(items: Notice[]) {
    if (!this.active) return;
    const live = this.paired();
    for (const sub of this.subscribers.values()) {
      if (!live.has(sub.device)) continue;
      const seen = this.seen.get(sub.device)!;
      for (const item of items) {
        if (seen.has(item.key)) continue;
        seen.add(item.key);
        void this.publish(sub,item);
      }
      if (seen.size > items.length + 2048) this.seen.set(sub.device,new Set(items.map(n => n.key)));
    }
  }

  private async publish(sub: Subscription, item: Notice) {
    // Only opaque references and fixed labels travel through Apple. Resolve the operation after unlocking.
    const cf = { profile: sub.profile, kind: item.route ?? 'conversation', id: item.id, ...item.review };
    const aps = { alert: { title: 'CoderFleet', body: item.review ? '等你批准，解锁后查看操作' : item.label },
      sound: 'default', category: item.review ? 'cf-review' : undefined };
    const body = JSON.stringify({ aps, cf });
    const collapse = createHash('sha256').update(JSON.stringify([cf.profile,cf.kind,cf.id])).digest('hex');
    try {
      const outcome = Buffer.byteLength(body) > 4096 ? 'failed' : await this.send!(sub,body,collapse);
      if (this.subscribers.get(sub.device) !== sub) return;
      if (outcome === 'invalid') this.remove(sub.device);
      this.last.set(sub.device, outcome === 'accepted' ? 'Apple 已接收' :
        outcome === 'invalid' ? '设备地址失效，请重新开启' : '发送失败，请检查推送配置');
    } catch {
      if (this.subscribers.get(sub.device) === sub) this.last.set(sub.device,'无法连接 Apple 推送服务');
    }
  }
}
