> Status (2026-11-27): **Landed**. A (timeouts), B (inspector), C/D (conditions and Steps): rrnszxur, vwulnlkk, kururtyk, mksrzkuw.

# runs-steps — VISION §7.5 (run timeouts) + §7.9 (compound `where`, multi-step trigger action)

Base: `main@origin` = `4f077d28`. Executors work in `node tooling/agent-workspace/main.ts <name>` workspaces.

## 1. Findings (what exists, what is missing)

Measured on 4f077d28 (`pnpm exec vitest run plugins/runs/test/sagas.test.ts plugins/runs/test/waits.test.ts
plugins/triggers/test/triggers.test.ts` → 3 files, 23 tests pass, 5.8 s).

| §7.5 item | Status | Evidence |
| --- | --- | --- |
| skip a failed step | DONE | `runs.skip` (`plugins/runs/src/contracts.ts`, `run-scope.ts:163-174`), test `sagas.test.ts:424` |
| per-step timeout + retry | DONE | `activity(…, { timeout, retry })` `run-scope.ts:95-102,179-204`, test `sagas.test.ts:465` |
| child runs | DONE | `runChild`, `runs.children`, `parentRunId`; `sagas.test.ts:274-421` |
| compensation | DONE | `runs.compensate`, `compensateOn`; `sagas.test.ts:158-272` |
| every channel | DONE | `plugins/mcp/src/harness-exposures.ts:173-205` (skip, compensate, children, timeline: CLI renders, MCP, palette), `packages/runtime/src/exposure.ts:46-49` |
| **per-run timeout** | **MISSING** | `plugins/runs/README.md:280` "There is no per-run timeout"; `runsStart.input` has no timeout (`contracts.ts:159-167`) |
| web timeline detail | PARTIAL | `apps/web/src/web/views/traces-body.ts:258` drops `attempts`, `detail` (skip/timeout reason, error) and the child run id |

§7.9: `where` is AND-only (`plugins/triggers/src/template.ts:51-67`, `contracts.ts:61`): no OR, no NOT. An action is
exactly one of Wake/StartRun/Invoke/Signal (`contracts.ts:35-47`): no multi-step action.

Design decisions (keep them; ask the lead before changing):
1. A run timeout **cancels** the run (final; reason starts `timed out:`). No machine change → no `runs.drive` version
   bump → no PlanDrift for existing runs. Saga follows the kind's `compensateOn` (default includes `cancelled`).
2. Deadline is absolute (`deadline_at = created_at + timeout_millis`) and journaled, so it survives restarts and
   `TestClock.adjust` after the fact still fires it.
3. Two enforcers: (a) the drive races the body against `sleep(deadline - now)` and interrupts it (a hung activity
   without its own timeout still ends); (b) the timer fiber cancels **parked** runs (queued/waiting/waitingApproval/
   paused) whose deadline passed. `runs.retry` re-arms `deadline_at = now + timeout_millis`; `runs.resume` does not.
4. Children never inherit the parent's deadline (avoids two racing timers); a child gets its own kind's default
   `timeout`. A parent timeout reaches children through the cancel cascade, which is fixed to take over a child left
   `running` by the interrupted inline drive.
5. `Steps` is an in-fire sequence (at-least-once like any fire). A durable multi-step workflow stays `StartRun` of a run kind.

## 2. Chunks and owners (parallel, disjoint files)

| Chunk | Executor | Files (only these) |
| --- | --- | --- |
| A run timeouts | flash-1 | `plugins/runs/src/{contracts,journal,runs-plugin,run-kind,timeline}.ts`, NEW `plugins/runs/test/timeouts.test.ts`, `plugins/runs/README.md` |
| B web timeline line | flash-2 | `plugins/observability/src/traces-schemas.ts`, `apps/web/src/web/views/traces-body.ts`, NEW `apps/web/test/inspection-line.test.ts` |
| C+D triggers | flash-3 | `plugins/triggers/src/{contracts,template,plugin,store,pipeline}.ts`, NEW `plugins/triggers/test/where-steps.test.ts`, `plugins/triggers/README.md` |

Lead only (after merging): `VISION.md` lines 160/164, `node --run sdk:gen`, `node --run docs:build` (generated
`packages/sdk/src/generated/operations.ts`, `docs/reference/**`; executors must not commit them).

DO NOT TOUCH: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`,
`plugins/mcp/src/harness-exposures.ts` (no change needed), `packages/runtime/**`, `VISION.md`, generated files.
Overlap warning for flash-3: the wave-5 `delegation` plan edits the same four triggers files at other anchors
(`contracts.ts:88` creator, `store.ts` migration `002-triggers-creator`, `plugin.ts:216`, `pipeline.ts:15-19`). Do not
touch those lines; add no migration; if delegation landed first, rebase onto it.

## 3. Chunk A — per-run timeout (flash-1)

Run the focused check after every step: `pnpm exec vitest run plugins/runs/test/timeouts.test.ts` (and `node --run
typecheck` at A5/A8). Write A1 first and see it fail.

A1. NEW `plugins/runs/test/timeouts.test.ts` (copy imports/fixtures from `sagas.test.ts:1-22` and `settled` from
`waits.test.ts:44-50`). Plugin factory `timeoutPlugin(reached: Deferred.Deferred<void>)` registering:
- `fixture.slow-approval` (`input: { path }`): compensable `activity('step:a', append 'a', { compensate: append 'undo:a' })`
  (copy `sagaBody` shape), then `awaitApproval('go?')`, then append `b`.
- `fixture.hang` (`input: { path }`): `activity('hang', Effect.andThen(Deferred.succeed(reached, undefined), Effect.never), { output: Schema.Struct({}) })`, then append `after`.
- `fixture.defaulted`: same body as `fixture.slow-approval`, `timeout: '1 minute'` on `runKind`.
- `fixture.hang-parent`: `runChild('fixture.hang', { path }, { input, output })`.
All `it.effect` (TestClock), `Effect.provide(platform)`. Tests:
1. parked approval: `runsStart { kind: 'fixture.slow-approval', input, runId: 't-1', timeoutMillis: 60_000 }` →
   `waitingApproval`; `TestClock.adjust('59 seconds')` → `runsGet` still `waitingApproval`; `adjust('1 second')` →
   `settled(...)`: state `cancelled`, `reason` starts with `timed out:`; `linesOf(file)` = `['a', 'undo:a']`.
2. survives restart: start `t-2` (30 min timeout) in one `restart`, then in a second `restart` `adjust('30 minutes')` →
   `cancelled` (mirror `waits.test.ts:53-86`).
3. running hang: `Effect.forkChild(runsStart { kind: 'fixture.hang', runId: 't-3', timeoutMillis: 10_000 })`;
   `yield* Deferred.await(reached)`; `adjust('10 seconds')`; `Fiber.join` → `cancelled`, `timed out:`; file has no `after`;
   `runsTimeline` has an entry `{ kind: 'signal', name: 'cancel' }` whose `detail` includes `runs:timer`.
4. defaults and override: `runsKinds` entry for `fixture.defaulted` has `timeoutMillis: 60000`; a start without
   override returns `timeoutMillis: 60000`; with `timeoutMillis: 1000` returns `1000`.
5. retry re-arms: start `t-5` (`fixture.slow-approval`, 60 s), `runsReject` → `failed`; `adjust('2 minutes')`;
   `runsRetry` → `waitingApproval` (not cancelled); `adjust('1 minute')` → `cancelled`.
6. parent timeout cancels a running child: fork start `fixture.hang-parent` `t-6` with `timeoutMillis: 10_000`, await
   `reached`, adjust 10 s, join → `cancelled`; `runsGet('t-6/child:1')` state `cancelled` (not `running`).
Before-fix proof: `pnpm exec vitest run plugins/runs/test/timeouts.test.ts` → tests 1-6 fail (unknown key is ignored, so
runs never cancel: 2 s test timeouts / wrong state). Record the output in the change description.

A2. `contracts.ts`: `runsStart.input` add
`timeoutMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 * 24 * 3_600_000 }))).annotate({ description: 'Cancels the run once this long passed since it started (default: its kind’s timeout).' })`;
append to the description: "`timeoutMillis` cancels the run when it runs out; its saga follows the kind’s compensateOn."
`RunSummary` add `/** The run's timeout; absent without one. */ timeoutMillis: Schema.optionalKey(Schema.Number)`.
`RunKindInfo` add `timeoutMillis: Schema.optionalKey(Schema.Number)`.

A3. `run-kind.ts`: definition gains `readonly timeout?: Duration.Input` (doc: "Default run timeout; `runs.start { timeoutMillis }` overrides it."). The `runs.kinds` finalize entry becomes
`{ kind, description, ...(compensateOn === undefined ? {} : { compensateOn: [...] }), ...(timeout === undefined ? {} : { timeoutMillis: Duration.toMillis(Duration.fromInputUnsafe(timeout)) }) }`. Test 4's kinds half passes.

A4. `journal.ts`:
1. Migration after `005-records`: `{ id: '006-run-timeouts', run: statements('ALTER TABLE runs ADD COLUMN timeout_millis INTEGER', 'ALTER TABLE runs ADD COLUMN deadline_at INTEGER', 'CREATE INDEX runs_deadline ON runs (deadline_at) WHERE deadline_at IS NOT NULL') }`.
2. `RunRow` add `timeout_millis: Schema.NullOr(Schema.Number)`, `deadline_at: Schema.NullOr(Schema.Number)`.
3. `NewRun` add `readonly timeoutMillis?: number | undefined`; `createRun` inserts `timeout_millis` and
   `deadline_at = timeoutMillis === undefined ? null : at + timeoutMillis`.
4. `nextDue`: `SELECT MIN(due) AS due FROM (SELECT w.due_at AS due FROM run_waits w JOIN runs r ON r.run_id = w.run_id WHERE w.settled_at IS NULL AND r.state = 'waiting' AND w.due_at IS NOT NULL UNION ALL SELECT deadline_at AS due FROM runs WHERE deadline_at IS NOT NULL AND state IN ('queued', 'waiting', 'waitingApproval', 'paused'))`.
5. New `dueDeadlines({ now, limit })`: `SELECT run_id, timeout_millis FROM runs WHERE deadline_at IS NOT NULL AND deadline_at <= ${now} AND state IN (…same 4…) ORDER BY deadline_at LIMIT ${limit}` (decode `{ run_id: String, timeout_millis: NullOr(Number) }`).
6. New `expireDeadline(runId)`: `UPDATE runs SET deadline_at = NULL WHERE run_id = ${runId} AND deadline_at IS NOT NULL RETURNING run_id` → `boolean` (one fire across processes).
7. New `rearmDeadline({ runId, epoch })`: `UPDATE runs SET deadline_at = ${now} + timeout_millis WHERE run_id = ${runId} AND epoch = ${epoch} AND timeout_millis IS NOT NULL`.
All wrapped in `query('<name>')(…)` like their neighbours.

A5. `runs-plugin.ts`:
1. Near `compensationName`: `const timeoutReason = (millis: number | null) => \`timed out: the run exceeded its ${millis ?? '?'} ms timeout; start it again with a larger timeoutMillis (runs.start) or raise its kind's timeout\``.
2. `summary(row)`: add `...(row.timeout_millis === null ? {} : { timeoutMillis: row.timeout_millis })`.
3. `startSeeded` (~L916): `const timeoutMillis = input.timeoutMillis ?? kinds.find(entry => entry.kind === input.kind)?.timeoutMillis`;
   pass `timeoutMillis` to `createRun`; after `createRun` returns true and `timeoutMillis !== undefined`:
   `yield* PubSub.publish(options.timers, undefined)` (wakes the timer fiber to see the new deadline).
4. `ensureChild` (~L540): look up the child kind's default (`(yield* kernel.invoke(runsKinds, {}, { pin: pinOf(spec.parent) })).find(…)?.timeoutMillis`, `kernel` from `yield* Kernel`) and pass it to `createRun`; publish `timers` likewise.
5. `drive` (L411-435): after the compensate early return, keep the existing invoke pipeline as `const body = …` but
   ending in `Effect.map(result => ({ _tag: 'Body' as const, result }))` after the `catchTags`. Then
   ```ts
   const deadline = row.deadline_at
   const outcome = deadline === null ? yield* body : yield* Effect.raceFirst(body,
     Effect.flatMap(Clock.currentTimeMillis, now => Effect.as(Effect.sleep(Duration.millis(Math.max(0, deadline - now))), { _tag: 'TimedOut' as const })))
   if (outcome._tag === 'TimedOut') {
     yield* journal.recordSignal({ runId: row.run_id, signalId: 'cancel', kind: 'cancel', payload: { key: null, by: timerParticipant.id, reason: timeoutReason(row.timeout_millis) } })
     yield* cursor.drain
     return {}
   }
   const result = outcome.result
   ```
   (rest unchanged). Test 3 passes.
6. Timer fiber `timerLoop` (L1025): after `due`, `const expired = overdue ? yield* journal.dueDeadlines({ now, limit: 100 }) : []`;
   `yield* Effect.forEach(expired, run => timeOutParked(run), { concurrency: 8, discard: true })`; `continue` also when `expired.length === 100`. Define next to `wakeWait`:
   ```ts
   const timeOutParked = (run: { readonly run_id: string; readonly timeout_millis: number | null }) =>
     Effect.gen(function* () {
       if (!(yield* journal.expireDeadline(run.run_id))) return
       yield* journal.recordSignal({ runId: run.run_id, signalId: 'cancel', kind: 'cancel', payload: { key: null, by: timerParticipant.id, reason: timeoutReason(run.timeout_millis) } })
       yield* kick(run.run_id)
     }).pipe(Effect.withSpan('run timeout', { attributes: { runId: run.run_id } }),
       Effect.catchCause(cause => Effect.logWarning(`run ${run.run_id} timed out but could not be cancelled; cancel it with \`mao runs cancel ${run.run_id}\``, cause)))
   ```
   Tests 1, 2 pass.
7. `advanceOrLeased` (L624): after `if (request.event !== undefined) yield* cursor.transition(...)` add
   `if (request.event === 'retry') { yield* journal.rearmDeadline({ runId, epoch }); yield* PubSub.publish(options.timers, undefined) }`. Test 5 passes.
8. `cancelChildren` (L502): replace `kick(child.run_id)` with `cancelChild(child.run_id)`:
   ```ts
   /** A child left `running` by an interrupted inline drive has no driver: take it over if no live driver holds it. */
   const cancelChild = (runId: string) => Effect.gen(function* () {
     const row = yield* load(runId)
     if (RunLifecycle.read(row.snapshot).state !== 'running') return yield* kick(runId)
     const foreign = row.owner !== null && row.owner !== owner && (row.lease_until ?? 0) > (yield* Clock.currentTimeMillis)
     if (foreign) return summary(row)
     const taken = yield* exclusiveIfFree(runId, advance(runId, { rePin: false, steal: true }))
     return Option.getOrElse(taken, () => summary(row))
   })
   ```
   Test 6 passes; `sagas.test.ts` "cancelling the parent cancels its parked child" still passes.
9. `timeline.ts:124` signal detail: append `${signal.payload.reason === undefined ? '' : \`: ${signal.payload.reason}\`}`
   (test 3 reads `runs:timer` from it). Check `grep -rn "detail" plugins/runs/test apps/cli/test/runs*` for exact-string
   assertions first and update only if one breaks.
Check: `pnpm exec vitest run plugins/runs` → all pass (runs, sagas, waits, replay, retention + timeouts; crash.system too).

A6. `README.md`: `runKind` row: add `timeout?`; `runs.start` row: add `timeoutMillis?`; new Design item 16 "Run
timeouts" (decisions 1-4 above, tests `test/timeouts.test.ts`); Open 9: delete "There is no per-run timeout (a body can
race an `awaitTimer`);" and add "A timed-out run is cancelled (final): start a new one. Grandchildren of a timed-out
parent are cancelled by the same cascade."

## 4. Chunk B — web inspector shows attempts, detail and child (flash-2)

B1. NEW `apps/web/test/inspection-line.test.ts` (plain `vitest` `describe/it`): imports `inspectionLine` from
`../src/web/views/traces-body.ts`; asserts
`inspectionLine({ kind: 'activity', name: 'flaky', status: 'committed', startedAt: 0, endedAt: 5, offset: '+0ms', duration: '5ms', attempts: 3, detail: 'attempt 2 failed\nstack', childRunId: null })`
=== `'+0ms activity flaky — committed (5ms) ×3 · attempt 2 failed'`, and a child entry
(`kind: 'child', attempts: 1, detail: null, duration: null, childRunId: 'r/child:1'`) === `'+1ms child fixture.lines — running → r/child:1'`.
Fails before (no export). Run: `pnpm exec vitest run apps/web/test/inspection-line.test.ts`.
B2. `plugins/observability/src/traces-schemas.ts` `InspectorEvent`: add `childRunId: Schema.optionalKey(Schema.NullOr(Schema.String))`.
B3. `traces-body.ts`: add `export const inspectionLine = (entry: InspectorEvent) => …` (import type from
`@maocode/observability/traces-schemas`): base string as today (L258) + `attempts > 1 ? \` ×${attempts}\`` +
`detail ? \` · ${first line of detail}\`` + `childRunId ? \` → ${childRunId}\``; L258 uses it. Check B1 passes,
`node --run typecheck` clean. Unverified unless the lead runs `apps/web/test/traces.system.test.ts` (spawns a browser).

## 5. Chunk C — compound `where` (flash-3)

C1. NEW `plugins/triggers/test/where-steps.test.ts`, pure unit tests on `Template.matchesAll` (`../src/template.ts`):
event `{ key: null, subject: null, summary: 's', data: { state: 'failed', branch: 'main' } }`;
1. `[{ any: [{ path: 'data.state', equals: 'completed' }, { path: 'data.state', equals: 'failed' }] }]` → ok;
2. `[{ any: [{ path: 'data.state', equals: 'completed' }] }]` → not ok, `failed` contains `none of`;
3. `[{ path: 'data.branch', equals: 'main', not: true }]` → not ok; `[{ path: 'data.branch', equals: 'dev', not: true }]` → ok;
4. mixed AND: `[{ path: 'data.branch', equals: 'main' }, { any: [...] }]` → ok.
Fails before (type error + wrong result). Run `pnpm exec vitest run plugins/triggers/test/where-steps.test.ts`.
C2. `contracts.ts`: `Condition` add `not: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Inverts the condition.' })`;
add `export const AnyOf = Schema.Struct({ any: Schema.NonEmptyArray(Condition) }).annotate({ description: 'Holds when one of its conditions holds.' })`
and `export const WhereClause = Schema.Union([Condition, AnyOf])`; replace `Schema.Array(Condition)` by
`Schema.Array(WhereClause)` at L61, L79, L188 (triggersUpdate).
C3. `template.ts`: split today's loop body into `failureOf(condition: Condition, event): string | null` (null = holds);
with `not: true` return null when it failed and `` `${path}: not (…) failed` `` when it held. `matchesAll(clauses: ReadonlyArray<WhereClause>, …)`:
for an `'any' in clause` collect member failures; none holds → `` `none of: ${failures.join('; ')}` ``.
C4. `store.ts:81,117`: `Schema.Array(Condition)` → `Schema.Array(WhereClause)` (stored JSON; old rows still decode).
C5. `plugin.ts:178` regex validation: flatten `any` members first
(`(spec.where ?? []).flatMap(clause => 'any' in clause ? clause.any : [clause])`).
Check: `pnpm exec vitest run plugins/triggers` and `node --run typecheck` (pack-engine reads `TriggerSpec['where']`: must still compile).

## 6. Chunk D — `Steps` action (flash-3, after C)

D1. Extend `where-steps.test.ts` with an integration test copied from `triggers.test.ts:247-280` (`scratch`, `boot`, `as`,
`recordAction` is a local const at `triggers.test.ts:21`, not exported: re-declare it in the new file): action
`{ _tag: 'Steps', steps: [ <Invoke record {n:1}>, <Invoke record with input {{steps.0}}> ] }`; `triggersFire` →
`outcome: 'fired'`, recorded calls in order, second sees the first's output; a Steps with a failing second step →
`outcome: 'failed'`, reason contains `step 2 (Invoke) failed` and `step 1 already ran`.
D2. `contracts.ts`: name the four members (`const WakeAction = Schema.TaggedStruct('Wake', …)` etc.), `export const StepAction = Schema.Union([WakeAction, StartRunAction, InvokeAction, SignalAction])`,
`StepsAction = Schema.TaggedStruct('Steps', { steps: Schema.NonEmptyArray(StepAction) })`, `TriggerAction = Schema.Union([WakeAction, StartRunAction, InvokeAction, SignalAction, StepsAction])`.
Add `export const wakeThreadOf = (action: TriggerAction): string | null` (Wake → threadId; Steps → first Wake step's threadId; else null);
use it in `store.ts:161` (delete the local one) and `pipeline.ts:204,213`. Docs: mention `Steps` in `triggersCreate` description.
D3. `pipeline.ts` `act`: `case 'Steps'`: loop with index; context per step `{ ...context, steps: outputs }`
(context is `Json`: build it with `Template.objectOf`/spread as the code allows); call `act(trigger, step, stepContext, produced)`;
on failure `Effect.fail` a message `` `step ${i + 1} (${step._tag}) failed: ${describe(error)}; ${i === 0 ? 'nothing ran before it' : `step ${i} already ran`}` ``
(use the existing `describe`); return `{ steps: outputs }`.
D4. `plugin.ts` `validateRest`: run the Wake thread check for every Wake inside `Steps` too.
D5. `README.md`: Actions paragraph (L60) adds `Steps { steps }` with `{{steps.<n>}}`; Open adds "A failed `Steps`
fire frees its dedup key, so a retry re-runs earlier steps; a durable workflow is a run kind started with `StartRun`."
Also add the compound `where` (`any`, `not`) to the Use/Design text.

## 7. Traps

1. `node --run <script>`, not `pnpm run`; args only after `--`.
2. Default test timeout 2 s; no sleeps. In a forked start, wait on `Deferred` (`reached`) before `TestClock.adjust`;
   deadlines are absolute so an adjust past them still fires.
3. Load-induced timeouts (machine load ≈ 60+): rerun the single file alone before debugging.
4. `restart` from `fixtures.ts` boots a new kernel on the same sqlite file; the plugin set must be identical across
   restarts or `PlanDrift` (README Open 2).
5. `Schema.Struct` ignores unknown keys: a new input field silently does nothing before its implementation — that is
   why A1 fails with timeouts/wrong state, not decode errors.
6. No `node:*` imports, no `as` casts, arrow functions, `Effect.fn`/`Effect.gen`. `crypto.randomUUID()` is already used in these files.
7. Lint ratchet: `node --run lint` must not add warnings; never raise a cap.

## 8. Done criteria (each executor, in its workspace)

1. Chunk A: `pnpm exec vitest run plugins/runs` → all files pass (timeouts.test.ts: 6 tests).
2. Chunk B: `pnpm exec vitest run apps/web/test/inspection-line.test.ts` → 2 pass.
3. Chunk C+D: `pnpm exec vitest run plugins/triggers plugins/plugin-manager` → pass.
4. All: `node --run typecheck` → 0 errors; `node --run lint` → pass; `node --run fmt:check` → clean.
5. Lead after merge: `node --run sdk:gen`, `node --run docs:build`, then `pnpm exec vitest run packages/sdk/test/codegen.test.ts`
   and `node --run docs:check` → pass; VISION.md §7 item 5 `○ → ✓` and item 9 `◐ → ✓`, `pnpm test` once.
6. Report `Verified: <command> → <result>` and `Unverified:` (web screenshot of the inspector line; `mao runs start --timeout-millis` CLI recording).
