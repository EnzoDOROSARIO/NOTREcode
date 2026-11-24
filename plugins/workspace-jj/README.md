# @maocode/workspace-jj

One [Jujutsu](https://jj-vcs.dev) workspace per thread, beside the project, so parallel agents never edit the same
checkout. The thread's work can be snapshotted, inspected, integrated onto the base bookmark and removed, and the file
and shell tools resolve paths in the thread's workspace automatically.

## Operations (`@maocode/workspace-jj/contracts`)

| Operation              | Kind     | What it does                                                                                                                                                                                              |
| ---------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces.create`    | mutation | `jj workspace add <dir> --name thread-<id> -r <base>` for a thread and records it. Default directory `<project>/../<project name>-threads/thread-<id>`, default base `main`. A thread gets one workspace. |
| `workspaces.get`       | query    | The thread's recorded workspace, or `WorkspaceNotFound`.                                                                                                                                                  |
| `workspaces.list`      | query    | Every recorded workspace, oldest first, optionally only one project's.                                                                                                                                    |
| `workspaces.status`    | query    | `jj status` in the workspace plus the revisions above its base (newest first, empty working-copy changes included).                                                                                       |
| `workspaces.snapshot`  | mutation | `jj describe -m <message>` on the current change, then `jj new`: the described revision is what integrate lands.                                                                                          |
| `workspaces.integrate` | mutation | Rebases the workspace's revisions onto its base, reports conflicts from `conflicts()`, then advances the base bookmark when it is clean and the base is a local bookmark. Never pushes or fetches.        |
| `workspaces.remove`    | mutation | `jj workspace forget`, delete the folder and drop the record. Requires `confirm: true`; refuses unintegrated work unless `force: true`.                                                                   |

It also contributes an `impl` of `@maocode/tools-core`'s `workspace.root` (query), so `fs.*`, `shell.run` and any other
tool that asks for the workspace root run inside the calling thread's workspace.

Every error is a `Schema.TaggedError` with a recovery `hint`: `JjCommandFailed`, `WorkspaceNotFound`, `WorkspaceExists`,
`WorkspaceMissingDirectory`, `WorkspaceProjectNotFound`, `WorkspaceHasChanges`, `WorkspaceRemoveNotConfirmed`,
`WorkspaceStorageFailure`, `WorkspaceIoFailure`.

## Plugin, options, layers

`workspaceJjPlugin(options?)`:

- `base` (default `main`): revision a new workspace branches from unless `workspaces.create` names one.
- `workspacesDirectory`: parent for `thread-<id>` folders (default `<project>/../<project name>-threads`).
- `environment`: extra environment for the `jj` child process; set `JJ_USER` / `JJ_EMAIL` on a machine without a JJ
  identity. Merged over the host environment.
- `command` (default `jj`) and `timeoutMs` (default 60 s) for the child process.
- `autoWorkspace: { projectRoot, base? }` (off by default): contribute an `around` on `threads.create` that creates the
  new thread's workspace in the same call, so tools scoped to the thread work in it without a second explicit
  `workspaces.create`. `base` defaults to the plugin's `base`. If provisioning fails, the around archives the thread it
  just created and fails with the JJ reason plus the recovery path; a half-created thread never stays usable in the
  project root.

Setup needs `SqlClient` (the `@maocode/storage-sqlite` layer, whose migrations it applies) and `FileSystem`, `Path`,
`ChildProcessSpawner` (all in `@effect/platform-node`'s `NodeServices.layer`). There is no service to provide: the
plugin's setup captures the store and the JJ runner in its contributions. It contributes to `workspace.root`, which
`@maocode/tools-core` defines, so load both plugins in one kernel; with `autoWorkspace` it also contributes to
`threads.create`, which `@maocode/threads` defines, so that plugin must be loaded too.

```ts
import { NodeServices } from '@effect/platform-node'
import { makeKernel } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { workspaceJjPlugin } from '@maocode/workspace-jj'
import { workspacesCreate, workspacesIntegrate, workspacesSnapshot } from '@maocode/workspace-jj/contracts'
import { Effect, Layer } from 'effect'

const program = Effect.gen(function* () {
  const kernel = yield* makeKernel([workspaceJjPlugin({ base: 'main' }), toolsCorePlugin()])
  const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: '/code/app' })
  // workspace.path === '/code/app-threads/thread-t1'
  yield* kernel.invoke(workspacesSnapshot, { thread: 't1', message: 'fix login' })
  const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 't1' })
  // integrated.conflicts is empty and `main` now points at the thread's head
})

program.pipe(
  Effect.scoped,
  Effect.provide(Layer.mergeAll(NodeServices.layer, node({ filename: '/tmp/maocode.db' }), Workspace.layer('/code/app'), ShellJobs.layer)),
)
```

## Design decisions

1. **The record is bookkeeping, JJ owns the content.** One `jj_workspaces` row per thread (`thread_id` primary key,
   directory unique) says which workspace belongs to which thread and which base it started from. Status, conflicts
   and diffs are always read from JJ, never cached, so a hand-run `jj` command and the operations never disagree.
2. **`workspace.root` matches the thread per call.** A contribution's static `scope` must name a thread id when the
   plugin is set up, but threads appear at runtime; so the implementation runs at strength `normal` (above tools-core's
   `default`), reads `CurrentInvocation.scope.thread`, and serves that thread's recorded directory when it still exists.
   Otherwise it delegates to the previous (installation) implementation, which keeps a plain kernel working. A storage
   failure is a defect rather than a fallback: silently returning the installation root would write this thread's files
   into another thread's checkout.
3. **Create is two steps, parent first.** JJ creates the destination itself but needs its parent to exist, so the
   plugin creates `<project>/../<project name>-threads` and then runs `jj workspace add`. `--name` is derived from the
   thread id (`thread-<id>`, reduced to path-safe characters) and a JJ workspace name is never reused across records,
   so two threads cannot share one.
4. **Snapshot describes, then starts a new change.** Change ids survive a rewrite, so reading `@` before
   `jj describe -m <message>` followed by `jj new` identifies exactly the revision the message describes. A thread can
   snapshot repeatedly: each snapshot leaves a landed revision and a fresh empty working copy.
5. **Integrate rebases and only then advances.** `jj rebase -s 'roots(<base>..<head>)' -d <base>` moves the oldest
   thread revision and everything above it onto the current base tip; this is a no-op when the base has not moved.
   Conflicts come from `jj log -r 'conflicts()'`; while any exist the base bookmark is left alone and the note says
   how to recover. When the rebase is clean and the base names a local bookmark, `jj bookmark set` advances it to the
   thread head. Nothing is pushed, fetched, abandoned or deleted.
6. **Removal checks the workspace's own revisions.** "Unintegrated changes" means the workspace still has a non-empty
   revision above its base. Comparing a diff against the base instead would call an untouched workspace dirty as soon
   as another thread advanced `main`; the revision check does not. `confirm: true` is mandatory, `force: true` skips the
   check (and allows removing a workspace whose folder is already gone). Forget first: `jj workspace forget` also
   unregisters the git worktree a colocated repository creates, leaving the folder for the plugin to delete.
7. **JJ runs as an argv child process, never a shell.** Revsets and descriptions are arguments, so nothing is quoted or
   re-parsed. Environment is the host's plus the plugin's overrides, output is capped at 64 KiB per stream, each
   command has a timeout and its own span, and a failure carries JJ's stderr with a hint to run it in a terminal.
8. **Automatic workspaces are a composition, not a second create path.** `autoWorkspace` is an `around` on
   `threads.create`: it calls the next implementation, then `workspaces.create`, so the thread still comes from the
   threads plugin and the workspace from this one. Compensation is explicit because `threads.create` has no transaction
   across plugins: on failure the thread is archived (read-only, hidden from lists, restorable) and the error carries
   the JJ reason. The failure uses `ThreadsStorageFailure`, the only error channel `threads.create` exposes; the message
   says the thread was created and archived, and the hint names `threads.unarchive`, `workspaces.create` and the
   no-autoWorkspace escape.

## Tests

- `test/workspaces.test.ts` (in-process, no `jj`): records and queries, `workspace.root` per thread plus fallback
  (including a record whose folder is gone), create guards before JJ runs, removal needing `confirm` and refusing a
  missing folder, boundary validation of the contracts, and auto-workspace: off by default, and a failed provisioning
  archives the thread, fails with the reason and a recovery hint, and records no workspace.
- `test/workspaces.system.test.ts` (real `jj` in a temporary repository, `JJ_USER`/`JJ_EMAIL` set for the children):
  create beside the project, snapshot, status, `workspace.root`; a clean integrate that advances `main` and then
  reports "up to date"; a conflicting rebase that reports conflicts, leaves `main` alone, blocks unforced removal and
  is cleaned up by `force: true`.
- `apps/cli/test/workspace.system.test.ts` composes this plugin with threads, runs, tools-core, models (scripted) and
  the agent loop: `threads.create` with `autoWorkspace` leaves a real workspace beside the project, the agent's turn
  writes inside it and not in the project root, and the default agent lists `workspaces.integrate`.

## Open

1. A `jj workspace add` that fails after creating its destination, or a record insert that loses a race after the
   workspace was created, can leave a folder or a registered JJ workspace without a row. The error hint points at
   `jj workspace list`; no automatic cleanup runs. `autoWorkspace`'s compensation archives the thread but does not
   delete such leftovers.
2. The recorded `base` is a verbatim revset resolved in the project checkout (so `base: '@'` means that checkout's
   working copy). If the bookmark behind it is renamed or deleted, `status`, `integrate` and an unforced `remove` fail
   with `JjCommandFailed`; `integrate`'s note explains how to recover, everything else needs `force: true`.
3. Integration reports `conflicts()` repository-wide, not only conflicts in the thread's revisions; a pre-existing
   conflict elsewhere blocks the bookmark from advancing.
4. `workspaces.remove` trusts the recorded path and does not re-check that it is outside the project; rows are only
   written by this plugin, so a corrupted database is the only way that matters.
5. There is no cross-process lock around create/integrate; JJ's own repository lock serializes the commands themselves.
6. Creating a workspace does not run dependency setup in it (deliberate: allocation stays fast).
7. Relative `directory` and `workspacesDirectory` paths resolve against the process working directory, not the project.
