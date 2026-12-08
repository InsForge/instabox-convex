import { v } from "convex/values";
import { action } from "./_generated/server.js";
import { absolute, api, base64ToBytes, bytesToBase64, machinePath, send } from "./instabox.js";
import { requireLinked } from "./lifecycle.js";

const identity = { ownerId: v.string(), key: v.string() };
const encoding = v.optional(v.union(v.literal("utf8"), v.literal("base64")));

/** Convex caps what an action returns; larger files go through the instabox SDK or CLI. */
const MAX_READ_BYTES = 4 << 20;

/**
 * Read a file. `path` is absolute, or relative to HOME (/data/home). `utf8` (the default) fails on a file
 * that is not UTF-8 text; read it as `base64`. At most 4 MiB.
 */
export const readFile = action({
  args: { ...identity, path: v.string(), encoding },
  returns: v.string(),
  handler: async (ctx, args) => {
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    const response = await send("GET", machinePath(sandboxId, "/files/content"), {
      query: { path: absolute(args.path) },
    });
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > MAX_READ_BYTES) {
      await response.body?.cancel();
      throw new Error(`${args.path} is ${length} bytes; readFile returns at most ${MAX_READ_BYTES}`);
    }
    const bytes = await readAtMost(response, MAX_READ_BYTES, args.path);
    if (args.encoding === "base64") return bytesToBase64(bytes);
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new Error(`${args.path} is not UTF-8 text; read it with encoding "base64"`);
    }
  },
});

/** The body, read in chunks: a body without (or with a wrong) Content-Length stops once it passes `max`. */
async function readAtMost(response: Response, max: number, path: string): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new Error(`${path} is over ${max} bytes; readFile returns at most ${max}`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** Write a file (missing parent directories are made). `content` is text, or base64 with `encoding: "base64"`. */
export const writeFile = action({
  args: {
    ...identity,
    path: v.string(),
    content: v.string(),
    encoding,
    /** Octal permissions such as "0755". Default: an existing file's, else 0644. */
    mode: v.optional(v.string()),
  },
  returns: v.object({ path: v.string(), size: v.number() }),
  handler: async (ctx, args) => {
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    const bytes =
      args.encoding === "base64" ? base64ToBytes(args.content) : new TextEncoder().encode(args.content);
    const r = await api<{ path: string; size: number }>("PUT", machinePath(sandboxId, "/files"), {
      bytes,
      query: { path: absolute(args.path), parents: "true", mode: args.mode },
    });
    return { path: r.path, size: r.size };
  },
});

/** A directory's entries, directories first, at most 5000. */
export const listFiles = action({
  args: { ...identity, path: v.optional(v.string()) },
  returns: v.object({
    path: v.string(),
    entries: v.array(
      v.object({ name: v.string(), path: v.string(), type: v.string(), size: v.number(), modTime: v.string() }),
    ),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const { sandboxId } = await requireLinked(ctx, args.ownerId, args.key);
    const r = await api<{
      path: string;
      type: string;
      entries?: { name: string; type: string; size: number; modTime: string }[];
      truncated?: boolean;
    }>("GET", machinePath(sandboxId, "/files"), { query: { path: absolute(args.path ?? ".") } });
    if (r.type !== "dir") throw new Error(`${r.path} is not a directory`);
    const base = r.path.replace(/\/$/, "");
    return {
      path: r.path,
      entries: (r.entries ?? []).map((e) => ({
        name: e.name,
        path: `${base}/${e.name}`,
        type: e.type,
        size: e.size ?? 0,
        modTime: e.modTime ?? "",
      })),
      truncated: r.truncated === true,
    };
  },
});
