// Small in-memory limits for the sign-in page (one server instance).
// Stops password guessing through the connector and replay of sign-in codes.
export class WindowCounter {
  private readonly hits = new Map<string, { n: number; reset: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Counts a hit; returns false when the key is over its limit. */
  take(key: string): boolean {
    const now = Date.now();
    if (this.hits.size > 50_000) this.sweep(now);
    const cur = this.hits.get(key);
    if (!cur || cur.reset < now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      return true;
    }
    cur.n += 1;
    return cur.n <= this.max;
  }

  private sweep(now: number) {
    for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
  }
}

/** Remembers used one-time ids until they expire. */
export class OnceSet {
  private readonly used = new Map<string, number>();
  /** Returns true the first time an id is seen, false after that. */
  use(id: string, expUnix: number): boolean {
    const now = Date.now() / 1000;
    if (this.used.size > 10_000) for (const [k, e] of this.used) if (e < now) this.used.delete(k);
    if (this.used.has(id)) return false;
    this.used.set(id, expUnix);
    return true;
  }
}
