// instabox sandbox tools for the Vercel AI SDK (`generateText`, `streamText`, `ToolLoopAgent`).
import { jsonSchema, tool, type ToolSet } from "ai";
import type { GenericActionCtx, GenericDataModel } from "convex/server";
import type { Instabox, SandboxRef } from "./index.js";
import { checkSettings, enabledTools, runTool, TOOL_SPECS, type ToolInputs, type ToolName, type ToolSettings } from "./tools.js";

export type { ToolName, ToolSettings, CreateOptions } from "./tools.js";

type ActionCtx = Pick<GenericActionCtx<GenericDataModel>, "runAction" | "runQuery">;

export type AiSdkToolsOptions = SandboxRef &
  ToolSettings & {
    /**
     * The tools to give the model. Default: all of them (runCommand, startJob, readJob, readFile, writeFile,
     * listFiles, publishPort). To ask a person before a tool runs, use the AI SDK's tool approval on
     * `generateText` / `streamText`.
     */
    tools?: Partial<Record<ToolName, boolean>>;
  };

/**
 * Tools that let a model work in one instabox sandbox, from a Convex action:
 *
 *   const tools = createAiSdkTools(instabox, ctx, { ownerId: user.tokenIdentifier, key: "agent" });
 *   await generateText({ model, tools, prompt, stopWhen: isStepCount(20) });
 *
 * The first call creates the sandbox if there is none, and a paused one is resumed. Derive `ownerId` from
 * ctx.auth, never from what the browser sends.
 */
export function createAiSdkTools(instabox: Instabox, ctx: ActionCtx, options: AiSdkToolsOptions): ToolSet {
  const ref: SandboxRef = { ownerId: options.ownerId, key: options.key };
  const make = <K extends ToolName>(name: K) =>
    tool({
      description: TOOL_SPECS[name].description,
      inputSchema: jsonSchema<ToolInputs[K]>(TOOL_SPECS[name].schema),
      execute: async (input: ToolInputs[K]) => await runTool(name, instabox, ctx, ref, input, options),
    });
  checkSettings(options);
  const tools: ToolSet = {};
  for (const name of enabledTools(options.tools)) tools[name] = make(name);
  return tools;
}
