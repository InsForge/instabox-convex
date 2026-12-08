import { defineComponent } from "convex/server";
import { v } from "convex/values";

export default defineComponent("instabox", {
  env: {
    INSTABOX_API_KEY: v.string(),
    INSTABOX_API_URL: v.optional(v.string()),
    // The signing secret (whsec_...) of an instabox webhook endpoint pointed at this component's /webhook route.
    // Optional: webhooks are opt-in, and the route refuses every request while it is unset.
    INSTABOX_WEBHOOK_SECRET: v.optional(v.string()),
  },
});
