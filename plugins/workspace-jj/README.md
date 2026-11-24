# @maocode/workspace-jj

One [Jujutsu](https://jj-vcs.dev) workspace per thread, beside the project, so parallel agents never edit the same
checkout. The thread's work can be snapshotted, inspected, integrated onto the base bookmark and removed, and the file
and shell tools resolve paths in the thread's workspace automatically.

## Operations (`@maocode/workspace-jj/contracts`)

| Operation              | Kind     | What it does                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces.create`    | mutation | `jj workspace add <dir> --name thread-<id> -r <base>` for a thread and records it. Default directory `<project>/../<project name>-threads/thread-<id>`, default base `main`. A thread gets one workspace.                                                                                                                                                                                                              |
| `workspaces.get`       | query    | The thread's recorded workspace, or `WorkspaceNotFound`.                                                                                                                                                                                                                                                                                                                                                               |
| `workspaces.list`      | query    | Every recorded workspace, oldest first, optionally only one project's.                                                                                                                                                                                                                                                                                                                                                 |
| `workspaces.status`    | query    | `jj status` in the workspace plus the revisions above its base (newest first, empty working-copy changes included).                                                                                                                                                                                                                                                                                                    |
| `workspaces.diff`      | query    | `jj diff --git --from <base> --to @` in the workspace: everything the thread changed, as a git patch. `maxBytes` (default 60000; the JJ runner keeps at most 64 KiB) cuts at a file boundary and sets `truncated`. The reviews plugin's default `reviews.changes` reads it.                                                                                                                                            |
| `workspaces.revision`  | query    | `{ thread }` → `{ changeId, commitId }` of the workspace's `@`, read with `jj log` after a working-copy snapshot (the file tools never tell JJ, so a read without one returned the commit before the turn's edits; +10 to 40 ms on the maocode repository). Run records store it per agent model step ([runs](../runs/README.md#replay-and-run-records); `plugins/agent-loop/test/workspace-revision.system.test.ts`). |
| `workspaces.snapshot`  | mutation | `jj describe -m <message>` on the current change, then `jj new`: the described revision is what integrate lands.                                                                                                                                                                                                                                                                                                       |
| `workspaces.integrate` | mutation | Rebases the workspace's revisions onto its base, reports conflicts from `conflicts()`, then advances the base bookmark when it is clean and the base is a local bookmark. Never pushes or fetches.                                                                                                                                                                                                                     |
| `workspaces.remove`    | mutation | `jj workspace forget`, delete the folder and drop the record (and its port slot). Requires `confirm: true`; refuses unintegrated work unless `force: true`.                                                                                                                                                                                                                                                            |
| `workspaces.recipe`    | query    | The effective workspace recipe: `.maocode/workspace.json` plus `.worktreeinclude` copy patterns, the workspace's port slot and resolved ports, the environment to export to setup commands and to `processes.start`, and the untracked files the recipe copies. Works as a preview before create when `project` is given.                                                                                              |

It also contributes an `impl` of `@maocode/tools-core`'s `workspace.root` (query), so `fs.*`, `shell.run` and any other
tool that asks for the workspace root run inside the calling thread's workspace.

Every error is a `Schema.TaggedError` with a recovery `hint`: `JjCommandFailed`, `WorkspaceNotFound`, `WorkspaceExists`,
`WorkspaceMissingDirectory`, `WorkspaceProjectNotFound`, `WorkspaceHasChanges`,
`WorkspaceStorageFailure`, `WorkspaceIoFailure`, `WorkspaceRecipeInvalid`, `WorkspaceSetupFailed`. A destructive call without `confirm: true` is rejected by the kernel as `InvalidInput` (the field is `Schema.Literal(true)`).

## Workspace recipes

A project can describe how a fresh workspace becomes usable in `.maocode/workspace.json`:

```json
{
  "setup": ["corepack enable", "pnpm install --frozen-lockfile"],
  "copy": [".env", ".env.local", "**/*.pem"],
  "ports": { "app": 3000, "api": 4100 },
  "env": { "NODE_ENV": "development" }
}
```

`workspaces.create` applies it, in this order, after `jj workspace add` and before returning:

1. **copy** — every glob match under the project root that the repository does not track (ignored files such as `.env`
   or a certificate; a modified tracked file is left alone) is copied to the same relative path. `.worktreeinclude`
   (the file Claude Code worktrees use) adds copy patterns: one glob per line, `#` comments.
2. **ports** — the workspace gets the lowest slot no other workspace of this project holds; each base port becomes
   `base + slot`, so `app` is `3000` in the first workspace and `3001` in the second.
3. **setup** — the commands run in order, in the workspace, through `/bin/sh`, with the host environment plus:
   `MAOCODE_WORKSPACE_SLOT`, `MAOCODE_WORKSPACE_PATH`, `MAOCODE_WORKSPACE_THREAD`, `MAOCODE_PORT_<NAME>` per port,
   `PORT` for the first declared port, and the recipe's `env`.

`workspaces.recipe` returns the same view — `slot`, resolved `ports`, `environment`, matched `files`, effective `copy`
globs, `applied` — so a caller can pass it to `processes.start` as `env`/`ports` (that plugin exports the same
`MAOCODE_PORT_<NAME>` names) or preview what creating a workspace for `project` would do. A record of what was actually
provisioned is stored with the workspace, so a later recipe edit does not rewrite history.

A failed copy or setup command **discards the workspace**: it is forgotten in JJ, its folder is deleted and its record
is dropped, so create either returns a ready workspace or fails with `WorkspaceSetupFailed` (command, exit code and the
tail of its output) and nothing half provisioned. `WorkspaceRecipeInvalid` (bad JSON, unknown key, wrong type) is
reported before JJ runs. The setup timeout is 10 minutes per command (`setupTimeoutMs`).

## Plugin, options, layers

`workspaceJjPlugin(options?)`:

- `base` (default `main`): revision a new workspace branches from unless `workspaces.create` names one.
- `workspacesDirectory`: parent for `thread-<id>` folders (default `<project>/../<project name>-threads`).
- `environment`: extra environment for the `jj` child process; set `JJ_USER` / `JJ_EMAIL` on a machine without a JJ
  identity. Merged over the host environment.
- `command` (default `jj`) and `timeoutMs` (default 60 s) for the child process.
- `setupTimeoutMs` (default 10 min): a recipe setup command still running after this long is killed with its group.
- `autoWorkspace: { projectRoot, base? }` (off by default): contribute an `around` on `threads.create` that creates the
  new thread's workspace in the same call, so tools scoped to the thread work in it without a second explicit
  `workspaces.create`. `base` defaults to the plugin's `base`. If provisioning fails, the around archives the thread it
  just created and fails with the JJ reason plus the recovery path; a half-created thread never stays usable in the
  project root.

Setup needs `SqlClient` (the `@maocode/storage-sqlite` layer, whose migrations it applies) and `FileSystem`, `Path`,
`ChildProcessSpawner` (all in `@effect/platform-node`'s `NodeServices.layer`); the spawner is captured for recipe setup
commands, so a contribution needs no service beyond the kernel. There is no service to provide: the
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
   `default`), reads `CurrentInvocation.scope.thread`, and serves that thread's recorded directory. A thread with no
   record delegates to the previous (installation) implementation, which keeps a plain kernel working. A recorded
   workspace whose folder is gone stays the root, so the file and shell tools refuse with a recovery hint
   (`workspaces.remove` with `force`, then `workspaces.create`), and a storage failure is a defect: either fallback would
   silently write this thread's files into the project checkout. Callers that act for a thread outside its own turn (the
   agent loop's prompt assembly, `agent.context`) set `scope.thread` themselves.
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
9. **Provisioning is part of create, not a second operation.** `workspaces.create` reads the recipe, allocates the slot,
   copies files and runs setup itself, so `autoWorkspace` (a `threads.create` decorator) provisions identically with no
   second path to keep in sync. The plan (`planRecipe`) is shared with `workspaces.recipe`, so a preview and the real run
   cannot disagree; the applied definition is stored (`jj_workspace_recipes`), so the query reports what happened, not
   what the file says today. Copy uses the same resolver as everything else: the project root from `jj root`, tracked
   paths from `jj file list`; only untracked matches are copied, which keeps a modified tracked file the project's own
   change. Setup runs through `/bin/sh` with the full host environment (a `pnpm install` needs it); failures carry the
   output tail and discard the workspace, because a half-provisioned checkout that still answers `workspaces.get` would
   let an agent work in a broken tree.

## Tests

- `test/workspaces.test.ts` (in-process, no `jj`): records and queries, `workspace.root` per thread plus fallback for a
  thread without a record, a record whose folder is gone staying the root (`fs.write` refuses with the recovery hint),
  create guards before JJ runs, removal needing `confirm` and refusing a
  missing folder, boundary validation of the contracts, and auto-workspace: off by default, and a failed provisioning
  archives the thread, fails with the reason and a recovery hint, and records no workspace.
- `test/recipe.test.ts` (in-process): slot allocation and reuse, resolved ports, the exported environment (`PORT`,
  `MAOCODE_PORT_*`, workspace variables), recipe parsing with `.worktreeinclude` merging, invalid JSON and unknown keys,
  copy matching that skips tracked files and generated directories, and copying with parent creation.
- `test/recipe.system.test.ts` (real `jj` and real shell commands): create copies `.env`, exports the slot and ports to
  setup commands, and a second workspace gets the next slot; a failing setup command discards folder, JJ workspace and
  record; preview before create, a broken recipe failing before JJ runs, `.worktreeinclude` patterns copied, and
  removal freeing the slot for reuse.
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
6. A recipe is read from `.maocode/workspace.json` only. A `recipe` key inside `.maocode/config.json` is not read:
   `packages/runtime` validates that file strictly and rejects unknown keys, so adding one there would break config load.
7. A workspace whose provisioning never ran (for example a crash between `jj workspace add` and the record insert) can
   leave an unrecorded JJ workspace and folder behind; `jj workspace list` is the recovery path. `workspaces.remove`
   does not know about it.
8. Port slots are per project and reused when a workspace is removed, so a process still running from a removed
   workspace can clash with the next workspace's ports. Stop its processes before removing the workspace.
9. Two concurrent `workspaces.create` calls for the same project can pick the same free slot; the second fails after
   provisioning (its folder is discarded) because the slot is unique. Serialize creates per project, or retry the loser.
10. A copy glob is matched against the project's working copy, and only untracked matches are copied: a file ignored by
    the project's `.gitignore` is copied, a tracked file's uncommitted edits are not. `.worktreeinclude` patterns are
    added, never replacing the recipe's.
11. Setup output is only kept in the error; a successful setup's output is discarded (a `pnpm install` log is noise).
12. Relative `directory` and `workspacesDirectory` paths resolve against the process working directory, not the project.
13. A recipe runs shell commands from the repository (and the same happens through `autoWorkspace`). Treat
    `.maocode/workspace.json` as trusted project configuration: a workspace created from an untrusted repository runs
    whatever its setup lists, with the full host environment.
