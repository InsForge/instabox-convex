// The desktop iframe's link. A link is short-lived and belongs to one run of the desktop: a pause drops the
// desktop's connection, and expiry stops new connections (the iframe's own reconnect included). The viewer reads
// its token once, when it loads, so the page loads the iframe again for each new link.

export type DesktopLinkState = { url: string | null; error: string | null };
type Fetch = () => Promise<{ url: string; expiresAt: string }>;

/** Ask for the next link this long before the current one expires. */
export const REFRESH_BEFORE_MS = 60_000;
/** A failed refresh keeps the current link and tries again after this; so does a link with no valid expiry. */
export const RETRY_MS = 30_000;
/** The shortest wait between links, however soon one expires. */
export const MIN_WAIT_MS = 5_000;

/** How long to wait before asking for the link after one that expires at `expiresAt`. */
export function refreshWait(expiresAt: string, now: number): number {
  const left = Date.parse(expiresAt) - now;
  if (!Number.isFinite(left)) return RETRY_MS;
  // A short link is refreshed halfway through, so the next one comes before it expires.
  return Math.max(left - REFRESH_BEFORE_MS, left / 2, MIN_WAIT_MS);
}

/**
 * Keeps one link for the sandbox the page shows. It asks for one when the sandbox is ready, drops it when the
 * sandbox stops being ready, ignores an answer that comes back after that (it is for the dropped run), and asks
 * again shortly before the link expires.
 */
export class DesktopLink {
  /** Bumped on every drop: an answer from an earlier generation is stale. */
  private generation = 0;
  /** The sandbox a link is wanted for: set while it is ready. */
  private target: string | null = null;
  private fetching = false;
  /** False after dispose(), until the next update(): no timers run, and nothing is asked for. */
  private active = true;
  private expiresAt = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private state: DesktopLinkState = { url: null, error: null };

  constructor(
    private readonly fetch: Fetch,
    private readonly onChange: (state: DesktopLinkState) => void,
    private readonly describe: (error: unknown) => string,
  ) {}

  /** Call with the sandbox's ID and whether it is ready, whenever either changes. */
  update(sandboxId: string | undefined, ready: boolean) {
    const target = ready && sandboxId ? sandboxId : null;
    const revived = !this.active;
    this.active = true;
    if (target !== this.target) {
      this.target = target;
      this.drop();
      this.request();
    } else if (revived) {
      // React ran the effects again (StrictMode does this on mount): carry on where dispose() stopped.
      if (this.state.url) this.schedule(refreshWait(this.expiresAt, Date.now()));
      else if (!this.state.error) this.request();
    }
  }

  /** After an error: ask again. */
  retry() {
    this.set({ url: this.state.url, error: null });
    this.request();
  }

  /** Stop the timers. A request in flight may still finish; update() starts things again. */
  dispose() {
    this.active = false;
    clearTimeout(this.timer);
  }

  private drop() {
    this.generation += 1;
    this.fetching = false;
    clearTimeout(this.timer);
    this.set({ url: null, error: null });
  }

  private schedule(wait: number) {
    clearTimeout(this.timer);
    if (this.active && this.target) this.timer = setTimeout(() => this.request(), wait);
  }

  private request() {
    if (!this.active || !this.target || this.fetching) return;
    const generation = this.generation;
    this.fetching = true;
    clearTimeout(this.timer);
    this.fetch().then(
      (link) => {
        if (generation !== this.generation) return;
        this.fetching = false;
        this.expiresAt = link.expiresAt;
        this.set({ url: link.url, error: null });
        this.schedule(refreshWait(link.expiresAt, Date.now()));
      },
      (error: unknown) => {
        if (generation !== this.generation) return;
        this.fetching = false;
        // A refresh that fails leaves the open connection as it is; only a first link shows the error.
        if (this.state.url) this.schedule(RETRY_MS);
        else this.set({ url: null, error: this.describe(error) });
      },
    );
  }

  private set(state: DesktopLinkState) {
    if (state.url === this.state.url && state.error === this.state.error) return;
    this.state = state;
    this.onChange(state);
  }
}
