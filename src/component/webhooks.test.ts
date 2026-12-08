/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeInstabox, ID, owner } from "../testing/fakeInstabox.js";
import { api, internal } from "./_generated/api.js";
import schema from "./schema.js";
import { checkWebhook, signWebhook } from "./webhooks.js";

const modules = import.meta.glob("./**/*.ts");
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
type T = ReturnType<typeof convexTest>;

/** An instabox event, as its docs show it. */
const event = (type: string, state: string, sandboxId = ID) => ({
  id: "evt_1",
  type,
  createdAt: "2026-12-08T20:00:00Z",
  orgId: "org_1",
  data: { sandbox: { id: sandboxId, name: "box-1234abcd", metadata: {} }, previousState: "suspending", state },
});

/** POST a delivery the way instabox does: Standard Webhooks headers over the raw body. */
async function deliver(t: T, body: unknown, { secret = SECRET, at = Math.floor(Date.now() / 1000) } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const timestamp = String(at);
  return await t.fetch("/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": "evt_1",
      "webhook-timestamp": timestamp,
      "webhook-signature": await signWebhook(secret, "evt_1", timestamp, raw),
    },
    body: raw,
  });
}

describe("signatures", () => {
  // Svix's published example: Standard Webhooks, the scheme instabox signs with (pkg/instaboxapi/webhooks.go).
  const id = "msg_p5jXN8AQM9LWM0D4loKWxJek";
  const at = 1614265330;
  const body = '{"test": 2432232314}';
  const good = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";
  const headers = (signature: string, timestamp = String(at)) =>
    new Headers({ "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": signature });

  test("match the published test vector", async () => {
    expect(await signWebhook(SECRET, id, String(at), body)).toBe(good);
    expect(await checkWebhook(SECRET, headers(good), body, at)).toBeNull();
  });

  test("any one signature in the header is enough (after a rotation there are two)", async () => {
    expect(await checkWebhook(SECRET, headers(`v1,AAAA ${good}`), body, at)).toBeNull();
    expect(await checkWebhook(SECRET, headers(`v1,!!notbase64 ${good}`), body, at)).toBeNull();
  });

  test("a changed body, an old timestamp, a missing header or a bad secret fails", async () => {
    expect(await checkWebhook(SECRET, headers(good), '{"test": 1}', at)).toMatch(/no webhook-signature matches/);
    expect(await checkWebhook(SECRET, headers(good), body, at + 301)).toMatch(/more than 5 minutes/);
    expect(await checkWebhook(SECRET, headers(good, "soon"), body, at)).toMatch(/more than 5 minutes/);
    expect(await checkWebhook(SECRET, new Headers({ "webhook-id": id }), body, at)).toMatch(/missing/);
    expect(await checkWebhook("whsec_", headers(good), body, at)).toMatch(/not a whsec_ secret/);
    expect(await checkWebhook("whsec_bm90IHRoZSBrZXk=", headers(good), body, at)).toMatch(/no webhook-signature/);
  });
});

describe("the webhook route", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("INSTABOX_API_KEY", "ibx_test");
    vi.stubEnv("INSTABOX_WEBHOOK_SECRET", SECRET);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function readySandbox() {
    const fake = fakeInstabox();
    const t = convexTest(schema, modules);
    await t.action(api.lifecycle.create, owner);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "ready" });
    return { ...fake, t };
  }

  test("an idle pause the cache missed shows once its event arrives", async () => {
    const { t, box } = await readySandbox();
    box.state = "suspended"; // instabox paused it for idle time; nothing told the component.
    box.ready = false;
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "ready" });

    const res = await deliver(t, event("sandbox.suspended", "suspended"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "following" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "paused", sandbox: { state: "suspended" } });
  });

  test("the live state wins over the event's, so a late or repeated delivery changes nothing", async () => {
    const { t } = await readySandbox();
    // An old "suspended" event arrives after the sandbox is running again.
    expect(await (await deliver(t, event("sandbox.suspended", "suspended"))).json()).toEqual({ result: "following" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "ready" });
  });

  test("a sandbox deleted outside the component shows as deleted", async () => {
    const { t, box } = await readySandbox();
    box.exists = false;
    await deliver(t, event("sandbox.deleted", "deleted"));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "deleted" });
  });

  test("a failed read is left to the settle loop, which retries", async () => {
    const { t, box, failNextMachineRead } = await readySandbox();
    box.state = "suspended";
    box.ready = false;
    failNextMachineRead();
    await deliver(t, event("sandbox.suspended", "suspended"));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.sandboxes.get, owner)).toMatchObject({ state: "paused" });
  });

  describe("a record reset while the read waits for instabox (create found the sandbox gone)", () => {
    async function resetDuringRead() {
      const ready = await readySandbox();
      const { t } = ready;
      const record = (await t.run(async (ctx) => await ctx.db.query("sandboxes").first()))!;
      ready.beforeNextMachineAnswer(() =>
        t.mutation(internal.sandboxes.reset, { id: record._id, from: record.token, token: "next-create" }),
      );
      return { ...ready, id: record._id };
    }

    test("a late 404 does not mark the new create deleted", async () => {
      const { t, box, id } = await resetDuringRead();
      box.exists = false;
      await t.action(internal.lifecycle.observe, { id });
      expect(await t.run(async (ctx) => await ctx.db.get(id))).toMatchObject({ state: "creating", token: "next-create" });
    });

    test("a late answer does not link the old sandbox to the record again", async () => {
      const { t, id } = await resetDuringRead();
      await t.action(internal.lifecycle.observe, { id });
      const record = await t.run(async (ctx) => await ctx.db.get(id));
      expect(record).toMatchObject({ state: "creating", token: "next-create" });
      expect(record?.sandboxId).toBeUndefined();
    });
  });

  test("other sandboxes, snapshot events and test sends are answered and ignored", async () => {
    const { t, calls } = await readySandbox();
    const before = calls.length;
    const answer = async (body: unknown) => (await deliver(t, body)).json();
    expect(await answer(event("sandbox.started", "running", "m_someoneelse0000000000000"))).toEqual({ result: "ignored" });
    expect(await answer({ ...event("snapshot.created", "ready"), data: { snapshot: { id: "sn_1" } } })).toEqual({
      result: "ignored",
    });
    expect(await answer({ id: "evt_2", type: "webhook.test", data: {} })).toEqual({ result: "test" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(calls.length).toBe(before); // Nothing was read from instabox.
  });

  test("refuses unsigned or forged requests, bad JSON, and every request while no secret is set", async () => {
    const { t } = await readySandbox();
    const body = JSON.stringify(event("sandbox.suspended", "suspended"));
    expect((await t.fetch("/webhook", { method: "POST", body })).status).toBe(401);
    expect((await deliver(t, body, { secret: "whsec_bm90IHRoZSBrZXk=" })).status).toBe(401);
    expect((await deliver(t, body, { at: Math.floor(Date.now() / 1000) - 600 })).status).toBe(401);
    expect((await deliver(t, "{not json")).status).toBe(400);
    expect((await deliver(t, { data: {} })).status).toBe(400);

    vi.stubEnv("INSTABOX_WEBHOOK_SECRET", undefined);
    const unset = await deliver(t, body);
    expect(unset.status).toBe(500);
    expect(await unset.json()).toEqual({ error: expect.stringMatching(/INSTABOX_WEBHOOK_SECRET/) });
  });
});
