// The demo's agent: a model with the component's AI SDK tools, working in the visitor's sandbox. Each request is
// a row in `turns`; the action writes each tool call to it as it runs, so the page follows it with useQuery.
import { anthropic } from "@ai-sdk/anthropic";
import { openai } from "@ai-sdk/openai";
import { getAuthUserId } from "@convex-dev/auth/server";
import { createAiSdkTools } from "@instabox-sh/convex/ai";
import { generateText, isStepCount, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { options } from "./box";
import { instabox } from "./instabox";

const MAX_PROMPT_CHARS = 2_000;
// A public demo pays for every model call, so each visitor gets a few requests, also across new sandboxes.
const MAX_REQUESTS = 20;
// Counted per tool execution: a model can ask for several tools in one step.
const MAX_TOOL_CALLS = 12;
const COMMAND_TIMEOUT_SECONDS = 60;
// A tool may wait this long for a paused sandbox to be ready (the component's default is 120).
const READY_TIMEOUT_SECONDS = 60;
// No tool starts in the sandbox's last 2 minutes, so a request does not start what the sweep cuts off.
const TOOL_MARGIN_MS = 2 * 60_000;
// Each tool leases its slot for this long: the ready wait, the command, and room to spare. A leased slot cannot
// be claimed, so the sweep cannot delete the sandbox while a tool runs; if it could, the tool would create a new
// one that no slot counts. With the margin above, a slot is held at most 1 minute past its 10.
const TOOL_LEASE_MS = 3 * 60_000;
// Convex stops an action after 10 minutes. A request still running after this was cut off (the action died or
// timed out before it could say so): it is marked failed, so the visitor can ask again.
const TURN_TIMEOUT_MS = 11 * 60_000;
const CUT_OFF = "The agent stopped before it finished.";

const SYSTEM = `You work in the user's InstaBox sandbox, a Linux VM in the cloud. The user watches its desktop next to this chat.

- The home directory is /data/home.
- To show the user a file or a web page, open it in Chromium on the desktop with the startJob tool: chromium <path or URL>. Do not use runCommand for this, because it waits for the browser to close.
- To serve a page, start the server with startJob, then open http://localhost:<port> in Chromium.
- Reply in one to three short sentences of plain text.`;

/** The model from whichever key is set. Neither set: the demo runs without its Agent tab. */
function languageModel(): LanguageModel | null {
  if (process.env.ANTHROPIC_API_KEY) return anthropic(process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5");
  if (process.env.OPENAI_API_KEY) return openai(process.env.OPENAI_MODEL ?? "gpt-5");
  return null;
}

const hasModel = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY);

const stepState = v.union(v.literal("running"), v.literal("done"), v.literal("failed"));

/** Whether the deployment has a model key. */
export const available = query({
  args: {},
  handler: async () => hasModel(),
});

/** The visitor's requests to the agent, oldest first, with each tool call. */
export const turns = query({
  args: {},
  handler: async (ctx) => {
    const ownerId = await getAuthUserId(ctx);
    if (!ownerId) return [];
    return await ctx.db
      .query("turns")
      .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
      .take(MAX_REQUESTS);
  },
});

export const ask = mutation({
  args: { prompt: v.string() },
  handler: async (ctx, args) => {
    const ownerId = await getAuthUserId(ctx);
    if (!ownerId) throw new ConvexError("Sign in first.");
    const prompt = args.prompt.trim();
    if (!prompt) throw new ConvexError("Ask the agent something.");
    if (prompt.length > MAX_PROMPT_CHARS) throw new ConvexError("That request is too long for the demo.");
    if (!hasModel()) throw new ConvexError("The demo has no model key: set ANTHROPIC_API_KEY or OPENAI_API_KEY.");
    // The tools work only on the sandbox this slot counts; run() checks it again before each tool.
    const slot = await ctx.db
      .query("slots")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", ownerId).eq("key", "main"))
      .unique();
    if (!slot || slot.releasing !== undefined) throw new ConvexError("Start your sandbox first.");
    if (slot.expiresAt - Date.now() < TOOL_MARGIN_MS) {
      throw new ConvexError("Your sandbox ends in under 2 minutes. Ask again when the new one is ready.");
    }
    const running = await ctx.db
      .query("turns")
      .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
      .filter((q) => q.eq(q.field("state"), "running"))
      .first();
    if (running) throw new ConvexError("The agent is still working.");
    const usage = await ctx.db
      .query("usage")
      .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
      .unique();
    const requests = usage?.requests ?? 0;
    if (requests >= MAX_REQUESTS) throw new ConvexError(`The demo takes ${MAX_REQUESTS} requests per visitor.`);
    if (usage) await ctx.db.patch(usage._id, { requests: requests + 1 });
    else await ctx.db.insert("usage", { ownerId, requests: 1 });
    const id = await ctx.db.insert("turns", { ownerId, prompt, steps: [], state: "running" });
    await ctx.scheduler.runAfter(0, internal.agent.run, { id, slotId: slot._id });
    await ctx.scheduler.runAfter(TURN_TIMEOUT_MS, internal.agent.finish, { id, error: CUT_OFF });
    return id;
  },
});

export const run = internalAction({
  args: { id: v.id("turns"), slotId: v.id("slots") },
  handler: async (ctx, { id, slotId }) => {
    // Every way out of here finishes the turn; finish() on a turn that has ended does nothing.
    try {
      const { turn, earlier } = await ctx.runQuery(internal.agent.load, { id });
      if (!turn || turn.state !== "running") return;
      const model = languageModel();
      if (!model) throw new Error("The demo has no model key.");
      const messages: ModelMessage[] = [];
      for (const before of earlier) {
        messages.push({ role: "user", content: before.prompt });
        messages.push({ role: "assistant", content: before.reply ?? "I could not finish that." });
      }
      messages.push({ role: "user", content: turn.prompt });
      const limited = limitTools(
        createAiSdkTools(instabox, ctx, {
          ownerId: turn.ownerId,
          key: "main",
          create: options,
          commandTimeoutSeconds: COMMAND_TIMEOUT_SECONDS,
          readyTimeoutSeconds: READY_TIMEOUT_SECONDS,
        }),
        MAX_TOOL_CALLS,
        () => ctx.runMutation(internal.agent.lease, { id, slotId }),
      );
      const result = await generateText({
        model,
        system: SYSTEM,
        messages,
        tools: limited.tools,
        // Each step but the last runs tools, so this bound follows from the tool limit; stopped() ends it sooner.
        stopWhen: [isStepCount(MAX_TOOL_CALLS + 1), () => limited.stopped() !== null],
        onToolExecutionStart: async ({ toolCall }) => {
          await ctx.runMutation(internal.agent.step, {
            id,
            callId: toolCall.toolCallId,
            tool: toolCall.toolName,
            detail: describe(toolCall.input),
            state: "running",
          });
        },
        onToolExecutionEnd: async ({ toolCall, toolOutput }) => {
          await ctx.runMutation(internal.agent.step, {
            id,
            callId: toolCall.toolCallId,
            tool: toolCall.toolName,
            detail: describe(toolCall.input),
            state: toolOutput.type === "tool-error" ? "failed" : "done",
          });
        },
      });
      const stopped = limited.stopped();
      if (stopped) await ctx.runMutation(internal.agent.finish, { id, error: stopped });
      else await ctx.runMutation(internal.agent.finish, { id, reply: result.text.trim() || "Done." });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internal.agent.finish, { id, error: text.split("\n")[0].slice(0, 300) });
    }
  },
});

/**
 * Wrap tools so that each execution first counts toward `max` and asks `check`. A call past the limit, or one
 * `check` refuses (it returns why), does not run: the model gets an error, and `stopped()` returns the reason so
 * the request ends after this step. Parallel calls in one step each count.
 */
export function limitTools(tools: ToolSet, max: number, check: () => Promise<string | null>) {
  let calls = 0;
  let reason: string | null = null;
  const stop = (why: string): never => {
    reason ??= why;
    throw new Error(why);
  };
  const limited: ToolSet = {};
  for (const [name, original] of Object.entries(tools)) {
    const execute = original.execute;
    if (!execute) {
      limited[name] = original;
      continue;
    }
    limited[name] = {
      ...original,
      execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
        if (reason) stop(reason);
        calls += 1;
        if (calls > max) stop(`The demo allows ${max} tool calls per request.`);
        const refused = await check();
        if (refused) stop(refused);
        return await execute(input, options);
      },
    } as typeof original;
  }
  return { tools: limited, stopped: () => reason };
}

/**
 * Before a tool of this request runs: check that it may, and lease the request's slot for the tool's run. Null:
 * it may run. Otherwise why not. A mutation, so it and a claim of the slot (slots.ts) cannot both succeed.
 */
export const lease = internalMutation({
  args: { id: v.id("turns"), slotId: v.id("slots") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { id, slotId }) => {
    const turn = await ctx.db.get(id);
    if (!turn || turn.state !== "running") return "The request was stopped.";
    const slot = await ctx.db.get(slotId);
    if (!slot || slot.releasing !== undefined) return "The sandbox of this request is gone.";
    const now = Date.now();
    if (slot.expiresAt - now < TOOL_MARGIN_MS) return "The sandbox's 10 minutes are almost over.";
    // Parallel tools each lease; the latest end wins.
    await ctx.db.patch(slotId, { leasedUntil: Math.max(slot.leasedUntil ?? 0, now + TOOL_LEASE_MS) });
    return null;
  },
});

/** The words a tool call is shown with: its command, path or port. */
function describe(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const fields = input as Record<string, unknown>;
  for (const name of ["command", "path", "jobId", "port"]) {
    const value = fields[name];
    if (typeof value === "string" || typeof value === "number") return String(value).slice(0, 200);
  }
  return "";
}

export const load = internalQuery({
  args: { id: v.id("turns") },
  handler: async (ctx, { id }) => {
    const turn = await ctx.db.get(id);
    if (!turn) return { turn: null, earlier: [] };
    const earlier = (
      await ctx.db
        .query("turns")
        .withIndex("by_owner", (q) => q.eq("ownerId", turn.ownerId))
        .collect()
    ).filter((other) => other._creationTime < turn._creationTime);
    return { turn, earlier };
  },
});

export const step = internalMutation({
  args: { id: v.id("turns"), callId: v.string(), tool: v.string(), detail: v.string(), state: stepState },
  handler: async (ctx, { id, ...step }) => {
    const turn = await ctx.db.get(id);
    if (!turn || turn.state !== "running") return;
    const others = turn.steps.filter((existing) => existing.callId !== step.callId);
    const at = turn.steps.findIndex((existing) => existing.callId === step.callId);
    const steps = at === -1 ? [...others, step] : turn.steps.map((existing, i) => (i === at ? step : existing));
    await ctx.db.patch(id, { steps });
  },
});

/** End a running turn: with the reply, or with why it failed. A turn that has ended stays as it is. */
export const finish = internalMutation({
  args: { id: v.id("turns"), reply: v.optional(v.string()), error: v.optional(v.string()) },
  handler: async (ctx, { id, reply, error }) => {
    const turn = await ctx.db.get(id);
    if (!turn || turn.state !== "running") return;
    const steps = turn.steps.map((existing) =>
      existing.state === "running" ? { ...existing, state: "failed" as const } : existing,
    );
    await ctx.db.patch(id, { steps, state: error ? "failed" : "done", reply, error });
  },
});

/** A new sandbox starts a new conversation: the old one talks about files that are gone. `usage` stays. */
export const clear = internalMutation({
  args: { ownerId: v.string() },
  handler: async (ctx, { ownerId }) => {
    const turns = await ctx.db
      .query("turns")
      .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
      .collect();
    for (const turn of turns) await ctx.db.delete(turn._id);
  },
});
