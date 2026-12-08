/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import { wholeUtf8 } from "./exec.js";
import { fakeInstabox, ID, owner, posts } from "../testing/fakeInstabox.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

describe("instabox component", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("INSTABOX_API_KEY", "ibx_test");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("create is idempotent per key and settles to ready on its own", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);

    const first = await t.action(api.lifecycle.create, { ...owner, options: { template: "agent-browser", env: { A: "1" } } });
    expect(first).toMatchObject({ sandboxId: ID, state: "creating", sandbox: { id: ID, ready: false, templateId: "agent-browser" } });
    const [post] = posts(calls, "/v1/machines");
    expect(post.headers["X-API-Key"]).toBe("ibx_test");
    expect(post.headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(post.body).toEqual({ templateId: "agent-browser", env: { A: "1" }, vault: false });

    // Same key again: no second sandbox, just a refresh.
    await t.action(api.lifecycle.create, owner);
    expect(posts(calls, "/v1/machines")).toHaveLength(1);

    // The settle loop moves the reactive record without the app doing anything.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "ready", sandbox: { state: "running", ready: true, operationId: null } });
  });

  test("calls in a row start one settle loop, not one each", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    await t.action(api.lifecycle.refresh, owner);
    await t.action(api.lifecycle.refresh, owner);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(calls.filter((c) => c.path.startsWith("/v1/operations/"))).toHaveLength(1);
  });

  test("a retry after a lost answer sends the same Idempotency-Key", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    fake.loseNextCreateAnswer();
    await expect(t.action(api.lifecycle.create, owner)).rejects.toThrow(/answer was lost/);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "creating", lastError: expect.stringMatching(/lost/) });

    const retry = { ...owner, options: { template: "universal" } };
    expect(await t.action(api.lifecycle.create, retry)).toMatchObject({ sandboxId: ID });
    const [a, b] = posts(fake.calls, "/v1/machines");
    expect(b.headers["Idempotency-Key"]).toBe(a.headers["Idempotency-Key"]);
    // The same key with another body would be a 409 idempotency_conflict: the retry resends the first request.
    expect(b.body).toEqual(a.body);
  });

  test("a refusal that created nothing lets the next try send other options", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    fake.refuseCreates(403, "template_not_allowed");
    await expect(t.action(api.lifecycle.create, { ...owner, options: { template: "universal" } })).rejects.toThrow(
      /403 template_not_allowed/,
    );
    fake.acceptCreates();
    await t.action(api.lifecycle.create, owner);
    const [a, b] = posts(fake.calls, "/v1/machines");
    expect(b.headers["Idempotency-Key"]).not.toBe(a.headers["Idempotency-Key"]);
    expect(b.body).toEqual({ vault: false });
  });

  test("errors land on the record; the idempotency token never leaves the component", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    fake.box.exists = false;
    await expect(t.action(api.lifecycle.pause, owner)).rejects.toThrow(/404 not_found/);
    const record = await t.query(api.sandboxes.get, owner);
    expect(record?.lastError).toMatch(/404 not_found/);
    expect(record).not.toHaveProperty("token");
    expect(record).not.toHaveProperty("settleAt");
  });

  test("a sandbox deleted elsewhere shows as deleted, and create makes a new one", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    fake.box.exists = false;
    expect(await t.action(api.lifecycle.refresh, owner)).toMatchObject({ state: "deleted" });
    await t.action(api.lifecycle.create, owner);
    const [a, b] = posts(fake.calls, "/v1/machines");
    expect(b.headers["Idempotency-Key"]).not.toBe(a.headers["Idempotency-Key"]);
  });

  test("pause, resume, stop and start follow the sandbox's state", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);
    const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.action(api.lifecycle.create, owner);
    await settle();

    expect(await t.action(api.lifecycle.pause, owner)).toMatchObject({ state: "pausing" });
    await settle();
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "paused" });

    await t.action(api.lifecycle.resume, owner);
    expect(calls.at(-2)).toMatchObject({ method: "POST", path: `/v1/machines/${ID}/resume` });
    await settle();
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "ready" });

    expect(await t.action(api.lifecycle.stop, owner)).toMatchObject({ state: "stopping" });
    await settle();
    await t.action(api.lifecycle.resume, owner);
    expect(calls.at(-2)).toMatchObject({ method: "POST", path: `/v1/machines/${ID}/start` });
    await settle();
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "ready" });

    for (const c of calls.filter((c) => c.method === "POST")) {
      expect(c.headers["Idempotency-Key"]).toBeTruthy();
    }
  });

  test("fork links the copy under its own key", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    expect(await t.action(api.lifecycle.fork, { ...owner, newKey: "copy" })).toMatchObject({
      key: "copy",
      sandboxId: "m_bbbbbbbbbbbbbbbbbbbbbbbbbb",
      state: "ready",
    });
    expect(posts(calls, `/v1/machines/${ID}/fork`)[0].headers["Idempotency-Key"]).toBeTruthy();
  });

  test("destroy confirms the exact ID and forgets the record, also when it is already gone", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    await t.action(api.lifecycle.destroy, owner);
    const del = calls.find((c) => c.method === "DELETE")!;
    expect(del.headers["X-Confirm-Delete"]).toBe(ID);
    expect(del.headers["Idempotency-Key"]).toBeTruthy();
    expect(await t.query(api.sandboxes.get, owner)).toBeNull();
    expect(await t.action(api.lifecycle.destroy, owner)).toBeNull();
  });

  test("destroy during a create deletes the sandbox that create makes", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    fake.beforeNextCreateAnswer(() => t.action(api.lifecycle.destroy, owner));
    await expect(t.action(api.lifecycle.create, owner)).rejects.toThrow(/destroyed while it was being created/);
    // destroy resent the create under the same key to learn the sandbox ID, then deleted that sandbox.
    const [a, b] = posts(fake.calls, "/v1/machines");
    expect(b.headers["Idempotency-Key"]).toBe(a.headers["Idempotency-Key"]);
    expect(b.body).toEqual(a.body);
    expect(fake.calls.filter((c) => c.method === "DELETE").map((c) => c.headers["X-Confirm-Delete"])).toContain(ID);
    expect(fake.box.exists).toBe(false);
    expect(await t.query(api.sandboxes.get, owner)).toBeNull();
  });

  test("a create whose record is gone when the answer comes deletes its sandbox", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    fake.beforeNextCreateAnswer(() =>
      t.run(async (ctx) => {
        for (const record of await ctx.db.query("sandboxes").collect()) await ctx.db.delete(record._id);
      }),
    );
    await expect(t.action(api.lifecycle.create, owner)).rejects.toThrow(/destroyed while it was being created/);
    expect(fake.calls.at(-1)).toMatchObject({ method: "DELETE", path: `/v1/machines/${ID}` });
    expect(fake.calls.at(-1)?.headers["X-Confirm-Delete"]).toBe(ID);
    expect(fake.box.exists).toBe(false);
  });

  test("destroy after a lost create answer finds that sandbox and deletes it", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    fake.loseNextCreateAnswer();
    await expect(t.action(api.lifecycle.create, owner)).rejects.toThrow(/answer was lost/);
    await t.action(api.lifecycle.destroy, owner);
    const [a, b] = posts(fake.calls, "/v1/machines");
    expect(b.headers["Idempotency-Key"]).toBe(a.headers["Idempotency-Key"]);
    expect(fake.calls.at(-1)).toMatchObject({ method: "DELETE", path: `/v1/machines/${ID}` });
    expect(fake.box.exists).toBe(false);
    expect(await t.query(api.sandboxes.get, owner)).toBeNull();
  });

  test("destroy after a refused create sends nothing to instabox", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    fake.refuseCreates(403, "template_not_allowed");
    await expect(t.action(api.lifecycle.create, owner)).rejects.toThrow(/403/);
    await t.action(api.lifecycle.destroy, owner);
    expect(fake.calls).toHaveLength(1);
    expect(await t.query(api.sandboxes.get, owner)).toBeNull();
  });

  test("a failed exec, file or port call throws and leaves lastError alone", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    await expect(t.action(api.files.readFile, { ...owner, path: "missing.txt" })).rejects.toThrow(/404 not_found/);
    await expect(t.action(api.access.unpublishPort, { ...owner, port: 9 })).rejects.toThrow(/404 not_found/);
    expect(fake.calls.at(-1)?.method).toBe("DELETE");
    fake.box.exists = false;
    await expect(t.action(api.exec.exec, { ...owner, command: "true" })).rejects.toThrow(/404 not_found/);
    expect(fake.calls.at(-1)?.path).toBe(`/v1/machines/${ID}/exec`);
    expect(await t.query(api.sandboxes.get, owner)).not.toHaveProperty("lastError");
  });

  test("a failed read after a create leaves the settle loop to follow it", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    fake.failNextMachineRead();
    await expect(t.action(api.lifecycle.create, owner)).rejects.toThrow(/503 unavailable/);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ sandboxId: ID, state: "creating" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const record = await t.query(api.sandboxes.get, owner);
    expect(record).toMatchObject({ state: "ready", sandbox: { ready: true } });
    expect(record).not.toHaveProperty("lastError");
  });

  test("a failed read after pause leaves the settle loop to follow it", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    fake.failNextMachineRead();
    await expect(t.action(api.lifecycle.pause, owner)).rejects.toThrow(/503 unavailable/);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "ready" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "paused" });
  });

  test("resume marks a sandbox deleted elsewhere as deleted", async () => {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    fake.box.exists = false;
    await expect(t.action(api.lifecycle.resume, owner)).rejects.toThrow(/was deleted; create makes a new one/);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "deleted" });
  });

  test("exec returns non-zero exits as results and needs a linked sandbox", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    expect(await t.action(api.exec.exec, { ...owner, command: "echo hi; exit 3", cwd: "/tmp", timeoutSeconds: 5 })).toEqual({
      exitCode: 3,
      stdout: "hi\n",
      stderr: "",
      timedOut: false,
      truncated: false,
      oomKilled: false,
    });
    expect(calls.at(-1)?.body).toEqual({ cmd: "echo hi; exit 3", cwd: "/tmp", timeoutSeconds: 5 });
    expect(calls.at(-1)?.headers["Idempotency-Key"]).toBeUndefined();
    await expect(t.action(api.exec.exec, { ownerId: "user-2", key: "main", command: "id" })).rejects.toThrow(
      /No instabox sandbox/,
    );
  });

  test("background jobs start the CLI's way and are read without splitting a character", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    const job = await t.action(api.exec.spawn, { ...owner, command: "npm run dev" });
    expect(job.pid).toBe(4242);
    expect(job.jobId).toMatch(/^[a-z0-9]{8}$/);
    expect(calls.at(-1)?.body).toMatchObject({ stdin: "npm run dev", historyCommand: "background: npm run dev" });

    // The first read ends inside "é": its first byte is held back for the next read.
    const first = await t.action(api.exec.jobStatus, { ...owner, jobId: job.jobId });
    expect(first).toEqual({ status: "running", exitCode: null, output: "h", nextOffset: 1 });
    const second = await t.action(api.exec.jobStatus, { ...owner, jobId: job.jobId, offset: first.nextOffset });
    expect(second).toEqual({ status: "exited", exitCode: 0, output: "éllo\n", nextOffset: 7 });
    await expect(t.action(api.exec.jobStatus, { ...owner, jobId: "../etc" })).rejects.toThrow(/Not a job ID/);
    expect(await t.action(api.exec.killJob, { ...owner, pid: job.pid })).toBe(false);
  });

  test("wholeUtf8 keeps a character cut at the end for later", () => {
    const e = new TextEncoder();
    expect(wholeUtf8(e.encode("abc"))).toBe(3);
    expect(wholeUtf8(e.encode("hé"))).toBe(3);
    expect(wholeUtf8(e.encode("hé").subarray(0, 2))).toBe(1);
    expect(wholeUtf8(e.encode("a😀").subarray(0, 3))).toBe(1);
    expect(wholeUtf8(new Uint8Array())).toBe(0);
  });

  test("files resolve relative paths under /data/home and refuse binary as text", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    expect(await t.action(api.files.readFile, { ...owner, path: "notes.txt" })).toBe("ship it\n");
    await expect(t.action(api.files.readFile, { ...owner, path: "logo.png" })).rejects.toThrow(/not UTF-8/);
    expect(await t.action(api.files.readFile, { ...owner, path: "/data/home/logo.png", encoding: "base64" })).toBe("//4A");
    // No Content-Length: the read stops once it passes 4 MiB.
    await expect(t.action(api.files.readFile, { ...owner, path: "big.bin", encoding: "base64" })).rejects.toThrow(
      /over 4194304 bytes/,
    );

    expect(await t.action(api.files.writeFile, { ...owner, path: "./app/a.txt", content: "AQID", encoding: "base64" })).toEqual({
      path: "/data/home/app/a.txt",
      size: 3,
    });
    const put = calls.at(-1)!;
    expect(put.query.get("parents")).toBe("true");
    expect(put.headers["Content-Type"]).toBe("application/octet-stream");

    expect(await t.action(api.files.listFiles, { ...owner })).toMatchObject({
      path: "/data/home",
      entries: [{ name: "app", path: "/data/home/app", type: "dir" }],
      truncated: false,
    });
  });

  test("ports and the desktop link", async () => {
    const { calls } = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    expect(await t.action(api.access.publishPort, { ...owner, port: 8000 })).toEqual({
      port: 8000,
      url: "https://8000-box.instabox.dev",
      access: "public",
    });
    expect(await t.action(api.access.publishPort, { ...owner, port: 8000, access: "private", rotateToken: true })).toEqual({
      port: 8000,
      url: "https://8000-box.instabox.dev",
      access: "private",
      tokenUrl: "https://8000-box.instabox.dev/?_token=ibp_t",
    });
    expect(calls.at(-1)?.body).toEqual({ port: 8000, access: "private", rotateToken: true });
    await expect(t.action(api.access.unpublishPort, { ...owner, port: 8000.5 })).rejects.toThrow(/Not a port/);
    expect(await t.action(api.access.desktopLink, { ...owner })).toMatchObject({ url: expect.stringContaining("#token=") });
    // The desktop is started first: a link to a stopped one only shows "Connecting...".
    expect(calls.slice(-2).map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST /v1/machines/${ID}/desktop`,
      `POST /v1/machines/${ID}/desktop/stream`,
    ]);
    expect(calls.at(-2)?.body).toEqual({ action: "start" });
    expect(calls.at(-1)?.body).toEqual({ viewOnly: true });
  });

  test("a desktop that cannot start is an error with instabox's hint, and no link is made", async () => {
    const { calls, box } = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    box.desktopInstalled = false;
    await expect(t.action(api.access.desktopLink, owner)).rejects.toThrow(/did not start\. The desktop is not installed/);
    expect(calls.some((call) => call.path.endsWith("/desktop/stream"))).toBe(false);
  });
});
