import { defineApp } from "convex/server";
import { v } from "convex/values";
import instabox from "@instabox-sh/convex/convex.config.js";

const app = defineApp({
  env: {
    INSTABOX_API_KEY: v.string(),
    // Optional: the signing secret of an instabox webhook endpoint (see "Webhooks" in the README).
    INSTABOX_WEBHOOK_SECRET: v.optional(v.string()),
  },
});
app.use(instabox, {
  // Serves the component's webhook route at https://<deployment>.convex.site/instabox/webhook.
  httpPrefix: "/instabox/",
  env: {
    INSTABOX_API_KEY: app.env.INSTABOX_API_KEY,
    INSTABOX_WEBHOOK_SECRET: app.env.INSTABOX_WEBHOOK_SECRET,
  },
});
export default app;
