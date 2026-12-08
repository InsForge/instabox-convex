/// <reference types="vite/client" />
import type { ToolCtx } from "@convex-dev/agent";
import type { ToolSet } from "ai";
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../component/_generated/api.js";
import type { ComponentApi } from "../component/_generated/component.js";
import schema from "../component/schema.js";
import { fakeInstabox, ID, owner, posts } from "../testing/fakeInstabox.js";
import { createAgentTools } from "./agent.js";
import { createAiSdkTools } from "./ai.js";
import { Instabox } from "./index.js";
import { keepEnd, keepStart, splitBudget, TOOL_NAMES } from "./tools.js";

const modules = import.meta.glob("../component/**/*.ts");
const options = { toolCallId: "call-1", messages: [] } as never;
type T = TestConvex<typeof schema>;

/** The component's own API stands in for `components.instabox`, and convex-test runs each call. */
function setup() {
  const fake = fakeInstabox();
  const t = convexTest(schema, modules);
  const instabox = new Instabox(api as unknown as ComponentApi);
  type Run = (ref: unknown, args: unknown) => Promise<unknown>;
  const ctx = { runAction: t.action as Run, runQuery: t.query as Run } as unknown as ToolCtx;
  return { ...fake, t, instabox, ctx };
}

// Real time, taken before the tests turn on fake timers.
const realSetTimeout = globalThis.setTimeout;
const realNow = Date.now.bind(Date);

/**
 * Run a tool call to the end. Each round fires the pending timers (the settle loop's and the tool's own waits),
 * then yields real time, so work that waits on real I/O (such as the first load of a module) is not overtaken by
 * the fake clock.
 */
async function drive<R>(t: T, call: Promise<R>): Promise<R> {
  let done = false;
  call.then(
    () => (done = true),
    () => (done = true),
  );
  const stop = realNow() + 4_000;
  while (!done && realNow() < stop) {
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await new Promise((resolve) => realSetTimeout(resolve, 1));
  }
  if (!done) throw new Error("the tool call did not finish");
  return await call;
}

function run(tools: ToolSet, name: string, input: unknown, ctx?: ToolCtx): Promise<unknown> {
  const tool = ctx ? { ...tools[name], ctx } : tools[name];
  return tool.execute!.call(tool, input as never, options) as Promise<unknown>;
}

describe("agent tools", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("INSTABOX_API_KEY", "ibx_test");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("the first call creates the sandbox and waits until it is ready", async () => {
    const { t, instabox, ctx, calls } = setup();
    const tools = createAiSdkTools(instabox, ctx, { ...owner, create: { template: "agent-browser" } });
    expect(Object.keys(tools)).toEqual([...TOOL_NAMES]);

    const result = await drive(t, run(tools, "runCommand", { command: "echo hi; exit 3" }));
    expect(result).toEqual({ exitCode: 3, stdout: "hi\n", stderr: "", timedOut: false });
    expect(posts(calls, "/v1/machines")[0].body).toMatchObject({ templateId: "agent-browser" });
    expect(calls.at(-1)).toMatchObject({ path: `/v1/machines/${ID}/exec`, body: { timeoutSeconds: 120 } });
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "ready" });

    // Ready already: the next call creates nothing and runs right away.
    await drive(t, run(tools, "runCommand", { command: "ls" }));
    expect(posts(calls, "/v1/machines")).toHaveLength(1);
  });

  test("a sandbox paused while the cache still says ready is resumed first", async () => {
    const { t, instabox, ctx, calls, box } = setup();
    await t.action(api.lifecycle.create, owner);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    box.state = "suspended"; // An idle pause on instabox's side.
    box.ready = false;

    const tools = createAiSdkTools(instabox, ctx, owner);
    expect(await drive(t, run(tools, "readFile", { path: "notes.txt" }))).toBe("ship it\n");
    const resumed = calls.findIndex((c) => c.path === `/v1/machines/${ID}/resume`);
    const read = calls.findIndex((c) => c.path === `/v1/machines/${ID}/files/content`);
    expect(resumed).toBeGreaterThan(-1);
    expect(read).toBeGreaterThan(resumed);

    expect(await drive(t, run(tools, "publishPort", { port: 8000 }))).toEqual({
      url: "https://8000-box.instabox.dev/?_token=ibp_t",
      access: "private",
    });
  });

  test("a model that adds ownerId or key to its input still writes in its own sandbox", async () => {
    const { t, instabox, ctx, calls } = setup();
    const tools = createAiSdkTools(instabox, ctx, owner);
    const input = { path: "notes.txt", content: "hi", ownerId: "user-2", key: "other" };
    await drive(t, run(tools, "writeFile", input));
    expect(calls.at(-1)).toMatchObject({ method: "PUT", path: `/v1/machines/${ID}/files` });
    expect(await t.query(api.sandboxes.get, { ownerId: "user-2", key: "other" })).toBeNull();
  });

  test("output is cut to maxOutputChars, and only the tools asked for are made", async () => {
    const { t, instabox, ctx } = setup();
    const tools = createAiSdkTools(instabox, ctx, {
      ...owner,
      maxOutputChars: 3,
      tools: { readFile: true, runCommand: true, writeFile: false },
    });
    expect(Object.keys(tools)).toEqual(["runCommand", "readFile"]);
    expect(await drive(t, run(tools, "readFile", { path: "notes.txt" }))).toBe("shi\n[last 5 characters cut]");
    expect(keepEnd("abcdef", 2)).toBe("[first 4 characters cut]\nef");
    expect(keepStart("ab", 2)).toBe("ab");
    expect(keepEnd("abc", 0)).toBe("[first 3 characters cut]\n");

    // A setting that would defeat its own limit is refused when the tools are made.
    for (const bad of [{ maxOutputChars: 0 }, { maxOutputChars: -5 }, { maxOutputChars: Infinity }, { commandTimeoutSeconds: 601 }, { readyTimeoutSeconds: 0 }]) {
      expect(() => createAiSdkTools(instabox, ctx, { ...owner, ...bad })).toThrow(RangeError);
      expect(() => createAgentTools(instabox, { ownerId: "user-1", ...bad })).toThrow(RangeError);
    }

    // stdout and stderr share one budget: both long, half each; one short, the other gets the rest.
    const long = "x".repeat(30);
    expect(splitBudget(long, long, 20)).toEqual([10, 10]);
    expect(splitBudget("ok", long, 20)).toEqual([2, 18]);
    expect(splitBudget(long, "err", 20)).toEqual([17, 3]);
    expect(splitBudget("a", "b", 20)).toEqual([19, 1]);
    // "hi\n" fits the 3 characters, with nothing left over for an empty stderr.
    expect(await drive(t, run(tools, "runCommand", { command: "echo hi; exit 3" }))).toMatchObject({ stdout: "hi\n", stderr: "" });
  });

  test("Convex Agent tools use the thread as the key, and pass approval through", async () => {
    const { t, instabox, ctx } = setup();
    const tools = createAgentTools(instabox, {
      ownerId: (c) => c.userId,
      tools: { runCommand: { needsApproval: true }, listFiles: true },
    });
    expect(Object.keys(tools)).toEqual(["runCommand", "listFiles"]);

    const thread = { ...ctx, userId: "user-1", threadId: "thread-9" } as ToolCtx;
    expect(await drive(t, run(tools, "listFiles", {}, thread))).toMatchObject({
      path: "/data/home",
      entries: [{ name: "app", type: "dir", size: 0 }],
    });
    expect(await t.query(api.sandboxes.get, { ownerId: "user-1", key: "thread-9" })).toMatchObject({ state: "ready" });

    const ask = (name: string) =>
      (tools[name].needsApproval as (input: unknown, o: unknown) => Promise<boolean>).call(
        { ...tools[name], ctx: thread },
        {},
        options,
      );
    expect(await ask("runCommand")).toBe(true);
    expect(await ask("listFiles")).toBe(false);

    await expect(run(tools, "listFiles", {}, { ...ctx, userId: "user-1" } as ToolCtx)).rejects.toThrow(/no threadId/);
  });
});
