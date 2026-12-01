# @maocode/leftovers

The installation's leftovers as one preview and one removal: orphaned processes, thread workspaces whose thread is archived or
gone, parked runs, expired artifacts, and anything a starter recorded as owned whose owner is gone. `leftovers.list` shows what
can go, `leftovers.remove` removes only ids that a fresh `leftovers.list` still shows as removable. Each kind removes through
the operation that owns it (`processes.stop`, `workspaces.remove`, `runs.cancel`, `artifacts.remove`); the ownership ledger
is the one place this package ends a process or deletes a folder itself, and only on the proof the record carries.

## What it provides

| Operation             | Kind     | Notes                                                                                                                                                 |
| --------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `leftovers.list`      | query    | The preview, over the configured kinds, and one report per kind: `ok`, `unavailable` (no owner loaded) or `failed` (with why)                         |
| `leftovers.remove`    | mutation | `confirm: true` required. Re-scans per kind, removes only ids still listed as removable, answers `{ removed: false, message }` for anything else      |
| `leftovers.scan`      | query    | Internal seam: owners contribute an impl matched on the kind                                                                                          |
| `leftovers.reap`      | mutation | Internal seam: owners remove only the ids a fresh scan lists as removable                                                                             |
| `leftovers.own`       | mutation | Internal seam: a starter records what it leaves running, under the thread, run, test or person that owns it, with the proof removal needs             |
| `leftovers.disown`    | mutation | Internal seam: the owner stopped what it started, so the record goes                                                                                  |
| `leftovers.ownerGone` | query    | Internal seam: whether the owner recorded for a leftover is gone (an archived or purged thread, a dead test or CLI pid); an unanswered key is unknown |

The default kinds are `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned` and `worker-run`. Each is contributed by the plugin
that owns it, only when that plugin is loaded; a kind with no owner shows `unavailable` and hides no other kind. Every item
names the `owner` it was started for (thread, participant, test run, pid, since) and `ownerGone`, judged in one place by
`leftovers.ownerGone`: an owner nobody can judge is a doubt, so the item is listed without claiming it is an orphan.

## Kinds

| Kind           | Owner          | What it lists                                                                                             | Removal goes through                   |
| -------------- | -------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `process`      | `processes`    | A process the supervisor recorded `orphaned`: alive, its output no longer captured                        | `processes.stop`                       |
| `workspace`    | `workspace-jj` | A recorded thread workspace whose thread is archived, or whose thread record is gone (purged)             | `workspaces.remove` (without `force`)  |
| `jj-workspace` | `workspace-jj` | A JJ workspace no thread record owns (`agent-<name>`), gone or older than the threshold                   | `jj workspace forget`, then its folder |
| `run`          | `runs`         | A run parked in `waitingApproval`, `waiting` or `paused` longer than the threshold                        | `runs.cancel`                          |
| `artifact`     | `artifacts`    | An unpinned artifact past its `expiresAt`                                                                 | `artifacts.remove`                     |
| `worker-run`   | `fleet`        | A run directory a connected worker reported idle (no shard or command in it) and older than the threshold | the worker's Release                   |

`worker-run` lists only directories on a worker connected right now: nobody here can delete one on a disconnected
machine, and its next start prunes it. `process` ignores the age: an orphaned process is a leftover as soon as its output is lost. `artifact` ignores it too (its own
`expiresAt` is the grace period), and `jj-workspace` keeps a workspace whose `@` still carries changes nothing else keeps (the
blocker says to land or abandon them), or whose folder holds files `.gitignore` ignores that are not a regenerable cache, such
as a copied `.env` or a local config: deleting the folder would lose them, so the blocker names up to five and says to move or
delete them first. `node_modules`, `dist`, `build`, `.turbo`, `.cache`, `coverage`, `.vite`, `target`, `.next`, `__pycache__` and
`.venv` never block. A folder the scan cannot read, or a `jj file list` too large to compare, is a blocker too: a doubt keeps the
folder. A kind the installation cannot list
(`leftovers.kinds` names it but its owner is off) reports `unavailable` with the plugin to enable; a kind whose scan throws reports
`failed` with the error, and the others are still listed.

## The ownership ledger

Every starter that leaves something behind records it with `leftovers.own` in `<home>/leftovers/owners.json`:
`processes.start` and the verification scratch instance do it today — the first through the operation, the second through
`makeOwners` when it has no kernel, and `processes.stop` or `down` drops the record again. Two starters write the row
themselves, because each runs before it could have a kernel: the shared server daemon (`mao server run`) records the login
whose terminal started it, its own pid and the command line removal proves, and drops the row on the clean stop a drain
is; the CLI test harness records every scratch home it makes (kind `scratch`, the test file vitest names and the worker's
pid, a marker inside the root), so a home a crashed worker left behind is a leftover instead of an orphan. A record names
what it is (`process`, `server`, `daemon`, `job`, `workspace`, `scratch`), the thread, run, test or person that owns it,
the pid and command line it can prove later, or the directory and the marker file written inside it. A record is listed
once its owner is gone (an archived or purged thread, a dead pid) and after the grace period.

Removal of an `owned` record never trusts the record alone: a pid is signalled only while `ps -p <pid> -o command=` still
contains the command line recorded at start, and a directory is deleted only while its marker file still holds the record's
id. A pid that was handed to another program, a folder without the marker, a record with neither, and a ledger that cannot be
read are refusals naming the next step, never a guess.

## Configuration

`plugins.builtin.leftovers.config`:

| Field           | Default                                                                          | Meaning                                        |
| --------------- | -------------------------------------------------------------------------------- | ---------------------------------------------- |
| `kinds`         | `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned`, `worker-run` | The kinds to fan out over                      |
| `olderThanDays` | `7`                                                                              | Grace period: a younger leftover is left alone |

Nothing runs until an operation is called: loading the plugin registers the operations and the Settings section only.

## Removing

`leftovers.remove` cannot be undone and takes `confirm: true` with no default. It groups the ids by kind, reaps each kind, and
answers one outcome per id. A stale or guessed id, an unknown kind, or a blocker answers `removed: false` with what to do:
`leftovers.list` again, or resolve the blocker it names. Removing a thread workspace that still holds unintegrated changes is
refused by `workspaces.remove` and reported as that refusal.

## TUI

`/leftovers` (and the palette row) opens the same preview: one row per item, sections `owner gone`, `removable` and
`blocked`, and `x` asks once, then calls `leftovers.remove` with `confirm: true` for that row's id. The module is declared in
`maocode.tui` and loaded the first time the screen opens.

## Settings

`Settings › Leftovers` (`settings.sections`, the Effect UI island `src/ui/leftovers.ts`) groups the preview by the owner the
record names, marks the owner that is gone, offers Remove on the rows whose record proves the removal, shows the owner's
refusal on every other row, and asks for confirmation before calling `leftovers.remove` with that one id.

## Design notes

1. **Two operations, not one with a mode.** A scan is a read and a reap is a write, so `leftovers.scan` and
   `leftovers.reap` are separate: an agent calling `leftovers.list` never touches a mutation guard. Both dispatch on the
   kind (`matchKey: input => input.kind`), and an owner contributes its implementation under that key with `whenLoaded`, so
   an owner still loads without this plugin.
2. **The preview owns the ids.** `leftovers.remove` never trusts an id: each owner re-scans with the same criteria and
   touches only what that fresh scan lists `removable: true`. Anything else answers `{ removed: false, message }`.
3. **Every channel from one declaration.** The exposures and the Settings entry live in `src/exposures.ts` and are turned
   into contributions by the runtime built-in, because this package may not depend on `@maocode/mcp` or
   `@maocode/docklayout` (both reach `@maocode/runs`, which depends on this package).
4. **A kind never hides the others.** `leftovers.list` answers one report per kind: `ok` with its count, `unavailable` when
   no owner is loaded (naming the plugin to enable), or `failed` with the message.

## Tests

`pnpm exec vitest run plugins/leftovers` covers the fan-out, an unavailable kind, forged ids, the required `confirm`, the
exposures and the Settings module; `test/owned.test.ts` covers the ledger itself against real pids and real folders (a live
owner is not listed, a dead one is, a reused pid is refused, a folder without the marker is kept, an unreadable ledger fails
its kind). `packages/runtime/test/leftovers-builtin.test.ts` covers the built-in wiring (all four
channels and the served page), and `apps/tui/test/screen-leftovers.test.ts` renders the screen in the TUI's real loop: the
sections, the armed `x` and the reload after the removal result. Each owner's `test/leftovers*.test.ts` covers its own kind
against the real operation; the `system` ones start a real supervisor, a real JJ repository and real workspaces.

## Open

1. **`project` narrows only some kinds.** A recorded workspace and a process carry a project; a run names a thread and an
   artifact has no project, so those two answer for the whole installation even when `project` is passed.
