import { useAuthActions } from "@convex-dev/auth/react";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";

type Key = "main" | "fork";
type Sandbox = FunctionReturnType<typeof api.box.mine>[number];
type Result = FunctionReturnType<typeof api.box.run>;
type Entry = { id: number; command: string; result?: Result; error?: string; ms?: number };

/** The package code behind each button, from convex/box.ts. */
// @instabox-sh/convex 0.1.0 makes a desktop link without starting the desktop, so the iframe only shows
// "Connecting...". The next release starts it first (InsForge/instabox-convex#7). Set this to true with it.
const DESKTOP_STARTS = false;

const CODE = {
  list: `// A query: the page re-renders on each change.
export const mine = query({
  handler: async (ctx) => {
    const ownerId = await getAuthUserId(ctx);
    return await instabox.list(ctx, { ownerId });
  },
});

// src/App.tsx
const sandboxes = useQuery(api.box.mine);`,
  start: `await instabox.create(ctx, {
  ownerId, // from ctx.auth
  key: "main",
  options: {
    autoSuspendAfterSeconds: 300,
    deleteAfterSeconds: 720,
  },
});
// A retry returns the same sandbox.
// The record goes creating -> starting -> ready,
// and useQuery(api.box.mine) follows it.`,
  run: `await instabox.exec(ctx, {
  ownerId,
  key,
  command,
  timeoutSeconds: 30,
});
// -> { exitCode, stdout, stderr,
//      timedOut, truncated }`,
  serve: `await instabox.writeFile(ctx, {
  ownerId, key, path: "site/index.html", content,
});
await instabox.spawn(ctx, {
  ownerId, key,
  command: "cd ~/site && python3 -m http.server 8000",
});
const { tokenUrl } = await instabox.publishPort(ctx, {
  ownerId, key, port: 8000,
  access: "private", rotateToken: true,
});`,
  desktop: `const { url } = await instabox.desktopLink(ctx, {
  ownerId,
  key,
  viewOnly: false,
});
// <iframe src={url} />`,
  pause: `await instabox.pause(ctx, { ownerId, key });
// Memory and running programs are kept.`,
  resume: `await instabox.resume(ctx, { ownerId, key });`,
  fork: `await instabox.fork(ctx, {
  ownerId, key: "main", newKey: "fork",
});
// A new sandbox with a copy of the disk.`,
  remove: `await instabox.destroy(ctx, { ownerId, key });`,
} as const;
type Step = keyof typeof CODE;

const SUGGESTIONS = [
  "uname -a",
  "nproc && free -h",
  "grep PRETTY_NAME /etc/os-release",
  "python3 -c 'print(sum(range(10**8)))'",
  "echo hello > note.txt && ls -l",
];

const TRANSITIONAL = new Set(["creating", "starting", "pausing", "stopping", "deleting"]);

function message(error: unknown): string {
  if (error instanceof ConvexError) return typeof error.data === "string" ? error.data : JSON.stringify(error.data);
  const text = error instanceof Error ? error.message : String(error);
  const line = text.split("\n").find((part) => part.startsWith("Uncaught")) ?? text.split("\n")[0];
  return line.replace(/^(?:Uncaught (?:\w*Error: )?)+/, "");
}

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function clock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function App() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { signIn } = useAuthActions();
  const [authError, setAuthError] = useState<string | null>(null);
  useEffect(() => {
    if (!isLoading && !isAuthenticated) signIn("anonymous").catch((error) => setAuthError(message(error)));
  }, [isLoading, isAuthenticated, signIn]);

  const sandboxes = useQuery(api.box.mine, isAuthenticated ? {} : "skip");
  const [step, setStep] = useState<Step>("list");
  const [selected, setSelected] = useState<Key>("main");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = useAction(api.box.start);
  const fork = useAction(api.box.fork);
  const pause = useAction(api.box.pause);
  const resume = useAction(api.box.resume);
  const remove = useAction(api.box.remove);
  const refresh = useAction(api.box.refresh);

  async function go<T>(name: Step, label: string, call: () => Promise<T>): Promise<T | undefined> {
    setStep(name);
    setBusy(label);
    setError(null);
    try {
      return await call();
    } catch (failure) {
      setError(message(failure));
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  // The state each sandbox went through, as this page saw it through the query.
  const [timeline, setTimeline] = useState<Record<string, { state: string; at: number }[]>>({});
  useEffect(() => {
    if (!sandboxes) return;
    setTimeline((previous) => {
      const next: typeof previous = {};
      for (const sandbox of sandboxes) {
        const seen = previous[sandbox.key] ?? [];
        next[sandbox.key] =
          seen.at(-1)?.state === sandbox.state ? seen : [...seen, { state: sandbox.state, at: Date.now() }].slice(-8);
      }
      return next;
    });
  }, [sandboxes]);

  // An idle sandbox pauses on its own. Read its state again when the visitor comes back to the page.
  useEffect(() => {
    const onFocus = () =>
      sandboxes?.forEach((sandbox) => {
        if (sandbox.state === "ready") refresh({ key: sandbox.key as Key }).catch(() => {});
      });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [sandboxes, refresh]);

  const current = sandboxes?.find((sandbox) => sandbox.key === selected) ?? sandboxes?.[0];
  useEffect(() => {
    if (current && current.key !== selected) setSelected(current.key as Key);
  }, [current, selected]);
  const hasFork = sandboxes?.some((sandbox) => sandbox.key === "fork") ?? false;

  let body;
  if (authError) {
    body = <p className="notice error">Could not sign in: {authError}</p>;
  } else if (sandboxes === undefined) {
    body = <div className="card skeleton">Signing you in…</div>;
  } else if (!current) {
    body = (
      <div className="card empty">
        <h2>Start your sandbox</h2>
        <p>
          You get a Linux machine with 4 vCPUs, 8 GiB of memory, a desktop and a browser. It is yours for 10 minutes;
          then the demo deletes it.
        </p>
        <button className="primary" disabled={busy !== null} onClick={() => go("start", "Starting", () => start({}))}>
          {busy ? "Starting…" : "Start my sandbox"}
        </button>
      </div>
    );
  } else {
    const key = current.key as Key;
    body = (
      <>
        {sandboxes.length > 1 && (
          <div className="tabs" role="tablist" aria-label="Your sandboxes">
            {sandboxes.map((sandbox) => (
              <button
                key={sandbox.key}
                role="tab"
                aria-selected={sandbox.key === key}
                className={sandbox.key === key ? "tab active" : "tab"}
                onClick={() => setSelected(sandbox.key as Key)}
              >
                {sandbox.key === "main" ? "Your sandbox" : "Its fork"} <StatePill state={sandbox.state} small />
              </button>
            ))}
          </div>
        )}
        <SandboxCard
          sandbox={current}
          timeline={timeline[key] ?? []}
          busy={busy}
          canFork={key === "main" && !hasFork}
          onPause={() => go("pause", "Pausing", () => pause({ key }))}
          onResume={() => go("resume", "Resuming", () => resume({ key }))}
          onFork={() =>
            go("fork", "Forking", async () => {
              await fork({});
              setSelected("fork");
            })
          }
          onRemove={() => go("remove", "Deleting", () => remove({ key }))}
        />
        <Workbench key={key} sandbox={current} onStep={setStep} onFailure={() => refresh({ key }).catch(() => {})} />
      </>
    );
  }

  return (
    <div className="page">
      <header className="top">
        <a href="https://instabox.sh" className="brand" aria-label="instabox">
          <img src="/instabox-logo.svg" alt="instabox" height={22} />
        </a>
        <nav>
          <a href="https://www.npmjs.com/package/@instabox-sh/convex">npm</a>
          <a href="https://github.com/InsForge/instabox-convex">GitHub</a>
        </nav>
      </header>
      <main>
        <section className="intro">
          <p className="eyebrow">@instabox-sh/convex · live demo</p>
          <h1>A cloud Linux sandbox for every visitor</h1>
          <p className="lede">
            This page is a Convex app. Each button calls a Convex action that uses the instabox component. The card is
            a reactive query: it changes as the sandbox does, with no polling.
          </p>
        </section>
        <div className="grid">
          <div className="stack">
            {body}
            {error && (
              <p className="notice error" role="alert">
                {error}
              </p>
            )}
          </div>
          <aside className="code" aria-label="The code behind the last action">
            <div className="code-head">
              <span>{step === "list" ? "Reading the state" : `What “${label(step)}” runs`}</span>
              <span className="file">convex/box.ts</span>
            </div>
            <pre>
              <code>{CODE[step]}</code>
            </pre>
          </aside>
        </div>
      </main>
      <footer>
        Sandboxes here live 10 minutes and pause after 5 idle minutes. The source of this page is in{" "}
        <a href="https://github.com/InsForge/instabox-convex/tree/main/demo">demo/</a>.
      </footer>
    </div>
  );
}

function label(step: Step) {
  return {
    list: "Read",
    start: "Start",
    run: "Run",
    serve: "Serve a page",
    desktop: "Show the desktop",
    pause: "Pause",
    resume: "Resume",
    fork: "Fork",
    remove: "Delete",
  }[step];
}

function StatePill({ state, small }: { state: string; small?: boolean }) {
  return (
    <span className={`pill ${state} ${TRANSITIONAL.has(state) ? "moving" : ""} ${small ? "small" : ""}`}>
      <span className="dot" aria-hidden />
      {state}
    </span>
  );
}

function SandboxCard(props: {
  sandbox: Sandbox;
  timeline: { state: string; at: number }[];
  busy: string | null;
  canFork: boolean;
  onPause: () => void;
  onResume: () => void;
  onFork: () => void;
  onRemove: () => void;
}) {
  const { sandbox, timeline, busy } = props;
  const now = useNow();
  const first = timeline[0]?.at;
  const state = sandbox.state;
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="name">{sandbox.sandbox?.name ?? "new sandbox"}</div>
          <div className="meta">
            {sandbox.sandboxId ?? "no ID yet"}
            {sandbox.sandbox?.templateId && <> · {sandbox.sandbox.templateId}</>}
          </div>
        </div>
        <StatePill state={state} />
      </div>

      <ol className="timeline" aria-label="States seen by this page">
        {timeline.map((step, i) => (
          <li key={i} className={i === timeline.length - 1 ? "last" : ""}>
            <span>{step.state}</span>
            <time>+{((step.at - (first ?? step.at)) / 1000).toFixed(1)}s</time>
          </li>
        ))}
      </ol>

      {sandbox.lastError && <p className="notice error">{sandbox.lastError}</p>}

      <div className="card-foot">
        <div className="actions">
          {state === "ready" && (
            <button disabled={busy !== null} onClick={props.onPause}>
              Pause
            </button>
          )}
          {(state === "paused" || state === "stopped") && (
            <button disabled={busy !== null} onClick={props.onResume}>
              Resume
            </button>
          )}
          {props.canFork && state === "ready" && (
            <button disabled={busy !== null} onClick={props.onFork}>
              Fork
            </button>
          )}
          <button className="danger" disabled={busy !== null} onClick={props.onRemove}>
            Delete
          </button>
          {busy && <span className="busy">{busy}…</span>}
        </div>
        {sandbox.expiresAt !== null && (
          <span className="expiry" title="The demo deletes each sandbox after 10 minutes">
            deleted in {clock(sandbox.expiresAt - now)}
          </span>
        )}
      </div>
    </div>
  );
}

function Workbench(props: { sandbox: Sandbox; onStep: (step: Step) => void; onFailure: () => void }) {
  const key = props.sandbox.key as Key;
  const ready = props.sandbox.state === "ready";
  const [panel, setPanel] = useState<"terminal" | "web" | "desktop">("terminal");
  const run = useAction(api.box.run);
  const serve = useAction(api.box.serve);
  const desktop = useAction(api.box.desktop);

  const [entries, setEntries] = useState<Entry[]>([]);
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  const [site, setSite] = useState<{ url?: string; error?: string; busy?: boolean }>({});
  const [screen, setScreen] = useState<{ url?: string; error?: string; busy?: boolean }>({});

  async function submit(text: string, event?: FormEvent) {
    event?.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || running) return;
    props.onStep("run");
    setRunning(true);
    setCommand("");
    const id = Date.now();
    setEntries((list) => [...list, { id, command: trimmed }].slice(-20));
    const startedAt = performance.now();
    try {
      const result = await run({ key, command: trimmed });
      const ms = performance.now() - startedAt;
      setEntries((list) => list.map((entry) => (entry.id === id ? { ...entry, result, ms } : entry)));
    } catch (failure) {
      setEntries((list) => list.map((entry) => (entry.id === id ? { ...entry, error: message(failure) } : entry)));
      props.onFailure();
    } finally {
      setRunning(false);
    }
  }

  async function startSite() {
    props.onStep("serve");
    setSite({ busy: true });
    try {
      setSite({ url: (await serve({ key })).url });
    } catch (failure) {
      setSite({ error: message(failure) });
    }
  }

  async function showDesktop() {
    props.onStep("desktop");
    setScreen({ busy: true });
    try {
      setScreen({ url: (await desktop({ key })).url });
    } catch (failure) {
      setScreen({ error: message(failure) });
    }
  }

  return (
    <div className="card bench">
      <div className="segmented" role="tablist" aria-label="Use the sandbox">
        {(["terminal", "web", "desktop"] as const).map((name) => (
          <button
            key={name}
            role="tab"
            aria-selected={panel === name}
            className={panel === name ? "active" : ""}
            onClick={() => setPanel(name)}
          >
            {{ terminal: "Terminal", web: "Web preview", desktop: "Desktop" }[name]}
          </button>
        ))}
      </div>

      {!ready && (
        <p className="hint">
          {props.sandbox.state === "paused" || props.sandbox.state === "stopped"
            ? "Resume the sandbox to use it."
            : "This works once the sandbox is ready."}
        </p>
      )}

      {panel === "terminal" && (
        <div className="terminal">
          <div className="output" aria-live="polite">
            {entries.length === 0 && <p className="dim">Run a command in the sandbox. Try one of these:</p>}
            {entries.map((entry) => (
              <div key={entry.id} className="entry">
                <div className="prompt">
                  <span className="mint">$</span> {entry.command}
                </div>
                {entry.result && (
                  <>
                    {entry.result.stdout && <pre>{entry.result.stdout}</pre>}
                    {entry.result.stderr && <pre className="stderr">{entry.result.stderr}</pre>}
                    <div className="exit">
                      exit {entry.result.exitCode}
                      {entry.result.timedOut && " · timed out after 30 s"}
                      {entry.result.truncated && " · output cut"} · {Math.round(entry.ms ?? 0)} ms
                    </div>
                  </>
                )}
                {entry.error && <div className="stderr">{entry.error}</div>}
                {!entry.result && !entry.error && <div className="dim">running…</div>}
              </div>
            ))}
          </div>
          <div className="chips">
            {SUGGESTIONS.map((suggestion) => (
              <button key={suggestion} disabled={!ready || running} onClick={() => submit(suggestion)}>
                {suggestion}
              </button>
            ))}
          </div>
          <form className="command" onSubmit={(event) => submit(command, event)}>
            <span className="mint" aria-hidden>
              $
            </span>
            <input
              aria-label="Command"
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder={ready ? "ls -la ~" : "waiting for the sandbox…"}
              disabled={!ready}
              maxLength={2000}
              autoComplete="off"
              spellCheck={false}
            />
            <button className="primary" disabled={!ready || running || !command.trim()}>
              {running ? "Running…" : "Run"}
            </button>
          </form>
        </div>
      )}

      {panel === "web" && (
        <div className="panel">
          <p>
            Write a page into the sandbox, serve it on port 8000, and get a private HTTPS link. Only the link holder
            gets in.
          </p>
          <button className="primary" disabled={!ready || site.busy} onClick={startSite}>
            {site.busy ? "Starting the server…" : site.url ? "Get a new link" : "Serve a page"}
          </button>
          {site.url && (
            <a className="link" href={site.url} target="_blank" rel="noreferrer">
              Open the page ↗
            </a>
          )}
          {site.error && <p className="notice error">{site.error}</p>}
        </div>
      )}

      {panel === "desktop" && (
        <div className="panel">
          {!screen.url && (
            <>
              {DESKTOP_STARTS ? (
                <p>The sandbox has a desktop with a browser. Show it here, live, and use it.</p>
              ) : (
                <p>
                  The sandbox has a desktop with a browser. The demo shows it from the next release of
                  @instabox-sh/convex: 0.1.0 makes the link without starting the desktop.
                </p>
              )}
              <button className="primary" disabled={!DESKTOP_STARTS || !ready || screen.busy} onClick={showDesktop}>
                {screen.busy ? "Opening…" : "Show the desktop"}
              </button>
            </>
          )}
          {screen.url && (
            <div className="screen">
              <iframe src={screen.url} title="The sandbox's desktop" allow="clipboard-read; clipboard-write; fullscreen" />
            </div>
          )}
          {screen.error && <p className="notice error">{screen.error}</p>}
        </div>
      )}
    </div>
  );
}
