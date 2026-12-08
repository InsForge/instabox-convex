// instabox webhooks: check a delivery's signature (Standard Webhooks, as instabox signs them), and turn an event
// into a read of the sandbox it names.
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { internalMutation } from "./_generated/server.js";

/** A request whose timestamp is further than this from now is refused, so a recorded one cannot be replayed. */
export const TOLERANCE_SECONDS = 5 * 60;
const SECRET_PREFIX = "whsec_";
const encoder = new TextEncoder();

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The HMAC key: the base64 after `whsec_`. */
async function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  const raw = fromBase64(secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret);
  if (raw.length === 0) throw new Error("empty webhook secret");
  return await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

/** The `webhook-signature` entry instabox sends: `v1,` and the base64 HMAC-SHA256 of `id.timestamp.body`. */
export async function signWebhook(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const key = await hmacKey(secret, "sign");
  return `v1,${toBase64(await crypto.subtle.sign("HMAC", key, encoder.encode(`${id}.${timestamp}.${body}`)))}`;
}

/**
 * Check a delivery against the raw body. Returns why it fails, or null when it passes. The signature header can
 * list several space-separated signatures (two for a day after the secret is rotated); one match is enough.
 */
export async function checkWebhook(
  secret: string,
  headers: Headers,
  body: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  if (!id || !timestamp || !signatures) return "missing webhook-id, webhook-timestamp or webhook-signature";
  if (!/^\d+$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) {
    return "webhook-timestamp is more than 5 minutes off";
  }
  let key: CryptoKey;
  try {
    key = await hmacKey(secret, "verify");
  } catch {
    return "INSTABOX_WEBHOOK_SECRET is not a whsec_ secret";
  }
  const signed = encoder.encode(`${id}.${timestamp}.${body}`);
  for (const entry of signatures.split(" ")) {
    if (!entry.startsWith("v1,")) continue;
    let mac: Uint8Array<ArrayBuffer>;
    try {
      mac = fromBase64(entry.slice(3));
    } catch {
      continue;
    }
    // crypto.subtle.verify compares in constant time.
    if (await crypto.subtle.verify("HMAC", key, mac, signed)) return null;
  }
  return "no webhook-signature matches";
}

/**
 * A checked event names a sandbox: read it now, if this component tracks it. The read takes the live state, not
 * the event's, so repeated and out-of-order deliveries end on the right state. An endpoint gets every sandbox of
 * the org, so the others are ignored.
 */
export const nudge = internalMutation({
  args: { sandboxId: v.string() },
  returns: v.union(v.literal("following"), v.literal("ignored")),
  handler: async (ctx, args) => {
    const records = await ctx.db
      .query("sandboxes")
      .withIndex("by_sandbox", (q) => q.eq("sandboxId", args.sandboxId))
      .take(10);
    for (const record of records) await ctx.scheduler.runAfter(0, internal.lifecycle.observe, { id: record._id });
    return records.length > 0 ? "following" : "ignored";
  },
});
