// Limits for a public demo: each sandbox lives 10 minutes, and only DEMO_MAX_SANDBOXES (default 10) run at
// once across all visitors. Each visitor has at most two: "main" and its fork.
//
// A slot row is one generation of a visitor's sandbox. The component deletes by (ownerId, key), not by
// generation, so these rules keep a delete on the generation it was meant for:
// - A key has at most one slot row. A new row is made only when there is none.
// - Whoever deletes a sandbox (the sweep, a replacement, the Delete button) first claims its row by ID. One
//   claim at a time; a stale reader finds the row gone or claimed and does nothing.
// - The row is removed only after the delete succeeds. Until then it counts toward the cap, and no new
//   sandbox can start under its key.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { instabox } from "./instabox";

export const LIFETIME_MS = 10 * 60_000;
const DEFAULT_MAX_SANDBOXES = 10;
/** A claim older than this is from an action that died (Convex stops an action after 10 minutes). */
const CLAIM_STALE_MS = 15 * 60_000;

const slotArgs = { ownerId: v.string(), key: v.string() };
const slotId = v.id("slots");

/**
 * Take a slot before a sandbox is made. In a mutation, so visitors who click at the same moment cannot pass the
 * cap together. "held": this sandbox has a slot already. "expired": its slot ran out, so the caller deletes the
 * old sandbox and takes a new slot.
 */
export const take = internalMutation({
  args: slotArgs,
  returns: v.object({ status: v.union(v.literal("taken"), v.literal("held"), v.literal("expired")), id: slotId }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const mine = await ctx.db
      .query("slots")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique();
    if (mine) {
      if (mine.releasing !== undefined) {
        throw new ConvexError("Your last sandbox is still being deleted. Try again in a moment.");
      }
      return { status: mine.expiresAt > now ? "held" : "expired", id: mine._id } as const;
    }
    const max = Number(process.env.DEMO_MAX_SANDBOXES ?? DEFAULT_MAX_SANDBOXES);
    // Every row counts, also one past its 10 minutes: it is removed only after its sandbox is deleted.
    const held = await ctx.db.query("slots").take(max);
    if (held.length >= max) {
      throw new ConvexError("The demo is full right now. Try again in a few minutes.");
    }
    const id = await ctx.db.insert("slots", { ...args, expiresAt: now + LIFETIME_MS });
    return { status: "taken", id } as const;
  },
});

/** Claim a row for deleting its sandbox. Null: the row is gone, or someone else is deleting it. */
export const claim = internalMutation({
  args: { id: slotId },
  returns: v.union(v.object({ ownerId: v.string(), key: v.string() }), v.null()),
  handler: async (ctx, args) => {
    const slot = await ctx.db.get(args.id);
    const now = Date.now();
    if (!slot || (slot.releasing !== undefined && now - slot.releasing < CLAIM_STALE_MS)) return null;
    await ctx.db.patch(args.id, { releasing: now });
    return { ownerId: slot.ownerId, key: slot.key };
  },
});

/** The delete failed: give the claim back so the sweep tries again. */
export const unclaim = internalMutation({
  args: { id: slotId },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.id)) await ctx.db.patch(args.id, { releasing: undefined });
    return null;
  },
});

export const free = internalMutation({
  args: { id: slotId },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.id)) await ctx.db.delete(args.id);
    return null;
  },
});

export const find = internalQuery({
  args: slotArgs,
  handler: async (ctx, args) =>
    await ctx.db
      .query("slots")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique(),
});

/**
 * Delete the sandbox of one slot row and remove the row. Does nothing (false) if the row is gone or another
 * caller is deleting it. A create whose answer was lost is deleted too (the component resends it to learn the
 * sandbox). If the delete fails, the row stays and the sweep tries again.
 */
export async function release(ctx: ActionCtx, id: Id<"slots">): Promise<boolean> {
  const slot = await ctx.runMutation(internal.slots.claim, { id });
  if (!slot) return false;
  try {
    await instabox.destroy(ctx, slot);
  } catch (error) {
    await ctx.runMutation(internal.slots.unclaim, { id });
    throw error;
  }
  await ctx.runMutation(internal.slots.free, { id });
  return true;
}

/** Take a slot, replacing an expired one. Returns the row the new sandbox belongs to. */
export async function hold(ctx: ActionCtx, ownerId: string, key: string) {
  let slot = await ctx.runMutation(internal.slots.take, { ownerId, key });
  if (slot.status === "expired") {
    await release(ctx, slot.id);
    slot = await ctx.runMutation(internal.slots.take, { ownerId, key });
  }
  return slot;
}

/** The Delete button: delete the visitor's sandbox under the claim of its row. */
export async function remove(ctx: ActionCtx, ownerId: string, key: string) {
  const slot: Doc<"slots"> | null = await ctx.runQuery(internal.slots.find, { ownerId, key });
  if (slot) await release(ctx, slot._id);
  // No row: nothing counts for this key, and no other caller deletes it.
  else await instabox.destroy(ctx, { ownerId, key });
}

export const due = internalQuery({
  args: {},
  handler: async (ctx) =>
    await ctx.db
      .query("slots")
      .withIndex("by_expiry", (q) => q.lt("expiresAt", Date.now()))
      .take(50),
});

/** Every minute (crons.ts): delete the sandboxes whose 10 minutes are over. */
export const sweep = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const slots = await ctx.runQuery(internal.slots.due, {});
    for (const slot of slots) {
      try {
        // By row ID: if the visitor replaced this row meanwhile, the claim fails and the new sandbox is kept.
        await release(ctx, slot._id);
      } catch (error) {
        // instabox still deletes it on its own (deleteAfterSeconds in box.ts); the next sweep tries again.
        console.warn(`could not delete ${slot.ownerId}/${slot.key}: ${String(error)}`);
      }
    }
    return null;
  },
});
