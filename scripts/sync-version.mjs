// Keeps USER_AGENT in src/component/instabox.ts equal to package.json's version.
//   node scripts/sync-version.mjs           write it (`npm version` runs this through the `version` script)
//   node scripts/sync-version.mjs --check   fail if they differ (CI)
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const file = "src/component/instabox.ts";
const source = readFileSync(file, "utf8");
const pattern = /"instabox-convex\/[^"]*"/;
if (!pattern.test(source)) throw new Error(`No USER_AGENT in ${file}`);
const synced = source.replace(pattern, `"instabox-convex/${version}"`);

if (process.argv.includes("--check")) {
  if (synced !== source) {
    console.error(`USER_AGENT in ${file} is not instabox-convex/${version}: run node scripts/sync-version.mjs`);
    process.exit(1);
  }
} else if (synced !== source) {
  writeFileSync(file, synced);
}
