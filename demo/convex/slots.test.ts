/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

type Ref = { ownerId: string; key: string };

/** The component stands in as two calls that log what they did. `onDestroy` runs inside the next delete. */
const fake = vi.hoisted(() => ({
  destroyed: [] as string[],
  created: [] as string[],
  onDestroy: null as null | ((ref: Ref) => Promise<unknown>),
  failDestroy: false,
}));

vi.mock("./instabox", () => ({
  instabox: {
    destroy: async (_ctx: unknown, ref: Ref) => {
      const hook = fake.onDestroy;
      fake.onDestroy = null;
      if (hook) await hook(ref);
      if (fake.failDestroy) throw new Error("instabox API 503 unavailable");
      fake.destroyed.push(`${ref.ownerId}/${ref.key}`);
      return null;
    },
    create: async (_ctx: unknown, ref: Ref) => {
      fake.created.push(`${ref.ownerId}/${ref.key}`);
      return { ...ref, state: "creating" };
    },
  },
}));

const modules = import.meta.glob("./**/*.ts");
const MINUTE = 60_000;

function setup() {
  Object.assign(fake, { destroyed: [], created: [], onDestroy: null, failDestroy: false });
  const t = convexTest(schema, modules);
  const slot = (ownerId: string, key: string, expiresAt: number) =>
    t.run(async (ctx) => await ctx.db.insert("slots", { ownerId, key, expiresAt }));
  const slots = () => t.run(async (ctx) => await ctx.db.query("slots").collect());
  // getAuthUserId takes the user ID from the subject ("<user>|<session>").
  const visitor = (ownerId: string) => t.withIdentity({ subject: `${ownerId}|session` });
  return { t, slot, slots, visitor };
}

describe("slots", () => {
  beforeEach(() => vi.stubEnv("DEMO_MAX_SANDBOXES", "10"));
  afterEach(() => vi.unstubAllEnvs());

  test("a late sweep keeps the sandbox that replaced the slot it read", async () => {
    const { t, slot, slots, visitor } = setup();
    await slot("u0", "main", Date.now() - 2 * MINUTE);
    await slot("u1", "main", Date.now() - MINUTE);
    // The sweep reads both expired rows. While it deletes u0's sandbox, u1 starts again: that replaces u1's
    // expired row and sandbox with new ones before the sweep reaches u1's old row.
    fake.onDestroy = () => visitor("u1").action(api.box.start, {});
    await t.action(internal.slots.sweep, {});

    expect(fake.destroyed).toEqual(["u1/main", "u0/main"]);
    expect(fake.created).toEqual(["u1/main"]);
    const [left] = await slots();
    expect(await slots()).toHaveLength(1);
    expect(left).toMatchObject({ ownerId: "u1", key: "main" });
    expect(left.expiresAt).toBeGreaterThan(Date.now());
    expect(left.releasing).toBeUndefined();
  });

  test("a slot past its 10 minutes counts toward the cap until its sandbox is deleted", async () => {
    vi.stubEnv("DEMO_MAX_SANDBOXES", "1");
    const { t, slot } = setup();
    await slot("u0", "main", Date.now() - MINUTE);
    await expect(t.mutation(internal.slots.take, { ownerId: "u1", key: "main" })).rejects.toThrow(/full/);
    await t.action(internal.slots.sweep, {});
    expect(await t.mutation(internal.slots.take, { ownerId: "u1", key: "main" })).toMatchObject({ status: "taken" });
  });

  test("one deleter per row; a failed delete leaves the row for the next sweep", async () => {
    const { t, slot, slots } = setup();
    const id = await slot("u1", "main", Date.now() - MINUTE);
    expect(await t.mutation(internal.slots.claim, { id })).toEqual({ ownerId: "u1", key: "main" });
    expect(await t.mutation(internal.slots.claim, { id })).toBeNull();
    // While the row is being deleted, its key cannot start a new sandbox.
    await expect(t.mutation(internal.slots.take, { ownerId: "u1", key: "main" })).rejects.toThrow(/still being deleted/);
    await t.mutation(internal.slots.unclaim, { id });

    fake.failDestroy = true;
    await t.action(internal.slots.sweep, {});
    const [kept] = await slots();
    expect(kept._id).toBe(id);
    expect(kept.releasing).toBeUndefined();

    fake.failDestroy = false;
    await t.action(internal.slots.sweep, {});
    expect(await slots()).toEqual([]);
    expect(fake.destroyed).toEqual(["u1/main"]);
  });

  test("Delete removes the visitor's row with its sandbox", async () => {
    const { slot, slots, visitor } = setup();
    await slot("u1", "main", Date.now() + MINUTE);
    await visitor("u1").action(api.box.remove, { key: "main" });
    expect(fake.destroyed).toEqual(["u1/main"]);
    expect(await slots()).toEqual([]);
  });
});
