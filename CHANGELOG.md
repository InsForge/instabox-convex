# Changelog

## Unreleased

- Add AI agent tools. `createAgentTools` from `@instabox-sh/convex/agent` works with Convex Agent and gives each
  thread its own sandbox. `createAiSdkTools` from `@instabox-sh/convex/ai` works with the Vercel AI SDK.
- The tools are `runCommand`, `startJob`, `readJob`, `readFile`, `writeFile`, `listFiles` and `publishPort`.
  Before each call, the sandbox is created, resumed or waited for until it is ready.
- `@convex-dev/agent` and `ai` are optional peer dependencies.
- Add webhooks. The component's `/webhook` HTTP route (mount it with `httpPrefix`) takes instabox webhook
  deliveries and checks their signature with `INSTABOX_WEBHOOK_SECRET`. Each event makes the component read the
  sandbox again, so idle pauses and changes made outside the component show in the record as they happen.
- `desktopLink` starts the sandbox's desktop before it makes the link. Before, a link to a desktop that was not
  running only showed "Connecting...". When instabox has nothing to start (the template has no desktop), it
  throws with instabox's hint and makes no link.

## 0.1.0

- First release: create (retry-safe per `(ownerId, key)`), refresh, pause, resume, stop, fork, destroy;
  exec, background jobs, files, public ports and a desktop link. A settle loop keeps the reactive record live.
