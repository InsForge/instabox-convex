// The demo's public functions. Each takes the visitor from ctx.auth (anonymous sign-in) and passes it to the
// component as ownerId, so a visitor only ever reaches their own sandbox.
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, query, type ActionCtx } from "./_generated/server";
import { instabox } from "./instabox";
import { hold, LIFETIME_MS, release } from "./slots";

const MAX_COMMAND_CHARS = 2_000;
const COMMAND_TIMEOUT_SECONDS = 30;
const MAX_OUTPUT_CHARS = 20_000;

export const options = {
  // Pause after 5 idle minutes (instabox's least); a resume brings it back as it was.
  autoSuspendAfterSeconds: 300,
  // instabox deletes it on its own 2 minutes after the demo's sweep should have: a safety net.
  deleteAfterSeconds: LIFETIME_MS / 1000 + 120,
  metadata: { app: "convex-demo" },
};

/**
 * Run an action's body as the signed-in visitor. Production deployments hide the message of any error but a
 * ConvexError from the browser, so instabox's message is passed on as one (it holds no secrets): a visitor
 * sees "instabox API 429 ..." rather than "Server Error".
 */
async function asVisitor<T>(ctx: ActionCtx, body: (ownerId: string) => Promise<T>): Promise<T> {
  const ownerId = await getAuthUserId(ctx);
  if (!ownerId) throw new ConvexError("Sign in first.");
  try {
    return await body(ownerId);
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    const text = error instanceof Error ? error.message : String(error);
    throw new ConvexError(text.replace(/^(?:Uncaught (?:\w*Error: )?)+/, "").split("\n")[0]);
  }
}

const keepEnd = (text: string) => (text.length > MAX_OUTPUT_CHARS ? text.slice(text.length - MAX_OUTPUT_CHARS) : text);

/**
 * The visitor's sandbox, live: the component's record, with when the demo deletes it. While the sandbox is deleted
 * but its slot is not yet released, it shows as "deleting": the page starts a new sandbox when this returns null,
 * and start() would fail until the slot is gone. Reading the slot makes this query run again when it goes.
 */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const ownerId = await getAuthUserId(ctx);
    if (!ownerId) return null;
    const slot = await ctx.db
      .query("slots")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", ownerId).eq("key", "main"))
      .unique();
    const record = await instabox.get(ctx, { ownerId, key: "main" });
    if (!record) return null;
    if (record.state === "deleted") return slot ? { ...record, state: "deleting" as const, expiresAt: slot.expiresAt } : null;
    return { ...record, expiresAt: slot?.expiresAt ?? null };
  },
});

/** Make the visitor's sandbox. The record shows creating -> starting -> ready through `mine`. */
export const start = action({
  args: {},
  handler: (ctx) =>
    asVisitor(ctx, async (ownerId) => {
      const slot = await hold(ctx, ownerId, "main");
      if (slot.status === "taken") await ctx.runMutation(internal.agent.clear, { ownerId });
      try {
        return await instabox.create(ctx, { ownerId, key: "main", options });
      } catch (error) {
        if (slot.status === "taken") await release(ctx, slot.id).catch(() => {});
        throw error;
      }
    }),
});

/** The Terminal tab: run one command and wait for it. */
export const run = action({
  args: { command: v.string() },
  handler: (ctx, args) =>
    asVisitor(ctx, async (ownerId) => {
      if (args.command.length > MAX_COMMAND_CHARS) throw new ConvexError("That command is too long for the demo.");
      const result = await instabox.exec(ctx, {
        ownerId,
        key: "main",
        command: args.command,
        timeoutSeconds: COMMAND_TIMEOUT_SECONDS,
      });
      return { ...result, stdout: keepEnd(result.stdout), stderr: keepEnd(result.stderr) };
    }),
});

/** A link to the sandbox's desktop, for an iframe. Starts the desktop if it is not running. */
export const desktop = action({
  args: {},
  handler: (ctx) => asVisitor(ctx, (ownerId) => instabox.desktopLink(ctx, { ownerId, key: "main", viewOnly: false })),
});

export const pause = action({
  args: {},
  handler: (ctx) => asVisitor(ctx, (ownerId) => instabox.pause(ctx, { ownerId, key: "main" })),
});

export const resume = action({
  args: {},
  handler: (ctx) => asVisitor(ctx, (ownerId) => instabox.resume(ctx, { ownerId, key: "main" })),
});

/** Read the live state again: a sandbox pauses on its own when idle. */
export const refresh = action({
  args: {},
  handler: (ctx) => asVisitor(ctx, (ownerId) => instabox.refresh(ctx, { ownerId, key: "main" })),
});
