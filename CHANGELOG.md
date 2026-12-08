# Changelog

## Unreleased

- Add AI agent tools. `createAgentTools` from `@instabox-sh/convex/agent` works with Convex Agent and gives each
  thread its own sandbox. `createAiSdkTools` from `@instabox-sh/convex/ai` works with the Vercel AI SDK.
- The tools are `runCommand`, `startJob`, `readJob`, `readFile`, `writeFile`, `listFiles` and `publishPort`.
  Before each call, the sandbox is created, resumed or waited for until it is ready.
- `@convex-dev/agent` and `ai` are optional peer dependencies.

## 0.1.0

- First release. Create, refresh, pause, resume, stop, fork and destroy sandboxes. `create` is retry-safe, with
  one sandbox per `(ownerId, key)`.
- Run commands and background jobs, read and write files, publish ports, and get a desktop link.
- Each sandbox has a reactive record. A settle loop follows each change, so the record stays live.
