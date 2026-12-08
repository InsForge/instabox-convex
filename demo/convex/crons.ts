import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("delete expired demo sandboxes", { minutes: 1 }, internal.slots.sweep, {});
export default crons;
