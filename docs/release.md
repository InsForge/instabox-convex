# Releasing `@instabox-sh/convex`

`.github/workflows/release.yml` publishes from main with no human step, the way the instabox CLI is published.
Each push to main that changes what the package ships since the last `v*` tag publishes the next version,
tags its commit `v<version>`, and makes a GitHub release for it. What the package ships: `src` without tests and the test fake,
`package.json`, the TypeScript configs, the release scripts and the workflow.

The workflow has four jobs, so each credential is in one job that runs only what it needs. `build` tests, builds
and packs with no credential. `publish` checks the tarball's sha256 and runs `npm publish` on it, with npm
trusted publishing (no npm token) and provenance. `tag` makes the tag and the GitHub release. Nobody publishes from a computer.

## Versions

`package.json` names a line. The first publish on a line is that version. Each later merge ships the next patch:
0.2.0, 0.2.1, 0.2.2 … (`scripts/next-version.mjs`). The repository keeps the line's version; each published
package has its own version, and USER_AGENT to match.

- To start a new line, in a pull request: `npm version 0.3.0 --no-git-tag-version` (its `version` script sets
  USER_AGENT to match).
- A prerelease (`0.3.0-rc.1`) is published as written, under the `next` dist-tag.
- In the pull request that makes a change, add one line for it to `CHANGELOG.md`, under `## Unreleased` and then
  `### Features` or `### Bug Fixes`. End the line with the PR link. After the release, change `Unreleased` to
  the version heading: `## [0.3.0](https://github.com/InsForge/instabox-convex/compare/v0.2.0...v0.3.0) (date)`,
  with the date in PST, and add the merge commit after each PR link.
- A README-only change waits for the next release. To publish one now, run the workflow by hand with `force`
  (Actions → npm release → Run workflow).

## Before merging a change to how the component talks to instabox

CI runs the unit tests, not real sandboxes. Run the end-to-end test on the pull request's branch:

```sh
npm ci
# Real sandboxes on your instabox account (a few minutes, all deleted at the end):
CONVEX_AGENT_MODE=anonymous npx convex init        # first time only
npx convex env set INSTABOX_API_KEY ibk_...        # first time only
npx convex env set INSTABOX_WEBHOOK_SECRET whsec_... # first time only; the same value in .env tests the webhook route
npx convex dev                                     # keep it running; in a second terminal:
npm run e2e                                        # then stop `convex dev` with Ctrl-C
```

## One-time setup

1. GitHub, Settings → Environments → New environment `npm`. Under "Deployment branches and tags", choose
   "Selected branches and tags" and add `main`.
2. npmjs.com, the package's Settings → Trusted publishing → GitHub Actions: organization `InsForge`, repository
   `instabox-convex`, workflow filename `release.yml`, environment `npm`.
3. After the first publish works: Publishing access → "Require two-factor authentication and disallow tokens",
   so only the workflow can publish.

0.1.0 was published by hand, and its tag `v0.1.0` and release were made by hand.

## When a run fails

- `build` failed: fix it in a pull request. The merge publishes.
- `publish` failed (for example, trusted publishing is not set up yet): fix the cause, then re-run the failed
  jobs.
- `tag` failed after the publish: re-run. The run finds the version npm already has from this commit (npm
  records the commit) and only makes the tag and the release.

## The Convex directory

Then list it in the Convex directory: run the preflight at https://www.convex.dev/components/submit/check and
submit at https://www.convex.dev/components/submit (public repo + npm package required). Category: Sandboxes.

| Directory field | Value |
|---|---|
| npm package | `@instabox-sh/convex` |
| Repository | https://github.com/InsForge/instabox-convex |
| Category | Sandboxes |
| Thumbnail (1536x864) | [`docs/convex-directory-thumbnail.png`](convex-directory-thumbnail.png) |
| Logo (1:1 SVG) | [`docs/convex-directory-logo.svg`](convex-directory-logo.svg) (square dark tile, legible on Convex's light cards; do not use `demo/public/instabox-logo.svg`, which is white on transparent for the dark demo header) |
| Short description | Give every user, job or agent in your Convex app its own instabox sandbox, a cloud Linux machine that pauses when idle. Run commands, move files and open ports from Convex actions, and follow each sandbox's state in a reactive Convex table. |

The directory page shows the part of `README.md` between the
`<!-- START: Include on https://convex.dev/components -->` and `<!-- END: ... -->` comments (the convention of
Convex's component template). Keep install and usage inside them, and development notes after.

The other entries in the category (Daytona, E2B, Boat, Freestyle, boxd, Tenki, Orgo) were each submitted by
their vendor.
