// The demo's public functions. Each takes the visitor from ctx.auth (anonymous sign-in) and passes it to the
// component as ownerId, so a visitor only ever reaches their own sandboxes.
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v, type Infer } from "convex/values";
import { action, query, type ActionCtx } from "./_generated/server";
import { instabox } from "./instabox";
import { hold, LIFETIME_MS, release, remove as removeSandbox } from "./slots";

const key = v.union(v.literal("main"), v.literal("fork"));
type Ref = { ownerId: string; key: Infer<typeof key> };
const MAX_COMMAND_CHARS = 2_000;
const COMMAND_TIMEOUT_SECONDS = 30;
const MAX_OUTPUT_CHARS = 20_000;
const PREVIEW_PORT = 8000;

const options = {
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

/** The visitor's sandboxes, live: the component's records, with when the demo deletes each. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const ownerId = await getAuthUserId(ctx);
    if (!ownerId) return [];
    const records = await instabox.list(ctx, { ownerId });
    const slots = await ctx.db
      .query("slots")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", ownerId))
      .collect();
    return records
      .filter((record) => record.state !== "deleted")
      .sort((a, b) => (a.key === "main" ? -1 : b.key === "main" ? 1 : 0))
      .map((record) => ({
        ...record,
        expiresAt: slots.find((slot) => slot.key === record.key)?.expiresAt ?? null,
      }));
  },
});

/** Make the visitor's sandbox. The record shows creating -> starting -> ready through `mine`. */
export const start = action({
  args: {},
  handler: (ctx) =>
    asVisitor(ctx, async (ownerId) => {
      const slot = await hold(ctx, ownerId, "main");
      try {
        return await instabox.create(ctx, { ownerId, key: "main", options });
      } catch (error) {
        if (slot.status === "taken") await release(ctx, slot.id).catch(() => {});
        throw error;
      }
    }),
});

/** Copy the sandbox, disk and all, into a second one. */
export const fork = action({
  args: {},
  handler: (ctx) =>
    asVisitor(ctx, async (ownerId) => {
      const slot = await hold(ctx, ownerId, "fork");
      try {
        return await instabox.fork(ctx, { ownerId, key: "main", newKey: "fork", options });
      } catch (error) {
        if (slot.status === "taken") await release(ctx, slot.id).catch(() => {});
        throw error;
      }
    }),
});

export const run = action({
  args: { key, command: v.string() },
  handler: (ctx, args) =>
    asVisitor(ctx, async (ownerId) => {
      if (args.command.length > MAX_COMMAND_CHARS) throw new ConvexError("That command is too long for the demo.");
      const result = await instabox.exec(ctx, {
        ownerId,
        key: args.key,
        command: args.command,
        timeoutSeconds: COMMAND_TIMEOUT_SECONDS,
      });
      return { ...result, stdout: keepEnd(result.stdout), stderr: keepEnd(result.stderr) };
    }),
});

/** Serve a page from the sandbox and return a private link to it. */
export const serve = action({
  args: { key },
  handler: (ctx, args) =>
    asVisitor(ctx, async (ownerId) => {
      const ref: Ref = { ownerId, key: args.key };
      await instabox.writeFile(ctx, { ...ref, path: "site/index.html", content: page(args.key) });
      // A second call finds the port taken and its job exits; the first server keeps serving the new file.
      await instabox.spawn(ctx, { ...ref, command: `cd ~/site && exec python3 -m http.server ${PREVIEW_PORT}` });
      const port = await instabox.publishPort(ctx, { ...ref, port: PREVIEW_PORT, access: "private", rotateToken: true });
      return { url: port.tokenUrl ?? port.url };
    }),
});

/** A link to the sandbox's desktop, for an iframe. */
export const desktop = action({
  args: { key },
  handler: (ctx, args) =>
    asVisitor(ctx, (ownerId) => instabox.desktopLink(ctx, { ownerId, key: args.key, viewOnly: false })),
});

export const pause = action({
  args: { key },
  handler: (ctx, args) => asVisitor(ctx, (ownerId) => instabox.pause(ctx, { ownerId, key: args.key })),
});

export const resume = action({
  args: { key },
  handler: (ctx, args) => asVisitor(ctx, (ownerId) => instabox.resume(ctx, { ownerId, key: args.key })),
});

/** Read the live state again: a sandbox pauses on its own when idle. */
export const refresh = action({
  args: { key },
  handler: (ctx, args) => asVisitor(ctx, (ownerId) => instabox.refresh(ctx, { ownerId, key: args.key })),
});

export const remove = action({
  args: { key },
  handler: (ctx, args) =>
    asVisitor(ctx, async (ownerId) => {
      await removeSandbox(ctx, ownerId, args.key);
      return null;
    }),
});

function page(key: string) {
  return `<!doctype html>
<meta charset="utf-8"><title>Served from an instabox sandbox</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#050505;color:#f4f4f5;font-family:system-ui,sans-serif">
<div style="text-align:center">
<p style="color:#3ecf8e;font:600 13px ui-monospace,monospace;letter-spacing:.08em">PYTHON3 -M HTTP.SERVER ${PREVIEW_PORT}</p>
<h1 style="font-weight:600;margin:.2em 0">Served from your ${key === "fork" ? "forked " : ""}sandbox</h1>
<p style="color:#a1a1aa">A Convex action wrote this file and started the server at ${new Date().toISOString()}.</p>
</div>`;
}
