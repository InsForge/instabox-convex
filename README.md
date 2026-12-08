# instabox Component for Convex

[![npm version](https://img.shields.io/npm/v/@instabox-sh/convex)](https://www.npmjs.com/package/@instabox-sh/convex)

<!-- START: Include on https://convex.dev/components -->

Give every user, job or agent in your Convex app its own [instabox](https://instabox.sh) sandbox. A sandbox is a
cloud Linux machine (Firecracker microVM, 4 vCPUs, 8 GiB, root, Docker, a desktop with a browser). It pauses
when idle and resumes where it left off.

```ts
const instabox = new Instabox(components.instabox);
const sandbox = { ownerId, key: "workspace" }; // ownerId comes from ctx.auth

// In an action: make the sandbox, or get the one this owner already has for this key.
await instabox.create(ctx, { ...sandbox, options: { autoSuspendAfterSeconds: 600 } });

// In a query: the record is reactive. Its state goes creating -> starting -> ready.
const record = await instabox.get(ctx, sandbox);

// Once it is ready, in an action: run a command.
const { exitCode, stdout } = await instabox.exec(ctx, { ...sandbox, command: "npm test" });
```

With the component you can:

- Create, pause, resume, stop, fork and destroy sandboxes.
- Run commands, and background jobs with no time limit.
- Read, write and list files.
- Give a port an HTTPS URL, and get a live desktop link you can put in an iframe.
- Give an AI model its own sandbox as tools, for Convex Agent or the Vercel AI SDK.

Each sandbox has a record in a Convex table, so your UI follows its state with `useQuery`. `create` is safe to
retry: a retry returns the same sandbox and never makes a second one. Your API key stays on the server, in the
component's environment.

## Installation

```sh
npm install @instabox-sh/convex
```

Create an API key on **API keys** in the [instabox dashboard](https://dashboard.instabox.sh). It needs
`machines:read`, `machines:write` and `machines:delete`. Add `images:read` if you start sandboxes from snapshots.
Set it on your deployment:

```sh
npx convex env set INSTABOX_API_KEY ibk_...
```

Then add the component to `convex/convex.config.ts`. The component has its own environment, so pass the key down
to it:

```ts
// convex/convex.config.ts
import { defineApp } from "convex/server";
import { v } from "convex/values";
import instabox from "@instabox-sh/convex/convex.config.js";

const app = defineApp({ env: { INSTABOX_API_KEY: v.string() } });
app.use(instabox, { env: { INSTABOX_API_KEY: app.env.INSTABOX_API_KEY } });

export default app;
```

## Usage

Create the client once and import it where you need it:

```ts
// convex/instabox.ts
import { Instabox } from "@instabox-sh/convex";
import { components } from "./_generated/api";

export const instabox = new Instabox(components.instabox);
```

Every method takes `ctx` first. `get` and `list` are queries. Everything else calls instabox, so it runs in an
action.

A sandbox is named by an `ownerId` and a `key`, and your app picks both. One `(ownerId, key)` is one sandbox. The
component has no auth of its own, so always derive `ownerId` from `ctx.auth`, never from client arguments:

```ts
// convex/workspace.ts
import { v } from "convex/values";
import { action, query } from "./_generated/server";
import { instabox } from "./instabox";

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
const record = useQuery(api.workspace.status); // live: creating -> starting -> ready
```

The examples below use `const sandbox = { ownerId, key: "workspace" }`.

### Sandbox lifecycle

```ts
await instabox.create(ctx, {
  ...sandbox,
  options: {
    template: "agent-browser",        // the default: a desktop with a browser
    autoSuspendAfterSeconds: 600,     // pause after 10 idle minutes (instabox's default is 30)
    deleteAfterSeconds: 3600,         // delete it an hour after it is created, even while in use
    env: { NODE_ENV: "development" }, // every command in the sandbox sees these
  },
});
```

Other options are `name`, `snapshotId` (start from one of your snapshots), `metadata`, `archiveSeconds`,
`maxRunMinutes`, `vault`, and `vcpus` with `memMiB` (another size of your plan, given as a pair).

Calling `create` again for the same key returns the existing sandbox. A retry after a lost answer gets the same
sandbox too, because each create is sent with an instabox idempotency key. Until the first create gets its answer,
a retry sends the first create's options again.

```ts
await instabox.pause(ctx, sandbox);   // keeps memory and running programs; compute billing stops
await instabox.resume(ctx, sandbox);  // runs a paused or stopped sandbox again
await instabox.stop(ctx, sandbox);    // shuts down: files are kept, programs end
await instabox.refresh(ctx, sandbox); // pulls the live state from instabox, e.g. after an idle pause
await instabox.fork(ctx, { ...sandbox, newKey: "workspace-copy" }); // copies the disks into a new sandbox
await instabox.destroy(ctx, sandbox); // deletes the sandbox for good (its snapshots are kept)
```

`stop` takes `discardMemory: true` to stop a paused sandbox without resuming it first. `fork` copies the disks,
not the memory. Its `options` are `name`, `metadata`, `autoSuspendAfterSeconds`, `deleteAfterSeconds` and
`maxRunMinutes`. A retried fork with the same `newKey` returns the same fork.

`destroy` also forgets the record. If a create for that key is still running, or lost its answer, `destroy` finds
the sandbox it made and deletes it too. If `resume` finds that the sandbox was deleted outside the component, it
marks the record `deleted` and throws. Call `create` to make a new one.

### Reactive state

`get` and `list` read the component's table, so they make no instabox call and update live:

```ts
export const mySandboxes = query({
  args: {},
  handler: async (ctx) => instabox.list(ctx, { ownerId: await owner(ctx) }),
});
```

`list` returns 100 records by default; pass `limit` for up to 500.

A record's `state` is `creating`, `starting`, `ready`, `pausing`, `paused`, `stopping`, `stopped`, `deleting`,
`deleted` or `error`. Commands, files and ports work in `ready`. While a change is in progress, the component
follows it and updates the record, so your app does not poll. A change made outside the component, like an
idle pause, shows after `refresh` or the next `create`, or at once with
[webhooks](#keeping-records-in-sync-webhooks).

The record's `sandbox` field has instabox's own data: `id` (the `m_...` ID that the CLI and dashboard use),
`name`, `state`, `ready`, `operationId`, `templateId`, `archiveAt`, `deleteAt`, `autoSuspendAfterSeconds`, and the
sandbox's last error.

### Run commands

```ts
const { exitCode, stdout, stderr, timedOut } = await instabox.exec(ctx, {
  ...sandbox,
  command: "npm install && npm test",
  timeoutSeconds: 300,
});
```

`exec` runs the command with `bash -lc` and waits for it. A non-zero exit is a result, not an error. It also takes
`cwd`, `env` and `stdin`.

For a dev server, a long build or an agent run, start a background job. It has no time limit:

```ts
const { jobId, pid } = await instabox.spawn(ctx, { ...sandbox, command: "npm run dev" });

// status is running, exited or lost. Pass nextOffset back as offset to read only new output.
const { status, exitCode, output, nextOffset } = await instabox.jobStatus(ctx, {
  ...sandbox,
  jobId,
  offset: 0,
  waitSeconds: 10, // wait for new output
});

await instabox.killJob(ctx, { ...sandbox, pid }); // SIGTERM to the job and everything it started
```

The instabox CLI sees the same jobs: `instabox jobs logs <sandbox> <jobId>`.

### Files

```ts
await instabox.writeFile(ctx, { ...sandbox, path: "app/notes.txt", content: "hello" });
const text = await instabox.readFile(ctx, { ...sandbox, path: "app/notes.txt" });
const { entries } = await instabox.listFiles(ctx, { ...sandbox, path: "app" });
```

A path is absolute, or relative to HOME (`/data/home`). Content is UTF-8 text by default. Pass
`encoding: "base64"` for binary files. `writeFile` makes missing parent directories and takes an octal `mode`
such as `"0755"`.

### Ports and the desktop

```ts
const { url } = await instabox.publishPort(ctx, { ...sandbox, port: 3000 });
```

`publishPort` gives a port an HTTPS URL. It is public by default. With `access: "private"`, only people with the
port's token get in: share `tokenUrl`, which comes back when the token is made or rotated (`rotateToken: true`).
`unpublishPort` removes the URL.

```ts
const { url, expiresAt } = await instabox.desktopLink(ctx, { ...sandbox, viewOnly: false });
```

`desktopLink` returns a short-lived link to the sandbox's desktop, in templates that have one (like the default
`agent-browser`). It starts the desktop first. In a template without a desktop, it throws with instabox's hint.
Open the link, or put it in an iframe. No sign-in is needed. It is view-only unless you pass `viewOnly: false`,
and `ttlSeconds` sets how long it lasts.

### Errors

Every failed call throws. A failed lifecycle call (`create`, `fork`, `refresh`, `pause`, `resume`, `stop`,
`destroy`) also writes its message to the record's `lastError`, so a reactive UI can show it. So does a failure
while the component follows a change. A failed command, file, job, port or desktop call only throws and leaves
`lastError` alone.

### Multi-tenant safety

A sandbox gets none of your account's Vault items unless you pass `vault: true`. For sandboxes your users drive,
give each one only what it needs through `env`. `metadata` is stored in plain text, so don't put secrets in it.

### Limits

- `exec` waits 60 s by default and 600 s at most. instabox refuses a longer `timeoutSeconds`. Use a background
  job for longer work.
- `exec` cuts stdout or stderr longer than 1 MiB and sets `truncated`.
- `jobStatus` returns at most 512 KiB of output per call, and waits at most 25 s.
- `readFile` returns at most 4 MiB. Read larger files with the instabox SDK or CLI.
- `listFiles` returns at most 5000 entries.

### Keeping records in sync (webhooks)

The record follows every change made through the component. A change made elsewhere (an idle pause, a stop
from the CLI or the dashboard, an error, a delete) shows only at the next `refresh` or `create`. With an
instabox webhook, the record follows those changes too, as they happen.

1. Mount the component's webhook route, and pass the signing secret down, in `convex/convex.config.ts`:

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

To check the setup, run `instabox webhooks test wh_...`. The route answers `{"result":"test"}`.

The route checks each delivery's signature ([Standard Webhooks](https://www.standardwebhooks.com/)) and refuses a
timestamp more than 5 minutes off. An event only makes the component read the sandbox again, so a repeated or
late delivery ends on the live state. An endpoint gets events for every sandbox in the org. Events for sandboxes
the component does not track, and snapshot events, are answered and ignored. While `INSTABOX_WEBHOOK_SECRET` is
unset, the route answers 500 to every request, and instabox retries the delivery.

## AI agent tools

Give a model its own sandbox as a set of tools. It can run commands, start dev servers, read and write files,
and get a preview link. There are two entry points: `@instabox-sh/convex/agent` for
[Convex Agent](https://www.convex.dev/components/agent), and `@instabox-sh/convex/ai` for the
[Vercel AI SDK](https://ai-sdk.dev).

The tools are:

- `runCommand`: run a command and wait for it.
- `startJob` and `readJob`: start a command with no time limit, like a dev server, and read its output.
- `readFile`, `writeFile` and `listFiles`.
- `publishPort`: get an HTTPS link to a port, to show the user a preview.

Before each tool call, the sandbox is made ready. It is created if there is none (or it was deleted), resumed if
it is paused or stopped, and waited for while it starts.

### Convex Agent

```sh
npm install @convex-dev/agent
```

Each thread gets its own sandbox. The key is the thread ID, and the owner is the thread's user.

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
  tools: createAgentTools(instabox, { ownerId: (ctx) => ctx.userId }),
  maxSteps: 20,
});
```

Create each thread with a `userId` from `ctx.auth`, because that user owns the sandbox:

```ts
// In an action:
const { threadId } = await coder.createThread(ctx, { userId: user.tokenIdentifier });
const { text } = await coder.generateText(ctx, { threadId, userId: user.tokenIdentifier }, { prompt });
```

To ask a person before a tool runs, set `needsApproval` to `true`, or to a function of the call's `ctx` and
input. Passing `tools` turns on only the tools you name:

```ts
createAgentTools(instabox, {
  ownerId: (ctx) => ctx.userId,
  tools: { runCommand: { needsApproval: true }, readFile: true, listFiles: true },
});
```

Pass `key` to use something other than the thread ID.

### Vercel AI SDK

```sh
npm install ai
```

In any Convex action:

```ts
import { generateText, isStepCount } from "ai";
import { createAiSdkTools } from "@instabox-sh/convex/ai";
import { instabox } from "./instabox";

const tools = createAiSdkTools(instabox, ctx, { ownerId: user.tokenIdentifier, key: "agent" });
const { text } = await generateText({ model, tools, prompt, stopWhen: isStepCount(20) });
```

To ask a person before a tool runs, use the AI SDK's tool approval on `generateText` or `streamText`.

### Settings

Both entry points take the same settings:

```ts
createAiSdkTools(instabox, ctx, {
  ownerId,
  key: "agent",
  tools: { runCommand: true, readFile: true }, // only these tools (default: all of them)
  create: { autoSuspendAfterSeconds: 600 },    // create's options, for a sandbox the tools make
  commandTimeoutSeconds: 120,                  // per runCommand: 120 by default, 600 at most
  maxOutputChars: 20_000,                      // the default; stdout and stderr share it
  portAccess: "private",                       // the default: publishPort links carry a token
  readyTimeoutSeconds: 120,                    // the default wait for ready, counted after create returns
});
```

Longer output and file text is cut, with a note, so it does not fill the model's context. A setting out of
range, such as `maxOutputChars: 0`, throws when you make the tools.

The model can run any command it likes in its sandbox. Don't give the sandbox secrets it should not have (by
default it gets no Vault items), and set `needsApproval` on tools that need a person's OK.

See [example/convex/workspace.ts](https://github.com/InsForge/instabox-convex/blob/main/example/convex/workspace.ts)
for an example app.

Found a bug? Feature request? [File it here](https://github.com/InsForge/instabox-convex/issues).

<!-- END: Include on https://convex.dev/components -->

## Development

```sh
npm install
npm test                # offline, with the instabox API mocked
npm run typecheck
npm run build:codegen   # after you change component functions: regenerates src/component/_generated
```

To run the example app against real sandboxes:

```sh
CONVEX_AGENT_MODE=anonymous npx convex init
npx convex env set INSTABOX_API_KEY ibk_...
npx convex dev          # local backend + the example app; keep it running
npm run e2e             # in a second terminal
```

`npm run e2e` creates real sandboxes and tests exec, files, jobs, ports, pause and fork. It deletes every sandbox
it makes, also when a step fails.

Releases: see [docs/release.md](docs/release.md).

## License

Apache-2.0
