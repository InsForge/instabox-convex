import { v } from "convex/values";
import { action } from "./_generated/server.js";
import { api, base64ToBytes, machinePath } from "./instabox.js";
import {
  JOB_CHUNK,
  JOB_UNSUPPORTED,
  JOB_UNSUPPORTED_EXIT,
  newJobId,
  parseRead,
  readScript,
  startScript,
  validJobId,
} from "./jobs.js";
import { requireLinked } from "./lifecycle.js";

const identity = { ownerId: v.string(), key: v.string() };

/** The length of `bytes` without a UTF-8 character cut off at its end. */
export function wholeUtf8(bytes: Uint8Array): number {
  for (let i = bytes.length - 1; i >= 0 && i >= bytes.length - 4; i--) {
    const b = bytes[i];
    if ((b & 0xc0) === 0x80) continue; // a continuation byte: keep looking for the character's start
    const size = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return bytes.length - i >= size ? bytes.length : i;
  }
  return bytes.length;
}

/** What `POST /v1/machines/{id}/exec` answers. */
type ExecAnswer = {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  timedOut?: boolean;
  truncated?: boolean;
  oomKilled?: boolean;
};

type ExecRequest = {
  cmd: string;
  cwd?: string;
  envs?: Record<string, string>;
  timeoutSeconds?: number;
  stdin?: string;
  noHistory?: boolean;
  historyCommand?: string;
};

async function runIn(sandboxId: string, request: ExecRequest): Promise<Required<Omit<ExecAnswer, "oomKilled">> & ExecAnswer> {
  const r = await api<ExecAnswer>("POST", machinePath(sandboxId, "/exec"), { body: request });
  return {
    stdout: String(r.stdout ?? ""),
    stderr: String(r.stderr ?? ""),
    exitCode: typeof r.exitCode === "number" ? r.exitCode : -1,
    timedOut: r.timedOut === true,
    truncated: r.truncated === true,
    ...(typeof r.oomKilled === "boolean" ? { oomKilled: r.oomKilled } : {}),
  };
}

const commandResult = v.object({
  exitCode: v.number(),
  stdout: v.string(),
  stderr: v.string(),
  timedOut: v.boolean(),
  /** stdout or stderr was longer than 1 MiB and was cut. */
  truncated: v.boolean(),
  oomKilled: v.optional(v.boolean()),
});

/**
 * Run a command with `bash -lc` as the sandbox's user (HOME /data/home) and wait for it, up to 600 s.
 * A non-zero exit is a normal result, not an error.
 */
export const exec = action({
  args: {
    ...identity,
    command: v.string(),
    cwd: v.optional(v.string()),
    env: v.optional(v.record(v.string(), v.string())),
    /** Default 60, at most 600. For longer work use `spawn`. */
    timeoutSeconds: v.optional(v.number()),
    /** UTF-8 text fed to the command, up to 1 MiB. */
    stdin: v.optional(v.string()),
  },
  returns: commandResult,
  handler: async (ctx, args) => {
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    return await runIn(sandboxId, {
      cmd: args.command,
      cwd: args.cwd,
      envs: args.env,
      timeoutSeconds: args.timeoutSeconds,
      stdin: args.stdin,
    });
  },
});

/**
 * Start a command in the background (dev server, long build, agent run), with no time limit. Follow it with
 * `jobStatus`, end it with `killJob`. The instabox CLI sees it too: `instabox jobs logs <sandbox> <jobId>`.
 */
export const spawn = action({
  args: {
    ...identity,
    command: v.string(),
    cwd: v.optional(v.string()),
    env: v.optional(v.record(v.string(), v.string())),
  },
  returns: v.object({ jobId: v.string(), pid: v.number() }),
  handler: async (ctx, args) => {
    if (args.command.includes("\0")) throw new Error("The command contains a NUL byte");
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    const jobId = newJobId();
    const r = await runIn(sandboxId, {
      cmd: startScript(jobId),
      cwd: args.cwd,
      envs: args.env,
      stdin: args.command,
      historyCommand: `background: ${args.command}`,
    });
    const missing = r.stderr.split("\n").find((line) => line.startsWith(JOB_UNSUPPORTED));
    if (r.exitCode === JOB_UNSUPPORTED_EXIT && missing) {
      throw new Error(
        `Background commands need tools this sandbox lacks: ${missing.slice(JOB_UNSUPPORTED.length).trim()}`,
      );
    }
    const pid = Number.parseInt(r.stdout.trim(), 10);
    if (r.exitCode !== 0 || !/^\d+$/.test(r.stdout.trim()) || pid <= 0) {
      throw new Error(`The background command did not start (exit ${r.exitCode}): ${r.stderr.trim().slice(0, 500)}`);
    }
    return { jobId, pid };
  },
});

/**
 * A background job's status and its output (stdout and stderr together) from byte `offset`, at most 512 KiB
 * per call. Pass `nextOffset` back as `offset` to follow it. `waitSeconds` (up to 25) waits for new output.
 */
export const jobStatus = action({
  args: {
    ...identity,
    jobId: v.string(),
    offset: v.optional(v.number()),
    waitSeconds: v.optional(v.number()),
  },
  returns: v.object({
    /** running, exited, or lost (the sandbox restarted, or the job was killed before it wrote its exit code). */
    status: v.union(v.literal("running"), v.literal("exited"), v.literal("lost")),
    exitCode: v.union(v.number(), v.null()),
    output: v.string(),
    nextOffset: v.number(),
  }),
  handler: async (ctx, args) => {
    if (!validJobId(args.jobId)) throw new Error(`Not a job ID: ${JSON.stringify(args.jobId)}`);
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    const offset = Math.max(0, Math.floor(args.offset ?? 0));
    const wait = Math.max(0, Math.min(25, Math.floor(args.waitSeconds ?? 0)));
    const r = await runIn(sandboxId, {
      cmd: readScript(args.jobId, offset, JOB_CHUNK, wait),
      timeoutSeconds: wait + 30,
      noHistory: true,
    });
    if (r.exitCode !== 0 || r.timedOut || r.truncated) {
      throw new Error(`Reading job ${args.jobId} failed (exit ${r.exitCode}): ${r.stderr.trim().slice(0, 500)}`);
    }
    const read = parseRead(r.stdout);
    if (!read) throw new Error(`No job ${args.jobId} in this sandbox`);
    let bytes = base64ToBytes(read.base64);
    // More output may follow: keep a character cut at the end for the next read.
    if (read.status === "running" || bytes.length === JOB_CHUNK) bytes = bytes.subarray(0, wholeUtf8(bytes));
    return {
      status: read.status as "running" | "exited" | "lost",
      exitCode: read.exitCode,
      // ignoreBOM: a chunk that starts with U+FEFF keeps it; nextOffset counts its bytes.
      output: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes),
      nextOffset: offset + bytes.length,
    };
  },
});

/** Send SIGTERM to a background job and everything it started. False: it had already ended. */
export const killJob = action({
  args: { ...identity, pid: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const pid = Math.floor(args.pid);
    if (!(pid > 1)) throw new Error(`Not a job PID: ${args.pid}`);
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    const r = await runIn(sandboxId, { cmd: `kill -s TERM -- -${pid}`, noHistory: true });
    return r.exitCode === 0;
  },
});
