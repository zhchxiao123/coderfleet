// Whether a newer App has been released: asks the public list of releases for the latest one and compares it with
// this build. It only tells; nothing is downloaded or installed (the installers are not signed, so they cannot
// replace a running App by themselves). One rule for the desktop App, the phone and the command line.
type Json = Record<string, unknown>;

/** Where the latest release is read from. `CODERFLEET_RELEASES_URL` replaces it; `off` there means never ask. */
const RELEASES = 'https://api.github.com/repos/zhchxiao123/coderfleet/releases/latest';
/** How long after the start the first check runs, and how often after that. */
const FIRST_CHECK = 10_000;
const EVERY = 6 * 60 * 60 * 1000;

export interface UpdateView {
  /** This build's version. */
  readonly current: string;
  /** The latest released version; empty when it is not known (never asked, switched off, not reachable). */
  readonly latest: string;
  /** `latest` is newer than `current`. */
  readonly available: boolean;
  /** The release's page, and its installers by file name. */
  readonly page: string;
  readonly assets: readonly { readonly name: string; readonly url: string }[];
  /** When the list was last read successfully; empty before that. */
  readonly checkedAt: string;
  /** The setting: off, nothing is asked and nothing is said. */
  readonly enabled: boolean;
}

/** The numbers of a version (`app-v0.5.10`, `0.5.10+686` → 0, 5, 10); `undefined` for anything else. */
function numbers(version: string): number[] | undefined {
  const match = /^(?:app-)?v?(\d+(?:\.\d+)*)(?:[+-].*)?$/.exec(version.trim());
  return match?.[1]?.split('.').map(Number);
}

/** `candidate` is a later version than `current`, part by part as numbers (0.5.10 is later than 0.5.9). A version that cannot be read is never later. */
export function newer(candidate: string, current: string): boolean {
  const left = numbers(candidate);
  const right = numbers(current);
  if (!left || !right) return false;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference > 0;
  }
  return false;
}

export class Updates {
  private latest = '';
  private page = '';
  private assets: { name: string; url: string }[] = [];
  private checkedAt = '';
  private timers: NodeJS.Timeout[] = [];
  private running: Promise<void> | undefined;

  public constructor(private readonly current: string, private readonly enabled: () => boolean, private readonly source = process.env.CODERFLEET_RELEASES_URL ?? RELEASES) {}

  public view(): UpdateView {
    const enabled = this.enabled();
    // Switched off, what was learned before says nothing either.
    const latest = enabled ? this.latest : '';
    return {
      current: this.current, latest, available: newer(latest, this.current), page: enabled ? this.page : '', assets: enabled ? this.assets : [],
      checkedAt: enabled ? this.checkedAt : '', enabled,
    };
  }

  /**
   * Reads the latest release once (two checks asked for together share one). A list that cannot be read, or that
   * names no version, leaves what was known as it was: no update is announced, and nothing fails.
   */
  public check(): Promise<void> {
    if (!this.enabled() || this.source === 'off') return Promise.resolve();
    this.running ??= this.read().catch(() => undefined).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async read(): Promise<void> {
    const response = await fetch(this.source, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'coderfleet' }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return;
    const release = await response.json() as Json;
    const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
    const version = numbers(tag)?.join('.');
    // A draft or a pre-release is not what everyone should move to.
    if (!version || release.draft === true || release.prerelease === true) return;
    this.latest = version;
    this.page = typeof release.html_url === 'string' && /^https:\/\//.test(release.html_url) ? release.html_url : '';
    this.assets = (Array.isArray(release.assets) ? release.assets as Json[] : [])
      .map(asset => ({ name: typeof asset.name === 'string' ? asset.name : '', url: typeof asset.browser_download_url === 'string' ? asset.browser_download_url : '' }))
      .filter(asset => asset.name && /^https:\/\//.test(asset.url));
    this.checkedAt = new Date().toISOString();
  }

  /** Checks shortly after the start, then every six hours; the timers keep nothing alive. */
  public start(): void {
    if (this.source === 'off') return;
    this.timers = [setTimeout(() => void this.check(), FIRST_CHECK), setInterval(() => void this.check(), EVERY)];
    for (const timer of this.timers) timer.unref();
  }

  public stop(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }
}
