import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_START_RETRIES, SandboxStarter, START_RETRY_MS } from "./sandboxStart";

const settle = () => vi.advanceTimersByTimeAsync(0);

function setup() {
  const calls: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const start = () =>
    new Promise<void>((resolve, reject) => {
      calls.push({ resolve, reject });
    });
  let error: string | null = null;
  let startedCount = 0;
  const starter = new SandboxStarter(
    start,
    (next) => {
      error = next;
    },
    () => {
      startedCount += 1;
    },
    (err) => (err instanceof Error ? err.message : String(err)),
  );
  return { starter, calls, error: () => error, startedCount: () => startedCount };
}

describe("SandboxStarter", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("transient creating -> null flips on failure respect backoff and stop after MAX_START_RETRIES", async () => {
    const { starter, calls, error } = setup();

    // Initial load: no sandbox -> first attempt.
    starter.update(null);
    expect(calls).toHaveLength(1);

    // Every failed attempt simulates what box.ts does: briefly creates a row, then deletes it and throws.
    for (let i = 0; i < MAX_START_RETRIES; i++) {
      starter.update({ state: "creating" });
      starter.update(null);
      calls[i].reject(new Error("instabox API 401 malformed_key"));
      await settle();

      // Another reactive flip to null right after failure must NOT fire early.
      starter.update(null);
      expect(calls).toHaveLength(i + 1);
      expect(error()).toBeNull();

      await vi.advanceTimersByTimeAsync(START_RETRY_MS - 1);
      expect(calls).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(i + 2);
    }

    // Final attempt fails: must surface error and stop retrying even when sandbox flips creating -> null.
    starter.update({ state: "creating" });
    starter.update(null);
    calls[MAX_START_RETRIES].reject(new Error("instabox API 401 malformed_key"));
    await settle();
    expect(error()).toBe("instabox API 401 malformed_key");

    starter.update(null);
    await vi.advanceTimersByTimeAsync(START_RETRY_MS * 10);
    expect(calls).toHaveLength(MAX_START_RETRIES + 1);
  });

  test("a delayed creating -> null flip after rejection does not cancel backoff", async () => {
    const { starter, calls } = setup();
    starter.update(null);
    expect(calls).toHaveLength(1);

    calls[0].reject(new Error("instabox API 503"));
    await settle();

    // Stale `creating` row arrives after rejection, then disappears back to null.
    starter.update({ state: "creating" });
    starter.update(null);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(START_RETRY_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
  });

  test("manual retry resets budget and clears error", async () => {
    const { starter, calls, error } = setup();
    starter.update(null);
    for (let i = 0; i <= MAX_START_RETRIES; i++) {
      calls[i].reject(new Error("instabox API 503"));
      await settle();
      if (i < MAX_START_RETRIES) await vi.advanceTimersByTimeAsync(START_RETRY_MS);
    }
    expect(error()).toBe("instabox API 503");

    starter.retry();
    expect(error()).toBeNull();
    expect(calls).toHaveLength(MAX_START_RETRIES + 2);

    // Reject the retried sequence to verify a full fresh retry budget is consumed before exhausting again.
    for (let i = 0; i <= MAX_START_RETRIES; i++) {
      calls.at(-1)!.reject(new Error("still down"));
      await settle();
      if (i < MAX_START_RETRIES) {
        expect(error()).toBeNull();
        await vi.advanceTimersByTimeAsync(START_RETRY_MS);
      }
    }
    expect(error()).toBe("still down");
    expect(calls).toHaveLength((MAX_START_RETRIES + 1) * 2);
  });

  test("dispose cancels pending retry timers and ignores late rejections", async () => {
    const { starter, calls, error } = setup();
    starter.update(null);
    calls[0].reject(new Error("boom"));
    await settle();

    starter.dispose();
    await vi.advanceTimersByTimeAsync(START_RETRY_MS * 5);
    expect(calls).toHaveLength(1);
    expect(error()).toBeNull();

    // Disposing while an attempt is still in flight must suppress late rejection error and retry scheduling.
    const second = setup();
    second.starter.update(null);
    second.starter.dispose();
    second.calls[0].reject(new Error("late boom"));
    await settle();
    await vi.advanceTimersByTimeAsync(START_RETRY_MS * 5);
    expect(second.calls).toHaveLength(1);
    expect(second.error()).toBeNull();
  });

  test("StrictMode mount/dispose/remount sends one start call", async () => {
    const { starter, calls } = setup();
    starter.update(null);
    starter.dispose();
    starter.update(null);
    expect(calls).toHaveLength(1);
  });
});
