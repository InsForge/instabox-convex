// End-to-end: the example app, on a real Convex deployment, driving real instabox sandboxes.
//   npx convex env set INSTABOX_API_KEY ibk_...   (once)
//   npx convex dev   (keep it running), then in another terminal: npm run e2e
// The example's functions are internal, so this calls them with the deployment's admin key: CONVEX_ADMIN_KEY,
// or the local deployment's own (.convex/local/default/config.json).
// With INSTABOX_WEBHOOK_SECRET set here and on the deployment (the same whsec_...), it also posts signed events
// to the component's webhook route.
// Every sandbox it makes is deleted at the end, also when a step fails.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

const readOrNull = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
const envLocal = readOrNull(".env.local");
const url = process.env.CONVEX_URL ?? envLocal?.match(/^CONVEX_URL=(.*)$/m)?.[1];
const siteUrl = process.env.CONVEX_SITE_URL ?? envLocal?.match(/^CONVEX_SITE_URL=(.*)$/m)?.[1];
const webhookSecret = process.env.INSTABOX_WEBHOOK_SECRET;
if (!url) throw new Error("CONVEX_URL is not set (run `npx convex dev --once` first)");
const localConfig = readOrNull(".convex/local/default/config.json");
const adminKey = process.env.CONVEX_ADMIN_KEY ?? (localConfig ? JSON.parse(localConfig).adminKey : undefined);
if (!adminKey) throw new Error("No admin key: set CONVEX_ADMIN_KEY, or use a local deployment");

const client = new ConvexHttpClient(url);
client.setAdminAuth(adminKey);
const w = anyApi.workspace;
const ownerId = `e2e-${Date.now()}`;
const a = { ownerId, key: "a" };
const b = { ownerId, key: "b" };
const t0 = Date.now();
const log = (step, extra = "") => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${step} ${extra}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wait on the reactive query alone: the component's settle loop must move the state, not us. */
async function waitFor(ref, states, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const record = await client.query(w.status, ref);
    if (record && states.includes(record.state)) return record;
    if (record?.state === "error") throw new Error(`sandbox errored: ${record.sandbox?.errorMessage ?? record.lastError}`);
    if (Date.now() > deadline) throw new Error(`timed out in ${record?.state}: ${record?.lastError ?? ""}`);
    await sleep(1_000);
  }
}

/** Follow a background job until it ends, the way an app would. */
async function follow(ref, jobId, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let offset = 0;
  let output = "";
  for (;;) {
    const r = await client.action(w.job, { ...ref, jobId, offset, waitSeconds: 10 });
    output += r.output;
    offset = r.nextOffset;
    if (r.status !== "running") return { ...r, output };
    if (Date.now() > deadline) throw new Error(`job ${jobId} still running after ${timeoutMs / 1000} s: ${output}`);
  }
}

let failed = null;
try {
  const created = await client.action(w.start, a);
  log("create", `${created.sandboxId} ${created.state}`);
  const again = await client.action(w.start, a);
  assert.equal(again.sandboxId, created.sandboxId, "create is idempotent per key");
  log("create again: same sandbox");

  const ready = await waitFor(a, ["ready"]);
  assert.equal(ready.sandbox.ready, true);
  log("ready (seen through the reactive query)", ready.sandbox.templateId ?? "");

  if (webhookSecret && siteUrl) {
    // Signed here with node:crypto, apart from the component's own Web Crypto code.
    const hook = new URL("/instabox/webhook", siteUrl);
    const post = (body, signature) => {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const sign = (secret) =>
        "v1," + createHmac("sha256", Buffer.from(secret.slice("whsec_".length), "base64"))
          .update(`evt_e2e.${timestamp}.${body}`)
          .digest("base64");
      return fetch(hook, {
        method: "POST",
        headers: { "webhook-id": "evt_e2e", "webhook-timestamp": timestamp, "webhook-signature": signature ?? sign(webhookSecret) },
        body,
      });
    };
    const started = JSON.stringify({
      id: "evt_e2e",
      type: "sandbox.started",
      createdAt: new Date().toISOString(),
      orgId: "org_e2e",
      data: { sandbox: { id: created.sandboxId, name: "e2e", metadata: {} }, previousState: "starting", state: "running" },
    });
    const signed = await post(started);
    assert.equal(signed.status, 200, await signed.clone().text());
    assert.deepEqual(await signed.json(), { result: "following" });
    const forged = await post(started, "v1,AAAA");
    assert.equal(forged.status, 401);
    log("webhook route: signed event followed, forged one refused", hook.href);
  } else {
    log("webhook route: skipped (set INSTABOX_WEBHOOK_SECRET here and on the deployment)");
  }

  const run = await client.action(w.run, { ...a, command: "echo hello from $(uname -s); exit 3" });
  assert.equal(run.exitCode, 3, run.stderr);
  assert.equal(run.stdout.trim(), "hello from Linux");
  log("exec, non-zero exit as a result", JSON.stringify(run.stdout.trim()));

  await client.action(w.save, { ...a, path: "notes/todo.txt", content: "ship it ✓\n" });
  assert.equal(await client.action(w.load, { ...a, path: "/data/home/notes/todo.txt" }), "ship it ✓\n");
  const listing = await client.action(w.ls, { ...a, path: "notes" });
  assert.deepEqual(listing.entries.map((e) => e.name), ["todo.txt"]);
  log("write, read, list files");

  const ticks = await client.action(w.startJob, { ...a, command: "for i in 1 2 3; do echo tick $i; sleep 1; done; exit 7" });
  const done = await follow(a, ticks.jobId);
  assert.equal(done.status, "exited");
  assert.equal(done.exitCode, 7);
  assert.equal(done.output, "tick 1\ntick 2\ntick 3\n");
  log("background job followed to its end", `job ${ticks.jobId}`);

  const preview = await client.action(w.preview, a);
  // The link's _token sets a cookie and redirects (for browsers); fetch has no cookie jar, so send it as a header.
  const link = new URL(preview.url);
  const token = link.searchParams.get("_token");
  assert.ok(token, `a private port's link carries its token: ${preview.url}`);
  link.search = "";
  const get = (headers) => fetch(link, { headers, redirect: "manual" }).then((r) => r.status, () => 0);
  let status = 0;
  for (let i = 0; i < 30 && status !== 200; i++) {
    status = await get({ Authorization: `Bearer ${token}` });
    if (status !== 200) await sleep(1_000);
  }
  assert.equal(status, 200, `preview ${link}`);
  const without = await get({});
  assert.equal(without, 401, "a private port refuses a request without its token");
  log("private port: 200 with its token, 401 without", link.origin);

  const desktop = await client.action(w.desktop, a);
  assert.match(desktop.url, /#token=/);
  log("desktop link", `expires ${desktop.expiresAt}`);

  await client.action(w.pause, a);
  await waitFor(a, ["paused"]);
  log("paused");
  await client.action(w.wake, a);
  await waitFor(a, ["ready"]);
  const still = await client.action(w.job, { ...a, jobId: preview.jobId });
  assert.equal(still.status, "running", "a pause keeps running programs");
  assert.equal(await client.action(w.load, { ...a, path: "notes/todo.txt" }), "ship it ✓\n");
  log("resumed: the web server still runs, the file is there");

  const fork = await client.action(w.copy, { ...a, newKey: "b" });
  assert.notEqual(fork.sandboxId, created.sandboxId);
  await waitFor(b, ["ready"]);
  assert.equal(await client.action(w.load, { ...b, path: "notes/todo.txt" }), "ship it ✓\n");
  log("fork has the file", fork.sandboxId);

  await client.action(w.shutdown, b);
  await waitFor(b, ["stopped"]);
  log("fork stopped");
} catch (error) {
  failed = error;
} finally {
  // Clean up also after a failed step, without hiding that step's error.
  const left = [];
  for (const ref of [a, b]) {
    try {
      await client.action(w.destroy, ref);
      if ((await client.query(w.status, ref)) !== null) left.push(ref.key);
    } catch (error) {
      left.push(`${ref.key} (${error.message})`);
    }
  }
  if (left.length) console.error(`NOT DELETED: ${left.join(", ")}`);
  else log("deleted both");
  if (!failed && left.length) failed = new Error(`cleanup left sandboxes: ${left.join(", ")}`);
}
if (failed) throw failed;
console.log("E2E PASSED");
