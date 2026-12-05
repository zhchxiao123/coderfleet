// Another computer's CoderFleet, reached by one of several addresses (LAN, mesh, tunnel): which address is in
// use, finding the one that answers, and what happens to a call when the address in use stops answering.
// The phone App follows the same rules (mobile/lib/src/backend.dart, BackendClient).

/** A call that got no answer: the connection failed (fetch's TypeError) or the call timed out. An HTTP answer, whatever its status, is not one. */
export function unanswered(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError');
}

/** The order to probe addresses in: the list as saved (the first is the preferred one); the one that just failed goes last. */
export function linkedOrder(urls: readonly string[], failed?: string): string[] {
  const order = [...new Set(urls)];
  return failed && order.includes(failed) ? [...order.filter(url => url !== failed), failed] : order;
}

export class LinkedAddresses {
  /** The address in use, by backend id: set when one answered, kept until a call to it gets no answer. */
  private readonly inUse = new Map<string, string>();
  /** One search at a time per backend: the calls that fail together when the network changes share it. */
  private readonly searching = new Map<string, Promise<string>>();

  public constructor(private readonly fetcher: typeof fetch = fetch, private readonly probeTimeout = 6_000) {}

  public current(id: string): string | undefined { return this.inUse.get(id); }
  public use(id: string, url: string): void { this.inUse.set(id, url); }
  public forget(id: string): void { this.inUse.delete(id); }

  /** The first address, in order, that answers now; it becomes the one in use. Any HTTP answer counts: the token is checked by the call that follows. */
  public async find(id: string, urls: readonly string[], failed?: string): Promise<string> {
    for (const url of linkedOrder(urls, failed)) {
      try {
        await this.fetcher(url + '/v1/health', { redirect: 'error', signal: AbortSignal.timeout(this.probeTimeout) });
        this.inUse.set(id, url);
        return url;
      } catch { /* the next address */ }
    }
    throw new TypeError('No address answered');
  }

  private search(id: string, urls: readonly string[], failed: string): Promise<string> {
    let search = this.searching.get(id);
    if (!search) {
      search = this.find(id, urls, failed).finally(() => this.searching.delete(id));
      this.searching.set(id, search);
    }
    return search;
  }

  /**
   * One API call to the address in use. When it gets no answer, the address that answers now is looked for
   * and becomes the one in use. Only a read (GET) is then sent again, once, and only to a different address:
   * anything else may already have arrived, so it fails as it did and the next call goes to the new address.
   */
  public async call<T>(id: string, urls: readonly string[], method: string, send: (url: string) => Promise<T>): Promise<T> {
    const url = this.inUse.get(id) ?? urls[0];
    if (!url) throw new TypeError('No address');
    try { return await send(url); }
    catch (error) {
      if (!unanswered(error)) throw error;
      const now = await this.search(id, urls, url).catch(() => undefined);
      if (!now || now === url || method !== 'GET') throw error;
      return send(now);
    }
  }
}
