import { definePlugin } from '@maocode/kernel'
import { migrate } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { workspaceOperations } from './contracts.ts'
import { makeJj } from './jj.ts'
import { makeStore, migrations } from './store.ts'
import { workspaceContributions } from './workspaces.ts'

export interface WorkspaceJjOptions {
  /** Revision a new workspace branches from unless `workspaces.create` names one. Default `main`. */
  readonly base?: string
  /**
   * Provision a workspace when `threads.create` creates the thread, instead of waiting for `workspaces.create`.
   * Off by default: an installation that wants per-thread isolation passes the project root here.
   */
  readonly autoWorkspace?: { readonly projectRoot: string; readonly base?: string }
  /** Parent directory for `thread-<id>` workspace folders. Default `<project>/../<project name>-threads`. */
  readonly workspacesDirectory?: string
  /** Extra environment for the `jj` child process, for example `JJ_USER` / `JJ_EMAIL`. Merged over the host's. */
  readonly environment?: Readonly<Record<string, string | undefined>>
  /** The `jj` executable; `jj` on `PATH` by default. */
  readonly command?: string
  /** A `jj` command still running after this long is killed. Default 60 s. */
  readonly timeoutMs?: number
}

/**
 * One JJ workspace per thread, beside the project, with integrate and remove as operations and a `workspace.root`
 * implementation that scopes the file and shell tools to the calling thread's workspace.
 *
 * Setup needs the `SqlClient` the entry point provides (the workspace records), plus `FileSystem`, `Path` and
 * `ChildProcessSpawner` (all in `NodeServices.layer`). It contributes to `workspace.root`, which `@maocode/tools-core`
 * defines, so load both in the same kernel.
 */
export const workspaceJjPlugin = (options: WorkspaceJjOptions = {}) =>
  definePlugin({
    id: 'workspace-jj',
    version: '0.1.0',
    operations: workspaceOperations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* migrate({ plugin: 'workspace-jj', migrations })
      const jj = yield* makeJj({
        command: options.command ?? 'jj',
        environment: options.environment ?? {},
        timeoutMs: options.timeoutMs ?? 60_000,
      })
      return workspaceContributions({
        store: makeStore(sql),
        jj,
        fs,
        path,
        base: options.base ?? 'main',
        workspacesDirectory: options.workspacesDirectory,
        autoWorkspace: options.autoWorkspace,
      })
    }),
  })
