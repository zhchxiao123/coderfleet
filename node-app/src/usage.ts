// Subscription usage of logged-in accounts: the 5-hour and 7-day windows of
// Claude Code and Codex, Antigravity's model pools and Grok Build's plan period;
// a port of coderfleet/usage_probe.py and the scheduler's polling. The request is made inside one of the account's running containers
// with the container's python3, so it leaves through the container's network
// (the relay) like the account's own traffic; this service never calls the
// usage endpoints itself. Tokens are only read: the CLI refreshes them.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectAs, type Account, type WorkspaceProject } from './conf.js';
import { assertContainer, execText } from './docker.js';
import { message, record, text } from './state.js';

export interface UsageWindow {
  /** Percent used, 0–100. */
  readonly used: number;
  readonly resetsAt: string;
}

/** A labelled quota shared by a family of models. */
export interface UsagePool extends UsageWindow {
  /** What the IDs of the family's models start with: `gemini`, `claude`, … */
  readonly id: string;
  readonly label: string;
  /** Additional model ID prefixes sharing this pool (e.g. `['claude', 'gpt']` for 3P models). */
  readonly prefixes?: readonly string[];
  /** Weekly quota for the same model family, when reported by `retrieveUserQuotaSummary`. */
  readonly sevenDay?: UsageWindow;
}

export interface AccountUsage {
  readonly fiveHour?: UsageWindow;
  readonly sevenDay?: UsageWindow;
  /** Labelled quotas in place of the two fixed windows. */
  readonly pools?: readonly UsagePool[];
  readonly plan: string;
  readonly fetchedAt: string;
  /** Why the latest probe gave no numbers; the windows are then the last ones read. */
  readonly error: string;
}

const BUSY_DELAY = 300_000;
const IDLE_DELAY = 3_600_000;
const PROBE_TIMEOUT = 25_000;

const REQUEST = `
try:
    with urllib.request.urlopen(req, timeout=15) as resp:
        print(json.dumps({"status": resp.status, "body": resp.read().decode()}))
except urllib.error.HTTPError as e:
    print(json.dumps({"status": e.code, "body": e.read().decode(errors="ignore")}))
except Exception as e:
    print(json.dumps({"error": "network_error"}))
`;

const CLAUDE_SCRIPT = `
import json, sys, urllib.request, urllib.error
try:
    with open("/home/byclaw/.claude/.credentials.json") as f:
        oauth = json.load(f)["claudeAiOauth"]
    token = oauth["accessToken"]
    print(json.dumps({"plan": oauth.get("subscriptionType", "")}))
except Exception:
    print(json.dumps({"error": "no_credentials"}))
    sys.exit(0)
req = urllib.request.Request("https://api.anthropic.com/api/oauth/usage", headers={
    "Authorization": "Bearer " + token, "Accept": "application/json", "Content-Type": "application/json",
    "anthropic-beta": "oauth-2025-04-20", "User-Agent": "claude-code/2.1.197",
})
` + REQUEST;

const CODEX_SCRIPT = `
import json, sys, urllib.request, urllib.error
try:
    with open("/home/byclaw/.codex/auth.json") as f:
        tokens = json.load(f).get("tokens") or {}
    token = tokens["access_token"]
except Exception:
    print(json.dumps({"error": "no_credentials"}))
    sys.exit(0)
headers = {"Authorization": "Bearer " + token, "Accept": "application/json", "User-Agent": "codex_cli_rs/0.142.5"}
if tokens.get("account_id"):
    headers["ChatGPT-Account-Id"] = tokens["account_id"]
req = urllib.request.Request("https://chatgpt.com/backend-api/wham/usage", headers=headers)
` + REQUEST;

// The endpoints are the ones agy itself asks (its default --cloud_code_endpoint); they are not
// published APIs. `retrieveUserQuotaSummary` needs the CLI User-Agent (`antigravity/cli/<ver>`)
// to include the Gemini group alongside 3P models, and returns both 5h and weekly buckets;
// `fetchAvailableModels` stays as fallback if the summary endpoint is unavailable or empty.
// The access token lives an hour and only agy renews it.
const ANTIGRAVITY_SCRIPT = `
import json, subprocess, sys, urllib.request, urllib.error
try:
    with open("/home/byclaw/.gemini/antigravity-cli/antigravity-oauth-token") as f:
        token = json.load(f)["token"]["access_token"]
except Exception:
    print(json.dumps({"error": "no_credentials"}))
    sys.exit(0)
try:
    ver = subprocess.check_output(["agy", "--version"], text=True, timeout=5).strip().splitlines()[0].strip()
except Exception:
    ver = ""
ua = "antigravity/cli/" + (ver or "1.5.15")
def request(method, body=b"{}"):
    return urllib.request.Request("https://daily-cloudcode-pa.googleapis.com/v1internal:" + method, data=body, headers={
        "Authorization": "Bearer " + token, "Content-Type": "application/json", "User-Agent": ua})
project = ""
try:
    with urllib.request.urlopen(request("loadCodeAssist"), timeout=10) as resp:
        tiers = json.loads(resp.read().decode())
    print(json.dumps({"plan": (tiers.get("paidTier") or tiers.get("currentTier") or {}).get("name", "")}))
    if isinstance(tiers.get("cloudaicompanionProject"), str):
        project = tiers["cloudaicompanionProject"]
except Exception:
    pass
summary_body = json.dumps({"project": project}).encode() if project else b"{}"
try:
    with urllib.request.urlopen(request("retrieveUserQuotaSummary", summary_body), timeout=15) as resp:
        raw = resp.read().decode()
        parsed = json.loads(raw)
        if isinstance(parsed.get("groups"), list) and parsed["groups"]:
            print(json.dumps({"status": resp.status, "body": raw}))
            sys.exit(0)
except urllib.error.HTTPError as e:
    if e.code in (401, 429):
        print(json.dumps({"status": e.code, "body": e.read().decode(errors="ignore")}))
        sys.exit(0)
except Exception:
    pass
req = request("fetchAvailableModels")
` + REQUEST;

// Unified Grok Build's agent host uses Cursor's DashboardService. Only send
// the included plan fields back to the host, never the credentials or error body.
const GROK_SCRIPT = `
import datetime, json, sys, urllib.request, urllib.error
def fail(error):
    print(json.dumps({"error": error}))
    sys.exit(0)
try:
    with open("/home/byclaw/.grok/auth.json") as f:
        session = json.load(f)["cursor::session"]
    token = session["key"]
    if session.get("auth_mode") != "oidc" or not isinstance(token, str) or not token.strip():
        fail("no_credentials")
    if session.get("expires_at"):
        expiry = datetime.datetime.fromisoformat(session["expires_at"].replace("Z", "+00:00"))
        if expiry <= datetime.datetime.now(datetime.timezone.utc):
            fail("token_stale")
except Exception:
    fail("no_credentials")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None
opener = urllib.request.build_opener(NoRedirect)
def read(method):
    req = urllib.request.Request("https://api2.cursor.sh/aiserver.v1.DashboardService/" + method,
        data=b"{}", headers={"Authorization": "Bearer " + token, "Content-Type": "application/json",
            "Connect-Protocol-Version": "1", "x-cursor-client-type": "cli"})
    with opener.open(req, timeout=10) as resp:
        return json.load(resp)

try:
    current = read("GetCurrentPeriodUsage")
    plan = read("GetPlanInfo").get("planInfo") or {}
    usage = current.get("planUsage") or {}
    body = {
        "billingCycleEnd": current.get("billingCycleEnd"),
        "planUsage": {k: usage[k] for k in ("totalPercentUsed", "includedSpend", "limit") if k in usage},
        "planInfo": {k: plan[k] for k in ("planName", "includedUsagePeriod", "includedUsageResetsAt", "billingCycleEnd") if k in plan}
    }
    print(json.dumps({"status": 200, "body": json.dumps(body, allow_nan=False)}))
except urllib.error.HTTPError as e:
    print(json.dumps({"status": e.code}))
except (ValueError, AttributeError, TypeError):
    fail("invalid_json")
except Exception:
    fail("network_error")
`;

const SCRIPTS: Readonly<Record<string, string>> = {
  claude: CLAUDE_SCRIPT, codex: CODEX_SCRIPT, antigravity: ANTIGRAVITY_SCRIPT, grok: GROK_SCRIPT,
};

export function usageSupported(account: Account): boolean {
  return account.type in SCRIPTS && account.auth === 'login' && account.runtime === 'container';
}

function percent(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : undefined;
}

function claudeWindow(value: unknown): UsageWindow | undefined {
  const raw = record(value);
  const used = percent(raw.utilization);
  return used === undefined ? undefined : { used, resetsAt: text(raw.resets_at) };
}

function codexWindow(value: unknown): UsageWindow | undefined {
  const raw = record(value);
  const used = percent(raw.used_percent);
  if (used === undefined) return undefined;
  return { used, resetsAt: typeof raw.reset_at === 'number' ? new Date(raw.reset_at * 1000).toISOString() : '' };
}

function grokReset(value: unknown): string {
  const ms = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms <= 0) return '';
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

// Follow the CLI's includedUsedPercent and includedResetsAtMs. On-demand
// spending and upgrade offers aren't usage of the current subscription.
function grokUsage(data: Record<string, unknown>, fetchedAt: string): AccountUsage {
  const info = record(data.planInfo);
  const { totalPercentUsed, includedSpend, limit } = record(data.planUsage);
  const used = totalPercentUsed === undefined && typeof includedSpend === 'number' && typeof limit === 'number' && limit > 0
    ? percent(includedSpend / limit * 100) : percent(totalPercentUsed);
  const base = { plan: text(info.planName), fetchedAt, error: '' };
  if (used === undefined) return { ...base, error: 'usage_unavailable' };
  const end = grokReset(data.billingCycleEnd);
  if (info.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY') {
    return { ...base, sevenDay: { used, resetsAt: grokReset(info.includedUsageResetsAt) || end } };
  }
  const label = info.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_MONTHLY' ? '月度' : '套餐';
  return { ...base, pools: [{ id: 'grok', label, used, resetsAt: end || grokReset(info.billingCycleEnd) }] };
}

const FAMILIES: Readonly<Record<string, string>> = { MODEL_PROVIDER_GOOGLE: 'Gemini', MODEL_PROVIDER_ANTHROPIC: 'Claude' };

function validReset(used: number, raw: string): string {
  if (used <= 0 || !raw) return '';
  const at = Date.parse(raw);
  return Number.isFinite(at) && at > 0 ? raw : '';
}

function summaryGroupIdentity(displayName: string, bucketIds: readonly string[]): { id: string; label: string; prefixes?: readonly string[] } {
  const lower = displayName.toLowerCase();
  if (bucketIds.some(id => id.startsWith('gemini-')) || lower.includes('gemini')) return { id: 'gemini', label: 'Gemini' };
  if (bucketIds.some(id => id.startsWith('3p-')) || (lower.includes('claude') && lower.includes('gpt'))) {
    return { id: 'claude', label: 'Claude / GPT', prefixes: ['claude', 'gpt'] };
  }
  if (lower.includes('claude')) return { id: 'claude', label: 'Claude' };
  if (lower.includes('gpt') || lower.includes('openai')) return { id: 'gpt', label: 'GPT' };
  const stripped = bucketIds.map(id => id.replace(/-(?:5h|weekly|daily)$/i, '')).find(Boolean);
  const slug = stripped || lower.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'other';
  return { id: slug, label: displayName || slug };
}

/**
 * Antigravity's `retrieveUserQuotaSummary` returns one group per model family (Gemini, Claude/GPT),
 * each with both a 5-hour bucket (`window: "5h"`) and a weekly bucket (`window: "weekly"`).
 */
export function antigravitySummaryPools(groups: unknown): UsagePool[] {
  if (!Array.isArray(groups)) return [];
  const pools: UsagePool[] = [];
  for (const item of groups) {
    const group = record(item);
    const buckets = Array.isArray(group.buckets) ? group.buckets : [];
    const ids: string[] = [];
    let fiveHour: UsageWindow | undefined;
    let sevenDay: UsageWindow | undefined;
    for (const entry of buckets) {
      const bucket = record(entry);
      if (bucket.disabled === true) continue;
      const bucketId = text(bucket.bucketId);
      if (bucketId) ids.push(bucketId);
      const remaining = bucket.remainingFraction;
      if (typeof remaining !== 'number' || !Number.isFinite(remaining)) continue;
      const used = Math.max(0, Math.min(100, (1 - remaining) * 100));
      const win: UsageWindow = { used, resetsAt: validReset(used, text(bucket.resetTime)) };
      const windowKind = (text(bucket.window) || text(bucket.refreshWindowLabel)).toLowerCase();
      const name = text(bucket.displayName).toLowerCase();
      const isWeekly = windowKind === 'weekly' || /-weekly$/i.test(bucketId) || name.includes('weekly');
      const isFiveHour = windowKind === '5h' || /-5h$/i.test(bucketId) || /five\s*hour|5\s*h/.test(name);
      if (isWeekly) { if (!sevenDay || win.used > sevenDay.used) sevenDay = win; }
      else if (isFiveHour || !fiveHour) { if (!fiveHour || win.used > fiveHour.used) fiveHour = win; }
    }
    if (!fiveHour && !sevenDay) continue;
    const identity = summaryGroupIdentity(text(group.displayName), ids);
    if (fiveHour) {
      pools.push({
        id: identity.id, label: identity.label, ...(identity.prefixes ? { prefixes: identity.prefixes } : {}),
        used: fiveHour.used, resetsAt: fiveHour.resetsAt, ...(sevenDay ? { sevenDay } : {}),
      });
    } else if (sevenDay) {
      pools.push({
        id: identity.id, label: identity.label + ' 本周', ...(identity.prefixes ? { prefixes: identity.prefixes } : {}),
        used: sevenDay.used, resetsAt: sevenDay.resetsAt,
      });
    }
  }
  return pools.sort((a, b) => Number(b.id === 'gemini') - Number(a.id === 'gemini') || a.label.localeCompare(b.label));
}

/**
 * Antigravity reports a remaining fraction per model, the same one for every model of a
 * provider, so the models are folded into one pool per provider (the fullest model counts).
 * Models without a reset time (tab completion, internal ones) have no quota to show.
 */
export function antigravityPools(models: unknown): UsagePool[] {
  const pools = new Map<string, UsagePool>();
  for (const [id, value] of Object.entries(record(models))) {
    const model = record(value);
    const quota = record(model.quotaInfo);
    const remaining = quota.remainingFraction;
    if (typeof remaining !== 'number' || !Number.isFinite(remaining) || !text(quota.resetTime)) continue;
    const used = Math.max(0, Math.min(100, (1 - remaining) * 100));
    const family = FAMILIES[text(model.modelProvider)];
    const key = family ? family.toLowerCase() : id;
    const current = pools.get(key);
    // An untouched quota reports "five hours from now", which is not a reset anyone waits for.
    if (!current || used > current.used) pools.set(key, { id: key, label: family ?? (text(model.displayName) || id), used, resetsAt: validReset(used, text(quota.resetTime)) });
  }
  return [...pools.values()].sort((a, b) => Number(b.id === 'gemini') - Number(a.id === 'gemini') || a.label.localeCompare(b.label));
}

/** All active usage windows of an account, including each Antigravity pool's weekly window. */
export function usageWindows(usage?: AccountUsage): UsageWindow[] {
  if (!usage) return [];
  return [
    ...(usage.fiveHour ? [usage.fiveHour] : []),
    ...(usage.sevenDay ? [usage.sevenDay] : []),
    ...(usage.pools ?? []).flatMap(item => item.sevenDay ? [item, item.sevenDay] : [item]),
  ];
}

function poolWindow(value: unknown): UsageWindow | undefined {
  const raw = record(value);
  const used = percent(raw.used);
  return used === undefined ? undefined : { used, resetsAt: text(raw.resetsAt) };
}

function pool(value: unknown): UsagePool[] {
  const raw = record(value);
  const used = percent(raw.used);
  if (used === undefined || !text(raw.id)) return [];
  const prefixes = Array.isArray(raw.prefixes) ? raw.prefixes.map(text).filter(Boolean) : [];
  const sevenDay = poolWindow(raw.sevenDay);
  return [{
    id: text(raw.id), label: text(raw.label) || text(raw.id),
    ...(prefixes.length ? { prefixes } : {}), used, resetsAt: text(raw.resetsAt),
    ...(sevenDay ? { sevenDay } : {}),
  }];
}

/** The probe prints one JSON object per line: the plan (Claude), then the response or an error. */
export function parseProbe(type: string, stdout: string, fetchedAt: string): AccountUsage {
  const failed = (error: string): AccountUsage => ({ plan: '', fetchedAt, error });
  let plan = '';
  let response: Record<string, unknown> | undefined;
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let parsed: Record<string, unknown>;
    try { parsed = record(JSON.parse(line)); } catch { continue; }
    if (typeof parsed.plan === 'string') plan = parsed.plan;
    else response = parsed;
  }
  if (!response) return failed('empty_response');
  if (response.error) return failed(text(response.error));
  const status = response.status;
  // Antigravity's token expires within the hour and is renewed by the next turn, not by a new login.
  if (status === 401 && type === 'antigravity') return failed('token_stale');
  if (status === 401 || ((type === 'codex' || type === 'grok') && status === 403)) return failed('unauthorized');
  if (status === 429) return failed('rate_limited');
  if (status !== 200) return failed('http_' + String(status));
  let data: Record<string, unknown>;
  try { data = record(JSON.parse(text(response.body))); } catch { return failed('invalid_json'); }
  if (type === 'grok') return grokUsage(data, fetchedAt);
  if (type === 'antigravity') {
    const summary = antigravitySummaryPools(data.groups);
    return { pools: summary.length ? summary : antigravityPools(data.models), plan, fetchedAt, error: '' };
  }
  if (type === 'codex') {
    const limits = record(data.rate_limit);
    return { fiveHour: codexWindow(limits.primary_window), sevenDay: codexWindow(limits.secondary_window), plan: text(data.plan_type), fetchedAt, error: '' };
  }
  return { fiveHour: claudeWindow(data.five_hour), sevenDay: claudeWindow(data.seven_day), plan, fetchedAt, error: '' };
}

/** The account has no running container to ask from. */
export class NoContainerError extends Error {}

export class UsageTracker {
  private readonly probing = new Map<string, Promise<AccountUsage>>();
  private polling = false;

  public constructor(private readonly workspace: string, private readonly dockerPath: string) {}

  private path(name: string): string { return join(this.workspace, 'accounts', name, 'usage-cache.json'); }

  /**
   * The last result, from the file the Python service also writes
   * (`accounts/<name>/usage-cache.json`), so the two services share probes.
   */
  public cached(name: string): AccountUsage | undefined {
    let raw: Record<string, unknown>;
    try { raw = record(JSON.parse(readFileSync(this.path(name), 'utf8'))); } catch { return undefined; }
    const fetchedAt = text(raw.fetched_at);
    if (!fetchedAt) return undefined;
    const pools = Array.isArray(raw.pools) ? raw.pools.flatMap(pool) : undefined;
    return { fiveHour: claudeWindow(raw.five_hour), sevenDay: claudeWindow(raw.seven_day), ...(pools ? { pools } : {}), plan: text(raw.subscription_type), fetchedAt, error: text(raw.error) };
  }

  private save(name: string, usage: AccountUsage): void {
    const window = (value?: UsageWindow) => value ? { utilization: value.used, resets_at: value.resetsAt || null } : null;
    const path = this.path(name);
    if (!existsSync(join(this.workspace, 'accounts', name))) return;
    const temporary = path + '.' + process.pid + '.tmp';
    writeFileSync(temporary, JSON.stringify({
      five_hour: window(usage.fiveHour), seven_day: window(usage.sevenDay), ...(usage.pools ? { pools: usage.pools } : {}), subscription_type: usage.plan, fetched_at: usage.fetchedAt, error: usage.error,
    }));
    renameSync(temporary, path);
  }

  /** Probes now from one of the account's running containers; concurrent calls share one probe. */
  public refresh(account: Account, projects: readonly WorkspaceProject[]): Promise<AccountUsage> {
    const running = this.probing.get(account.name);
    if (running) return running;
    const probe = this.probe(account, projects).finally(() => this.probing.delete(account.name));
    this.probing.set(account.name, probe);
    return probe;
  }

  private async probe(account: Account, projects: readonly WorkspaceProject[]): Promise<AccountUsage> {
    let container = '';
    let refused: unknown;
    for (const held of projects) {
      const project = projectAs(held, account.name);
      if (!project) continue;
      // Also refuses a relay account's container that could reach the network directly, and one created before it held this account.
      try { await assertContainer(this.dockerPath, project); container = project.container; break; } catch (error) { refused = error; }
    }
    if (!container) throw new NoContainerError(refused ? message(refused) : 'The account has no project');
    const fetchedAt = new Date().toISOString();
    let usage: AccountUsage;
    try {
      usage = parseProbe(account.type, await execText(this.dockerPath, container, ['python3', '-c', SCRIPTS[account.type] as string], PROBE_TIMEOUT), fetchedAt);
    } catch { usage = { plan: '', fetchedAt, error: 'probe_failed' }; }
    if (usage.error) {
      // Keep the last numbers next to the error; a signed-out account has none to trust.
      const last = usage.error === 'unauthorized' || usage.error === 'no_credentials' ? undefined : this.cached(account.name);
      usage = { ...usage, fiveHour: last?.fiveHour, sevenDay: last?.sevenDay, ...(last?.pools ? { pools: last.pools } : {}), plan: last?.plan ?? '' };
    }
    this.save(account.name, usage);
    return usage;
  }

  /**
   * Probes the accounts whose last result is old: 5 minutes while one of the
   * account's turns runs, otherwise an hour. Accounts without a running
   * container are left as they are.
   */
  public async poll(accounts: readonly Account[], projects: readonly WorkspaceProject[], busy: ReadonlySet<string>): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const account of accounts) {
        if (!usageSupported(account)) continue;
        const last = Date.parse(this.cached(account.name)?.fetchedAt ?? '');
        if (Date.now() - last < (busy.has(account.name) ? BUSY_DELAY : IDLE_DELAY)) continue;
        await this.refresh(account, projects).catch(() => undefined);
      }
    } finally { this.polling = false; }
  }
}
