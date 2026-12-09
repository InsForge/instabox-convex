import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DesktopLink, type DesktopLinkState, REFRESH_BEFORE_MS, RETRY_MS } from "./desktopLink";

const MINUTE = 60_000;

/** A fake desktopLink action: each call waits until the test answers it. */
function setup() {
  const calls: { resolve: (url: string, ttlMs?: number) => void; reject: (error: Error) => void }[] = [];
  const fetch = () =>
    new Promise<{ url: string; expiresAt: string }>((resolve, reject) => {
      calls.push({
        resolve: (url, ttlMs = 60 * MINUTE) => resolve({ url, expiresAt: new Date(Date.now() + ttlMs).toISOString() }),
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
    await vi.advanceTimersByTimeAsync(MINUTE);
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
