// End-to-end: the example app, on a real Convex deployment, driving real instabox sandboxes.
//   npx convex env set INSTABOX_API_KEY ibx_...   (once)
//   npx convex dev --once && npm run e2e
// Every sandbox it makes is deleted at the end, also when a step fails.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

const url = process.env.CONVEX_URL ?? readFileSync(".env.local", "utf8").match(/^CONVEX_URL=(.*)$/m)?.[1];
if (!url) throw new Error("CONVEX_URL is not set (run `npx convex dev --once` first)");

const client = new ConvexHttpClient(url);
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
async function follow(ref, jobId) {
  let offset = 0;
  let output = "";
  for (;;) {
    const r = await client.action(w.job, { ...ref, jobId, offset, waitSeconds: 10 });
    output += r.output;
    offset = r.nextOffset;
    if (r.status !== "running") return { ...r, output };
  }
}

try {
  const created = await client.action(w.start, a);
  log("create", `${created.sandboxId} ${created.state}`);
  const again = await client.action(w.start, a);
  assert.equal(again.sandboxId, created.sandboxId, "create is idempotent per key");
  log("create again: same sandbox");

  const ready = await waitFor(a, ["ready"]);
  assert.equal(ready.sandbox.ready, true);
  log("ready (seen through the reactive query)", ready.sandbox.templateId ?? "");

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
  let status = 0;
  for (let i = 0; i < 30 && status !== 200; i++) {
    status = await fetch(preview.url).then((r) => r.status, () => 0);
    if (status !== 200) await sleep(1_000);
  }
  assert.equal(status, 200, `preview ${preview.url}`);
  log("public port serves 200", preview.url);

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
} finally {
  for (const ref of [a, b]) {
    await client.action(w.destroy, ref).catch((e) => console.error(`destroy ${ref.key}:`, e.message));
  }
  assert.equal(await client.query(w.status, a), null);
  assert.equal(await client.query(w.status, b), null);
  log("deleted both");
}
console.log("E2E PASSED");
