import { v } from "convex/values";
import { Instabox } from "@instabox-sh/convex";
import { components } from "./_generated/api.js";
import { internalAction, internalQuery } from "./_generated/server.js";

const instabox = new Instabox(components.instabox);

// These are internal functions: no client can call them, so no one can make billable sandboxes through them.
// Run them with `npx convex run` (the e2e uses the deployment's admin key). In a real app, a public function
// takes ownerId from ctx.auth, never from its arguments: see "Multi-tenant safety" in the README.
const ref = { ownerId: v.string(), key: v.string() };

/**
 * The cached record. In a real app, a public query like this one (owner from ctx.auth) is reactive: `useQuery`
 * shows creating -> starting -> ready without polling. This internal one is read with `npx convex run`.
 */
export const status = internalQuery({
  args: ref,
  handler: async (ctx, args) => instabox.get(ctx, args),
});

export const start = internalAction({
  args: ref,
  handler: async (ctx, args) =>
    instabox.create(ctx, {
      ...args,
      // deleteAfterSeconds is a demo safety net: instabox deletes the sandbox an hour after it is made, even
      // while in use. Leave it out in a real app.
      options: { autoSuspendAfterSeconds: 600, deleteAfterSeconds: 3600 },
    }),
});

export const run = internalAction({
  args: { ...ref, command: v.string() },
  handler: async (ctx, args) => instabox.exec(ctx, args),
});

export const save = internalAction({
  args: { ...ref, path: v.string(), content: v.string() },
  handler: async (ctx, args) => instabox.writeFile(ctx, args),
});

export const load = internalAction({
  args: { ...ref, path: v.string() },
  handler: async (ctx, args) => instabox.readFile(ctx, args),
});

export const ls = internalAction({
  args: { ...ref, path: v.optional(v.string()) },
  handler: async (ctx, args) => instabox.listFiles(ctx, args),
});

/**
 * Serve ~/site in the background and return a private link to it: only holders of the link's token get in.
 * Each call makes a new token (the old link stops working). Call it once per sandbox: port 8000 is taken after.
 */
export const preview = internalAction({
  args: ref,
  handler: async (ctx, args) => {
    const job = await instabox.spawn(ctx, {
      ...args,
      command: "mkdir -p ~/site && python3 -m http.server 8000 --directory ~/site",
    });
    const port = await instabox.publishPort(ctx, { ...args, port: 8000, access: "private", rotateToken: true });
    return { ...job, url: port.tokenUrl ?? port.url };
  },
});

export const job = internalAction({
  args: { ...ref, jobId: v.string(), offset: v.optional(v.number()), waitSeconds: v.optional(v.number()) },
  handler: async (ctx, args) => instabox.jobStatus(ctx, args),
});

export const startJob = internalAction({
  args: { ...ref, command: v.string() },
  handler: async (ctx, args) => instabox.spawn(ctx, args),
});

export const killJob = internalAction({
  args: { ...ref, pid: v.number() },
  handler: async (ctx, args) => instabox.killJob(ctx, args),
});

export const desktop = internalAction({
  args: ref,
  handler: async (ctx, args) => instabox.desktopLink(ctx, args),
});

export const pause = internalAction({
  args: ref,
  handler: async (ctx, args) => instabox.pause(ctx, args),
});

export const shutdown = internalAction({
  args: ref,
  handler: async (ctx, args) => instabox.stop(ctx, args),
});

export const wake = internalAction({
  args: ref,
  handler: async (ctx, args) => instabox.resume(ctx, args),
});

export const copy = internalAction({
  args: { ...ref, newKey: v.string() },
  handler: async (ctx, args) => instabox.fork(ctx, args),
});

export const destroy = internalAction({
  args: ref,
  handler: async (ctx, args) => instabox.destroy(ctx, args),
});
