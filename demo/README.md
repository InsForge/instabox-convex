# Demo

A web page on Convex where every visitor gets an instabox sandbox. It installs `@instabox-sh/convex` from npm,
the way your app would.

A visitor can start a sandbox and watch it go creating → starting → ready, run commands, serve a page on a
private HTTPS link, and pause, resume, fork or delete it. Next to the buttons, the page shows the component call
each one makes.

The Desktop panel is off for now. `desktopLink` in 0.1.0 makes the link without starting the desktop, so the
iframe only shows "Connecting...". The next release starts it first; then set `DESKTOP_STARTS` in `src/App.tsx`
to `true`.

## Run it locally

```sh
cd demo
npm install
CONVEX_AGENT_MODE=anonymous npx convex init     # first time only
npx convex dev                                  # keep it running; in a second terminal:
npx convex env set INSTABOX_API_KEY ibk_...     # first time only; the first push waits for it
npm run setup:auth                              # first time only: the keys Convex Auth signs sessions with
npm run dev                                     # http://localhost:5173
```

`npm test` runs the slot tests (`convex/slots.test.ts`) with the component faked; it needs no deployment.

## Files

| File | What it does |
| --- | --- |
| `convex/box.ts` | The public functions. Each takes the visitor from `ctx.auth` and passes it as `ownerId`. |
| `convex/slots.ts` | The limits: a slot per sandbox, the cap, and the sweep that deletes expired sandboxes. |
| `convex/slots.test.ts` | Tests for the cap, the sweep, and a sweep that runs late. |
| `convex/crons.ts` | Runs the sweep every minute. |
| `convex/auth.ts`, `http.ts`, `auth.config.ts` | Convex Auth with anonymous sign-in. |
| `src/App.tsx` | The page. |

## Limits

The page is meant to be public, so the backend limits what a visitor can do:

- Each sandbox lives 10 minutes. The sweep deletes it then, and instabox deletes it at 12 minutes in case the
  sweep did not (`deleteAfterSeconds`).
- At most `DEMO_MAX_SANDBOXES` sandboxes (default 10) run at once across all visitors. A mutation takes a slot
  before each create, so visitors who click at the same moment cannot pass the cap together. A slot counts until
  its sandbox is deleted, also after its 10 minutes, so a late or failed sweep cannot let more in.
- The sweep, a replacement after 10 minutes, and the Delete button each claim the slot row by its ID before they
  delete its sandbox. A sweep that read a row the visitor has since replaced finds it gone and does nothing, so
  it cannot delete the newer sandbox under the same key.
- A visitor has at most two sandboxes: theirs and its fork.
- A command can be 2,000 characters and run 30 seconds. The page gets the last 20,000 characters of its output.
- A sandbox pauses after 5 idle minutes, the least instabox allows.

Not limited here: what a sandbox does on the network, and how many anonymous sign-ins one person makes. The cap
bounds the cost; add a password or a rate limit before you share the link widely.

## Deploy it

```sh
npx convex deploy
npx convex env set --prod INSTABOX_API_KEY ibk_...
npm run setup:auth -- --prod https://your-site.example
VITE_CONVEX_URL=https://<deployment>.convex.cloud npm run build   # then host dist/
```
