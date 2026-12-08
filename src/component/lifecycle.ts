import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { action, internalAction, type ActionCtx } from "./_generated/server.js";
import {
  api,
  errorMessage,
  getMachine,
  InstaboxApiError,
  isSettling,
  machinePath,
  send,
  summarize,
  type Machine,
  type Operation,
} from "./instabox.js";
import { publicRecord, sandboxRecord, SETTLE_MAX_ATTEMPTS, toPublic } from "./sandboxes.js";

// Explicit types below break the cycle: this module's functions are part of `internal`'s type.
type SandboxRecord = typeof sandboxRecord.type;
type PublicRecord = typeof publicRecord.type;
type Linked = SandboxRecord & { sandboxId: string };

const labels = v.optional(v.record(v.string(), v.string()));

export const createOptions = v.object({
  /** 1-63 lowercase letters, digits or `-`, unique in your workspace. Default: `box-` and 8 hex digits. */
  name: v.optional(v.string()),
  /** A template ID (default `agent-browser`, with a desktop and a browser), optionally `id@version`. */
  template: v.optional(v.string()),
  /** Start from one of your snapshots (`sn_...` or its name) instead of a template. */
  snapshotId: v.optional(v.string()),
  /** Environment variables every command in the sandbox sees. */
  env: labels,
  /** String labels stored with the sandbox. Plain text: not for secrets. */
  metadata: labels,
  /** Pause after this long idle. instabox's default is 1800 (30 minutes); your plan sets the limits. */
  autoSuspendAfterSeconds: v.optional(v.number()),
  /** Stop the sandbox (files kept) this many seconds after it is created. */
  archiveSeconds: v.optional(v.number()),
  /** Delete the sandbox this many seconds after it is created (60-86400). */
  deleteAfterSeconds: v.optional(v.number()),
  /** Longest continuous run in minutes; -1 is unlimited. */
  maxRunMinutes: v.optional(v.number()),
  /** true: deliver your account's Vault items into the sandbox. Default false, right for sandboxes your users drive. */
  vault: v.optional(v.boolean()),
  /** Another size of your plan, given as a pair. Default 4 vCPUs, 8 GiB. */
  vcpus: v.optional(v.number()),
  memMiB: v.optional(v.number()),
});

export const forkOptions = v.object({
  name: v.optional(v.string()),
  metadata: labels,
  autoSuspendAfterSeconds: v.optional(v.number()),
  deleteAfterSeconds: v.optional(v.number()),
  maxRunMinutes: v.optional(v.number()),
});

const identity = { ownerId: v.string(), key: v.string() };

/** The linked record for (ownerId, key), or a clear error. */
export async function requireLinked(ctx: ActionCtx, ownerId: string, key: string): Promise<Linked> {
  const record: SandboxRecord | null = await ctx.runQuery(internal.sandboxes.find, { ownerId, key });
  if (!record) throw new Error(`No instabox sandbox for key ${JSON.stringify(key)}`);
  if (!record.sandboxId) throw new Error(`instabox sandbox ${JSON.stringify(key)} is still being created`);
  return record as Linked;
}

async function sync(ctx: ActionCtx, record: SandboxRecord, machine: Machine): Promise<PublicRecord> {
  const synced: SandboxRecord | null = await ctx.runMutation(internal.sandboxes.sync, {
    id: record._id,
    sandbox: summarize(machine),
  });
  if (!synced) throw new Error(`instabox sandbox ${JSON.stringify(record.key)} was forgotten meanwhile`);
  return toPublic(synced);
}

/**
 * Read a sandbox after instabox accepted a change to it. If the read fails, the settle loop follows the
 * change instead, so the record does not stay on the old state.
 */
async function readAfterChange(ctx: ActionCtx, record: SandboxRecord, sandboxId: string): Promise<Machine> {
  try {
    return await getMachine(sandboxId);
  } catch (error) {
    await ctx.runMutation(internal.sandboxes.follow, { id: record._id });
    throw error;
  }
}

/** Run an instabox call for a record; a failure is written to the record so reactive UIs see it. */
async function tracked<T>(ctx: ActionCtx, record: SandboxRecord, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    await ctx.runMutation(internal.sandboxes.fail, { id: record._id, error: errorMessage(error) });
    throw error;
  }
}

const notFound = (error: unknown) => error instanceof InstaboxApiError && error.status === 404;

async function getMachineOrNull(sandboxId: string): Promise<Machine | null> {
  try {
    return await getMachine(sandboxId);
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}

/** A refusal that created nothing (bad options, plan limits): the next try may send other options. */
function refusedOutright(error: unknown) {
  return (
    error instanceof InstaboxApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 409, 429].includes(error.status)
  );
}

type CreateRequest = { path: string; body: string };

/** Send a create (or fork) under its Idempotency-Key. Sent again, it answers the first one's operation. */
async function sendCreate(request: CreateRequest, token: string): Promise<Operation> {
  return await api<Operation>("POST", request.path, { json: request.body, headers: { "Idempotency-Key": token } });
}

/** Delete a sandbox; one that is already gone is fine. */
async function deleteSandbox(sandboxId: string, token: string): Promise<void> {
  try {
    await send("DELETE", machinePath(sandboxId), {
      headers: { "X-Confirm-Delete": sandboxId, "Idempotency-Key": `${token}.delete` },
    });
  } catch (error) {
    if (!notFound(error)) throw error;
  }
}

/**
 * Create (or fork) into the record for (ownerId, key). The record is reserved first; its token is instabox's
 * Idempotency-Key and it keeps the request, so a retry after a lost answer gets the same sandbox, never a
 * second one. A retry resends the first request: options that differ are ignored until it is linked.
 */
async function provision(
  ctx: ActionCtx,
  ownerId: string,
  key: string,
  path: string,
  body: Record<string, unknown>,
): Promise<PublicRecord> {
  const request: CreateRequest = { path, body: JSON.stringify(body) };
  let record: SandboxRecord | null = await ctx.runMutation(internal.sandboxes.reserve, {
    ownerId,
    key,
    token: crypto.randomUUID(),
    request,
  });
  if (record.sandboxId) {
    const linked = record;
    const machine = await tracked(ctx, linked, () => getMachineOrNull(linked.sandboxId!));
    if (machine && machine.state !== "deleting" && machine.state !== "deleted") {
      return await sync(ctx, linked, machine);
    }
    // Deleted outside this component: start over with a new key, or instabox would answer the old create.
    record = await ctx.runMutation(internal.sandboxes.reset, {
      id: linked._id,
      from: linked.token,
      token: crypto.randomUUID(),
      request,
    });
    if (!record) throw new Error(`instabox sandbox ${JSON.stringify(key)} was destroyed meanwhile`);
  }
  const reserved = record;
  return await tracked(ctx, reserved, async () => {
    let op: Operation;
    try {
      op = await sendCreate(reserved.request ?? request, reserved.token);
    } catch (error) {
      if (refusedOutright(error)) {
        await ctx.runMutation(internal.sandboxes.reset, {
          id: reserved._id,
          from: reserved.token,
          token: crypto.randomUUID(),
        });
      }
      throw error;
    }
    const linked: boolean = await ctx.runMutation(internal.sandboxes.link, {
      id: reserved._id,
      sandboxId: op.machineId,
      token: reserved.token,
    });
    if (!linked) {
      // `destroy` ran while this create was on its way: nothing points at the new sandbox, so delete it.
      await deleteSandbox(op.machineId, reserved.token);
      throw new Error(
        `instabox sandbox ${JSON.stringify(key)} was destroyed while it was being created; the new sandbox ${op.machineId} was deleted`,
      );
    }
    return await sync(ctx, reserved, await readAfterChange(ctx, reserved, op.machineId));
  });
}

/** Ask for a lifecycle change, then store the sandbox as it is now. The settle loop follows the rest. */
async function change(
  ctx: ActionCtx,
  record: Linked,
  suffix: string,
  body: Record<string, unknown> = {},
): Promise<PublicRecord> {
  return await tracked(ctx, record, async () => {
    await api<Operation>("POST", machinePath(record.sandboxId, suffix), {
      body,
      headers: { "Idempotency-Key": crypto.randomUUID() },
    });
    return await sync(ctx, record, await readAfterChange(ctx, record, record.sandboxId));
  });
}

export const create = action({
  args: { ...identity, options: v.optional(createOptions) },
  returns: publicRecord,
  handler: async (ctx, args): Promise<PublicRecord> => {
    const { template, vault, ...rest } = args.options ?? {};
    const body = { ...rest, templateId: template, vault: vault ?? false };
    return await provision(ctx, args.ownerId, args.key, "/v1/machines", body);
  },
});

/** Copy a sandbox's disks (not its memory) into a new one under `newKey`. Safe to retry: same newKey, same fork. */
export const fork = action({
  args: { ...identity, newKey: v.string(), options: v.optional(forkOptions) },
  returns: publicRecord,
  handler: async (ctx, args): Promise<PublicRecord> => {
    const source = await requireLinked(ctx, args.ownerId, args.key);
    return await provision(ctx, args.ownerId, args.newKey, machinePath(source.sandboxId, "/fork"), {
      ...args.options,
    });
  },
});

/** Pull the live state from instabox, e.g. after an idle pause. */
export const refresh = action({
  args: identity,
  returns: publicRecord,
  handler: async (ctx, args): Promise<PublicRecord> => {
    const record = await requireLinked(ctx, args.ownerId, args.key);
    return await tracked(ctx, record, async () => {
      const machine = await getMachineOrNull(record.sandboxId);
      if (machine) return await sync(ctx, record, machine);
      const gone: SandboxRecord | null = await ctx.runMutation(internal.sandboxes.gone, { id: record._id });
      if (!gone) throw new Error(`instabox sandbox ${JSON.stringify(args.key)} was forgotten meanwhile`);
      return toPublic(gone);
    });
  },
});

/** Pause: memory and running programs are kept, billing for compute stops. `resume` continues where it left off. */
export const pause = action({
  args: identity,
  returns: publicRecord,
  handler: async (ctx, args): Promise<PublicRecord> =>
    await change(ctx, await requireLinked(ctx, args.ownerId, args.key), "/suspend"),
});

/** Shut down: files are kept, running programs end. `discardMemory` stops a paused sandbox without resuming it. */
export const stop = action({
  args: { ...identity, discardMemory: v.optional(v.boolean()) },
  returns: publicRecord,
  handler: async (ctx, args): Promise<PublicRecord> =>
    await change(
      ctx,
      await requireLinked(ctx, args.ownerId, args.key),
      "/stop",
      args.discardMemory ? { discardMemory: true } : {},
    ),
});

/**
 * Run a paused or stopped sandbox again. Does nothing to one that is already running. A sandbox deleted outside
 * this component is marked `deleted` (as `refresh` does), and the call throws; `create` makes a new one.
 */
export const resume = action({
  args: identity,
  returns: publicRecord,
  handler: async (ctx, args): Promise<PublicRecord> => {
    const record = await requireLinked(ctx, args.ownerId, args.key);
    const machine = await tracked(ctx, record, async () => {
      const found = await getMachineOrNull(record.sandboxId);
      if (found) return found;
      await ctx.runMutation(internal.sandboxes.gone, { id: record._id });
      throw new Error(`instabox sandbox ${JSON.stringify(args.key)} was deleted; create makes a new one`);
    });
    if (machine.state === "suspended") return await change(ctx, record, "/resume");
    if (machine.state === "stopped") return await change(ctx, record, "/start");
    return await sync(ctx, record, machine);
  },
});

/**
 * Permanently delete the sandbox (its snapshots are kept), then forget the record. A record whose create has
 * no answer yet (still running, or its answer was lost) resends that create under the same key to learn the
 * sandbox it made, then deletes it. If the create never reached instabox, the resend makes it, and it is deleted.
 */
export const destroy = action({
  args: identity,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const record: SandboxRecord | null = await ctx.runQuery(internal.sandboxes.find, args);
    if (!record) return null;
    await tracked(ctx, record, async () => {
      let sandboxId = record.sandboxId;
      if (!sandboxId && record.request) {
        try {
          sandboxId = (await sendCreate(record.request, record.token)).machineId;
        } catch (error) {
          if (!refusedOutright(error)) throw error; // a refusal created nothing
        }
      }
      if (sandboxId) await deleteSandbox(sandboxId, record.token);
    });
    await ctx.runMutation(internal.sandboxes.remove, { id: record._id });
    return null;
  },
});

/** Wait (up to 20 s) for an operation to move. Errors are left to the GET that follows. */
async function waitForOperation(operationId: string) {
  try {
    await send("GET", `/v1/operations/${encodeURIComponent(operationId)}`, { query: { wait: "20s" } });
  } catch {
    // The machine read right after reports the real state.
  }
}

/** Follows a sandbox through a change so `get` and `list` stay live without the app polling. */
/**
 * Read a sandbox's live state into its record, once: a webhook said it changed. This is no settle loop round,
 * so it starts a loop only when the sandbox is settling and none follows it. A failed read is left to the
 * settle loop, which retries.
 */
export const observe = internalAction({
  args: { id: v.id("sandboxes") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const record: SandboxRecord | null = await ctx.runQuery(internal.sandboxes.byId, { id: args.id });
    if (!record?.sandboxId) return null;
    let machine: Machine | null;
    try {
      machine = await getMachineOrNull(record.sandboxId);
    } catch {
      await ctx.runMutation(internal.sandboxes.follow, { id: record._id });
      return null;
    }
    // Only the record as it was read may change: it can be reset and relinked while the read waits.
    const expect = { sandboxId: record.sandboxId, token: record.token };
    if (machine) await ctx.runMutation(internal.sandboxes.sync, { id: record._id, sandbox: summarize(machine), expect });
    else await ctx.runMutation(internal.sandboxes.gone, { id: record._id, expect });
    return null;
  },
});

export const settle = internalAction({
  /** `force`: read even if the cached state is not settling (a read after an accepted change failed). */
  args: { id: v.id("sandboxes"), attempt: v.number(), force: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const record: SandboxRecord | null = await ctx.runQuery(internal.sandboxes.byId, { id: args.id });
    if (!record?.sandboxId) return null;
    if (!args.force && (!record.sandbox || !isSettling(record.sandbox))) return null;
    const expect = { sandboxId: record.sandboxId, token: record.token };
    try {
      if (record.sandbox?.operationId) await waitForOperation(record.sandbox.operationId);
      const machine = await getMachineOrNull(record.sandboxId);
      if (!machine) {
        await ctx.runMutation(internal.sandboxes.gone, { id: record._id, expect });
        return null;
      }
      await ctx.runMutation(internal.sandboxes.sync, {
        id: record._id,
        sandbox: summarize(machine),
        attempt: args.attempt + 1,
        expect,
      });
    } catch (error) {
      await ctx.runMutation(internal.sandboxes.fail, { id: record._id, error: errorMessage(error) });
      if (args.attempt < SETTLE_MAX_ATTEMPTS) {
        await ctx.scheduler.runAfter(5_000, internal.lifecycle.settle, {
          id: args.id,
          attempt: args.attempt + 1,
          force: args.force,
        });
      }
    }
    return null;
  },
});
