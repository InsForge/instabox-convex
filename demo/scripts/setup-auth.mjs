// Give the deployment the keys Convex Auth signs sessions with, and the site URL. Run once per deployment,
// with `npx convex dev` running:  npm run setup:auth
// For production:                   npm run setup:auth -- --prod https://your-site.example
// The keys go straight to `npx convex env set`; nothing is printed or written to disk.
import { execFileSync } from "node:child_process";
import { exportJWK, exportPKCS8, generateKeyPair } from "jose";

const args = process.argv.slice(2);
const prod = args.includes("--prod");
const siteUrl = args.find((arg) => !arg.startsWith("--")) ?? "http://localhost:5173";
const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
const privatePem = (await exportPKCS8(privateKey)).trimEnd().replace(/\n/g, " ");
const jwks = JSON.stringify({ keys: [{ use: "sig", ...(await exportJWK(publicKey)) }] });

const set = (name, value) => {
  // `--` so a value that starts with "-----BEGIN" is not read as an option.
  execFileSync("npx", ["convex", "env", "set", ...(prod ? ["--prod"] : []), name, "--", value], { stdio: ["ignore", "ignore", "inherit"] });
  console.log(`set ${name}`);
};
set("JWT_PRIVATE_KEY", privatePem);
set("JWKS", jwks);
set("SITE_URL", siteUrl);
