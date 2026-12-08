# Releasing `@instabox-sh/convex`

Publish from a maintainer's computer, never from an agent.

```sh
git checkout main && git pull --ff-only
npm ci
npm test
# Real sandboxes on your instabox account (a few minutes, all deleted at the end):
CONVEX_AGENT_MODE=anonymous npx convex init        # first time only
npx convex env set INSTABOX_API_KEY ibk_...        # first time only
npx convex env set INSTABOX_WEBHOOK_SECRET whsec_... # first time only; the same value in .env tests the webhook route
npx convex dev                                     # keep it running; in a second terminal:
npm run e2e                                        # then stop `convex dev` with Ctrl-C
npm run build && npm pack --dry-run
npm version patch                                  # its `version` script sets USER_AGENT in the same commit
npm publish --access public
git push --follow-tags
```

Then list it in the Convex directory: run the preflight at https://www.convex.dev/components/submit/check and
submit at https://www.convex.dev/components/submit (public repo + npm package required). Category: Sandboxes.

| Directory field | Value |
|---|---|
| npm package | `@instabox-sh/convex` |
| Repository | https://github.com/InsForge/instabox-convex |
| Category | Sandboxes |
| Thumbnail (1536x864) | [`docs/convex-directory-thumbnail.png`](convex-directory-thumbnail.png) |
| Short description | Give every user, job or agent in your Convex app its own instabox sandbox, a cloud Linux machine that pauses when idle. Run commands, move files and open ports from Convex actions, and follow each sandbox's state in a reactive Convex table. |

The directory page shows the part of `README.md` between the
`<!-- START: Include on https://convex.dev/components -->` and `<!-- END: ... -->` comments (the convention of
Convex's component template). Keep install and usage inside them, and development notes after.

The other entries in the category (Daytona, E2B, Boat, Freestyle, boxd, Tenki, Orgo) were each submitted by
their vendor.
