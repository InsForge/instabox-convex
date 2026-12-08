# instabox Convex component

Give every user, job or agent in your Convex app its own [instabox](https://instabox.sh) sandbox: a cloud
Linux machine (Firecracker microVM, 4 vCPUs, 8 GiB, root, Docker, a desktop with a browser) that pauses when
idle and resumes where it left off.

- **Reactive.** Sandbox state lives in a Convex table. `useQuery` shows `creating` → `starting` → `ready`
  live; the component follows every change itself.
- **Retry-safe.** One sandbox per `(ownerId, key)`. A retried `create` or `fork` returns the same sandbox and
  never makes a second one (instabox idempotency keys). `destroy` also deletes a sandbox whose `create` is
  still running or lost its answer.
- **Your key stays server-side.** `INSTABOX_API_KEY` is a component env var; it never reaches your app code or
  the browser.
- **What an agent product needs:** exec, background jobs with no time limit, files, public HTTPS ports, a live
  desktop link you can put in an iframe, pause, resume, stop and fork.
- **AI agent tools.** Give a model its own sandbox in one line, for
  [Convex Agent](https://www.convex.dev/components/agent) or the [Vercel AI SDK](https://ai-sdk.dev).

## Install

```sh
npm install @instabox-sh/convex
```

```ts
// convex/convex.config.ts
import { defineApp } from "convex/server";
import { v } from "convex/values";
import instabox from "@instabox-sh/convex/convex.config.js";

const app = defineApp({ env: { INSTABOX_API_KEY: v.string() } });
app.use(instabox, { env: { INSTABOX_API_KEY: app.env.INSTABOX_API_KEY } });
export default app;
```

Create the key on **API keys** in the [dashboard](https://dashboard.instabox.sh). It needs `machines:read`,
`machines:write` and `machines:delete`. Add `images:read` to start sandboxes from snapshots.

```sh
npx convex env set INSTABOX_API_KEY ibk_...
```

## Use

```ts
// convex/workspace.ts
import { Instabox } from "@instabox-sh/convex";
import { components } from "./_generated/api";
import { action, query } from "./_generated/server";
import { v } from "convex/values";

const instabox = new Instabox(components.instabox);

async function owner(ctx: { auth: { getUserIdentity(): Promise<{ tokenIdentifier: string } | null> } }) {
  const user = await ctx.auth.getUserIdentity();
  if (!user) throw new Error("Not signed in");
  return user.tokenIdentifier; // unique across sign-in providers; `subject` alone is not
}

export const status = query({
  args: {},
  handler: async (ctx) => instabox.get(ctx, { ownerId: await owner(ctx), key: "workspace" }),
});

export const start = action({
  args: {},
  handler: async (ctx) =>
    instabox.create(ctx, {
      ownerId: await owner(ctx),
      key: "workspace",
      options: { autoSuspendAfterSeconds: 600 },
    }),
});

export const run = action({
  args: { command: v.string() },
  handler: async (ctx, { command }) =>
    instabox.exec(ctx, { ownerId: await owner(ctx), key: "workspace", command }),
});
```

```tsx
const sandbox = useQuery(api.workspace.status); // live: creating -> starting -> ready
```

Always derive `ownerId` from `ctx.auth`, never from client arguments. The component has no auth of its own.

## API

Every call names a sandbox by `{ ownerId, key }`, except `list`, which takes `{ ownerId, limit? }`.

| Method | What it does |
|---|---|
| `get` | Reactive read of one cached record (query). |
| `list({ limit? })` | Reactive read of an owner's cached records (query): 100 by default, at most 500. |
| `create({ options })` | Create, or return the existing sandbox for this key. Until a create gets its answer, a retry resends the first create's options. Options: `name`, `template` (default `agent-browser`), `snapshotId`, `env`, `metadata`, `autoSuspendAfterSeconds`, `archiveSeconds`, `deleteAfterSeconds`, `maxRunMinutes`, `vault`, `vcpus` + `memMiB`. |
| `refresh` | Pull the live state from instabox, e.g. after an idle pause. |
| `pause` | Keep memory and running programs; stop paying for compute. |
| `resume` | Run a paused or stopped sandbox again. One deleted outside the component is marked `deleted`, and the call throws. |
| `stop({ discardMemory? })` | Shut down; files are kept, programs end. |
| `fork({ newKey, options? })` | Copy the sandbox's disks into a new sandbox under `newKey`. |
| `destroy` | Permanently delete the sandbox (its snapshots are kept) and forget the record. A create that is still running, or that lost its answer, is found and its sandbox deleted too. |
| `exec({ command, cwd?, env?, timeoutSeconds?, stdin? })` | Run with `bash -lc` and wait, up to 600 s (instabox refuses a longer `timeoutSeconds`). A non-zero exit is a result, not an error. |
| `spawn({ command })` → `jobStatus({ jobId, offset?, waitSeconds? })`, `killJob({ pid })` | A background command with no time limit (dev server, long build, agent run) and its output. The instabox CLI sees the same jobs: `instabox jobs logs <sandbox> <jobId>`. |
| `readFile({ path, encoding? })` | `utf8` (default) or `base64`. A file over 4 MiB throws; read larger files with the instabox SDK or CLI. |
| `writeFile({ path, content, encoding?, mode? })` | `content` is `utf8` (default) or `base64`. Missing parent directories are made. |
| `listFiles({ path? })` | List a directory (default HOME). |
| `publishPort({ port, access?, rotateToken? })`, `unpublishPort({ port })` | An HTTPS URL for a port. `public` (default), or `private`: `tokenUrl` is the link to share, returned when the token is made or rotated (`rotateToken`). |
| `desktopLink({ viewOnly?, ttlSeconds? })` | A short-lived link to watch (or use) the sandbox's desktop. Open it or put it in an iframe; no sign-in needed. It starts the desktop first. |

A file path is absolute, or relative to HOME (`/data/home`).

The record's `state` is one of `creating`, `starting`, `ready`, `pausing`, `paused`, `stopping`, `stopped`,
`deleting`, `deleted` and `error`. Exec, files and ports work in `ready`. The cached `sandbox` carries
instabox's own fields: `id` (the `m_...` ID the CLI and dashboard use), `name`, `state`, `ready`,
`operationId`, `templateId`, `archiveAt`, `deleteAt`, `autoSuspendAfterSeconds`, and the sandbox's last error.

Every failed call throws. A failed lifecycle call (`create`, `fork`, `refresh`, `pause`, `resume`, `stop`,
`destroy`), or a failure while the component follows a change, also writes its message to the record's
`lastError`, so a reactive UI shows it. A failed `exec`, file, job, port or desktop call only throws: a missing file
or a wrong port says nothing about the sandbox, so it does not touch `lastError`.

## AI agent tools

Two optional entry points turn a sandbox into tools a model can call. The model runs commands, starts dev
servers, reads and writes files, and gets a preview link, in a sandbox of its own.

| Tool | What the model can do |
|---|---|
| `runCommand` | Run a command and wait for it (120 s by default, at most 600 s). |
| `startJob`, `readJob` | Start a command with no time limit (a dev server, a long build) and read its output. |
| `readFile`, `writeFile`, `listFiles` | Read, write and list files. |
| `publishPort` | Get an HTTPS link to a port, to show the user a preview. Private by default: the link carries a token. |

Each tool call makes the sandbox ready first: it creates the sandbox if there is none (or it was deleted), resumes
it if it is paused or stopped, and waits while it starts (120 s by default). Long output and files are cut to
20,000 characters (stdout and stderr share them), with a note, so they do not fill the model's context.

**Convex Agent** (`npm install @convex-dev/agent`). One sandbox per thread: the key is the thread ID, and the
owner is the thread's user.

```ts
// convex/coder.ts
import { anthropic } from "@ai-sdk/anthropic";
import { Agent } from "@convex-dev/agent";
import { createAgentTools } from "@instabox-sh/convex/agent";
import { components } from "./_generated/api";
import { instabox } from "./instabox";

export const coder = new Agent(components.agent, {
  name: "coder",
  languageModel: anthropic("claude-sonnet-5-5"),
  instructions: "You build and run code in your own Linux sandbox.",
  tools: createAgentTools(instabox, {
    ownerId: (ctx) => ctx.userId, // the thread's user: create threads with a userId from ctx.auth
    tools: { runCommand: { needsApproval: true } }, // optional: pick tools, or ask a person first
  }),
  maxSteps: 20,
});

// In an action: const { threadId } = await coder.createThread(ctx, { userId: user.tokenIdentifier });
// then: await coder.generateText(ctx, { threadId, userId: user.tokenIdentifier }, { prompt });
```

**Vercel AI SDK** (`npm install ai`), in any Convex action:

```ts
import { generateText, stepCountIs } from "ai";
import { createAiSdkTools } from "@instabox-sh/convex/ai";

const tools = createAiSdkTools(instabox, ctx, { ownerId: user.tokenIdentifier, key: "agent" });
const { text } = await generateText({ model, tools, prompt, stopWhen: stepCountIs(20) });
```

Both take the same settings: `tools` (which tools; default all), `create` (`create`'s options for a new
sandbox), `commandTimeoutSeconds`, `maxOutputChars`, `portAccess` (`private` or `public`) and
`readyTimeoutSeconds`. A setting out of range (such as `maxOutputChars: 0`, or a `commandTimeoutSeconds` over
600) throws when the tools are made.

The model runs any command it likes in its sandbox. Give the sandbox no secrets it should not have (the
default: no Vault items), and set `needsApproval` on tools that need a person's OK.

## Webhooks

The record follows every change made through the component. A change made elsewhere (an idle pause, a stop
from the CLI or the dashboard, an error, a delete) shows only at the next `refresh` or `create`. Connect an
instabox webhook and the record follows those changes too, as they happen.

1. Mount the component's webhook route and pass the signing secret down, in `convex/convex.config.ts`:

   ```ts
   const app = defineApp({
     env: { INSTABOX_API_KEY: v.string(), INSTABOX_WEBHOOK_SECRET: v.optional(v.string()) },
   });
   app.use(instabox, {
     httpPrefix: "/instabox/",
     env: {
       INSTABOX_API_KEY: app.env.INSTABOX_API_KEY,
       INSTABOX_WEBHOOK_SECRET: app.env.INSTABOX_WEBHOOK_SECRET,
     },
   });
   ```

2. Create an endpoint in the org of your API key. The URL is your deployment's HTTP actions URL plus the prefix:

   ```sh
   instabox webhooks create https://<deployment>.convex.site/instabox/webhook \
     --event sandbox.started --event sandbox.suspended --event sandbox.stopped \
     --event sandbox.error --event sandbox.deleted
   ```

   It prints the endpoint's signing secret (`whsec_...`) once.

3. Set the secret on the deployment:

   ```sh
   npx convex env set INSTABOX_WEBHOOK_SECRET whsec_...
   ```

`instabox webhooks test wh_...` checks the setup: the route answers `{"result":"test"}`.

The route checks each delivery's signature ([Standard Webhooks](https://www.standardwebhooks.com/)) and refuses a
timestamp more than 5 minutes off. An event only makes the component read the sandbox again, so a repeated or
late delivery ends on the live state. Events for sandboxes the component does not track (an endpoint gets every
sandbox in the org) and snapshot events are answered and ignored. While `INSTABOX_WEBHOOK_SECRET` is unset, the
route answers 500 to every request, and instabox retries the delivery.

## Multi-tenant safety

A sandbox gets none of your account's Vault items unless you pass `vault: true`. For sandboxes your users drive,
give each one only what it needs through `env`. `metadata` is stored in plain text: not for secrets.

## Develop

```sh
npm install
npm test                                # offline, the instabox API mocked
CONVEX_AGENT_MODE=anonymous npx convex init
npx convex env set INSTABOX_API_KEY ibk_...
npx convex dev                          # local backend + the example app
npm run e2e                             # real sandboxes: create, exec, files, jobs, ports, pause, fork, delete
```

## License

Apache-2.0
