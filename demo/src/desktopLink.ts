// The desktop iframe's link. A link is short-lived and belongs to one run of the desktop: a pause drops the
// desktop's connection, and expiry stops new connections (the iframe's own reconnect included).

export type DesktopLinkState = { url: string | null; error: string | null };
type Fetch = () => Promise<{ url: string; expiresAt: string }>;

/** Ask for the next link this long before the current one expires. */
export const REFRESH_BEFORE_MS = 60_000;
/** A failed refresh keeps the current link and tries again after this. */
export const RETRY_MS = 30_000;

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
    if (target === this.target) return;
    this.target = target;
    this.drop();
    this.request();
  }

  /** After an error: ask again. */
  retry() {
    this.set({ url: this.state.url, error: null });
    this.request();
  }

  dispose() {
    this.target = null;
    this.drop();
  }

  private drop() {
    this.generation += 1;
    this.fetching = false;
    clearTimeout(this.timer);
    this.set({ url: null, error: null });
  }

  private request() {
    if (!this.target || this.fetching) return;
    const generation = this.generation;
    this.fetching = true;
    clearTimeout(this.timer);
    this.fetch().then(
      (link) => {
        if (generation !== this.generation) return;
        this.fetching = false;
        this.set({ url: link.url, error: null });
        const wait = Date.parse(link.expiresAt) - REFRESH_BEFORE_MS - Date.now();
        this.timer = setTimeout(() => this.request(), Math.max(wait, RETRY_MS));
      },
      (error: unknown) => {
        if (generation !== this.generation) return;
        this.fetching = false;
        // A refresh that fails leaves the open connection as it is; only a first link shows the error.
        if (this.state.url) this.timer = setTimeout(() => this.request(), RETRY_MS);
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
