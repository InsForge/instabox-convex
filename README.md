# instabox Component for Convex

[![npm version](https://img.shields.io/npm/v/@instabox-sh/convex)](https://www.npmjs.com/package/@instabox-sh/convex)

<!-- START: Include on https://convex.dev/components -->

Run [instabox](https://instabox.sh) sandboxes from your Convex app. A sandbox is a cloud Linux machine: a
Firecracker microVM with 4 vCPUs, 8 GiB of memory, root, Docker and a desktop with a browser. It pauses when idle
and resumes where it left off.

Each sandbox has a record in a Convex table, so your UI follows its state with `useQuery`. Your API key stays in
the component's environment. An AI model can also use a sandbox as tools, through Convex Agent or the Vercel AI
SDK.

## Installation

```sh
npm install @instabox-sh/convex
npx convex env set INSTABOX_API_KEY ibk_...
```

Create the key on **API keys** in the [instabox dashboard](https://dashboard.instabox.sh). It needs
`machines:read`, `machines:write` and `machines:delete`. Add `images:read` to start sandboxes from snapshots.

Add the component in `convex/convex.config.ts`, and pass the key to it:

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

```ts
// convex/instabox.ts
import { Instabox } from "@instabox-sh/convex";
import { components } from "./_generated/api";

export const instabox = new Instabox(components.instabox);
```

Your app names each sandbox with an `ownerId` and a `key`. The component has no auth of its own, so take
`ownerId` from `ctx.auth`, never from a client argument:

```ts
// convex/workspace.ts
import { v } from "convex/values";
import { action, query, type ActionCtx, type QueryCtx } from "./_generated/server";
import { instabox } from "./instabox";

async function ownerId(ctx: QueryCtx | ActionCtx) {
  const user = await ctx.auth.getUserIdentity();
  if (!user) throw new Error("Not signed in");
  return user.tokenIdentifier;
}

export const status = query({
  args: {},
  handler: async (ctx) => instabox.get(ctx, { ownerId: await ownerId(ctx), key: "workspace" }),
});

export const start = action({
  args: {},
  handler: async (ctx) =>
    instabox.create(ctx, {
      ownerId: await ownerId(ctx),
      key: "workspace",
      options: { autoSuspendAfterSeconds: 600 },
    }),
});

export const run = action({
  args: { command: v.string() },
  handler: async (ctx, { command }) =>
    instabox.exec(ctx, { ownerId: await ownerId(ctx), key: "workspace", command }),
});
```

```tsx
const sandbox = useQuery(api.workspace.status); // creating -> starting -> ready
```

If the owner already has a sandbox for the key, `create` returns it. A retry after a lost answer gets the same
sandbox too, so `create` never makes two.

### API

Every method takes `ctx` first. `get` and `list` are queries. The other methods call instabox, so they run in
actions.

| Method | What it does |
| --- | --- |
| `create` | Make the sandbox, or return the one that exists |
| `get` / `list` | Read records. They make no instabox call and update live |
| `refresh` | Read the live state from instabox into the record |
| `pause` / `resume` | Pause keeps memory and running programs, and stops compute billing |
| `stop` | Shut down. Files are kept, programs end |
| `fork` | Copy the disks into a new sandbox, under `newKey` |
| `destroy` | Delete the sandbox and its record. Its snapshots are kept |
| `exec` | Run a command with `bash -lc` and wait. A non-zero exit is a result, not an error |
| `spawn` / `jobStatus` / `killJob` | Start a background job with no time limit, read its output, end it |
| `readFile` / `writeFile` / `listFiles` | Read, write and list files |
| `publishPort` / `unpublishPort` | Give a port an HTTPS URL, or remove it |
| `desktopLink` | Get a short-lived link to the desktop, to open or put in an iframe |

The options of `create`:

```ts
await instabox.create(ctx, {
  ownerId,
  key: "workspace",
  options: {
    template: "agent-browser",        // the default: a desktop with a browser
    autoSuspendAfterSeconds: 600,     // pause after 10 idle minutes (instabox's default is 30)
    deleteAfterSeconds: 3600,         // delete it an hour after it is made, even while in use
    env: { NODE_ENV: "development" }, // every command in the sandbox sees these
  },
});
```

It also takes `name`, `snapshotId`, `metadata`, `archiveSeconds`, `maxRunMinutes`, `vault`, and `vcpus` with
`memMiB`.

- A file path is absolute, or relative to `/data/home`. Pass `encoding: "base64"` for binary files.
- A published port is public. With `access: "private"`, a visitor needs the port's token: share the `tokenUrl`
  that `publishPort` returns.
- `desktopLink` starts the desktop first. The link is view-only unless you pass `viewOnly: false`.

A record's `state` is `creating`, `starting`, `ready`, `pausing`, `paused`, `stopping`, `stopped`, `deleting`,
`deleted` or `error`. Commands, files and ports work in `ready`. When a call starts a change, the component
follows it and updates the record, so your app does not poll.

### Errors

Every failed call throws. A failed `create`, `fork`, `refresh`, `pause`, `resume`, `stop` or `destroy` also
writes its message to the record's `lastError`, so your UI can show it.

### Webhooks

The record follows every change made through the component. A change made elsewhere, like an idle pause or a
stop from the CLI, shows at the next `refresh` or `create`. To get those changes as they happen, add an instabox
webhook:

1. Mount the webhook route and pass the signing secret, in `convex/convex.config.ts`:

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

2. Create an endpoint in the org of your API key. It prints the signing secret once:

   ```sh
   instabox webhooks create https://<deployment>.convex.site/instabox/webhook \
     --event sandbox.started --event sandbox.suspended --event sandbox.stopped \
     --event sandbox.error --event sandbox.deleted
   ```

3. Set the secret: `npx convex env set INSTABOX_WEBHOOK_SECRET whsec_...`

Check the setup with `instabox webhooks test wh_...`. The route checks each delivery's
[Standard Webhooks](https://www.standardwebhooks.com/) signature, then reads the sandbox again. A repeated or late
delivery does no harm. Until the secret is set, the route answers 500 and instabox retries.

### Limits

- `exec` waits 60 s by default and 600 s at most. Use `spawn` for longer work.
- `exec` cuts stdout and stderr at 1 MiB each, and sets `truncated`.
- `jobStatus` returns at most 512 KiB of output per call, and waits at most 25 s.
- `readFile` returns at most 4 MiB. `listFiles` returns at most 5000 entries.
- `list` returns 100 records by default, and 500 at most.

### Multi-tenant safety

A sandbox gets none of your account's Vault items unless you pass `vault: true`. For sandboxes your users drive,
pass each one only what it needs in `env`. `metadata` is stored as plain text, so keep secrets out of it.

## AI agent tools

`@instabox-sh/convex/agent` (Convex Agent) and `@instabox-sh/convex/ai` (Vercel AI SDK) give a model its own
sandbox as tools: `runCommand`, `startJob`, `readJob`, `readFile`, `writeFile`, `listFiles` and `publishPort`.

```ts
import { createAgentTools } from "@instabox-sh/convex/agent";

export const coder = new Agent(components.agent, {
  name: "coder",
  languageModel: anthropic("claude-sonnet-5-5"),
  tools: createAgentTools(instabox, { ownerId: (ctx) => ctx.userId }), // one sandbox per thread
});
```

See [docs/agent-tools.md](https://github.com/InsForge/instabox-convex/blob/main/docs/agent-tools.md) for the AI
SDK, approvals and settings.

For an example app, see
[example/convex/workspace.ts](https://github.com/InsForge/instabox-convex/blob/main/example/convex/workspace.ts).
Report bugs in [GitHub issues](https://github.com/InsForge/instabox-convex/issues).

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
