// The demo's agent: a model with the component's AI SDK tools, working in the visitor's sandbox. Each request is
// a row in `turns`; the action writes each tool call to it as it runs, so the page follows it with useQuery.
import { anthropic } from "@ai-sdk/anthropic";
import { openai } from "@ai-sdk/openai";
import { getAuthUserId } from "@convex-dev/auth/server";
import { createAiSdkTools } from "@instabox-sh/convex/ai";
import { generateText, isStepCount, type LanguageModel, type ModelMessage } from "ai";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { options } from "./box";
import { instabox } from "./instabox";

const MAX_PROMPT_CHARS = 2_000;
// A public demo pays for every model call, so each visitor gets a few requests.
const MAX_TURNS = 20;
const MAX_STEPS = 12;
const COMMAND_TIMEOUT_SECONDS = 60;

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
      .take(MAX_TURNS);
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
    // The tools would create a sandbox if there were none; only one the demo counts may be used.
    const slot = await ctx.db
      .query("slots")
      .withIndex("by_owner_key", (q) => q.eq("ownerId", ownerId).eq("key", "main"))
      .first();
    if (!slot) throw new ConvexError("Start your sandbox first.");
    const earlier = await ctx.db
      .query("turns")
      .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
      .collect();
    if (earlier.some((turn) => turn.state === "running")) throw new ConvexError("The agent is still working.");
    if (earlier.length >= MAX_TURNS) throw new ConvexError(`The demo takes ${MAX_TURNS} requests per visitor.`);
    const id = await ctx.db.insert("turns", { ownerId, prompt, steps: [], state: "running" });
    await ctx.scheduler.runAfter(0, internal.agent.run, { id });
    return id;
  },
});

export const run = internalAction({
  args: { id: v.id("turns") },
  handler: async (ctx, { id }) => {
    const { turn, earlier } = await ctx.runQuery(internal.agent.load, { id });
    if (!turn || turn.state !== "running") return;
    const model = languageModel();
    if (!model) {
      await ctx.runMutation(internal.agent.finish, { id, error: "The demo has no model key." });
      return;
    }
    const messages: ModelMessage[] = [];
    for (const before of earlier) {
      messages.push({ role: "user", content: before.prompt });
      messages.push({ role: "assistant", content: before.reply ?? "I could not finish that." });
    }
    messages.push({ role: "user", content: turn.prompt });
    const tools = createAiSdkTools(instabox, ctx, {
      ownerId: turn.ownerId,
      key: "main",
      create: options,
      commandTimeoutSeconds: COMMAND_TIMEOUT_SECONDS,
    });
    try {
      const result = await generateText({
        model,
        system: SYSTEM,
        messages,
        tools,
        stopWhen: isStepCount(MAX_STEPS),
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
      await ctx.runMutation(internal.agent.finish, { id, reply: result.text.trim() || "Done." });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internal.agent.finish, { id, error: text.split("\n")[0].slice(0, 300) });
    }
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
    if (!turn) return;
    const others = turn.steps.filter((existing) => existing.callId !== step.callId);
    const at = turn.steps.findIndex((existing) => existing.callId === step.callId);
    const steps = at === -1 ? [...others, step] : turn.steps.map((existing, i) => (i === at ? step : existing));
    await ctx.db.patch(id, { steps });
  },
});

export const finish = internalMutation({
  args: { id: v.id("turns"), reply: v.optional(v.string()), error: v.optional(v.string()) },
  handler: async (ctx, { id, reply, error }) => {
    const turn = await ctx.db.get(id);
    if (!turn) return;
    const steps = turn.steps.map((existing) =>
      existing.state === "running" ? { ...existing, state: "failed" as const } : existing,
    );
    await ctx.db.patch(id, { steps, state: error ? "failed" : "done", reply, error });
  },
});

/** A new sandbox starts a new conversation: the old one talks about files that are gone. */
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
