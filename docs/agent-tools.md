# AI agent tools

Give a model its own instabox sandbox as a set of tools. There are two entry points:

- `@instabox-sh/convex/agent` for [Convex Agent](https://www.convex.dev/components/agent).
- `@instabox-sh/convex/ai` for the [Vercel AI SDK](https://ai-sdk.dev).

| Tool | What it does |
| --- | --- |
| `runCommand` | Run a command and wait for it |
| `startJob` / `readJob` | Start a command with no time limit, like a dev server, and read its output |
| `readFile` / `writeFile` / `listFiles` | Read, write and list files |
| `publishPort` | Get an HTTPS link to a port, to show the user a preview |

Before each tool call, the sandbox is made ready: created if there is none, resumed if it is paused or stopped,
and waited for while it starts.

## Convex Agent

```sh
npm install @convex-dev/agent
```

Each thread gets its own sandbox. The key is the thread ID and the owner is the thread's user.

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

The thread's user owns the sandbox, so create each thread with a `userId` from `ctx.auth`:

```ts
// In an action:
const { threadId } = await coder.createThread(ctx, { userId: user.tokenIdentifier });
const { text } = await coder.generateText(ctx, { threadId, userId: user.tokenIdentifier }, { prompt });
```

To ask a person before a tool runs, set `needsApproval` to `true`, or to a function of the call's `ctx` and input.
`tools` turns on only the tools you name:

```ts
createAgentTools(instabox, {
  ownerId: (ctx) => ctx.userId,
  tools: { runCommand: { needsApproval: true }, readFile: true, listFiles: true },
});
```

Pass `key` to use something other than the thread ID.

## Vercel AI SDK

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

## Settings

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

Output and file text over `maxOutputChars` is cut, with a note, so it does not fill the model's context. A
setting out of range, such as `maxOutputChars: 0`, throws when you make the tools.

## Safety

The model can run any command in its sandbox. Don't give the sandbox secrets it should not have: by default it
gets no Vault items. Set `needsApproval` on tools that need a person's OK.
