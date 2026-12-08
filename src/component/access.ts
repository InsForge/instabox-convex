import { v } from "convex/values";
import { action } from "./_generated/server.js";
import { api, machinePath, send } from "./instabox.js";
import { requireLinked } from "./lifecycle.js";

const identity = { ownerId: v.string(), key: v.string() };

/**
 * An HTTPS URL for an HTTP port in the sandbox (a dev server, a preview). `public` (the default): anyone with
 * the URL. `private`: only with the port's token; `tokenUrl` is the link to share, returned only when the
 * token is made or rotated.
 */
export const publishPort = action({
  args: {
    ...identity,
    port: v.number(),
    access: v.optional(v.union(v.literal("public"), v.literal("private"))),
    rotateToken: v.optional(v.boolean()),
  },
  returns: v.object({
    port: v.number(),
    url: v.string(),
    access: v.string(),
    tokenUrl: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    const r = await api<{ port: number; url: string; access: string; tokenUrl?: string }>(
      "POST",
      machinePath(sandboxId, "/ports"),
      {
        body: { port: args.port, access: args.access, rotateToken: args.rotateToken },
        headers: { "Idempotency-Key": crypto.randomUUID() },
      },
    );
    return {
      port: r.port,
      url: r.url,
      access: r.access,
      ...(typeof r.tokenUrl === "string" ? { tokenUrl: r.tokenUrl } : {}),
    };
  },
});

/** Remove a port's URL and close its open connections. */
export const unpublishPort = action({
  args: { ...identity, port: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!Number.isInteger(args.port) || args.port < 1 || args.port > 65535) throw new Error(`Not a port: ${args.port}`);
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    await send("DELETE", machinePath(sandboxId, `/ports/${args.port}`), {
      headers: { "Idempotency-Key": crypto.randomUUID() },
    });
    return null;
  },
});

/**
 * A short-lived link to the sandbox's desktop (templates with one, such as the default agent-browser).
 * Anyone with the link can open it or embed it in an iframe without signing in. View-only by default.
 * It starts the desktop first: a link to a desktop that is not running only shows "Connecting...".
 */
export const desktopLink = action({
  args: { ...identity, viewOnly: v.optional(v.boolean()), ttlSeconds: v.optional(v.number()) },
  returns: v.object({ url: v.string(), expiresAt: v.string() }),
  handler: async (ctx, args) => {
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    // Starting a running desktop changes nothing. instabox answers a hint when there is nothing to start
    // (the desktop is not installed, still installing, or failed to install): start never installs.
    const desktop = await api<{ hint?: string }>("POST", machinePath(sandboxId, "/desktop"), {
      body: { action: "start" },
    });
    if (desktop.hint) throw new Error(`The sandbox's desktop did not start. ${desktop.hint}`);
    const r = await api<{ url: string; expiresAt: string }>("POST", machinePath(sandboxId, "/desktop/stream"), {
      body: { viewOnly: args.viewOnly ?? true, ttlSeconds: args.ttlSeconds },
      headers: { "Idempotency-Key": crypto.randomUUID() },
    });
    return { url: r.url, expiresAt: r.expiresAt };
  },
});
