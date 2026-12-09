import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DesktopLink,
  type DesktopLinkState,
  MIN_WAIT_MS,
  REFRESH_BEFORE_MS,
  RETRY_MS,
  refreshWait,
} from "./desktopLink";

const MINUTE = 60_000;

/** A fake desktopLink action: each call waits until the test answers it. */
function setup() {
  const calls: {
    resolve: (url: string, ttlMs?: number) => void;
    answer: (link: { url: string; expiresAt: string }) => void;
    reject: (error: Error) => void;
  }[] = [];
  const fetch = () =>
    new Promise<{ url: string; expiresAt: string }>((resolve, reject) => {
      calls.push({
        resolve: (url, ttlMs = 60 * MINUTE) => resolve({ url, expiresAt: new Date(Date.now() + ttlMs).toISOString() }),
        answer: resolve,
        reject,
      });
    });
  let state: DesktopLinkState = { url: null, error: null };
  const link = new DesktopLink(fetch, (next) => (state = next), (error) => String((error as Error).message));
  return { link, calls, state: () => state };
}

// Let the promise callbacks run.
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("DesktopLink", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("an answer that comes after the sandbox stopped being ready is dropped, and a resume asks again", async () => {
    const { link, calls, state } = setup();
    link.update("s1", true);
    expect(calls).toHaveLength(1);

    // The visitor pauses before the first answer comes back.
    link.update("s1", false);
    calls[0].resolve("old");
    await settle();
    expect(state().url).toBeNull();

    // Resumed: the same sandbox ID, but the paused run's link is not reused.
    link.update("s1", true);
    expect(calls).toHaveLength(2);
    calls[1].resolve("new");
    await settle();
    expect(state().url).toBe("new");
  });

  test("asks for the next link before the current one expires", async () => {
    const { link, calls, state } = setup();
    link.update("s1", true);
    calls[0].resolve("first", 10 * MINUTE);
    await settle();
    expect(state().url).toBe("first");

    await vi.advanceTimersByTimeAsync(10 * MINUTE - REFRESH_BEFORE_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    calls[1].resolve("second");
    await settle();
    expect(state().url).toBe("second");
  });

  test("a failed refresh keeps the current link and tries again", async () => {
    const { link, calls, state } = setup();
    link.update("s1", true);
    calls[0].resolve("first", 2 * MINUTE);
    await settle();
    await vi.advanceTimersByTimeAsync(2 * MINUTE - REFRESH_BEFORE_MS);
    calls[1].reject(new Error("instabox API 503"));
    await settle();
    expect(state()).toEqual({ url: "first", error: null });

    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(calls).toHaveLength(3);
  });

  test("a failed first link shows the error until a retry gets one", async () => {
    const { link, calls, state } = setup();
    link.update("s1", true);
    calls[0].reject(new Error("instabox API 409 desktop_not_running"));
    await settle();
    expect(state()).toEqual({ url: null, error: "instabox API 409 desktop_not_running" });

    link.retry();
    expect(state().error).toBeNull();
    calls[1].resolve("first");
    await settle();
    expect(state()).toEqual({ url: "first", error: null });
  });

  test("a short link is refreshed before it expires, and a link with no valid expiry after RETRY_MS", async () => {
    const now = Date.parse("2026-12-09T00:00:00Z");
    expect(refreshWait(new Date(now + 60 * MINUTE).toISOString(), now)).toBe(59 * MINUTE);
    expect(refreshWait(new Date(now + 20_000).toISOString(), now)).toBe(10_000);
    expect(refreshWait(new Date(now - MINUTE).toISOString(), now)).toBe(MIN_WAIT_MS);
    expect(refreshWait("not a time", now)).toBe(RETRY_MS);

    const { link, calls } = setup();
    link.update("s1", true);
    calls[0].answer({ url: "first", expiresAt: "not a time" });
    await settle();
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(calls).toHaveLength(2);
  });

  test("React running the effects twice (StrictMode) asks for one link, and refreshes keep going", async () => {
    const { link, calls, state } = setup();
    link.update("s1", true);
    link.dispose();
    link.update("s1", true);
    expect(calls).toHaveLength(1);
    calls[0].resolve("first", 10 * MINUTE);
    await settle();
    expect(state().url).toBe("first");

    // The same with a link already shown: the refresh timer starts again.
    link.dispose();
    link.update("s1", true);
    await vi.advanceTimersByTimeAsync(10 * MINUTE - REFRESH_BEFORE_MS);
    expect(calls).toHaveLength(2);
  });

  test("nothing is asked for after dispose", async () => {
    const { link, calls } = setup();
    link.update("s1", true);
    calls[0].resolve("first", 2 * MINUTE);
    await settle();
    link.dispose();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(calls).toHaveLength(1);
  });
});
