import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { internalMutation, internalQuery, query } from "./_generated/server.js";
import { isSettling, recordStateOf } from "./instabox.js";
import schema, { recordState, sandboxInfo } from "./schema.js";

export const sandboxRecord = schema.tables.sandboxes.validator.extend({
  _id: v.id("sandboxes"),
  _creationTime: v.number(),
});

/** The public shape: the idempotency token stays inside the component. */
export const publicRecord = v.object({
  ownerId: v.string(),
  key: v.string(),
  sandboxId: v.optional(v.string()),
  state: recordState,
  sandbox: v.optional(sandboxInfo),
  lastError: v.optional(v.string()),
  updatedAt: v.number(),
});

type SandboxRecord = typeof sandboxRecord.type;

export function toPublic(record: SandboxRecord): typeof publicRecord.type {
  const { _id, _creationTime, token, settleAt, ...rest } = record;
  return rest;
}

/** A settle loop that has not checked in for this long is taken as dead, and a new one is started. */
const SETTLE_STALE_MS = 90_000;
export const SETTLE_MAX_ATTEMPTS = 150;

const identity = { ownerId: v.string(), key: v.string() };

export const get = query({
  args: identity,
  returns: v.union(publicRecord, v.null()),
  handler: async (ctx, args) => {
    const record = await ctx.db
      .query("sandboxes")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique();
    return record ? toPublic(record) : null;
  },
});

export const list = query({
  args: { ownerId: v.string(), limit: v.optional(v.number()) },
  returns: v.array(publicRecord),
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(Math.floor(args.limit ?? 100), 500));
    const records = await ctx.db
      .query("sandboxes")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId))
      .take(limit);
    return records.map(toPublic);
  },
});

export const find = internalQuery({
  args: identity,
  returns: v.union(sandboxRecord, v.null()),
  handler: async (ctx, args) =>
    await ctx.db
      .query("sandboxes")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique(),
});

export const byId = internalQuery({
  args: { id: v.id("sandboxes") },
  returns: v.union(sandboxRecord, v.null()),
  handler: async (ctx, args) => await ctx.db.get(args.id),
});

/** The record for (ownerId, key), made if there is none. Its token is the create's Idempotency-Key. */
export const reserve = internalMutation({
  args: { ...identity, token: v.string() },
  returns: sandboxRecord,
  handler: async (ctx, args) => {
    if (!args.ownerId.trim() || !args.key.trim()) throw new Error("ownerId and key must not be empty");
    const existing = await ctx.db
      .query("sandboxes")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique();
    if (existing) return existing;
    const id = await ctx.db.insert("sandboxes", { ...args, state: "creating", updatedAt: Date.now() });
    return (await ctx.db.get(id))!;
  },
});

/** Link the sandbox a create made, before anything else can fail: from here on it exists and bills. */
export const link = internalMutation({
  args: { id: v.id("sandboxes"), sandboxId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record) return null;
    if (record.sandboxId && record.sandboxId !== args.sandboxId) {
      throw new Error(`Record ${record.key} is linked to ${record.sandboxId}, not ${args.sandboxId}`);
    }
    await ctx.db.patch(args.id, { sandboxId: args.sandboxId, updatedAt: Date.now() });
    return null;
  },
});

/**
 * Store instabox's latest view of the sandbox. While it is still changing, make sure one settle loop
 * follows it: `attempt` is set when the loop itself calls, which then always schedules its next round.
 */
export const sync = internalMutation({
  args: { id: v.id("sandboxes"), sandbox: sandboxInfo, attempt: v.optional(v.number()) },
  returns: v.union(sandboxRecord, v.null()),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record) return null;
    if (record.sandboxId && record.sandboxId !== args.sandbox.id) {
      throw new Error(`Record ${record.key} is linked to ${record.sandboxId}, not ${args.sandbox.id}`);
    }
    const now = Date.now();
    let settleAt: number | undefined;
    if (isSettling(args.sandbox)) {
      const fromLoop = args.attempt !== undefined;
      const loopAlive = record.settleAt !== undefined && now - record.settleAt < SETTLE_STALE_MS;
      const attempt = args.attempt ?? 0;
      if (fromLoop ? attempt < SETTLE_MAX_ATTEMPTS : !loopAlive) {
        // With an operation running, the loop long-polls it, so the next round can start at once.
        const delay = args.sandbox.operationId ? 0 : attempt < 30 ? 1_000 : 5_000;
        await ctx.scheduler.runAfter(delay, internal.lifecycle.settle, { id: args.id, attempt });
        settleAt = now;
      } else if (!fromLoop) {
        settleAt = record.settleAt;
      }
    }
    await ctx.db.patch(args.id, {
      sandboxId: args.sandbox.id,
      state: recordStateOf(args.sandbox),
      sandbox: args.sandbox,
      lastError: undefined,
      updatedAt: now,
      settleAt,
    });
    return (await ctx.db.get(args.id))!;
  },
});

/** The linked sandbox no longer exists (deleted outside this component). */
export const gone = internalMutation({
  args: { id: v.id("sandboxes") },
  returns: v.union(sandboxRecord, v.null()),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record) return null;
    await ctx.db.patch(args.id, {
      state: "deleted",
      sandbox: record.sandbox ? { ...record.sandbox, state: "deleted", ready: false, operationId: null } : undefined,
      lastError: undefined,
      updatedAt: Date.now(),
      settleAt: undefined,
    });
    return (await ctx.db.get(args.id))!;
  },
});

/** Unlink a deleted sandbox so the key can create a new one, under a new Idempotency-Key. */
export const reset = internalMutation({
  args: { id: v.id("sandboxes"), token: v.string() },
  returns: sandboxRecord,
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record) throw new Error("The sandbox record was deleted meanwhile");
    await ctx.db.replace(args.id, {
      ownerId: record.ownerId,
      key: record.key,
      token: args.token,
      state: "creating",
      updatedAt: Date.now(),
    });
    return (await ctx.db.get(args.id))!;
  },
});

export const fail = internalMutation({
  args: { id: v.id("sandboxes"), error: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.id)) {
      await ctx.db.patch(args.id, { lastError: args.error, updatedAt: Date.now() });
    }
    return null;
  },
});

export const remove = internalMutation({
  args: { id: v.id("sandboxes") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.id)) await ctx.db.delete(args.id);
    return null;
  },
});
