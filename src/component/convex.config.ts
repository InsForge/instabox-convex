import { defineComponent } from "convex/server";
import { v } from "convex/values";

export default defineComponent("instabox", {
  env: {
    INSTABOX_API_KEY: v.string(),
    INSTABOX_API_URL: v.optional(v.string()),
  },
});
