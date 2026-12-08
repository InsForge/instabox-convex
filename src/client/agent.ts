// instabox sandbox tools for Convex Agent (@convex-dev/agent).
import { createTool, type ToolCtx } from "@convex-dev/agent";
import { jsonSchema, type ToolSet } from "ai";
import type { Instabox, SandboxRef } from "./index.js";
import { checkSettings, enabledTools, runTool, TOOL_SPECS, type ToolInputs, type ToolName, type ToolSettings } from "./tools.js";

export type { ToolName, ToolSettings, CreateOptions } from "./tools.js";

type MaybePromise<T> = T | Promise<T>;
/** A fixed value, or one read from the tool call's ctx (which has `userId`, `threadId` and the action ctx). */
export type Resolver<Ctx> = string | ((ctx: Ctx) => MaybePromise<string | undefined>);

export type ToolOptions<Ctx, Input> = {
  /** Ask a person before the tool runs: always, or when this returns true. */
  needsApproval?: boolean | ((ctx: Ctx, input: Input) => MaybePromise<boolean>);
};

export type AgentToolsOptions<Ctx extends ToolCtx = ToolCtx> = ToolSettings & {
  /** Who owns the sandbox. Usually `(ctx) => ctx.userId`: the thread's user, set by your app from ctx.auth. */
  ownerId: Resolver<Ctx>;
  /** Which of the owner's sandboxes. Default: the thread ID, so each thread gets its own sandbox. */
  key?: Resolver<Ctx>;
  /**
   * The tools to give the model. Default: all of them (runCommand, startJob, readJob, readFile, writeFile,
   * listFiles, publishPort). Pass `{ needsApproval: true }` for a tool to ask a person first.
   */
  tools?: { [K in ToolName]?: boolean | ToolOptions<Ctx, ToolInputs[K]> };
};

async function resolve<Ctx>(resolver: Resolver<Ctx> | undefined, ctx: Ctx): Promise<string | undefined> {
  return typeof resolver === "function" ? await resolver(ctx) : resolver;
}

async function sandboxOf<Ctx extends ToolCtx>(options: AgentToolsOptions<Ctx>, ctx: Ctx): Promise<SandboxRef> {
  const ownerId = await resolve(options.ownerId, ctx);
  if (!ownerId) throw new Error("instabox tools: ownerId resolved to nothing (is the thread's userId set?)");
  const key = options.key === undefined ? ctx.threadId : await resolve(options.key, ctx);
  if (!key) throw new Error("instabox tools: key resolved to nothing (no threadId: pass `key`)");
  return { ownerId, key };
}

/**
 * Tools that let a Convex Agent work in an instabox sandbox, one per thread by default:
 *
 *   const agent = new Agent(components.agent, {
 *     languageModel,
 *     tools: createAgentTools(instabox, { ownerId: (ctx) => ctx.userId }),
 *   });
 *
 * The first call creates the sandbox if there is none, and a paused one is resumed.
 */
export function createAgentTools<Ctx extends ToolCtx = ToolCtx>(
  instabox: Instabox,
  options: AgentToolsOptions<Ctx>,
): ToolSet {
  const make = <K extends ToolName>(name: K) => {
    const setting = options.tools?.[name] as boolean | ToolOptions<Ctx, ToolInputs[K]> | undefined;
    const needsApproval = typeof setting === "object" ? setting.needsApproval : undefined;
    return createTool<ToolInputs[K], unknown, Ctx>({
      description: TOOL_SPECS[name].description,
      inputSchema: jsonSchema<ToolInputs[K]>(TOOL_SPECS[name].schema),
      ...(typeof needsApproval === "function"
        ? { needsApproval: (ctx: Ctx, input: unknown) => needsApproval(ctx, input as ToolInputs[K]) }
        : needsApproval !== undefined
          ? { needsApproval }
          : {}),
      execute: async (ctx: Ctx, input: ToolInputs[K]) =>
        await runTool(name, instabox, ctx, await sandboxOf(options, ctx), input, options),
    });
  };
  checkSettings(options);
  const tools: ToolSet = {};
  for (const name of enabledTools(options.tools)) tools[name] = make(name);
  return tools;
}
