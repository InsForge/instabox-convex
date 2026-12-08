import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
  GenericActionCtx,
  GenericDataModel,
  GenericQueryCtx,
} from "convex/server";
import type { ComponentApi } from "../component/_generated/component.js";

type QueryCtx = Pick<GenericQueryCtx<GenericDataModel>, "runQuery">;
type ActionCtx = Pick<GenericActionCtx<GenericDataModel>, "runAction" | "runQuery">;

/** Every call names a sandbox by (ownerId, key). Your app picks both; derive ownerId from ctx.auth, never from the browser. */
export type SandboxRef = { ownerId: string; key: string };

type Args<F extends FunctionReference<"action" | "query", "internal">> = FunctionArgs<F>;
type Ret<F extends FunctionReference<"action" | "query", "internal">> = Promise<FunctionReturnType<F>>;
type Api = ComponentApi;

/** A sandbox record as `get` and `list` return it. */
export type SandboxRecord = NonNullable<FunctionReturnType<Api["sandboxes"]["get"]>>;

/**
 * instabox sandboxes from Convex. Keep one instance in your `convex/` folder:
 *
 *   export const instabox = new Instabox(components.instabox);
 *
 * `get` and `list` are reactive queries; everything else runs from actions.
 */
export class Instabox {
  constructor(public readonly component: ComponentApi) {}

  /** The cached record, live: `state` goes creating -> starting -> ready without your app polling. */
  get(ctx: QueryCtx, args: SandboxRef): Ret<Api["sandboxes"]["get"]> {
    return ctx.runQuery(this.component.sandboxes.get, args);
  }
  list(ctx: QueryCtx, args: Args<Api["sandboxes"]["list"]>): Ret<Api["sandboxes"]["list"]> {
    return ctx.runQuery(this.component.sandboxes.list, args);
  }

  /** Create, or return the sandbox already created for this key. Retry-safe. */
  create(ctx: ActionCtx, args: Args<Api["lifecycle"]["create"]>): Ret<Api["lifecycle"]["create"]> {
    return ctx.runAction(this.component.lifecycle.create, args);
  }
  /** Pull the live state from instabox, e.g. after an idle pause. */
  refresh(ctx: ActionCtx, args: SandboxRef): Ret<Api["lifecycle"]["refresh"]> {
    return ctx.runAction(this.component.lifecycle.refresh, args);
  }
  /** Keep memory and running programs, stop paying for compute. `resume` continues where it left off. */
  pause(ctx: ActionCtx, args: SandboxRef): Ret<Api["lifecycle"]["pause"]> {
    return ctx.runAction(this.component.lifecycle.pause, args);
  }
  /** Run a paused or stopped sandbox again. */
  resume(ctx: ActionCtx, args: SandboxRef): Ret<Api["lifecycle"]["resume"]> {
    return ctx.runAction(this.component.lifecycle.resume, args);
  }
  /** Shut down; files are kept. */
  stop(ctx: ActionCtx, args: Args<Api["lifecycle"]["stop"]>): Ret<Api["lifecycle"]["stop"]> {
    return ctx.runAction(this.component.lifecycle.stop, args);
  }
  /** Copy a sandbox's disks into a new one under `newKey`. */
  fork(ctx: ActionCtx, args: Args<Api["lifecycle"]["fork"]>): Ret<Api["lifecycle"]["fork"]> {
    return ctx.runAction(this.component.lifecycle.fork, args);
  }
  /** Permanently delete the sandbox. Irreversible; its snapshots are kept. */
  destroy(ctx: ActionCtx, args: SandboxRef): Ret<Api["lifecycle"]["destroy"]> {
    return ctx.runAction(this.component.lifecycle.destroy, args);
  }

  /** Run a command and wait for it (up to 600 s). */
  exec(ctx: ActionCtx, args: Args<Api["exec"]["exec"]>): Ret<Api["exec"]["exec"]> {
    return ctx.runAction(this.component.exec.exec, args);
  }
  /** Start a background command with no time limit. */
  spawn(ctx: ActionCtx, args: Args<Api["exec"]["spawn"]>): Ret<Api["exec"]["spawn"]> {
    return ctx.runAction(this.component.exec.spawn, args);
  }
  /** A background command's status and output from `offset`. */
  jobStatus(ctx: ActionCtx, args: Args<Api["exec"]["jobStatus"]>): Ret<Api["exec"]["jobStatus"]> {
    return ctx.runAction(this.component.exec.jobStatus, args);
  }
  killJob(ctx: ActionCtx, args: Args<Api["exec"]["killJob"]>): Ret<Api["exec"]["killJob"]> {
    return ctx.runAction(this.component.exec.killJob, args);
  }

  readFile(ctx: ActionCtx, args: Args<Api["files"]["readFile"]>): Ret<Api["files"]["readFile"]> {
    return ctx.runAction(this.component.files.readFile, args);
  }
  writeFile(ctx: ActionCtx, args: Args<Api["files"]["writeFile"]>): Ret<Api["files"]["writeFile"]> {
    return ctx.runAction(this.component.files.writeFile, args);
  }
  listFiles(ctx: ActionCtx, args: Args<Api["files"]["listFiles"]>): Ret<Api["files"]["listFiles"]> {
    return ctx.runAction(this.component.files.listFiles, args);
  }

  /** An HTTPS URL for a port in the sandbox. */
  publishPort(ctx: ActionCtx, args: Args<Api["access"]["publishPort"]>): Ret<Api["access"]["publishPort"]> {
    return ctx.runAction(this.component.access.publishPort, args);
  }
  unpublishPort(ctx: ActionCtx, args: Args<Api["access"]["unpublishPort"]>): Ret<Api["access"]["unpublishPort"]> {
    return ctx.runAction(this.component.access.unpublishPort, args);
  }
  /** A short-lived link to watch (or use) the sandbox's desktop in a browser or an iframe. */
  desktopLink(ctx: ActionCtx, args: Args<Api["access"]["desktopLink"]>): Ret<Api["access"]["desktopLink"]> {
    return ctx.runAction(this.component.access.desktopLink, args);
  }
}
