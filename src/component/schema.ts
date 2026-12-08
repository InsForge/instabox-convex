import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const nullableString = v.optional(v.union(v.string(), v.null()));

/** What the component caches about an instabox sandbox. Refreshed on every call and by the settle poll. */
export const sandboxInfo = v.object({
  /** The sandbox ID (`m_...`), the one the instabox CLI, SDK and dashboard use. */
  id: v.string(),
  name: v.string(),
  /** instabox's own state: creating, starting, running, suspending, suspended, resuming, stopping, stopped, deleting, error. */
  state: v.string(),
  /** True once SSH, exec and files work. */
  ready: v.boolean(),
  /** The change in progress, if any. */
  operationId: v.union(v.string(), v.null()),
  templateId: v.optional(v.string()),
  snapshotId: v.optional(v.string()),
  archiveAt: nullableString,
  deleteAt: nullableString,
  autoSuspendAfterSeconds: v.optional(v.union(v.number(), v.null())),
  readyAt: nullableString,
  /** The sandbox's last error, as instabox reports it. */
  errorCode: v.optional(v.string()),
  errorMessage: v.optional(v.string()),
  createdAt: nullableString,
  updatedAt: nullableString,
});

/**
 * The record's `state`, simpler than instabox's: what an app shows and acts on.
 * `ready` is the only state where exec, files and ports work.
 */
export const recordState = v.union(
  v.literal("creating"),
  v.literal("starting"),
  v.literal("ready"),
  v.literal("pausing"),
  v.literal("paused"),
  v.literal("stopping"),
  v.literal("stopped"),
  v.literal("deleting"),
  v.literal("deleted"),
  v.literal("error"),
);

export default defineSchema({
  sandboxes: defineTable({
    ownerId: v.string(),
    key: v.string(),
    /** Sent as instabox's Idempotency-Key, so a retried create never makes a second sandbox. */
    token: v.string(),
    /**
     * The create (or fork) request the token belongs to, kept until it is linked. A retry resends it as is,
     * and `destroy` resends it to learn which sandbox it made, so a create whose answer was lost is not orphaned.
     */
    request: v.optional(v.object({ path: v.string(), body: v.string() })),
    sandboxId: v.optional(v.string()),
    state: recordState,
    sandbox: v.optional(sandboxInfo),
    lastError: v.optional(v.string()),
    updatedAt: v.number(),
    /** Set while a settle loop follows the sandbox, so calls in a row start one loop, not one each. */
    settleAt: v.optional(v.number()),
  })
    .index("by_owner_key", ["ownerId", "key"])
    // A webhook names the sandbox by its instabox ID.
    .index("by_sandbox", ["sandboxId"]),
});
