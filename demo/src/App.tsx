import { useAuthActions } from "@convex-dev/auth/react";
import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { api } from "../convex/_generated/api";

type Sandbox = NonNullable<FunctionReturnType<typeof api.box.mine>>;
type Turn = FunctionReturnType<typeof api.agent.turns>[number];
type Result = FunctionReturnType<typeof api.box.run>;

const DEFAULT_PROMPT = "Inspect /data/home, tell me what files are available, and open AGENTS.md on the desktop.";
const INSTALL = "npm install @instabox-sh/convex";
const MAX_START_RETRIES = 5;
const START_RETRY_MS = 3_000;

// The component method behind each agent tool, and the argument shown with it.
const METHODS: Record<string, { method: string; field: string }> = {
  runCommand: { method: "exec", field: "command" },
  startJob: { method: "spawn", field: "command" },
  readJob: { method: "jobStatus", field: "jobId" },
  readFile: { method: "readFile", field: "path" },
  writeFile: { method: "writeFile", field: "path" },
  listFiles: { method: "listFiles", field: "path" },
  publishPort: { method: "publishPort", field: "port" },
};

type Call = { method: string; args?: string };
type Pending = "pause" | "resume" | null;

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

/** Past its 10 minutes, or deleted: the demo is replacing it, and the page starts the next one. */
function ending(sandbox: Sandbox, now: number) {
  return sandbox.state === "deleting" || (sandbox.expiresAt !== null && sandbox.expiresAt <= now);
}

function toolCall(tool: string, detail: string): Call {
  const spec = METHODS[tool];
  if (!spec) return { method: tool };
  const value = spec.field === "port" ? detail : JSON.stringify(detail);
  return { method: spec.method, args: `${spec.field}: ${value}` };
}

export function App() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { signIn } = useAuthActions();
  const [authError, setAuthError] = useState<string | null>(null);
  useEffect(() => {
    if (!isLoading && !isAuthenticated) signIn("anonymous").catch((error) => setAuthError(message(error)));
  }, [isLoading, isAuthenticated, signIn]);

  const sandbox = useQuery(api.box.mine, isAuthenticated ? {} : "skip");
  const agentReady = useQuery(api.agent.available, isAuthenticated ? {} : "skip");
  const turns = useQuery(api.agent.turns, isAuthenticated ? {} : "skip");
  const start = useAction(api.box.start);
  const pause = useAction(api.box.pause);
  const resume = useAction(api.box.resume);
  const refresh = useAction(api.box.refresh);

  const [startError, setStartError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tab, setTab] = useState<"agent" | "terminal">("agent");
  const [lastCall, setLastCall] = useState<Call>({ method: "create" });

  // The sandbox starts on its own: one per visitor, deleted after 10 minutes. A start can fail for a moment (the
  // last slot is still being released), so it tries again on its own a few times before it shows the error.
  const starting = useRef(false);
  const retries = useRef(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (sandbox !== null || starting.current) return;
    starting.current = true;
    setStartError(null);
    setLastCall({ method: "create" });
    start({})
      .then(() => (retries.current = 0))
      .catch((error) => {
        if (retries.current < MAX_START_RETRIES) {
          retries.current += 1;
          setTimeout(() => setAttempt((n) => n + 1), START_RETRY_MS);
        } else {
          setStartError(message(error));
        }
      })
      .finally(() => (starting.current = false));
  }, [sandbox, start, attempt]);

  // An idle sandbox pauses on its own. Read its state again when the visitor comes back to the page.
  useEffect(() => {
    const onFocus = () => {
      if (sandbox?.state === "ready") refresh({}).catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [sandbox, refresh]);

  // The bottom bar follows the agent's latest tool call.
  const latestStep = turns?.at(-1)?.steps.at(-1);
  useEffect(() => {
    if (latestStep) setLastCall(toolCall(latestStep.tool, latestStep.detail));
  }, [latestStep?.callId, latestStep?.tool, latestStep?.detail]);

  useEffect(() => {
    if (agentReady === false) setTab("terminal");
  }, [agentReady]);

  // A pause or resume is done when the record gets there, not when the action returns.
  const state = sandbox?.state;
  useEffect(() => {
    if (pending === "pause" && state !== "ready" && state !== "pausing" && state !== "stopping") setPending(null);
    if (pending === "resume" && state !== "paused" && state !== "stopped" && state !== "starting") setPending(null);
  }, [pending, state]);

  async function transition(kind: "pause" | "resume") {
    if (pending) return;
    setPending(kind);
    setActionError(null);
    setLastCall({ method: kind });
    try {
      await (kind === "pause" ? pause({}) : resume({}));
    } catch (error) {
      setPending(null);
      setActionError(message(error));
    }
  }

  const ready = sandbox?.state === "ready";
  return (
    <div className="page">
      <header className="top">
        <div className="wrap top-row">
          <a href="https://instabox.sh" aria-label="InstaBox">
            <img src="/instabox-logo.svg" alt="InstaBox" height={18} />
          </a>
          <nav>
            <a href="https://www.npmjs.com/package/@instabox-sh/convex">npm</a>
            <a href="https://github.com/InsForge/instabox-convex">GitHub</a>
            <a className="cta" href="https://instabox.sh">
              Get an API key
            </a>
          </nav>
        </div>
      </header>

      <main className="wrap">
        <section className="hero">
          <h1>Sandboxes for Convex</h1>
          <CopyButton text={INSTALL} />
        </section>

        <section className="panel">
          <div className="toolbar">
            <div className="tabs" role="tablist" aria-label="Use the sandbox">
              {agentReady !== false && (
                <button role="tab" aria-selected={tab === "agent"} onClick={() => setTab("agent")}>
                  Agent
                </button>
              )}
              <button role="tab" aria-selected={tab === "terminal"} onClick={() => setTab("terminal")}>
                Terminal
              </button>
            </div>
            <Meta
              sandbox={sandbox}
              pending={pending}
              error={actionError}
              onPause={() => transition("pause")}
              onResume={() => transition("resume")}
            />
          </div>

          <div className="body">
            <div className="side">
              {authError ? (
                <p className="note error">Could not sign in: {authError}</p>
              ) : tab === "agent" ? (
                <Agent turns={turns} ready={ready} />
              ) : (
                <Terminal ready={ready} onRun={(command) => setLastCall({ method: "exec", args: `command: ${JSON.stringify(command)}` })} />
              )}
            </div>
            <div className="screen-col">
              <Desktop
                sandbox={sandbox}
                error={startError}
                onRetry={() => {
                  retries.current = 0;
                  setAttempt((n) => n + 1);
                }}
                pending={pending}
                onResume={() => transition("resume")}
                onLink={() => setLastCall({ method: "desktopLink", args: "viewOnly: false" })}
              />
            </div>
          </div>

          <div className="lastcall">
            <code>
              await instabox.<span className="method">{lastCall.method}</span>(ctx, {"{ "}ownerId, key
              {lastCall.args ? `, ${lastCall.args}` : ""}
              {" })"}
            </code>
          </div>
        </section>

        <section className="usage">
          <div className="usage-head">
            <h2>Add it to your Convex app</h2>
            <p>This action gives each user their own sandbox.</p>
          </div>
          <pre className="code">{`const instabox = new Instabox(components.instabox);

export const start = action({
  handler: async (ctx) =>
    instabox.create(ctx, {
      ownerId: await ownerId(ctx),
      key: "workspace",
    }),
});`}</pre>
          <div className="links">
            <a href="https://github.com/InsForge/instabox-convex#readme">Docs</a>
            <a href="https://github.com/InsForge/instabox-convex/tree/main/demo">Source</a>
          </div>
        </section>
      </main>
    </div>
  );
}

function Meta(props: {
  sandbox: Sandbox | null | undefined;
  pending: Pending;
  error: string | null;
  onPause: () => void;
  onResume: () => void;
}) {
  const now = useNow();
  const { sandbox, pending } = props;
  if (!sandbox) return <div className="meta">{sandbox === null ? "Starting your sandbox…" : ""}</div>;
  const state = sandbox.state;
  const replacing = ending(sandbox, now);
  const pausing = pending === "pause" || state === "pausing" || state === "stopping";
  const resuming = pending === "resume";
  const shown = replacing ? "ending" : pausing ? "pausing" : resuming ? "resuming" : state;
  let button: ReactNode = null;
  if (replacing || pausing || resuming) {
    button = (
      <button className="ghost" disabled aria-busy="true">
        <Spinner /> {replacing ? "Replacing…" : pausing ? "Pausing…" : "Resuming…"}
      </button>
    );
  } else if (state === "ready") {
    button = (
      <button className="ghost" onClick={props.onPause}>
        Pause
      </button>
    );
  } else if (state === "paused" || state === "stopped") {
    button = (
      <button className="ghost" onClick={props.onResume}>
        Resume
      </button>
    );
  }
  return (
    <div className="meta">
      {props.error && (
        <span className="meta-error" title={props.error}>
          {props.error}
        </span>
      )}
      {sandbox.sandbox?.name && <span>{sandbox.sandbox.name}</span>}
      <span className={`state state-${shown}`}>● {shown}</span>
      {sandbox.expiresAt !== null && !replacing && (
        <span title="The demo deletes the sandbox then">{clock(sandbox.expiresAt - now)}</span>
      )}
      {button}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }
  return (
    <button className="copy" onClick={copy} aria-label={`Copy ${text}`}>
      <span>{text}</span>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

function Agent({ turns, ready }: { turns: Turn[] | undefined; ready: boolean }) {
  const ask = useMutation(api.agent.ask);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const working = turns?.at(-1)?.state === "running";
  const value = draft ?? (turns && turns.length > 0 ? "" : DEFAULT_PROMPT);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
  }, [turns]);

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const prompt = value.trim();
    if (!prompt || working || !ready) return;
    setError(null);
    try {
      await ask({ prompt });
      setDraft("");
    } catch (failure) {
      setError(message(failure));
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <div className="pane">
      <div className="log" ref={log}>
        {turns?.map((turn) => (
          <div className="turn" key={turn._id}>
            <div className="ask">{turn.prompt}</div>
            {turn.steps.length > 0 && (
              <ul className="steps">
                {turn.steps.map((step) => (
                  <li key={step.callId} className={`step step-${step.state}`}>
                    {step.state === "running" ? <Spinner /> : step.state === "done" ? <CheckIcon /> : <CrossIcon />}
                    <code className="tool">{step.tool}</code>
                    <code className="detail">{step.detail}</code>
                  </li>
                ))}
              </ul>
            )}
            {turn.state === "running" && turn.steps.every((step) => step.state !== "running") && (
              <div className="thinking">
                <Spinner /> Working…
              </div>
            )}
            {turn.reply && <div className="reply">{turn.reply}</div>}
            {turn.error && <div className="reply error">{turn.error}</div>}
          </div>
        ))}
      </div>
      <form className="composer" onSubmit={send}>
        <label htmlFor="ask" className="sr-only">
          Ask the agent
        </label>
        <textarea
          id="ask"
          rows={2}
          value={value}
          placeholder="Ask the agent…"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="primary" disabled={working || !ready || !value.trim()}>
          {working ? "Working…" : "Send"}
        </button>
      </form>
      {error && <p className="note error">{error}</p>}
    </div>
  );
}

function Terminal({ ready, onRun }: { ready: boolean; onRun: (command: string) => void }) {
  const run = useAction(api.box.run);
  const [entries, setEntries] = useState<{ command: string; result?: Result; error?: string }[]>([]);
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [entries, running]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = command.trim();
    if (!text || running || !ready) return;
    setRunning(true);
    setCommand("");
    onRun(text);
    // The command shows at once; its output fills in when it returns.
    setEntries((list) => [...list, { command: text }]);
    const settle = (done: { result?: Result; error?: string }) =>
      setEntries((list) => list.map((entry, i) => (i === list.length - 1 ? { ...entry, ...done } : entry)));
    try {
      settle({ result: await run({ command: text }) });
    } catch (error) {
      settle({ error: message(error) });
    } finally {
      setRunning(false);
      setTimeout(() => input.current?.focus());
    }
  }

  return (
    <div className="pane terminal" onClick={() => input.current?.focus()}>
      <div className="log mono" ref={log}>
        {entries.map((entry, i) => (
          <div key={i} className="entry">
            <div className="line">
              <span className="prompt">$</span> {entry.command}
              {!entry.result && !entry.error && <Spinner />}
            </div>
            {entry.result?.stdout && <div className="out">{entry.result.stdout}</div>}
            {entry.result?.stderr && <div className="out err">{entry.result.stderr}</div>}
            {entry.result && entry.result.exitCode !== 0 && <div className="out err">exit {entry.result.exitCode}</div>}
            {entry.error && <div className="out err">{entry.error}</div>}
          </div>
        ))}
        <form onSubmit={submit} className="line" hidden={running}>
          <span className="prompt">$</span>
          <label htmlFor="command" className="sr-only">
            Command
          </label>
          <input
            id="command"
            ref={input}
            value={command}
            onChange={(event) => setCommand(event.target.value)}
            disabled={running || !ready}
            autoComplete="off"
            spellCheck={false}
          />
        </form>
      </div>
    </div>
  );
}

function Desktop(props: {
  sandbox: Sandbox | null | undefined;
  pending: Pending;
  error: string | null;
  onRetry: () => void;
  onResume: () => void;
  onLink: () => void;
}) {
  const desktop = useAction(api.box.desktop);
  const [link, setLink] = useState<{ id: string; url: string } | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkAttempt, setLinkAttempt] = useState(0);
  const asking = useRef(false);
  const now = useNow();
  const { sandbox } = props;
  const id = sandbox?.sandboxId;
  const ready = sandbox?.state === "ready";

  // A paused desktop drops its connection: ask for a new link once it is ready again.
  useEffect(() => {
    if (!ready) setLink(null);
  }, [ready]);
  useEffect(() => {
    if (!ready || !id || (link && link.id === id) || asking.current) return;
    asking.current = true;
    setLinkError(null);
    props.onLink();
    desktop({})
      .then((result) => setLink({ id, url: result.url }))
      .catch((error) => setLinkError(message(error)))
      .finally(() => (asking.current = false));
  }, [ready, id, link, desktop, linkAttempt]);

  const state = sandbox?.state;
  let overlay: ReactNode = null;
  if (props.error && !sandbox) {
    overlay = (
      <>
        <p>{props.error}</p>
        <button className="ghost" onClick={props.onRetry}>
          Try again
        </button>
      </>
    );
  } else if (sandbox && ending(sandbox, now)) {
    overlay = (
      <p>
        <Spinner /> Your 10 minutes are up. Starting a new sandbox…
      </p>
    );
  } else if (!sandbox || state === "creating") {
    overlay = (
      <p>
        <Spinner /> Starting your sandbox…
      </p>
    );
  } else if (props.pending === "resume" || state === "starting") {
    overlay = (
      <p>
        <Spinner /> {props.pending === "resume" ? "Resuming…" : "Starting your sandbox…"}
      </p>
    );
  } else if (props.pending === "pause" || state === "pausing" || state === "stopping") {
    overlay = (
      <p>
        <Spinner /> Pausing…
      </p>
    );
  } else if (state === "paused" || state === "stopped") {
    overlay = (
      <>
        <p>The sandbox is {state}.</p>
        <button className="ghost" onClick={props.onResume}>
          Resume
        </button>
      </>
    );
  } else if (state === "error") {
    overlay = <p>{sandbox.lastError ?? "The sandbox is in error."}</p>;
  } else if (linkError) {
    overlay = (
      <>
        <p>{linkError}</p>
        <button
          className="ghost"
          onClick={() => {
            setLinkError(null);
            setLinkAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </>
    );
  } else if (!link) {
    overlay = (
      <p>
        <Spinner /> Opening the desktop…
      </p>
    );
  }

  return (
    <div className="screen">
      {link && ready && (
        <iframe src={link.url} title="The sandbox's desktop" allow="clipboard-read; clipboard-write; fullscreen" />
      )}
      {overlay && <div className="overlay">{overlay}</div>}
    </div>
  );
}

function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

function CheckIcon() {
  return (
    <svg className="icon ok" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12l5 5L20 7" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg className="icon bad" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg className="icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}
