// The sandbox tools an AI model can call, shared by the Convex Agent adapter (./agent) and the AI SDK
// adapter (./ai). Each tool works on one sandbox, named by (ownerId, key), and makes it ready first.
import type { FunctionArgs, GenericActionCtx, GenericDataModel } from "convex/server";
import type { JSONSchema7 } from "ai";
import type { Instabox, SandboxRecord, SandboxRef } from "./index.js";

type ActionCtx = Pick<GenericActionCtx<GenericDataModel>, "runAction" | "runQuery">;
type CreateArgs = FunctionArgs<Instabox["component"]["lifecycle"]["create"]>;

/** Options for a sandbox that the first tool call creates (same as `create`'s `options`). */
export type CreateOptions = NonNullable<CreateArgs["options"]>;

/** How the tools behave. Every field is optional. */
export type ToolSettings = {
  /** Options for the sandbox when a tool call has to create it. An existing sandbox keeps its own. */
  create?: CreateOptions;
  /** Seconds one `runCommand` may take: default 120, at most 600 (use `startJob` for longer work). */
  commandTimeoutSeconds?: number;
  /** Characters of output or file text a tool returns: default 20000, shared by stdout and stderr. Longer text is cut, with a note. */
  maxOutputChars?: number;
  /** Access of a port `publishPort` opens: "private" (default; the answer is a link with a token) or "public". */
  portAccess?: "public" | "private";
  /** Seconds to wait for a new, paused or stopped sandbox to be ready: default 120. */
  readyTimeoutSeconds?: number;
};

export type ToolInputs = {
  runCommand: { command: string; cwd?: string };
  startJob: { command: string };
  readJob: { jobId: string; offset?: number };
  readFile: { path: string };
  writeFile: { path: string; content: string };
  listFiles: { path?: string };
  publishPort: { port: number };
};
export type ToolName = keyof ToolInputs;
export const TOOL_NAMES = [
  "runCommand",
  "startJob",
  "readJob",
  "readFile",
  "writeFile",
  "listFiles",
  "publishPort",
] as const satisfies readonly ToolName[];

type Spec<Input> = {
  description: string;
  schema: JSONSchema7;
  run: (instabox: Instabox, ctx: ActionCtx, ref: SandboxRef, input: Input, settings: ToolSettings) => Promise<unknown>;
};

const DEFAULT_COMMAND_TIMEOUT = 120;
const DEFAULT_MAX_OUTPUT = 20_000;
const DEFAULT_READY_TIMEOUT = 120;
const POLL_MS = 1_000;

/** Keep the end of command output: errors and results are usually there. */
export function keepEnd(text: string, max: number): string {
  if (text.length <= max) return text;
  // Not slice(-max): slice(-0) is the whole text.
  return `[first ${text.length - max} characters cut]\n${text.slice(text.length - max)}`;
}

/**
 * Split one budget of `max` characters between stdout and stderr: each gets what it needs if both fit, and a
 * long one gets at least half, or more when the other is short.
 */
export function splitBudget(stdout: string, stderr: string, max: number): [number, number] {
  const forStderr = Math.min(stderr.length, Math.max(Math.floor(max / 2), max - stdout.length));
  return [max - forStderr, forStderr];
}

/** Keep the start of a file. */
export function keepStart(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[last ${text.length - max} characters cut]`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Make the sandbox ready: create it if there is none (or it was deleted), resume it if it is paused or stopped,
 * and wait while it starts. Throws if it is in error or not ready in time.
 */
export async function ensureReady(
  instabox: Instabox,
  ctx: ActionCtx,
  ref: SandboxRef,
  settings: ToolSettings,
): Promise<SandboxRecord> {
  const create = () => instabox.create(ctx, { ...ref, ...(settings.create ? { options: settings.create } : {}) });
  // For an existing key, create reads the live state, so an idle pause the cache has not seen yet shows here.
  let record: SandboxRecord = await create();
  // The wait starts once instabox has the request: readyTimeoutSeconds bounds starting, not the create call.
  const deadline = Date.now() + (settings.readyTimeoutSeconds ?? DEFAULT_READY_TIMEOUT) * 1_000;
  for (;;) {
    if (record.state === "ready") return record;
    if (record.state === "error") {
      const why = record.sandbox?.errorMessage ?? record.lastError ?? "no details";
      throw new Error(`instabox sandbox ${JSON.stringify(ref.key)} is in error: ${why}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`instabox sandbox ${JSON.stringify(ref.key)} is still ${record.state}; try again shortly`);
    }
    if (record.state === "paused" || record.state === "stopped") {
      record = await instabox.resume(ctx, ref);
    } else if (record.state === "deleted") {
      record = await create();
    } else {
      // creating, starting, pausing, stopping or deleting: the component's settle loop updates the record.
      await sleep(POLL_MS);
      record = (await ctx.runQuery(instabox.component.sandboxes.get, ref)) ?? (await create());
    }
  }
}

const string = (description: string) => ({ type: "string" as const, description });

export const TOOL_SPECS: { [K in ToolName]: Spec<ToolInputs[K]> } = {
  runCommand: {
    description:
      "Run a shell command (bash -lc) in your Linux sandbox and wait for it to finish. Returns the exit code, " +
      "stdout and stderr. A non-zero exit code is a normal result. For servers or long work, use startJob.",
    schema: {
      type: "object",
      properties: {
        command: string("The shell command, for example `ls -la` or `npm test`."),
        cwd: string("Working directory. Default: the home directory, /data/home."),
      },
      required: ["command"],
      additionalProperties: false,
    },
    run: async (instabox, ctx, ref, input, settings) => {
      const max = settings.maxOutputChars ?? DEFAULT_MAX_OUTPUT;
      const r = await instabox.exec(ctx, {
        ...ref,
        command: input.command,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        timeoutSeconds: settings.commandTimeoutSeconds ?? DEFAULT_COMMAND_TIMEOUT,
      });
      const [forStdout, forStderr] = splitBudget(r.stdout, r.stderr, max);
      return {
        exitCode: r.exitCode,
        stdout: keepEnd(r.stdout, forStdout),
        stderr: keepEnd(r.stderr, forStderr),
        timedOut: r.timedOut,
      };
    },
  },
  startJob: {
    description:
      "Start a shell command in the background, with no time limit: a dev server, a long build or install. " +
      "Returns a jobId; read its output with readJob.",
    schema: {
      type: "object",
      properties: { command: string("The shell command, for example `npm run dev`.") },
      required: ["command"],
      additionalProperties: false,
    },
    run: async (instabox, ctx, ref, input) => {
      const job = await instabox.spawn(ctx, { ...ref, command: input.command });
      return { jobId: job.jobId };
    },
  },
  readJob: {
    description:
      "Read a background job's status (running, exited or lost), its exit code and its output. Pass the " +
      "previous answer's nextOffset as offset to read only new output.",
    schema: {
      type: "object",
      properties: {
        jobId: string("The jobId that startJob returned."),
        offset: { type: "number", description: "Read output from this byte offset. Default 0." },
      },
      required: ["jobId"],
      additionalProperties: false,
    },
    run: async (instabox, ctx, ref, input, settings) => {
      const r = await instabox.jobStatus(ctx, {
        ...ref,
        jobId: input.jobId,
        ...(input.offset !== undefined ? { offset: input.offset } : {}),
      });
      return { ...r, output: keepEnd(r.output, settings.maxOutputChars ?? DEFAULT_MAX_OUTPUT) };
    },
  },
  readFile: {
    description: "Read a text file in your sandbox. A relative path is relative to the home directory, /data/home.",
    schema: {
      type: "object",
      properties: { path: string("The file's path.") },
      required: ["path"],
      additionalProperties: false,
    },
    run: async (instabox, ctx, ref, input, settings) => {
      const text = await instabox.readFile(ctx, { ...ref, path: input.path });
      return keepStart(text, settings.maxOutputChars ?? DEFAULT_MAX_OUTPUT);
    },
  },
  writeFile: {
    description:
      "Write a text file in your sandbox, replacing it if it exists. Missing parent directories are made. " +
      "A relative path is relative to the home directory, /data/home.",
    schema: {
      type: "object",
      properties: { path: string("The file's path."), content: string("The whole new content of the file.") },
      required: ["path", "content"],
      additionalProperties: false,
    },
    // Only path and content: the model's input must not reach ownerId or key (jsonSchema does not check it).
    run: async (instabox, ctx, ref, input) =>
      await instabox.writeFile(ctx, { ...ref, path: input.path, content: input.content }),
  },
  listFiles: {
    description: "List a directory in your sandbox. Default: the home directory, /data/home.",
    schema: {
      type: "object",
      properties: { path: string("The directory's path.") },
      additionalProperties: false,
    },
    run: async (instabox, ctx, ref, input) => {
      const r = await instabox.listFiles(ctx, { ...ref, ...(input.path ? { path: input.path } : {}) });
      return {
        path: r.path,
        entries: r.entries.map((e) => ({ name: e.name, type: e.type, size: e.size })),
        truncated: r.truncated,
      };
    },
  },
  publishPort: {
    description:
      "Get an HTTPS link to a web server that listens on a port in your sandbox (start it with startJob " +
      "first), to show the user a preview. Each call makes a new link; older links for the port stop working " +
      "when the port is private.",
    schema: {
      type: "object",
      properties: { port: { type: "number", description: "The port, for example 3000." } },
      required: ["port"],
      additionalProperties: false,
    },
    run: async (instabox, ctx, ref, input, settings) => {
      const access = settings.portAccess ?? "private";
      const r = await instabox.publishPort(ctx, {
        ...ref,
        port: input.port,
        access,
        ...(access === "private" ? { rotateToken: true } : {}),
      });
      return { url: r.tokenUrl ?? r.url, access: r.access };
    },
  },
};

/** Throw at setup on a setting that would defeat its own limit (0 or a negative output budget, say). */
export function checkSettings(settings: ToolSettings): void {
  const { maxOutputChars, commandTimeoutSeconds, readyTimeoutSeconds } = settings;
  if (maxOutputChars !== undefined && !(Number.isInteger(maxOutputChars) && maxOutputChars > 0)) {
    throw new RangeError(`instabox tools: maxOutputChars must be a whole number above 0, not ${maxOutputChars}`);
  }
  if (
    commandTimeoutSeconds !== undefined &&
    !(Number.isInteger(commandTimeoutSeconds) && commandTimeoutSeconds >= 1 && commandTimeoutSeconds <= 600)
  ) {
    throw new RangeError(`instabox tools: commandTimeoutSeconds must be a whole number from 1 to 600, not ${commandTimeoutSeconds}`);
  }
  if (readyTimeoutSeconds !== undefined && !(Number.isFinite(readyTimeoutSeconds) && readyTimeoutSeconds > 0)) {
    throw new RangeError(`instabox tools: readyTimeoutSeconds must be above 0, not ${readyTimeoutSeconds}`);
  }
}

/** The tools to make: all of them, or the ones `tools` turns on. */
export function enabledTools(tools: Partial<Record<ToolName, unknown>> | undefined): ToolName[] {
  if (!tools) return [...TOOL_NAMES];
  return TOOL_NAMES.filter((name) => tools[name] !== undefined && tools[name] !== false);
}

/** Run one tool: make the sandbox ready, then do the work. */
export async function runTool<K extends ToolName>(
  name: K,
  instabox: Instabox,
  ctx: ActionCtx,
  ref: SandboxRef,
  input: ToolInputs[K],
  settings: ToolSettings,
): Promise<unknown> {
  await ensureReady(instabox, ctx, ref, settings);
  return await TOOL_SPECS[name].run(instabox, ctx, ref, input, settings);
}
