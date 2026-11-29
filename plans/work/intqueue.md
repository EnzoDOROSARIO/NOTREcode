> Status (2026-11-27): **Landed**. A/B (guarded landings and queue), C (opt-in wiring and proof): solwxltk, kwuxtpmm, ynosvpoq; fixes in xnxwlnlv and mpnvrosq. Chunk D (batches with bisection, [below](#chunk-d--batches-with-bisection-decided)) landed after them.

Resume here: nothing open. D's follow-ups live in [plans/31-deferred.md](../31-deferred.md): a git base lands one entry at a
time (no scratch bookmark to stack on), `integrations.cancel` cancels the whole batch a running entry belongs to, and
bisection by prefix assumes one culprit (a batch with two unrelated failures costs one extra round of probes).

# Wave 5 plan: integration queue (VISION §5.6, plans/14 row 5.6)

Base `main@origin`. Executors: `node tooling/agent-workspace/main.ts <name>` (add `--revision <rev>` to start on a landed
chunk). Always `node --run <script>`, never `pnpm run`. Default test timeout 2 s: every system test here sets its own
(60_000). A test that times out while other suites run: rerun it alone before you debug it.

## Goal and evidence

`workspaces.integrate` rebases a thread and moves the base in one call; two threads integrating at once race, and nothing
runs the checks on the rebased result. Build an opt-in queue: one durable run per entry rebases onto the current target,
runs the project checks, lands, or parks with a recovery message to the thread; one landing at a time per target.

Measured (jj 0.46.0, scratch repos):
1. `jj rebase -s roots(main..X) -d main` run from the project rewrites the thread workspace; files on disk update only at
   the next jj command inside that workspace (`ls` showed no `a.txt` until `jj status` there). `jj workspace update-stale`
   exits 0 when nothing is stale. A second identical rebase prints `Skipped rebase … already in place` (commit ids kept,
   so a check receipt stays current).
2. **Bug in today's integrate** (`plugins/workspace-jj/src/workspaces.ts:713`): conflicts are read with the repo-wide
   revset `conflicts()`. With thread `b` left conflicted, integrating a clean thread `c` listed `wip`, `b` as its
   conflicts; `conflicts() & (main..<c head>)` listed none. The queue would park every entry behind one conflicted thread.

## Chunks

| Chunk | Executor               | Files (disjoint)                                                                                                    |
| ----- | ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| A     | flash-1                | `plugins/workspace-jj/src/{contracts,workspaces,git}.ts`, `plugins/workspace-jj/test/{workspaces,git,multirepo}.system.test.ts`, `plugins/workspace-jj/README.md` |
| B     | flash-2                | `plugins/integration-queue/**` (new package, its `test/` package included)                                          |
| C     | flash-1, after A and B land | `packages/runtime/src/integration-queue-builtin.ts` (new), `packages/runtime/src/builtins.ts`, `packages/runtime/package.json`, `docs/catalog/integration-queue.md` (new), `.agents/skills/verify-maocode/references/feature-map.md` |
| D     | lead                   | `pnpm-lock.yaml`, `docs/reference/*` (regenerate), `VISION.md` §5.6, `plans/14-gap-audit.md` row 5.6, `plans/17` if any claim stays unproven |

B1–B4 need nothing from A. B5 onward imports A's new `land` / `expectedBaseCommits` / `baseCommits` / `baseMoved`: lead
commits A1 (contract only) first; flash-2 then runs `jj rebase -b @ -d <A1 commit>` in its workspace.

**Never touch**: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`,
`apps/web/test/dev-session.ts`; `docs/src/*` and `docs/reference/*` (task "small" chunk A owns them: do not commit a
regenerated `docs/reference`), `plans/09`, `plans/14`, `plans/17`, `plans/26`. Do not change `reviews` or `backlog`: the
immediate path stays the default.

---

## Chunk A — workspace-jj: rebase-only, base guard, scoped conflicts (flash-1)

**A1. Contract** (`plugins/workspace-jj/src/contracts.ts`; commit this alone first, message
`feat(workspace-jj): let integrate stop after the rebase and refuse a moved base`).
1. `WorkspaceRepoIntegration` (L364): add `/** The commit the base pointed at when this call read it. */ baseCommit: Schema.String,`
   and `/** \`expectedBaseCommits\` named another commit: nothing was rebased or landed here. */ baseMoved: Schema.Boolean,`.
2. `workspacesIntegrate.input` (L381): add
   ```ts
   land: Schema.optionalKey(Schema.Boolean).annotate({ description: 'false: rebase onto the base and stop, leaving the base where it is (the integration queue runs the checks in between). Default true.' }),
   expectedBaseCommits: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)).annotate({ description: "Repository name → the commit its base must still point at (a previous call's `baseCommits`); a repository whose base moved is left alone and `baseMoved` is true." }),
   ```
3. Output (L389): add `baseCommits: Schema.Record(Schema.String, Schema.String),` (repository name → `baseCommit`, every
   repository, single-repo included under its `workspaceRepos` name) and `baseMoved: Schema.Boolean,` (any repository).
4. Check: `node --run typecheck` fails only in `workspaces.ts` (the impl lacks the fields) — fixed by A2–A4.

**A2. jj impl** (`workspaces.ts`, `integrateJj` L687–731), in order:
1. First line of the body: `const baseCommit = yield* jj.text(['log', '--no-graph', '-r', repo.base, '-T', 'commit_id'], { cwd: repo.project })`.
   Add `baseCommit, baseMoved: false` to every returned object (spread into `none` and the upToDate return).
2. After the upToDate early return, before the describe: `const expected = input.expectedBaseCommits?.[repo.name]`; if
   `expected !== undefined && expected !== baseCommit` return `{ name, vcs, base, revisions: pending, conflicts: [], baseAdvanced: false, upToDate: false, baseCommit, baseMoved: true, note: \`\\\`${repo.base}\\\` moved since the rebase (${expected.slice(0, 12)} → ${baseCommit.slice(0, 12)}); nothing was landed. Integrate again so the rebase and the checks see the new base.\` }`.
3. L713: `jj.log(\`conflicts() & (${range})\`, { cwd: repo.project })` (the bug above).
4. After the `conflicts.length > 0` return: `if (input.land === false) { yield* jj.text(['workspace', 'update-stale'], { cwd: repo.path }); return { ...none, note: null } }`
   (refreshes the thread's files so checks read the rebased tree).

**A3. git impl.** `git.ts` `integrate` options (L216–226 and interface L85–90): add `readonly land?: boolean`; after the
`unmerged.length > 0` return (L270) add `if (land === false) return { revisions, conflicts: [], baseAdvanced: false, upToDate: false, note: null }`.
In `workspaces.ts` `integrateGit` (L732): read `const baseCommit = yield* git.text(['rev-parse', repo.base], { cwd: repo.path })`,
apply the same `expectedBaseCommits` refusal as A2.2 before calling `git.integrate`, pass `land: input.land`, add
`baseCommit, baseMoved: false` to the result. Submodule branch (L756): `baseCommit: ''`, `baseMoved: false`.

**A4. Aggregate** (L770–782): `baseCommits: Object.fromEntries(perRepo.map(entry => [entry.name, entry.baseCommit]))`,
`baseMoved: perRepo.some(entry => entry.baseMoved)`. Check: `node --run typecheck` → 0 errors.

**A5. Tests** (`test/workspaces.system.test.ts`, new `it.live` cases, 45_000 each):
1. *Scoped conflicts* (regression for the bug): threads `t1` and `t2` both write `README.md`, `t3` writes `c.txt`; snapshot
   all; integrate `t1` (lands); integrate `t2` → `conflicts.length ≥ 1`; integrate `t3` → `conflicts` `[]` and
   `baseAdvanced` true. Before-fix proof: with A2.3 reverted, `t3` reports `t2`'s revisions and the test fails; record it.
2. *Rebase only*: `t1` lands `a.txt`; `t2` (writes `b.txt`) integrates with `land: false` → `baseAdvanced` false, `main`
   still `t1`'s head (`jj.changeId('main')`), `fs.exists(<t2 path>/a.txt)` true (update-stale ran; fails without A2.4),
   `baseCommits` has one key whose value equals `jj log -r main -T commit_id`. Then integrate `t2` with
   `expectedBaseCommits: <that record>` → lands. Then move `main` by hand (`describe`/`bookmark set` as the existing
   conflict test does, L99–103) and integrate a third thread with a stale `expectedBaseCommits` → `baseMoved` true,
   `main` unchanged.
3. `git.system.test.ts`: in the first test, before L53 add an integrate with `land: false` → `baseAdvanced` false and
   `git log -1 --format=%s` in `repo.root` still `base`; the existing L53 integrate then lands.
4. `multirepo.system.test.ts` after L121: `assert.deepStrictEqual(Object.keys(integrated.baseCommits).sort(), ['api', 'cli', 'web'])`.
Check: `pnpm exec vitest run plugins/workspace-jj --project system` → all pass (previous 3+1+… cases plus the new ones).

**A6.** README: one paragraph under integrate: `land: false`, `expectedBaseCommits`, `baseCommits`/`baseMoved`, and that
conflicts are scoped to the thread's revisions. Commit A2–A6 as `fix(workspace-jj): scope integrate conflicts to the thread and support rebase-only`.

---

## Chunk B — `plugins/integration-queue` (flash-2)

Model the files on `plugins/project-checks` (store, exposures, plugin shape) and `plugins/watchtower/src/weekly.ts` (run
kind). Arrow functions, no `as`, one-object arguments, Effect Schema at boundaries, every error with a `hint`.

**B1. Package.** `package.json`: name `@maocode/integration-queue`, exports `.` → `./src/index.ts`, `./contracts` →
`./src/contracts.ts`; deps `@maocode/kernel`, `@maocode/mcp`, `@maocode/runs`, `@maocode/storage-sqlite`,
`@maocode/threads`, `@maocode/workspace-jj`, `@maocode/project-checks`, `@maocode/inbox` (all `workspace:*`), `effect: catalog:`.
`test/package.json`: `@maocode/integration-queue-test`, devDeps `@effect/platform-node` (catalog), `@maocode/integration-queue`,
`@maocode/docklayout`, `@maocode/tools-core`, `@maocode/storage-sqlite` (workspace). Then `pnpm install --prefer-offline`.

**B2. `src/contracts.ts`.**
1. `IntegrationStatus = Schema.Literals(['queued', 'running', 'landed', 'conflicted', 'refused', 'skipped', 'failed', 'cancelled'])`;
   `settledStatuses` = every one except `queued`, `running`.
2. `IntegrationEntry = Schema.Struct({ id, thread, project, base, target /* \`${project}#${base}\` */, status, runId: NullOr(String),
   description: NullOr(String), requestedBy: ParticipantRef (threads/contracts), enqueuedAt: Number, startedAt: NullOr(Number),
   settledAt: NullOr(Number), checkRunId: NullOr(String), conflicts: Array(String) /* "changeId description" */, note: NullOr(String) })`.
3. Errors (`Schema.TaggedError`, `message` + `hint`): `IntegrationNotFound`, `IntegrationStorageFailure`,
   `IntegrationWorkspaceUnavailable` (hint: create the thread workspace with `mao workspaces create`, or enable the
   workspace plugin), `IntegrationNotCancellable` (hint: a settled entry is final; enqueue the thread again).
4. `IntegrationQueueOptions = Schema.Struct({ requireChecks?: Boolean /* default false: no declared checks lands with a note */,
   checks?: Array(String) /* ids passed to checks.run; default all */, notify?: Boolean /* default true */, paused?: Boolean /* default false: holds the queue */ })`.
5. Operations (`defineOperation`):
   - `integrations.enqueue` mutation, input `{ thread, description?: NonEmptyString max 2000 }`, output `IntegrationEntry`.
     Description: "Queues a thread workspace for integration onto its base: a durable run rebases it onto the current
     target, runs the project checks, then lands it, one landing at a time per target. A conflict or a failing check
     parks the entry and posts the recovery to the thread. Idempotent: a thread already queued or running returns that
     entry. Runs only when the user asked."
   - `integrations.list` query, input `{ thread?, target?, status?: Array(IntegrationStatus), limit?: Int 1..500 (default 100) }`,
     output `Array(IntegrationEntry)` in queue order (`enqueued_at, rowid`). "Read-only."
   - `integrations.cancel` mutation, input `{ id }`, output `IntegrationEntry`. Queued → `cancelled` at once; running →
     `runs.cancel` (the run stops at its next step boundary; the entry settles `cancelled` when it does); settled →
     `IntegrationNotCancellable`. "Runs only when the user asked."
   - `integrations.watch` subscription, input `{ thread?, target? }`, output `IntegrationEntry`: the matching entries
     now, then each change. "Read-only."
   Export `operations` (all four).

**B3. `src/store.ts`** (pattern: `project-checks/src/store.ts`). Migration `001-integration-entries`: table
`integration_entries` with one column per entry field (`conflicts` and `requested_by` as JSON text), index
`(target, status, enqueued_at)`, and **`CREATE UNIQUE INDEX integration_one_running ON integration_entries (target) WHERE status = 'running'`**
(the one-landing-per-target invariant, enforced by SQLite across processes). Functions: `insert`, `get(id)`,
`list(filter)`, `active(thread)` (queued|running), `targetsWithQueued()`, `running()`,
`claimNext(target, now)`: one statement
`UPDATE integration_entries SET status='running', started_at=${now} WHERE id = (SELECT id FROM integration_entries WHERE target=${target} AND status='queued' ORDER BY enqueued_at, rowid LIMIT 1) AND NOT EXISTS (SELECT 1 FROM integration_entries WHERE target=${target} AND status='running') RETURNING *`;
a unique-index violation means another process won: return `Option.none()`. `setRunId`, `settle({ id, status, note, conflicts, checkRunId, now })`
= `UPDATE … WHERE id=? AND status IN ('queued','running') RETURNING *` (idempotent: a replay settles nothing twice).
Decode rows with a `Row` Schema; map SQL errors to `IntegrationStorageFailure`.

**B4. `src/exposures.ts`** with `exposeTools({ name: 'integration-queue', entries })` (as `project-checks/src/plugin.ts:34`):
enqueue/cancel/list/watch as `Tool`s; `cli: { positional: ['thread'] }` for enqueue, `['id']` for cancel; text render
line `'{id|head:8}\t{status}\t{thread}\t{target}[[\t{note|firstLine|head:80}]]'` (list uses `{ each: '', lines: [...], empty: 'queue empty; mao integrations enqueue <thread>' }`).
Unit test `test/queue.test.ts`: a kernel with the plugin plus a `toolsExposed` base (copy `exposureBase`,
`project-checks.test.ts:47`) lists all four ids in `tools.exposed` (fails if B4 is not wired). Check:
`pnpm exec vitest run plugins/integration-queue/test/queue.test.ts`.

**B5. Run kind** `integrations.entry` in `src/plugin.ts`, input `{ entryId, thread, target, description?: String }`,
output `{ status: IntegrationStatus, note: NullOr(String) }`. Every invoke inside it is caught and turned into data (no
typed failure escapes an activity):
1. `activity('rebase', …)` → `kernel.invoke(workspacesIntegrate, { thread, land: false, description? })`, output
   `{ upToDate, conflicts: Array(String), baseCommits: Record, note: NullOr(String), error: NullOr(String) }`.
   `error` → settle `failed` (note = error tag + its hint). `upToDate` → settle `skipped` ("nothing above the base").
   `conflicts.length > 0` → settle `conflicted`.
2. `activity('checks', …)`: when `kernel.operation(checksRun.id)` is absent → `{ verdict: requireChecks ? 'refused' : 'skipped' }`.
   Otherwise `checks.run { threadId: thread, checks? }` then `checks.done { threadId: thread }`; `NoChecksDeclared` →
   same as absent; `done.done === false` → `{ verdict: 'refused', checkRunId, reason: done.reason }`. Output
   `{ verdict: Literals(['passed','skipped','refused']), checkRunId: NullOr(String), reason: String }`. Refused → settle `refused`.
3. `activity('land', …)` → `workspacesIntegrate { thread, expectedBaseCommits: rebase.baseCommits, description? }`.
   `baseAdvanced` → settle `landed`; `baseMoved` or anything else → settle `failed` with its `note`.
4. Settle = `store.settle` + `PubSub.publish(changes, entry)`; then `activity('notify', …)` (journaled, so a replay does
   not post twice) when status ∈ conflicted/refused/failed and `notify !== false`: `messages.send` to the thread as
   `{ id: 'service:integrations', kind: 'service' }` (skip when `threads` is not loaded) and `notifications.send` to the
   human behind `requestedBy` with `source: { kind: 'integration', id: entryId }` (skip when absent). Texts carry the
   recovery: conflicted → "Integration <id> onto <base> parked: the rebase left conflicts in <list>. Resolve them in the
   thread workspace (`jj status`, `jj resolve`), snapshot (`mao workspaces snapshot <thread>`), then `mao integrations enqueue <thread>`.";
   refused → "… the checks failed: <reason>. Read the receipt with `mao checks get <checkRunId>`, fix, then enqueue again.";
   failed → "… could not land: <note>. Enqueue again." Best effort: a notify failure is logged, never fails the run.
5. Last line of the body: `Effect.forkIn(drain(target), forkScope)` (wakes the queue after a run `runs.recover` finished).

**B6. Pump** (same file). `forkScope = yield* Effect.scope` in setup (as `reviews-plugin.ts:134`). The invocation for
runs is `{ participant: { id: 'service:integrations', kind: 'service', onBehalfOf: requestedBy }, scope: { thread }, correlationId: \`integration:${id}\` }`.
`drain(target)`: unless `paused`, loop `claimNext` → `setRunId(id, \`integration:${id}\`)` → publish → `runs.start { kind:
'integrations.entry', runId, threadId: thread, input }` → if the entry is still `running` afterwards (run `failed` or
`cancelled`), settle it `failed`/`cancelled` with `summary.reason` → next. Stop when `claimNext` is none. Errors are
logged with the entry id, never thrown. `enqueue`: `workspaces.get` (map its errors to `IntegrationWorkspaceUnavailable`;
absent operation → same), return `active(thread)` if any, else insert `queued` (target `${project}#${base}`), publish,
`forkIn(drain(target))`, return the row. Setup (unless `paused`): fork once — for each `running()` row whose run
`runs.get` shows settled, settle it like above; then `drain` every `targetsWithQueued()`.
`watch`: subscribe to the PubSub first, then emit `list(filter)`, then filtered changes (as `goals/src/plugin.ts:637`).
Register: `operations`, impls (`name: 'sqlite'`, `strength: 'default'`), `runKind(...)`, `whenLoaded(exposures)`.

**B7. System tests** `test/queue.system.test.ts` (60_000 each; harness copies `executable`, jj/git env and `initRepo`
from `plugins/workspace-jj/test/harness.ts`; kernel = `runsPlugin()`, `threadsPlugin`, `workspaceJjPlugin({ command, git, environment })`,
`toolsCorePlugin()`, `layoutPlugin()`, `projectChecksPlugin({ checks })`, `integrationQueuePlugin(options)`, provided
`node({ filename })` + `Workspace.layer` + `ShellJobs.layer` + `NodeServices.layer`). Threads come from `threads.create`;
wait for settlement by `kernel.stream(integrationsWatch, {})` until every id is settled (no sleeps, no polling).
1. *Second rebases onto the first*: check `{ id: 'has-a', command: '/bin/sh', args: ['-c', 'test -f a.txt'] }`; `t1`
   writes `a.txt`, `t2` writes `b.txt`; enqueue both → both `landed`; `t2`'s `startedAt ≥ t1`'s `settledAt`; main's log
   (`jj log -r '::main'`) has `t2`'s description above `t1`'s; the watched stream never had two `running` entries of one
   target at once. Fails if B5.1 did not rebase (t2's check finds no `a.txt`) or if the claim allowed two.
2. *Conflict parks and notifies, the queue goes on*: `t1`, `t2` edit `README.md`, `t3` writes `c.txt`, no checks; enqueue
   all three → `landed`, `conflicted` (non-empty `conflicts`), `landed`; `messages.list { thread: t2 }` has a message by
   `service:integrations` containing `mao integrations enqueue`; main = `t3`'s head. (Needs A2.3.)
3. *A failing check refuses the landing*: check `test ! -f bad.txt`; the thread writes `bad.txt` → `refused`,
   `checkRunId` set, `checks.get` of it `failed`, main unchanged, a thread message containing `mao checks get`.
4. *Durable across a restart*: same sqlite file; kernel 1 with `paused: true` enqueues → stays `queued`; close it; kernel 2
   with `paused` unset lands it at boot.
5. *Cancel*: with `paused: true`, cancel a queued entry → `cancelled`; cancel again → `IntegrationNotCancellable`.
Check: `pnpm exec vitest run plugins/integration-queue --project system` → 5 pass; then break each guard once
(remove the unique index + the `NOT EXISTS`, skip `land: false`, return `passed` from checks) and note which test failed.

**B8.** `README.md`: what, operations table, config, design (claim + unique index, journaled activities, notify once,
recovery), tests, limits (watch is in-process; checks that write untracked files change the revision and are refused as
stale; `reviews.accept`/backlog still integrate immediately). Commit: `feat(integration-queue): serialize landings per target with checks and conflict parking`.

---

## Chunk C — wiring, opt-in, docs (flash-1, after A and B are committed)

1. `packages/runtime/src/integration-queue-builtin.ts` like `goals-builtin.ts`: `builtin({ id: 'integration-queue',
   enabledByDefault: false, config: IntegrationQueueOptions, manifest: { requires: { plugins: ['runs', 'workspace'] },
   capabilities: { operations: ['integrations.*'] } }, load: async config => [(await import('@maocode/integration-queue')).integrationQueuePlugin(config)] })`;
   add it to `builtinPlugins` after `backlogBuiltin()` (`builtins.ts:309`); dep in `packages/runtime/package.json`.
2. Opt-in proof: in `packages/runtime/test/config.test.ts` (it already calls `resolveBuiltins`/`builtinPlugins`) assert
   `ids` lacks `integration-queue` by default and has it with `plugins.builtin.integration-queue.enabled: true`
   (add `packages/runtime/test/config.test.ts` to chunk C's files).
3. `docs/catalog/integration-queue.md` (frontmatter `readme:` like `docs/catalog/project-checks.md`), feature-map row
   `| integrations | \`plugins/integration-queue\` | \`integrations.cancel\` \`integrations.enqueue\` \`integrations.list\` \`integrations.watch\` | \`mao integrations enqueue <thread>\` | \`plugins/integration-queue/test/\` |`.
4. Check: `node --run typecheck`, `node --run lint`, `node verification/src/scratch/main.ts map --check`.

## Chunk D — batches with bisection (DECIDED)

**Request** (owner, this session): the queue takes up to `N` queued entries per target (Schema option `batchSize`,
default 4), stacks them in order on the target, runs the gates **once** on the stack, and advances the target to the whole
stack when they pass. A failed batch is bisected in halves so the culprit is identified in O(log N) gate runs and every
other entry still lands; the culprit's verdict carries the failing gate and its first failing line. An entry that
conflicts with the stack leaves the batch and is landed alone afterwards. The stack lives on a scratch local bookmark
(`merge-queue/staging-<run id>`), created at the target, never pushed, deleted when the run ends, success or failure.

**Landed**

1. **workspace-jj grew the stack protocol** (`contracts.ts`, `workspaces.ts`, README table + design section):
   `workspaces.stack` (build the stack on the scratch bookmark, per-unit conflicts, `from` names where a unit currently
   sits so a restack never drags a culprit's revisions along), `workspaces.stackLand` (move the base to one stack
   revision with `expectedBaseCommit`), `workspaces.stackDrop` (delete the bookmark). JJ only: a multi-repo project or a
   git base is refused as `WorkspaceStackUnsupported` with the way out (`batchSize: 1`).
2. **The queue batches** (`contracts.ts`, `store.ts`, `plugin.ts`): `integration-queue.batchSize`; migration
   `004-integration-batches` drops `integration_one_running` and adds `integration_batches` (one row per target, the
   claim) plus an index on `run_id`; `claimBatch` inserts that row then claims up to N entries; one durable run
   `integrations.batch` carries every entry (journaled `stack`/`gate`/`land`/`notify`/`drop` activities under a
   deterministic key sequence); restart recovery settles each entry from the batch output and releases batch rows a dead
   process left with no running entry.
3. **Bisection by prefix**: gate the batch; on red, binary-search prefix lengths, landing every prefix that passes, so
   `k=4` names the culprit in three gate runs; the entries after the culprit are restacked on what landed (`from`) and
   gated again. Each gate run leaves one span `integration queue gate` with `batch` and `depth`.
4. **Proof** (`plugins/integration-queue/test/batch.system.test.ts`, real jj repo and a real check command that is red
   when one entry's file is in the stack): a green batch of four lands in one gate run and leaves no bookmark; a bad
   fourth entry is named in three gate runs with the other three landed and its verdict carries `no-bad` plus the first
   failing line; a bad first entry is named in three probes with the rest restacked and landed; a conflicting entry is
   taken out of the batch and parks with its conflicts while the other three land; `batchSize: 1` reproduces the old
   one-at-a-time queue (one gate run per entry, `startedAt` of the second after `settledAt` of the first). The existing
   queue tests now set `batchSize: 1` where they assert serialization, and the overlap detector counts running *batches*.

**Red/green**: the batch suite failed on the unchanged code (five tests: no gate spans, no bisection, the bad entry's
note had no failing line, `batchSize` ignored so every entry landed alone), and passes with the change.

## Done criteria (lead, after A–C)

1. `pnpm exec vitest run plugins/workspace-jj plugins/integration-queue plugins/reviews plugins/backlog plugins/project-checks` → all pass.
2. `node --run typecheck` → 0 errors; `node --run lint` → passes (ratchet, cycles, knip caps); `node --run fmt:check` → clean.
3. `node --run docs:build` then `node --run docs:check` → passes (after task "small" landed its `docs/src` change).
4. Recorded CLI output `apps/cli/artifacts/integrations-queue.txt` (scratch instance per `verify-maocode`: enable the
   builtin, two threads, `mao integrations enqueue`, `mao integrations list`).
5. VISION §5.6 and plans/14 row 5.6 → `✓` linking `plugins/integration-queue/README.md`.

## Traps

1. Repo-wide `conflicts()` (above): without A2.3 test B7.2 parks `t3` too.
2. The thread workspace is stale after a rebase run from the project: without `update-stale` checks read old files.
3. `jj` needs `JJ_USER`/`JJ_EMAIL` in the child env (harness `jjEnvironment`); use absolute `jj`/`git` paths (harness `executable`).
4. `runs.start` drives synchronously: never call it on the caller's fiber in `enqueue`; fork into the setup scope.
5. The SqlClient layer must outlive the kernel (runs README L79): provide it around the whole test body.
6. `pnpm-lock.yaml` changes in B and C: leave conflicts to the lead; never hand-edit it.
7. Load-induced timeouts: rerun the single file alone before debugging.
