import { httpRouter } from "convex/server";
import { internal } from "./_generated/api.js";
import { env, httpAction } from "./_generated/server.js";
import { checkWebhook } from "./webhooks.js";

const http = httpRouter();

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * instabox webhook deliveries. The app mounts this under its `httpPrefix`: `httpPrefix: "/instabox/"` serves
 * https://<deployment>.convex.site/instabox/webhook. It answers at once (instabox waits 10 s) and schedules the
 * read the event asks for.
 */
http.route({
  path: "/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = env.INSTABOX_WEBHOOK_SECRET;
    if (!secret) {
      // Refuse rather than trust unsigned requests. instabox retries a 5xx, so events wait for the secret.
      return json(500, { error: "INSTABOX_WEBHOOK_SECRET is not passed down to the instabox component" });
    }
    // Check the raw body: JSON parsed and written again would not match the signature.
    const body = await request.text();
    const failure = await checkWebhook(secret, request.headers, body);
    if (failure) return json(401, { error: failure });

    let event: { type?: unknown; data?: { sandbox?: { id?: unknown } } } | null;
    try {
      event = JSON.parse(body);
    } catch {
      return json(400, { error: "the body is not JSON" });
    }
    if (typeof event?.type !== "string") return json(400, { error: "the event has no type" });
    if (event.type === "webhook.test") return json(200, { result: "test" });
    const sandboxId = event.data?.sandbox?.id;
    // Snapshot events, and events with no sandbox, are answered so that instabox does not retry them.
    if (!event.type.startsWith("sandbox.") || typeof sandboxId !== "string" || sandboxId === "") {
      return json(200, { result: "ignored" });
    }
    const result = await ctx.runMutation(internal.webhooks.nudge, { sandboxId });
    return json(200, { result });
  }),
});

export default http;
