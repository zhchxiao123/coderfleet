/** One snapshot per query between changes. Bound both key count and lifetime:
 * files can also be updated outside this process. Never cache authorization. */
export class ChangeFeed {
  private readonly snapshots = new Map<string,{value:unknown,until:number}>();
  private readonly listeners = new Set<()=>void>();
  private timer?: NodeJS.Timeout;
  constructor(private readonly clock:()=>number = Date.now) {}

  read<T>(key:string, build:()=>T): T {
    const found = this.snapshots.get(key);
    if (found && found.until > this.clock()) return found.value as T;
    const value = build();
    if (this.snapshots.size >= 32) this.snapshots.clear();
    this.snapshots.set(key,{value,until:this.clock()+1500});
    return value;
  }

  listen(wake:()=>void) {
    this.listeners.add(wake);
    return () => this.listeners.delete(wake);
  }

  change() {
    this.snapshots.clear();
    if (!this.timer && this.listeners.size) {
      this.timer = setTimeout(()=>this.notify(),32);
      this.timer.unref();
    }
  }

  private notify() {
    this.timer = undefined;
    const listeners = [...this.listeners];
    this.listeners.clear();
    for (const wake of listeners) wake();
  }

  close() {
    clearTimeout(this.timer);
    this.snapshots.clear();
    this.notify();
  }
}
