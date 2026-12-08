import { v } from "convex/values";
import { Instabox } from "@instabox-sh/convex";
import { components } from "./_generated/api.js";
import { action, query } from "./_generated/server.js";

const instabox = new Instabox(components.instabox);

// Demo only: a real app derives ownerId from ctx.auth, never from the client.
const ref = { ownerId: v.string(), key: v.string() };

/** Reactive: creating -> starting -> ready shows up here without polling. */
export const status = query({
  args: ref,
  handler: async (ctx, args) => instabox.get(ctx, args),
});

export const start = action({
  args: ref,
  handler: async (ctx, args) =>
    instabox.create(ctx, { ...args, options: { autoSuspendAfterSeconds: 600, deleteAfterSeconds: 3600 } }),
});

export const run = action({
  args: { ...ref, command: v.string() },
  handler: async (ctx, args) => instabox.exec(ctx, args),
});

export const save = action({
  args: { ...ref, path: v.string(), content: v.string() },
  handler: async (ctx, args) => instabox.writeFile(ctx, args),
});

export const load = action({
  args: { ...ref, path: v.string() },
  handler: async (ctx, args) => instabox.readFile(ctx, args),
});

export const ls = action({
  args: { ...ref, path: v.optional(v.string()) },
  handler: async (ctx, args) => instabox.listFiles(ctx, args),
});

/** Start a web server in the background and return a public URL for it. */
export const preview = action({
  args: ref,
  handler: async (ctx, args) => {
    const job = await instabox.spawn(ctx, { ...args, command: "python3 -m http.server 8000" });
    const port = await instabox.publishPort(ctx, { ...args, port: 8000 });
    return { ...job, url: port.url };
  },
});

export const job = action({
  args: { ...ref, jobId: v.string(), offset: v.optional(v.number()), waitSeconds: v.optional(v.number()) },
  handler: async (ctx, args) => instabox.jobStatus(ctx, args),
});

export const startJob = action({
  args: { ...ref, command: v.string() },
  handler: async (ctx, args) => instabox.spawn(ctx, args),
});

export const killJob = action({
  args: { ...ref, pid: v.number() },
  handler: async (ctx, args) => instabox.killJob(ctx, args),
});

export const desktop = action({
  args: ref,
  handler: async (ctx, args) => instabox.desktopLink(ctx, args),
});

export const pause = action({
  args: ref,
  handler: async (ctx, args) => instabox.pause(ctx, args),
});

export const shutdown = action({
  args: ref,
  handler: async (ctx, args) => instabox.stop(ctx, args),
});

export const wake = action({
  args: ref,
  handler: async (ctx, args) => instabox.resume(ctx, args),
});

export const copy = action({
  args: { ...ref, newKey: v.string() },
  handler: async (ctx, args) => instabox.fork(ctx, args),
});

export const destroy = action({
  args: ref,
  handler: async (ctx, args) => instabox.destroy(ctx, args),
});
