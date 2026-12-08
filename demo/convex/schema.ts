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
  })
    .index("by_owner_key", ["ownerId", "key"])
    .index("by_expiry", ["expiresAt"]),
});
