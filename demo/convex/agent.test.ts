/// <reference types="vite/client" />
import type { ToolSet } from "ai";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { limitTools } from "./agent";
import schema from "./schema";

// The agent's checks need no sandbox; nothing here may reach instabox.
vi.mock("./instabox", () => ({ instabox: {} }));

const modules = import.meta.glob("./**/*.ts");
const MINUTE = 60_000;

function setup() {
  const t = convexTest(schema, modules);
  const visitor = (ownerId: string) => t.withIdentity({ subject: `${ownerId}|session` });
  const slot = (ownerId: string, expiresAt: number) =>
    t.run(async (ctx) => await ctx.db.insert("slots", { ownerId, key: "main", expiresAt }));
  return { t, visitor, slot };
}

describe("agent requests", () => {
  // Fake timers keep the scheduled run (which would call the model) from starting.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  test("a new sandbox does not reset the request limit", async () => {
    const { t, visitor, slot } = setup();
    await slot("u1", Date.now() + 10 * MINUTE);
    await t.run(async (ctx) => await ctx.db.insert("usage", { ownerId: "u1", requests: 19 }));

    const id = await visitor("u1").mutation(api.agent.ask, { prompt: "ls" });
    await t.run(async (ctx) => await ctx.db.patch(id, { state: "done" }));
    // What start() does when it takes a new slot: the old conversation goes.
    await t.mutation(internal.agent.clear, { ownerId: "u1" });

    await expect(visitor("u1").mutation(api.agent.ask, { prompt: "ls" })).rejects.toThrow(/20 requests/);
  });

  test("a request the action never finished ends on its own after 11 minutes", async () => {
    const { t, visitor, slot } = setup();
    await slot("u1", Date.now() + 10 * MINUTE);
    const id = await visitor("u1").mutation(api.agent.ask, { prompt: "ls" });

    const scheduled = await t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect());
    const cutOff = scheduled.find((job) => job.name.endsWith("finish"));
    expect(cutOff?.args).toEqual([{ id, error: "The agent stopped before it finished." }]);
    expect(cutOff?.scheduledTime).toBe(Date.now() + 11 * MINUTE);

    // What that job does: a turn still running is marked failed, with its running steps.
    await t.run(async (ctx) =>
      ctx.db.patch(id, { steps: [{ callId: "c1", tool: "runCommand", detail: "sleep 900", state: "running" }] }),
    );
    await t.mutation(internal.agent.finish, { id, error: "The agent stopped before it finished." });
    const turn = await t.run(async (ctx) => await ctx.db.get(id));
    expect(turn?.state).toBe("failed");
    expect(turn?.steps[0].state).toBe("failed");
  });

  test("a turn that has ended stays as it is", async () => {
    const { t } = setup();
    const id = await t.run(
      async (ctx) =>
        await ctx.db.insert("turns", { ownerId: "u1", prompt: "ls", steps: [], state: "done", reply: "Three files." }),
    );
    await t.mutation(internal.agent.finish, { id, error: "The agent stopped before it finished." });
    await t.mutation(internal.agent.step, { id, callId: "late", tool: "runCommand", detail: "ls", state: "done" });
    const turn = await t.run(async (ctx) => await ctx.db.get(id));
    expect(turn).toMatchObject({ state: "done", reply: "Three files.", steps: [] });
    expect(turn?.error).toBeUndefined();
  });

  test("a request is refused when the sandbox ends in under 2 minutes", async () => {
    const { t, visitor, slot } = setup();
    await slot("u1", Date.now() + MINUTE);

    await expect(visitor("u1").mutation(api.agent.ask, { prompt: "ls" })).rejects.toThrow(/under 2 minutes/);
    expect(await t.run(async (ctx) => await ctx.db.query("usage").collect())).toEqual([]);
  });

  test("a tool leases its slot, and does not run once the slot is about to end or replaced", async () => {
    const { t, slot } = setup();
    const slotId = await slot("u1", Date.now() + 10 * MINUTE);
    const id = await t.run(
      async (ctx) => await ctx.db.insert("turns", { ownerId: "u1", prompt: "ls", steps: [], state: "running" }),
    );
    expect(await t.mutation(internal.agent.lease, { id, slotId })).toBeNull();
    // The sweep cannot claim the slot while the tool runs (slots.test.ts).
    const leased = await t.run(async (ctx) => await ctx.db.get(slotId));
    expect(leased?.leasedUntil).toBeGreaterThan(Date.now() + 2 * MINUTE);

    await t.run(async (ctx) => await ctx.db.patch(slotId, { expiresAt: Date.now() + MINUTE }));
    expect(await t.mutation(internal.agent.lease, { id, slotId })).toMatch(/almost over/);

    // The sweep deleted the slot and the visitor started again: the request's sandbox is not the new one.
    await t.run(async (ctx) => await ctx.db.delete(slotId));
    await slot("u1", Date.now() + 10 * MINUTE);
    expect(await t.mutation(internal.agent.lease, { id, slotId })).toMatch(/gone/);
  });
});

describe("limitTools", () => {
  type Options = Parameters<NonNullable<ToolSet[string]["execute"]>>[1];
  const options = { toolCallId: "call", messages: [] } as unknown as Options;
  const counting = () => {
    const ran: string[] = [];
    const tools = { a: { execute: async (input: string) => (ran.push(input), "ok") } } as unknown as ToolSet;
    return { ran, tools };
  };

  test("counts each call, also calls the model made in parallel", async () => {
    const { ran, tools } = counting();
    const limited = limitTools(tools, 2, async () => null);
    const results = await Promise.allSettled(["1", "2", "3"].map((input) => limited.tools.a.execute!(input, options)));

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
    expect(ran).toEqual(["1", "2"]);
    expect(limited.stopped()).toMatch(/2 tool calls/);
  });

  test("a call the check refuses does not run, and none after it", async () => {
    const { ran, tools } = counting();
    const limited = limitTools(tools, 12, async () => "The sandbox of this request is gone.");

    await expect(limited.tools.a.execute!("1", options)).rejects.toThrow(/gone/);
    await expect(limited.tools.a.execute!("2", options)).rejects.toThrow(/gone/);
    expect(ran).toEqual([]);
    expect(limited.stopped()).toMatch(/gone/);
  });
});
