import { defineApp } from "convex/server";
import { v } from "convex/values";
import instabox from "@instabox-sh/convex/convex.config.js";

const app = defineApp({ env: { INSTABOX_API_KEY: v.string() } });
app.use(instabox, { env: { INSTABOX_API_KEY: app.env.INSTABOX_API_KEY } });
export default app;
