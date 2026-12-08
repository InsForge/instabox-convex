// A fake instabox REST API for tests: one sandbox, with lifecycle changes that the settle loop completes.
import { vi } from "vitest";

export const owner = { ownerId: "user-1", key: "main" };
export const ID = "m_aaaaaaaaaaaaaaaaaaaaaaaaaa";

export type Call = { method: string; path: string; query: URLSearchParams; headers: Record<string, string>; body: unknown };

/**
 * A fake instabox with one sandbox. A lifecycle change sets a transitional state and an operation;
 * reading that operation (as the settle loop does) completes it.
 */
export function fakeInstabox() {
  const calls: Call[] = [];
  const box = {
    exists: false,
    state: "creating",
    ready: false,
    operationId: null as string | null,
    final: { state: "running", ready: true },
    desktopInstalled: true,
  };
  let ops = 0;
  let refuse: { status: number; code: string } | null = null;
  let dropNextCreate = false;
  let beforeCreateAnswer: (() => Promise<unknown>) | null = null;
  let failMachineRead = false;
  let beforeMachineAnswer: (() => Promise<unknown>) | null = null;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const error = (status: number, code: string) => json({ error: { code, message: code } }, status);
  const machine = () => ({
    id: ID,
    name: "box-1234abcd",
    state: box.state,
    desiredState: box.final.state,
    operationId: box.operationId,
    runtime: { ready: box.ready },
    template: { id: "agent-browser" },
    archiveAt: null,
    deleteAt: null,
    autoSuspendAfterSeconds: 1800,
    createdAt: "2026-12-07T00:00:00Z",
    updatedAt: "2026-12-07T00:00:00Z",
    spec: { vcpus: 4, memMiB: 8192 },
    extra: { ignored: true },
  });
  const begin = (state: string, final: { state: string; ready: boolean }, type: string) => {
    box.state = state;
    box.ready = false;
    box.operationId = `op_${++ops}`;
    box.final = final;
    return json({ id: box.operationId, machineId: ID, type, state: "running", error: null }, 202);
  };

  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const path = url.pathname;
    const headers = (init.headers ?? {}) as Record<string, string>;
    const isJson = headers["Content-Type"] === "application/json";
    const body = init.body === undefined ? undefined : isJson ? JSON.parse(String(init.body)) : init.body;
    calls.push({ method, path, query: url.searchParams, headers, body });

    if (method === "POST" && path === "/v1/machines") {
      if (refuse) return error(refuse.status, refuse.code);
      box.exists = true;
      const answer = begin("creating", { state: "running", ready: true }, "create");
      const hook = beforeCreateAnswer;
      beforeCreateAnswer = null;
      if (hook) await hook();
      if (dropNextCreate) {
        dropNextCreate = false;
        throw new TypeError("network error: the answer was lost");
      }
      return answer;
    }
    if (method === "POST" && path === `/v1/machines/${ID}/fork`) {
      return json({ id: "op_fork", machineId: "m_bbbbbbbbbbbbbbbbbbbbbbbbbb", type: "create", state: "running" }, 202);
    }
    if (method === "GET" && path === "/v1/machines/m_bbbbbbbbbbbbbbbbbbbbbbbbbb") {
      return json({ ...machine(), id: "m_bbbbbbbbbbbbbbbbbbbbbbbbbb", state: "running", runtime: { ready: true }, operationId: null });
    }
    if (method === "GET" && path.startsWith("/v1/operations/")) {
      if (box.operationId && path.endsWith(box.operationId)) {
        box.state = box.final.state;
        box.ready = box.final.ready;
        box.operationId = null;
      }
      return json({ id: path.split("/").at(-1), machineId: ID, type: "create", state: "succeeded", error: null });
    }
    if (method === "GET" && path === `/v1/machines/${ID}` && beforeMachineAnswer) {
      const hook = beforeMachineAnswer;
      beforeMachineAnswer = null;
      await hook();
    }
    if (!box.exists) return error(404, "not_found");
    if (method === "GET" && path === `/v1/machines/${ID}`) {
      if (failMachineRead) {
        failMachineRead = false;
        return error(503, "unavailable");
      }
      return json(machine());
    }
    if (method === "POST" && path === `/v1/machines/${ID}/suspend`) {
      return begin("suspending", { state: "suspended", ready: false }, "suspend");
    }
    if (method === "POST" && path === `/v1/machines/${ID}/resume`) {
      return begin("resuming", { state: "running", ready: true }, "resume");
    }
    if (method === "POST" && path === `/v1/machines/${ID}/start`) {
      return begin("starting", { state: "running", ready: true }, "start");
    }
    if (method === "POST" && path === `/v1/machines/${ID}/stop`) {
      return begin("stopping", { state: "stopped", ready: false }, "stop");
    }
    if (method === "DELETE" && path === `/v1/machines/${ID}`) {
      box.exists = false;
      return json({ id: "op_del", machineId: ID, type: "delete", state: "queued" }, 202);
    }
    if (method === "POST" && path === `/v1/machines/${ID}/exec`) {
      const cmd = (body as { cmd: string }).cmd;
      if (cmd.includes("instabox-job") && cmd.includes("setsid -f bash")) {
        return json({ stdout: "4242\n", stderr: "", exitCode: 0, timedOut: false, truncated: false });
      }
      if (cmd.includes("instabox-no-job")) {
        // "héllo\n": the first read ends inside "é" while the job runs; the job then exits.
        const out = cmd.includes("off='0'") ? "running\n" + btoa("h\xc3") : "exited 0 - - -\n" + btoa("\xc3\xa9llo\n");
        return json({ stdout: out, stderr: "", exitCode: 0, timedOut: false, truncated: false });
      }
      return json({ stdout: "hi\n", stderr: "", exitCode: 3, timedOut: false, truncated: false, oomKilled: false });
    }
    if (method === "GET" && path === `/v1/machines/${ID}/files/content`) {
      const file = url.searchParams.get("path");
      if (file === "/data/home/notes.txt") return new Response("ship it\n");
      if (file === "/data/home/logo.png") return new Response(new Uint8Array([0xff, 0xfe, 0x00]));
      if (file === "/data/home/big.bin") {
        // 5 MiB in 1 MiB chunks, with no Content-Length.
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent++ < 5) controller.enqueue(new Uint8Array(1 << 20));
            else controller.close();
          },
        });
        return new Response(stream);
      }
      return error(404, "not_found");
    }
    if (method === "PUT" && path === `/v1/machines/${ID}/files`) {
      const bytes = body as Uint8Array;
      return json({ path: url.searchParams.get("path"), size: bytes.length, sha256: "x", mode: "0644", created: true }, 201);
    }
    if (method === "GET" && path === `/v1/machines/${ID}/files`) {
      return json({
        path: "/data/home",
        type: "dir",
        size: 0,
        mode: "drwxr-xr-x",
        modTime: "2026-12-07T00:00:00Z",
        entries: [{ name: "app", type: "dir", size: 0, mode: "drwxr-xr-x", modTime: "2026-12-07T00:00:00Z" }],
      });
    }
    if (method === "POST" && path === `/v1/machines/${ID}/ports`) {
      const { access } = body as { access?: string };
      const port = { id: "pp_1", machineId: ID, port: 8000, name: "Port 8000", url: `https://8000-box.instabox.dev`, createdAt: "x" };
      if (access === "private") {
        return json({ ...port, access, token: "ibp_t", tokenUrl: `${port.url}/?_token=ibp_t` }, 201);
      }
      return json({ ...port, access: "public" }, 201);
    }
    if (method === "POST" && path === `/v1/machines/${ID}/desktop`) {
      if (!box.desktopInstalled) {
        return json({ installed: false, running: false, hint: "The desktop is not installed, and start does not install it." });
      }
      return json({ installed: true, running: true, controller: "agent" });
    }
    if (method === "POST" && path === `/v1/machines/${ID}/desktop/stream`) {
      return json({ url: "https://dashboard.instabox.sh/desktop/m#token=t", expiresAt: "2026-12-07T01:00:00Z" });
    }
    return error(404, "not_found");
  });
  return {
    calls,
    box,
    refuseCreates(status: number, code: string) {
      refuse = { status, code };
    },
    acceptCreates() {
      refuse = null;
    },
    loseNextCreateAnswer() {
      dropNextCreate = true;
    },
    /** Run `hook` after instabox makes the next sandbox and before its answer reaches the component. */
    beforeNextCreateAnswer(hook: () => Promise<unknown>) {
      beforeCreateAnswer = hook;
    },
    /** Run `hook` while instabox answers the next read of the sandbox, before the answer reaches the component. */
    beforeNextMachineAnswer(hook: () => Promise<unknown>) {
      beforeMachineAnswer = hook;
    },
    /** The next read of the sandbox fails with 503. */
    failNextMachineRead() {
      failMachineRead = true;
    },
  };
}

export const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === "POST" && c.path === path);
