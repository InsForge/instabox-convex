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
  const { _id, _creationTime, token, request, settleAt, ...rest } = record;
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

const createRequest = v.object({ path: v.string(), body: v.string() });

/**
 * The record for (ownerId, key), made if there is none. Its token is the create's Idempotency-Key, and
 * `request` the create it belongs to. An unlinked record keeps the request it has: a retry resends that one.
 */
export const reserve = internalMutation({
  args: { ...identity, token: v.string(), request: createRequest },
  returns: sandboxRecord,
  handler: async (ctx, args) => {
    if (!args.ownerId.trim() || !args.key.trim()) throw new Error("ownerId and key must not be empty");
    const existing = await ctx.db
      .query("sandboxes")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique();
    if (existing) {
      if (!existing.sandboxId && !existing.request) {
        await ctx.db.patch(existing._id, { request: args.request });
        return (await ctx.db.get(existing._id))!;
      }
      return existing;
    }
    const id = await ctx.db.insert("sandboxes", { ...args, state: "creating", updatedAt: Date.now() });
    return (await ctx.db.get(id))!;
  },
});

/**
 * Link the sandbox a create made, before anything else can fail: from here on it exists and bills.
 * False: the record was destroyed (or destroyed and made again) while the create ran.
 */
export const link = internalMutation({
  args: { id: v.id("sandboxes"), sandboxId: v.string(), token: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record || record.token !== args.token) return false;
    if (record.sandboxId && record.sandboxId !== args.sandboxId) {
      throw new Error(`Record ${record.key} is linked to ${record.sandboxId}, not ${args.sandboxId}`);
    }
    await ctx.db.patch(args.id, { sandboxId: args.sandboxId, request: undefined, updatedAt: Date.now() });
    return true;
  },
});

/**
 * Store instabox's latest view of the sandbox. While it is still changing, make sure one settle loop
 * follows it: `attempt` is set when the loop itself calls, which then always schedules its next round.
 */
/**
 * The record a background read started from. A sandbox can be deleted and the record reset (new token) and linked
 * to a new sandbox while the read waits for instabox; the late answer must then change nothing.
 */
const expected = v.optional(v.object({ sandboxId: v.string(), token: v.string() }));

function changedSince(record: { sandboxId?: string; token: string }, expect?: { sandboxId: string; token: string }) {
  return expect !== undefined && (record.sandboxId !== expect.sandboxId || record.token !== expect.token);
}

export const sync = internalMutation({
  args: { id: v.id("sandboxes"), sandbox: sandboxInfo, attempt: v.optional(v.number()), expect: expected },
  returns: v.union(sandboxRecord, v.null()),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record || changedSince(record, args.expect)) return null;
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
  args: { id: v.id("sandboxes"), expect: expected },
  returns: v.union(sandboxRecord, v.null()),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record || changedSince(record, args.expect)) return null;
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

/**
 * Start the record over under a new Idempotency-Key: after its sandbox was deleted elsewhere (with the next
 * create's `request`), or after a refusal that created nothing (no request: the next create stores its own).
 * Only from the token the caller saw: a record destroyed and made again meanwhile is left alone.
 */
export const reset = internalMutation({
  args: { id: v.id("sandboxes"), from: v.string(), token: v.string(), request: v.optional(createRequest) },
  returns: v.union(sandboxRecord, v.null()),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record || record.token !== args.from) return null;
    await ctx.db.replace(args.id, {
      ownerId: record.ownerId,
      key: record.key,
      token: args.token,
      ...(args.request ? { request: args.request } : {}),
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

/**
 * A read after an accepted change failed: start the settle loop (unless one runs) so the record follows the
 * change. `force` makes the loop read even though the cached state is the old one.
 */
export const follow = internalMutation({
  args: { id: v.id("sandboxes") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.id);
    if (!record) return null;
    const now = Date.now();
    if (record.settleAt !== undefined && now - record.settleAt < SETTLE_STALE_MS) return null;
    await ctx.scheduler.runAfter(1_000, internal.lifecycle.settle, { id: args.id, attempt: 0, force: true });
    await ctx.db.patch(args.id, { settleAt: now });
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
