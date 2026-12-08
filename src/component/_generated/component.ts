/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    access: {
      desktopLink: FunctionReference<
        "action",
        "internal",
        {
          key: string;
          ownerId: string;
          ttlSeconds?: number;
          viewOnly?: boolean;
        },
        { expiresAt: string; url: string },
        Name
      >;
      publishPort: FunctionReference<
        "action",
        "internal",
        {
          access?: "public" | "private";
          key: string;
          ownerId: string;
          port: number;
          rotateToken?: boolean;
        },
        { access: string; port: number; tokenUrl?: string; url: string },
        Name
      >;
      unpublishPort: FunctionReference<
        "action",
        "internal",
        { key: string; ownerId: string; port: number },
        null,
        Name
      >;
    };
    exec: {
      exec: FunctionReference<
        "action",
        "internal",
        {
          command: string;
          cwd?: string;
          env?: Record<string, string>;
          key: string;
          ownerId: string;
          stdin?: string;
          timeoutSeconds?: number;
        },
        {
          exitCode: number;
          oomKilled?: boolean;
          stderr: string;
          stdout: string;
          timedOut: boolean;
          truncated: boolean;
        },
        Name
      >;
      jobStatus: FunctionReference<
        "action",
        "internal",
        {
          jobId: string;
          key: string;
          offset?: number;
          ownerId: string;
          waitSeconds?: number;
        },
        {
          exitCode: number | null;
          nextOffset: number;
          output: string;
          status: "running" | "exited" | "lost";
        },
        Name
      >;
      killJob: FunctionReference<
        "action",
        "internal",
        { key: string; ownerId: string; pid: number },
        boolean,
        Name
      >;
      spawn: FunctionReference<
        "action",
        "internal",
        {
          command: string;
          cwd?: string;
          env?: Record<string, string>;
          key: string;
          ownerId: string;
        },
        { jobId: string; pid: number },
        Name
      >;
    };
    files: {
      listFiles: FunctionReference<
        "action",
        "internal",
        { key: string; ownerId: string; path?: string },
        {
          entries: Array<{
            modTime: string;
            name: string;
            path: string;
            size: number;
            type: string;
          }>;
          path: string;
          truncated: boolean;
        },
        Name
      >;
      readFile: FunctionReference<
        "action",
        "internal",
        {
          encoding?: "utf8" | "base64";
          key: string;
          ownerId: string;
          path: string;
        },
        string,
        Name
      >;
      writeFile: FunctionReference<
        "action",
        "internal",
        {
          content: string;
          encoding?: "utf8" | "base64";
          key: string;
          mode?: string;
          ownerId: string;
          path: string;
        },
        { path: string; size: number },
        Name
      >;
    };
    lifecycle: {
      create: FunctionReference<
        "action",
        "internal",
        {
          key: string;
          options?: {
            archiveSeconds?: number;
            autoSuspendAfterSeconds?: number;
            deleteAfterSeconds?: number;
            env?: Record<string, string>;
            maxRunMinutes?: number;
            memMiB?: number;
            metadata?: Record<string, string>;
            name?: string;
            snapshotId?: string;
            template?: string;
            vault?: boolean;
            vcpus?: number;
          };
          ownerId: string;
        },
        {
          key: string;
          lastError?: string;
          ownerId: string;
          sandbox?: {
            archiveAt?: string | null;
            autoSuspendAfterSeconds?: number | null;
            createdAt?: string | null;
            deleteAt?: string | null;
            errorCode?: string;
            errorMessage?: string;
            id: string;
            name: string;
            operationId: string | null;
            ready: boolean;
            readyAt?: string | null;
            snapshotId?: string;
            state: string;
            templateId?: string;
            updatedAt?: string | null;
          };
          sandboxId?: string;
          state:
            | "creating"
            | "starting"
            | "ready"
            | "pausing"
            | "paused"
            | "stopping"
            | "stopped"
            | "deleting"
            | "deleted"
            | "error";
          updatedAt: number;
        },
        Name
      >;
      destroy: FunctionReference<
        "action",
        "internal",
        { key: string; ownerId: string },
        null,
        Name
      >;
      fork: FunctionReference<
        "action",
        "internal",
        {
          key: string;
          newKey: string;
          options?: {
            autoSuspendAfterSeconds?: number;
            deleteAfterSeconds?: number;
            maxRunMinutes?: number;
            metadata?: Record<string, string>;
            name?: string;
          };
          ownerId: string;
        },
        {
          key: string;
          lastError?: string;
          ownerId: string;
          sandbox?: {
            archiveAt?: string | null;
            autoSuspendAfterSeconds?: number | null;
            createdAt?: string | null;
            deleteAt?: string | null;
            errorCode?: string;
            errorMessage?: string;
            id: string;
            name: string;
            operationId: string | null;
            ready: boolean;
            readyAt?: string | null;
            snapshotId?: string;
            state: string;
            templateId?: string;
            updatedAt?: string | null;
          };
          sandboxId?: string;
          state:
            | "creating"
            | "starting"
            | "ready"
            | "pausing"
            | "paused"
            | "stopping"
            | "stopped"
            | "deleting"
            | "deleted"
            | "error";
          updatedAt: number;
        },
        Name
      >;
      pause: FunctionReference<
        "action",
        "internal",
        { key: string; ownerId: string },
        {
          key: string;
          lastError?: string;
          ownerId: string;
          sandbox?: {
            archiveAt?: string | null;
            autoSuspendAfterSeconds?: number | null;
            createdAt?: string | null;
            deleteAt?: string | null;
            errorCode?: string;
            errorMessage?: string;
            id: string;
            name: string;
            operationId: string | null;
            ready: boolean;
            readyAt?: string | null;
            snapshotId?: string;
            state: string;
            templateId?: string;
            updatedAt?: string | null;
          };
          sandboxId?: string;
          state:
            | "creating"
            | "starting"
            | "ready"
            | "pausing"
            | "paused"
            | "stopping"
            | "stopped"
            | "deleting"
            | "deleted"
            | "error";
          updatedAt: number;
        },
        Name
      >;
      refresh: FunctionReference<
        "action",
        "internal",
        { key: string; ownerId: string },
        {
          key: string;
          lastError?: string;
          ownerId: string;
          sandbox?: {
            archiveAt?: string | null;
            autoSuspendAfterSeconds?: number | null;
            createdAt?: string | null;
            deleteAt?: string | null;
            errorCode?: string;
            errorMessage?: string;
            id: string;
            name: string;
            operationId: string | null;
            ready: boolean;
            readyAt?: string | null;
            snapshotId?: string;
            state: string;
            templateId?: string;
            updatedAt?: string | null;
          };
          sandboxId?: string;
          state:
            | "creating"
            | "starting"
            | "ready"
            | "pausing"
            | "paused"
            | "stopping"
            | "stopped"
            | "deleting"
            | "deleted"
            | "error";
          updatedAt: number;
        },
        Name
      >;
      resume: FunctionReference<
        "action",
        "internal",
        { key: string; ownerId: string },
        {
          key: string;
          lastError?: string;
          ownerId: string;
          sandbox?: {
            archiveAt?: string | null;
            autoSuspendAfterSeconds?: number | null;
            createdAt?: string | null;
            deleteAt?: string | null;
            errorCode?: string;
            errorMessage?: string;
            id: string;
            name: string;
            operationId: string | null;
            ready: boolean;
            readyAt?: string | null;
            snapshotId?: string;
            state: string;
            templateId?: string;
            updatedAt?: string | null;
          };
          sandboxId?: string;
          state:
            | "creating"
            | "starting"
            | "ready"
            | "pausing"
            | "paused"
            | "stopping"
            | "stopped"
            | "deleting"
            | "deleted"
            | "error";
          updatedAt: number;
        },
        Name
      >;
      stop: FunctionReference<
        "action",
        "internal",
        { discardMemory?: boolean; key: string; ownerId: string },
        {
          key: string;
          lastError?: string;
          ownerId: string;
          sandbox?: {
            archiveAt?: string | null;
            autoSuspendAfterSeconds?: number | null;
            createdAt?: string | null;
            deleteAt?: string | null;
            errorCode?: string;
            errorMessage?: string;
            id: string;
            name: string;
            operationId: string | null;
            ready: boolean;
            readyAt?: string | null;
            snapshotId?: string;
            state: string;
            templateId?: string;
            updatedAt?: string | null;
          };
          sandboxId?: string;
          state:
            | "creating"
            | "starting"
            | "ready"
            | "pausing"
            | "paused"
            | "stopping"
            | "stopped"
            | "deleting"
            | "deleted"
            | "error";
          updatedAt: number;
        },
        Name
      >;
    };
    sandboxes: {
      get: FunctionReference<
        "query",
        "internal",
        { key: string; ownerId: string },
        {
          key: string;
          lastError?: string;
          ownerId: string;
          sandbox?: {
            archiveAt?: string | null;
            autoSuspendAfterSeconds?: number | null;
            createdAt?: string | null;
            deleteAt?: string | null;
            errorCode?: string;
            errorMessage?: string;
            id: string;
            name: string;
            operationId: string | null;
            ready: boolean;
            readyAt?: string | null;
            snapshotId?: string;
            state: string;
            templateId?: string;
            updatedAt?: string | null;
          };
          sandboxId?: string;
          state:
            | "creating"
            | "starting"
            | "ready"
            | "pausing"
            | "paused"
            | "stopping"
            | "stopped"
            | "deleting"
            | "deleted"
            | "error";
          updatedAt: number;
        } | null,
        Name
      >;
      list: FunctionReference<
        "query",
        "internal",
        { limit?: number; ownerId: string },
        Array<{
          key: string;
          lastError?: string;
          ownerId: string;
          sandbox?: {
            archiveAt?: string | null;
            autoSuspendAfterSeconds?: number | null;
            createdAt?: string | null;
            deleteAt?: string | null;
            errorCode?: string;
            errorMessage?: string;
            id: string;
            name: string;
            operationId: string | null;
            ready: boolean;
            readyAt?: string | null;
            snapshotId?: string;
            state: string;
            templateId?: string;
            updatedAt?: string | null;
          };
          sandboxId?: string;
          state:
            | "creating"
            | "starting"
            | "ready"
            | "pausing"
            | "paused"
            | "stopping"
            | "stopped"
            | "deleting"
            | "deleted"
            | "error";
          updatedAt: number;
        }>,
        Name
      >;
    };
  };
