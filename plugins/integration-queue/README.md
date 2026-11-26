# @maocode/integration-queue

An opt-in queue that lands thread workspaces **one at a time per target**. `workspaces.integrate` rebases a thread and moves
its base in one call, so two threads integrating at once race, and nothing runs the project's checks on the rebased tree.
A queue entry is a durable run (`integrations.entry`): it rebases the thread onto the current base **without moving it**,
runs the project checks, then lands the thread only if the base did not move in between — or parks the entry and posts
the recovery into the thread.

Off by default (`plugins.builtin.integration-queue.enabled: true` turns it on; the runtime built-in wires it). Gap row
5.6 of [plans/14-gap-audit.md](../../plans/14-gap-audit.md).

## What it provides

| Export                                             | What                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `integrationQueuePlugin(options?)`                 | The queue (`integration-queue@0.1.0`): the four operations, the `integrations.entry` run kind, the pump.        |
| `IntegrationQueueOptions`                          | The config Schema; the runtime built-in decodes it from `plugins.builtin.integration-queue.config`.             |
| contracts (`@maocode/integration-queue/contracts`) | `integrations.enqueue/list/cancel/watch`, `IntegrationEntry`, `IntegrationStatus`, errors (each with a `hint`). |

### Operations

All four are exposed: agent tool, MCP tool, generated `mao integrations …` command, web palette action.

| Id                     | Kind         | What                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `integrations.enqueue` | mutation     | Queues a thread for integration. Idempotent: a thread already queued or running returns that entry. Runs only when the user asked.                                                                                                                                                                                       |
| `integrations.list`    | query        | Queued and settled entries in queue order (`enqueuedAt`, then insertion), filtered by `thread`, `target` or `status`.                                                                                                                                                                                                    |
| `integrations.cancel`  | mutation     | Takes the full id or any unique prefix of at least 8 characters (what `integrations.list` prints); a queued entry becomes `cancelled` at once, a running one is cancelled through `runs.cancel` and settles `cancelled` at its next step boundary. A settled entry is refused, an ambiguous prefix names its candidates. |
| `integrations.watch`   | subscription | The matching entries now, then every change (a new entry, a status move).                                                                                                                                                                                                                                                |

An entry records the thread, the project, the base, its target (`${project}#${base}`), the status, the run that works
it, the check receipt the landing was decided on, the conflicted revisions (`changeId description`), and a note: what
happened, or how to recover when it parked. The statuses are `queued`, `running`, then one of the settled ones:
`landed`, `conflicted`, `refused`, `skipped`, `failed`, `cancelled`.

## Configuration (`integration-queue.*`, `plugins.builtin.integration-queue.config`)

| Key             | Default | Meaning                                                                                                         |
| --------------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| `requireChecks` | `false` | `true`: refuse to land a thread whose project declares no checks. With `false` such an entry lands with a note. |
| `checks`        | all     | The check ids passed to `checks.run` before landing.                                                            |
| `notify`        | `true`  | Post the recovery to the thread and notify the person who asked.                                                |
| `paused`        | `false` | Hold the queue: entries stay `queued` and nothing is claimed.                                                   |

## Design

1. **The claim is the invariant.** `integration_entries` has `CREATE UNIQUE INDEX integration_one_running ON
   integration_entries (target) WHERE status = 'running'`, so SQLite — across processes — refuses a second running entry
   for one target. `claimNext(target)` is one statement (`UPDATE … WHERE id = (oldest queued) AND NOT EXISTS (a running
   one) … RETURNING *`), and a unique-index violation reads as "another process won the target", not as an error.
2. **A durable run per entry.** The pump claims an entry, sets its run id, and starts `integrations.entry` with the
   service participant (`service:integrations`, on behalf of the requester, correlated as `integration:<id>`). The body is
   four journaled activities — `rebase`, `checks`, `land`, `notify` — so a crash between them resumes where it stopped
   instead of rebasing twice or notifying twice. `runs.start` drives synchronously, which is why `enqueue` forks the pump
   instead of running it on the caller's fiber: a one-shot `mao integrations enqueue` would otherwise exit first.
3. **Rebase, check, land.** `rebase` calls `workspaces.integrate { land: false }` (it rebases and refreshes the thread's
   files, leaving the base alone), `checks` runs `checks.run` then `checks.done` in the thread, and `land` calls
   `workspaces.integrate { expectedBaseCommits }` with the commits the rebase read. If the base moved meanwhile, the
   landing is refused (`baseMoved`) and the entry parks: the next entry rebases onto the new base.
4. **Parking is a recovery, not a dead end.** A conflict, a failing required check or a moved base settles the entry and
   posts, as the service in the thread, what to do next: resolve and re-enqueue for a conflict, `mao checks get <id>` for
   a failing check, enqueue again otherwise. The person behind the requester also gets an inbox notification
   (`source: { kind: 'integration', id }`). Notification is best effort: a missing threads or inbox plugin, or a local
   failure, is logged and never fails the run.
5. **Restart recovery.** Setup settles every `running` entry whose run already ended (or whose journal is gone) from the
   run's output, then drains every target that still has a queued entry. A `paused` queue does neither.

## Tests

`pnpm exec vitest run plugins/integration-queue` (6): the exposure test pins all four tool ids; the system tests drive a
real `jj` repository and the real runs engine — two threads land in order (the second's check sees the first's file, and
`startedAt` of the second follows `settledAt` of the first), a conflicted thread parks with `mao integrations enqueue` in
its thread while a clean sibling lands, a failing check refuses the landing with a `failed` receipt and an unchanged
base, a queued entry survives a restart and lands on the next boot, and a queued entry can be cancelled once.

The guards were broken once each to prove the tests bite: dropping the unique index and the `NOT EXISTS` makes the second
thread refuse (two claims of one target), skipping the rebase makes its check find no `a.txt` (refused), and returning
`passed` from `checks` lets the failing check land.

## Limits

1. `integrations.watch` is in-process: another process's changes are not pushed (its own watchers are), so a UI watching
   a queue served by another process re-reads with `integrations.list`. `goals.watch` has the same boundary.
2. A check that writes an untracked file changes the workspace revision between the rebase and the landing, so
   `checks.done` reports the receipt stale and the landing is refused. Declare read-only checks (typecheck, lint, test
   in a clean tree) for the queue.
3. Only `workspaces.integrate` moved behind the queue. `reviews.accept` (with `integrate`) and the backlog's item flow
   still integrate immediately; routing them through the queue when it is enabled is open work
   ([plans/14-gap-audit.md](../../plans/14-gap-audit.md) row 5.6).
4. One target is one `project#base` pair: two bases of the same project (a release branch next to `main`) land in
   parallel, on purpose.
