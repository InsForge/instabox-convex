import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  ...authTables,
  /**
   * One row per demo sandbox that may still run. It caps the sandboxes across all visitors, and the sweep cron
   * deletes each sandbox when its row expires. The sandbox itself lives in the instabox component's table.
   */
  slots: defineTable({
    ownerId: v.string(),
    key: v.string(),
    expiresAt: v.number(),
    /** Set while a caller deletes this row's sandbox (slots.ts, claim): when it started. */
    releasing: v.optional(v.number()),
    /** An agent tool is using the sandbox until then (agent.ts, lease): nobody may delete it before. */
    leasedUntil: v.optional(v.number()),
  })
    .index("by_owner_key", ["ownerId", "key"])
    .index("by_expiry", ["expiresAt"]),
  /** One request to the agent (agent.ts) and what it did. */
  turns: defineTable({
    ownerId: v.string(),
    prompt: v.string(),
    steps: v.array(
      v.object({
        callId: v.string(),
        tool: v.string(),
        detail: v.string(),
        state: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
      }),
    ),
    state: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    reply: v.optional(v.string()),
    error: v.optional(v.string()),
  }).index("by_owner", ["ownerId"]),
  /** How many requests a visitor has made to the agent. Unlike `turns`, a new sandbox does not clear it. */
  usage: defineTable({
    ownerId: v.string(),
    requests: v.number(),
  }).index("by_owner", ["ownerId"]),
});
