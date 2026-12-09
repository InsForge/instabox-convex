// Automatic sandbox startup with bounded backoff retries.
// A failed start briefly inserts a `creating` record and deletes it in catch(), so the reactive query
// flips `null -> creating -> null`. Tracking `inFlight`, `retryTimer`, and `exhausted` keeps that transient
// flip from re-triggering start immediately or bypassing the retry limit.

export const MAX_START_RETRIES = 5;
export const START_RETRY_MS = 3_000;

export class SandboxStarter {
  private inFlight = false;
  private retries = 0;
  private exhausted = false;
  private active = true;
  private hasSandbox: boolean | undefined = undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly runStart: () => Promise<unknown>,
    private readonly onError: (error: string | null) => void,
    private readonly onStart: () => void,
    private readonly describe: (error: unknown) => string,
    private readonly maxRetries = MAX_START_RETRIES,
    private readonly retryMs = START_RETRY_MS,
  ) {}

  /** Call whenever the reactive sandbox query result changes (undefined = loading, null = no sandbox). */
  update(sandbox: { state?: string } | null | undefined) {
    this.active = true;
    const hasSandbox = sandbox === undefined ? undefined : sandbox !== null;
    this.hasSandbox = hasSandbox;
    if (hasSandbox === false) {
      this.maybeStart();
    } else if (sandbox != null && sandbox.state !== "creating") {
      // A real sandbox exists (not a transient failed-create row): cancel any pending retry and reset budget.
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.retries = 0;
      this.exhausted = false;
    }
  }

  /** User clicked "Try again": reset retry budget and try immediately. */
  retry() {
    if (!this.active) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retries = 0;
    this.exhausted = false;
    this.onError(null);
    if (this.hasSandbox === false) this.maybeStart();
  }

  /** Stop timers on unmount. StrictMode may call update() again right after. */
  dispose() {
    this.active = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private maybeStart() {
    if (!this.active || this.hasSandbox !== false) return;
    if (this.inFlight || this.retryTimer !== undefined || this.exhausted) return;
    this.inFlight = true;
    this.onError(null);
    this.onStart();
    this.runStart().then(
      () => {
        this.inFlight = false;
        this.retries = 0;
        this.exhausted = false;
      },
      (error: unknown) => {
        this.inFlight = false;
        if (!this.active) return;
        if (this.retries < this.maxRetries) {
          this.retries += 1;
          this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            this.maybeStart();
          }, this.retryMs);
        } else {
          this.exhausted = true;
          this.onError(this.describe(error));
        }
      },
    );
  }
}
