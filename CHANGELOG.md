# Changelog

## Unreleased

- AI agent tools: `@instabox-sh/convex/agent` (`createAgentTools`, for Convex Agent; one sandbox per thread) and
  `@instabox-sh/convex/ai` (`createAiSdkTools`, for the Vercel AI SDK). Tools: runCommand, startJob, readJob,
  readFile, writeFile, listFiles, publishPort. Each call creates, resumes or waits for the sandbox first.
  `@convex-dev/agent` and `ai` are optional peer dependencies.
- `desktopLink` starts the sandbox's desktop before it makes the link. Before, a link to a desktop that was not
  running only showed "Connecting...". When instabox has nothing to start (the desktop is not installed), it
  throws with instabox's hint and makes no link.

## 0.1.0

- First release: create (retry-safe per `(ownerId, key)`), refresh, pause, resume, stop, fork, destroy;
  exec, background jobs, files, public ports and a desktop link. A settle loop keeps the reactive record live.
