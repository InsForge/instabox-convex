# InstaBox for Convex: demo

Each visitor gets a cloud Linux sandbox for 10 minutes. An AI agent works in it while the visitor watches the
sandbox's desktop, and a terminal runs commands in it. The page installs `@instabox-sh/convex` from npm, the way
your app would.

## Run it locally

1. Install and start a Convex deployment. Keep `convex dev` running.

   ```sh
   cd demo
   npm install
   CONVEX_AGENT_MODE=anonymous npx convex init   # first time only
   npx convex dev
   ```

2. In a second terminal, set the keys (first time only). The first push waits for `INSTABOX_API_KEY`.

   ```sh
   npx convex env set INSTABOX_API_KEY ibk_...
   npx convex env set ANTHROPIC_API_KEY sk-ant-...   # or OPENAI_API_KEY; leave both out for no agent
   npm run setup:auth                                # the keys Convex Auth signs sessions with
   ```

3. Start the page and open http://localhost:5173.

   ```sh
   npm run dev
   ```

The sandbox starts when the page opens. Press Enter on the prompt that is already in the Agent tab: the agent
lists `/data/home` and opens `AGENTS.md` in Chromium on the desktop.

## Environment variables

Set them on the Convex deployment with `npx convex env set`.

| Name | Needed | What it does |
| --- | --- | --- |
| `INSTABOX_API_KEY` | Yes | An instabox API key with `machines:read`, `machines:write` and `machines:delete`. |
| `ANTHROPIC_API_KEY` | No | The agent uses Claude (`claude-opus-5-5`). |
| `OPENAI_API_KEY` | No | The agent uses OpenAI (`gpt-5`) when `ANTHROPIC_API_KEY` is not set. |
| `ANTHROPIC_MODEL`, `OPENAI_MODEL` | No | Another model ID for the agent. |
| `DEMO_MAX_SANDBOXES` | No | How many sandboxes run at once across all visitors. Default 10. |
| `JWT_PRIVATE_KEY`, `JWKS`, `SITE_URL` | Yes | Convex Auth. `npm run setup:auth` sets them. |

With neither model key, the page has no Agent tab. The terminal and the desktop still work.

## Files

| File | What it does |
| --- | --- |
| `convex/agent.ts` | The agent: a model with `createAiSdkTools`, writing each tool call to the `turns` table. |
| `convex/agent.test.ts` | Tests for the request limit, the tool-call limit, the slot check and a cut-off request. |
| `convex/box.ts` | Start, run a command, desktop link, pause and resume. Each takes the visitor from `ctx.auth`. |
| `convex/slots.ts` | The limits: a slot per sandbox, the cap, and the sweep that deletes expired sandboxes. |
| `convex/slots.test.ts` | Tests for the cap and the sweep. `npm test` runs them with the component faked. |
| `convex/crons.ts` | Runs the sweep every minute. |
| `convex/auth.ts`, `http.ts`, `auth.config.ts` | Convex Auth with anonymous sign-in. |
| `src/App.tsx` | The page. |
| `src/desktopLink.ts`, `src/desktopLink.test.ts` | The desktop iframe's link: dropped on a pause, refreshed before it expires. |

## Limits

The page is meant to be public, so the backend limits what a visitor can do:

- Each sandbox lives 10 minutes. The sweep deletes it then, and instabox deletes it at 12 minutes in case the
  sweep did not (`deleteAfterSeconds`).
- At most `DEMO_MAX_SANDBOXES` sandboxes run at once across all visitors. A mutation takes a slot before each
  create, so visitors who arrive at the same moment cannot pass the cap together. A slot counts until its sandbox
  is deleted, so a late or failed sweep cannot let more in.
- Each visitor has one sandbox. The agent's tools work only on it: before each tool call, the agent checks that the
  sandbox's slot is still the one the request started with, and leases it for 3 minutes. The sweep skips a
  leased slot, so it cannot delete the sandbox while a tool runs (a tool that found none would create one that
  no slot counts). No tool starts in the last 2 minutes, so a slot is held at most 1 minute past its 10.
- The agent takes 20 requests per visitor (the `usage` table; a new sandbox does not reset it), each up to 12
  tool calls, counted one by one. A command it runs can take 60 seconds. A request still running after 11
  minutes (Convex stops an action at 10) is marked failed, so the visitor can ask again.
- A terminal command can be 2,000 characters and run 30 seconds. The page gets the last 20,000 characters of its
  output.
- A sandbox pauses after 5 idle minutes, the least instabox allows.

Not limited here: what a sandbox does on the network, and how many anonymous sign-ins one person makes. The cap
bounds the cost; add a password or a rate limit before you share the link widely.

## Deploy it

```sh
npx convex deploy
npx convex env set --prod INSTABOX_API_KEY ibk_...
npx convex env set --prod ANTHROPIC_API_KEY sk-ant-...
npm run setup:auth -- --prod https://your-site.example
VITE_CONVEX_URL=https://<deployment>.convex.cloud npm run build   # then host dist/
```
