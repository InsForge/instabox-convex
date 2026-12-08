// Limits for a public demo: each sandbox lives 10 minutes, and only DEMO_MAX_SANDBOXES (default 10) run at
// once across all visitors. Each visitor has at most two: "main" and its fork.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { instabox } from "./instabox";

export const LIFETIME_MS = 10 * 60_000;
const DEFAULT_MAX_SANDBOXES = 10;

const slotArgs = { ownerId: v.string(), key: v.string() };

/**
 * Take a slot before a sandbox is made. In a mutation, so visitors who click at the same moment cannot pass the
 * cap together. "held": this sandbox has a slot already. "expired": its slot ran out, so the caller deletes the
 * old sandbox and takes a new slot.
 *
 * Every slot counts toward the cap, also one whose 10 minutes are over: a slot is freed only after its sandbox
 * is deleted, so a late or failed sweep cannot let a new batch in while the old one still runs.
 */
export const take = internalMutation({
  args: slotArgs,
  returns: v.union(v.literal("taken"), v.literal("held"), v.literal("expired")),
  handler: async (ctx, args) => {
    const now = Date.now();
    const mine = await ctx.db
      .query("slots")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique();
    if (mine) return mine.expiresAt > now ? "held" : "expired";
    const max = Number(process.env.DEMO_MAX_SANDBOXES ?? DEFAULT_MAX_SANDBOXES);
    const held = await ctx.db.query("slots").take(max);
    if (held.length >= max) {
      throw new ConvexError("The demo is full right now. Try again in a few minutes.");
    }
    await ctx.db.insert("slots", { ...args, expiresAt: now + LIFETIME_MS });
    return "taken";
  },
});

export const free = internalMutation({
  args: slotArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const mine = await ctx.db
      .query("slots")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique();
    if (mine) await ctx.db.delete(mine._id);
    return null;
  },
});

/** Take a slot, replacing an expired one. */
export async function hold(ctx: ActionCtx, ownerId: string, key: string) {
  let slot = await ctx.runMutation(internal.slots.take, { ownerId, key });
  if (slot === "expired") {
    await instabox.destroy(ctx, { ownerId, key });
    await ctx.runMutation(internal.slots.free, { ownerId, key });
    slot = await ctx.runMutation(internal.slots.take, { ownerId, key });
  }
  return slot;
}

/**
 * Delete a sandbox and free its slot. A create whose answer was lost is deleted too (the component resends it
 * to learn the sandbox). If the delete fails, the slot stays and the sweep tries again.
 */
export async function release(ctx: ActionCtx, ownerId: string, key: string) {
  await instabox.destroy(ctx, { ownerId, key });
  await ctx.runMutation(internal.slots.free, { ownerId, key });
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
        await release(ctx, slot.ownerId, slot.key);
      } catch (error) {
        // instabox still deletes it on its own (deleteAfterSeconds in box.ts); the next sweep tries again.
        console.warn(`could not delete ${slot.ownerId}/${slot.key}: ${String(error)}`);
      }
    }
    return null;
  },
});
