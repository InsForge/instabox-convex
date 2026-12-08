#!/usr/bin/env node
// The version the next publish gets, from package.json, what the registry already has, and the commit being
// published. The same rules as the instabox CLI's npm/scripts/next-version.mjs (InsForge/instabox).
//
//   node scripts/next-version.mjs            # prints version=X, tag=latest|next, exists=true|false, fromCommit=…
//
// package.json names a line, `major.minor.patch`: CI publishes that version if the registry does not have it yet,
// else the line's highest published patch plus one. So a merge that changes the package ships as 0.2.0, 0.2.1,
// 0.2.2 … without anyone editing package.json, and editing it to 0.3.0 starts a new line. Versions only go up: a
// line below the highest published stable version is refused (a reverted package.json must not move `latest`
// back). A prerelease version (0.3.0-rc.1) is published exactly as written, under the `next` dist-tag, and once.
//
// A commit is published once: npm records the commit of every version (gitHead), so when a version built from
// HEAD is already on the registry (a rerun after the publish succeeded but the tag failed), that version is
// reported with exists=true and nothing is published again; the workflow then only makes the tag.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RELEASE = /^(\d+)\.(\d+)\.(\d+)$/;
const PRERELEASE = /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/;

const parse = (v) => {
  const m = v.match(RELEASE);
  return m && m.slice(1, 4).map(Number);
};
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * base: package.json's version. published: {version: gitHead} of every version on the registry (gitHead may be
 * undefined), or a list of versions. head: the commit being published ("" to skip the commit check).
 */
export function nextVersion(base, published, head = "") {
  const versions = Array.isArray(published) ? published : Object.keys(published);
  const heads = Array.isArray(published) ? {} : published;
  if (head) {
    const mine = versions.filter((v) => heads[v] === head);
    if (mine.length) {
      // Already published from this commit: the highest stable one, else a prerelease.
      const stable = mine.filter(parse).sort((a, b) => cmp(parse(b), parse(a)));
      const v = stable[0] || mine[0];
      return { version: v, tag: PRERELEASE.test(v) ? "next" : "latest", exists: true, fromCommit: true };
    }
  }
  if (PRERELEASE.test(base)) return { version: base, tag: "next", exists: versions.includes(base), fromCommit: false };
  const b = parse(base);
  if (!b) throw new Error(`package.json version ${JSON.stringify(base)} is not major.minor.patch`);
  const [major, minor, patch] = b;
  let top = -1;
  let highest = null;
  for (const v of versions) {
    const p = parse(v);
    if (!p) continue;
    if (!highest || cmp(p, highest) > 0) highest = p;
    if (p[0] === major && p[1] === minor) top = Math.max(top, p[2]);
  }
  if (highest && (highest[0] > major || (highest[0] === major && highest[1] > minor))) {
    throw new Error(
      `package.json names line ${major}.${minor} but ${highest.join(".")} is published: versions only go up; ` +
        `set package.json to ${highest[0]}.${highest[1]}.0 or higher`,
    );
  }
  const next = Math.max(patch, top + 1);
  return { version: `${major}.${minor}.${next}`, tag: "latest", exists: false, fromCommit: false };
}

/** {version: gitHead} of every version of `name` on the registry; {} for a package not there yet. */
export async function publishedVersions(name, { fetch = globalThis.fetch, registry } = {}) {
  registry ??= execFileSync("npm", ["config", "get", "registry"], { encoding: "utf8" }).trim();
  const url = `${registry.replace(/\/$/, "")}/${name.replaceAll("/", "%2f")}`;
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) return {};
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const doc = await res.json();
  const result = {};
  for (const [v, m] of Object.entries(doc.versions || {})) {
    result[v] = m && typeof m.gitHead === "string" ? m.gitHead : undefined;
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const head = process.env.GITHUB_SHA || "";
  const r = nextVersion(pkg.version, await publishedVersions(pkg.name), head);
  console.log(`version=${r.version}\ntag=${r.tag}\nexists=${r.exists}\nfromCommit=${r.fromCommit}`);
}
