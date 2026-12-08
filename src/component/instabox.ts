import { env } from "./_generated/server.js";
import type { recordState, sandboxInfo } from "./schema.js";

export const DEFAULT_API_URL = "https://api.instabox.sh";
/** `npm version` updates it (scripts/sync-version.mjs); CI checks it matches package.json (`--check`). */
export const USER_AGENT = "instabox-convex/0.2.0";
/** HOME in an instabox sandbox. A relative path resolves against it. */
export const HOME = "/data/home";

export type SandboxInfo = typeof sandboxInfo.type;
export type RecordState = typeof recordState.type;

export class InstaboxApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(`instabox API ${status} ${code}: ${message}`);
    this.name = "InstaboxApiError";
  }
}

type RequestOptions = {
  /** A JSON body. */
  body?: unknown;
  /** A JSON body already serialized: a resent request must be the same bytes for its Idempotency-Key. */
  json?: string;
  /** A raw body, sent as application/octet-stream. */
  bytes?: Uint8Array;
  headers?: Record<string, string>;
  query?: Record<string, string | undefined>;
};

/** Calls the instabox API. Reads the key per call: module scope runs at deploy analysis, where env is unset. */
export async function send(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
  const base = (env.INSTABOX_API_URL ?? DEFAULT_API_URL).replace(/\/$/, "");
  const url = new URL(`${base}${path}`);
  for (const [name, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  const headers: Record<string, string> = {
    "X-API-Key": env.INSTABOX_API_KEY,
    "User-Agent": USER_AGENT,
    ...options.headers,
  };
  let body: BodyInit | undefined;
  if (options.bytes) {
    headers["Content-Type"] = "application/octet-stream";
    body = options.bytes as unknown as BodyInit;
  } else if (options.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = options.json;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(url.toString(), { method, headers, body });
  if (!response.ok) throw await toError(response);
  return response;
}

/** `send`, then the JSON answer. */
export async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const text = await (await send(method, path, options)).text();
  return (text ? JSON.parse(text) : {}) as T;
}

/** instabox answers errors as { error: { code, message } }. */
async function toError(response: Response): Promise<InstaboxApiError> {
  const text = await response.text();
  let error: Record<string, unknown> = {};
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    error = (typeof json.error === "object" && json.error ? json.error : json) as Record<string, unknown>;
  } catch {
    error = { message: text.slice(0, 500) };
  }
  return new InstaboxApiError(
    response.status,
    String(error.code ?? "instabox_api_error"),
    String(error.message || response.statusText || "no details"),
  );
}

export const machinePath = (sandboxId: string, suffix = "") => `/v1/machines/${encodeURIComponent(sandboxId)}${suffix}`;

/** A sandbox as `GET /v1/machines/{id}` returns it: the fields this component reads. */
export type Machine = {
  id: string;
  name?: string;
  state: string;
  operationId?: string | null;
  runtime?: { ready?: boolean } | null;
  template?: { id?: string } | null;
  snapshot?: { id?: string } | null;
  archiveAt?: string | null;
  deleteAt?: string | null;
  autoSuspendAfterSeconds?: number | null;
  readyAt?: string | null;
  lastError?: { code?: string; message?: string } | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

/** The answer to a lifecycle change: create, fork, start, stop, suspend, resume, delete. */
export type Operation = {
  id: string;
  machineId: string;
  type: string;
  state: "queued" | "running" | "succeeded" | "failed";
  phase?: string;
  error?: { code?: string; message?: string } | null;
};

export async function getMachine(sandboxId: string): Promise<Machine> {
  return await api<Machine>("GET", machinePath(sandboxId));
}

/** Keep only the fields the schema caches: instabox's payload is extensible and Convex validators are strict. */
export function summarize(machine: Machine): SandboxInfo {
  const info: SandboxInfo = {
    id: machine.id,
    name: machine.name ?? "",
    state: machine.state,
    ready: machine.runtime?.ready === true,
    operationId: typeof machine.operationId === "string" && machine.operationId ? machine.operationId : null,
  };
  if (typeof machine.template?.id === "string") info.templateId = machine.template.id;
  if (typeof machine.snapshot?.id === "string") info.snapshotId = machine.snapshot.id;
  for (const key of ["archiveAt", "deleteAt", "readyAt", "createdAt", "updatedAt"] as const) {
    const value = machine[key];
    if (typeof value === "string" || value === null) info[key] = value;
  }
  const idle = machine.autoSuspendAfterSeconds;
  if (typeof idle === "number" || idle === null) info.autoSuspendAfterSeconds = idle;
  if (typeof machine.lastError?.code === "string") info.errorCode = machine.lastError.code;
  if (typeof machine.lastError?.message === "string") info.errorMessage = machine.lastError.message.slice(0, 2_000);
  return info;
}

/** instabox's state, folded into the few states an app acts on. */
export function recordStateOf(info: SandboxInfo): RecordState {
  switch (info.state) {
    case "creating":
      return "creating";
    case "running":
      return info.ready ? "ready" : "starting";
    case "starting":
    case "resuming":
      return "starting";
    case "suspending":
      return "pausing";
    case "suspended":
      return "paused";
    case "stopping":
      return "stopping";
    case "stopped":
      return "stopped";
    case "deleting":
      return "deleting";
    case "deleted":
      return "deleted";
    case "error":
      return "error";
    default:
      return info.ready ? "ready" : "starting";
  }
}

const SETTLING = new Set<RecordState>(["creating", "starting", "pausing", "stopping", "deleting"]);

/** True while the sandbox is on its way to a state it rests in. */
export function isSettling(info: SandboxInfo): boolean {
  return SETTLING.has(recordStateOf(info)) || info.operationId !== null;
}

/** An absolute path in the sandbox; a relative one resolves against HOME (/data/home). */
export function absolute(path: string): string {
  if (!path.trim()) throw new Error("path must not be empty");
  if (path.startsWith("/")) return path;
  const relative = path.replace(/^(\.\/)+/, "");
  return relative === "." || relative === "" ? HOME : `${HOME}/${relative}`;
}

export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2_000);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64.replace(/\s+/g, ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
