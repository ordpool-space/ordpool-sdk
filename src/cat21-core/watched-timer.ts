/**
 * Runs something at a set time, but only while somebody listens to the
 * orchestrator and the page is visible. A page that comes back is served at
 * once when the time has passed meanwhile. Without a `document` (a script) the
 * page counts as visible.
 */
export class WatchedTimer {
  private at: number | null = null;
  private hasAudience = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly onVisibility = () => this.arrange();

  constructor(private readonly run: () => void) {}

  /** When to run, once; null for not at all. */
  set(at: number | null): void {
    this.at = at;
    this.arrange();
  }

  /** Whether anybody listens to the orchestrator. */
  setAudience(hasAudience: boolean): void {
    this.hasAudience = hasAudience;
    this.arrange();
  }

  private arrange(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const page = globalThis.document as Document | undefined;
    if (this.at === null || !this.hasAudience) {
      page?.removeEventListener('visibilitychange', this.onVisibility);
      return;
    }
    // Adding a listener that is there already does nothing.
    page?.addEventListener('visibilitychange', this.onVisibility);
    if (page?.visibilityState === 'hidden') return;
    this.timer = setTimeout(() => {
      this.set(null);
      this.run();
    }, Math.max(0, this.at - Date.now()));
  }
}
