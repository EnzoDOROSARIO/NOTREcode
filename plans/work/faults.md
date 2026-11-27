> Status (2026-11-27): **Landed**. 1 (crash sweep), 2 (run recovery fixes), 3 (seeded and periodic coverage): plkvsrow, xtmrlknz, wypqqywt, vmpsqpsu.

# faults — VISION §16.8: crash-schedule property tests + fault injection for runs

Base: `main@origin` = `08a6daa7` (has per-run timeouts: `deadline_at`, `timeOutParked`). This working copy is OLDER than
main for `plugins/runs` — read with `jj file show -r main@origin <path>`; executors' workspaces are already on main.
Line anchors below are main@origin.

## 1. Goal, evidence, root causes

Goal: a deterministic, seeded harness that drives one durable run through crashes (kill between any two journal
writes, restart, up to twice), lease steals, duplicate signals and clock jumps, and checks invariants; plus opt-in
fault injection (SQLite busy, an activity failing N times). **Zero production-path code for injection**: crashes and
busy errors go through `Statement.CurrentTransformer` (an `effect/sql` Context reference the test provides; read per
statement in `effect/dist/sql/Statement.js:845`), activity failures through the test's own run kind.

Property engine: **no fast-check**. It is not in the tree (`grep fast-check pnpm-workspace.yaml` → nothing) and not
needed: Effect 4.1.5 ships `Arbitrary` (`schema`, `array`, `checkEffect` with `seed`, shrinking, `replay` token,
`formatCheckFailure`) — a port of fast-check's shrinkers. Checked: `node .tmp/faults-probe/runs/test/arb.ts` → a
falsified property shrinks `crashes: [40]` and prints `Replay: [0,"7",22,…]`.

Probe (throwaway, `.tmp/faults-probe/runs/` = main@origin `plugins/runs/{src,test}` + `probe.ts`, `probe-tc.ts`).
Run: `cd /Users/astahmer/dev/maocode-threads/thread-410c9f/.tmp/faults-probe/runs/test && node probe-tc.ts timers 26`
(`probe.ts cancel 13`, `probe.ts timeout 16` use the live clock). **Four real bugs found**, each a crash window
between two non-atomic journal writes:

| # | Window (crash before this write) | Result after restart + recovery | Probe |
| --- | --- | --- | --- |
| B1 | cancel saved (`UPDATE runs SET snapshot…cancelled`) → crash before `afterSettled`'s `UPDATE runs SET compensation` (`runs-plugin.ts:515`) | run `cancelled`, `compensation` NULL forever, committed `A` never undone; `runs.recover` lists only `queued/running` and sagas `pending/running` (`:900-927`) | `probe.ts cancel`: crashAt 5,6,7 → `"state":"cancelled","compensation":"NONE","ledger":["do:r/A"]` (8+ → `done`) |
| B2 | `timeOutParked` (`:1045-1047`): `expireDeadline` committed → crash before `recordSignal(cancel)` or before `kick` | run parked forever, `deadline_at` NULL: the timeout never fires again | `probe.ts timeout`: crashAt 11–14 → `"state":"waitingApproval","deadline_at":null` |
| B3 | wake path in `applySignal` (`:298-301`): `transition wake` saved → crash before `settleWait`; also `recordWait` → crash before `transition waitRequested`, replay takes the "deadline already passed" path (`:379`) which never settles the row | a stale unsettled `run_waits` row with a past `due_at`; once the run parks on a later timer, the timer fiber spins: `nextDue` is past → delay 0 → `kick` → `claim` every tick | `probe-tc.ts timers`: crashAt 20 → epoch **3324** after 200 yields (normal: 3); `probe.ts timers` crashAt 11/12/20 → epoch 181–186 in 300 ms |
| B4 | a signal recorded for a parked run (`run_signals` row) → crash before the `kick` applies it | recovery never drains it (parked runs are not "stranded"); only a redelivery heals it. Makes B2's second half permanent | `probe.ts cancel`: crashAt 2–4 → `"state":"waitingApproval"` with the cancel recorded |

Not bugs (documented design): a crash leaves the lease held, so recovery reports `leased` until `lease` ms pass
(probe without a clock jump showed `running` after recovery); activities and undos are at-least-once with an
idempotency key (crashAt 11 in the cancel probe ran `undo:r/A/compensate` twice; the ledger must reconcile on the key).

## 2. Chunks and executors

| Chunk | Executor | Files (only these) | Lands |
| --- | --- | --- | --- |
| 1 harness + sweeps | flash-1 | NEW `plugins/runs/test/faults/{sql-faults.ts,harness.ts,crash-sweep.system.test.ts}` | first |
| 2 fixes B1–B4 | flash-2 (start after chunk 1 lands) | `plugins/runs/src/{journal.ts,runs-plugin.ts}`, `plugins/runs/README.md` (Design list), NEW `plugins/runs/test/faults/recovery.test.ts`, `crash-sweep.system.test.ts` (only the `KNOWN` constants) | second |
| 3 property + injection | flash-1 (after chunk 1; may run parallel to chunk 2) | NEW `plugins/runs/test/faults/{crash-schedule.system.test.ts,injection.test.ts}`, `plugins/runs/README.md` (new last section only), `VISION.md` line `16. … 8.` | after chunk 2 |

Do NOT touch: `apps/web/src/**`, `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`,
`.agents/skills/real-model-ui-qa/**` (another session); `plugins/runs/src/contracts.ts`, `housekeeping.ts`,
`retention.test.ts`, `timeouts.test.ts` (other wave-5 tasks); thin-client chunk B also edits `journal.ts`/`runs-plugin.ts`
(adds `runs.driving`): add new functions, do not reorder or reformat existing ones. No `src/` change in chunks 1 and 3.

## 3. Chunk 1 — harness and exhaustive single-crash sweeps (flash-1)

1.1 `test/faults/sql-faults.ts`. Port `transformer`/`Arm` from `.tmp/faults-probe/runs/test/probe-tc.ts:47-62`:
```ts
export type CrashPoint = { readonly write: number } | { readonly match: RegExp; readonly nth?: number }
export interface SqlFaults {               // one per simulated process lifetime
  armed: boolean                           // false while the kernel boots (migrations INSERT into _migrations)
  dead: boolean                            // set by the crash; every later statement, reads and finalizers too, is interrupted
  readonly writes: Array<string>           // compiled SQL of each counted write, whitespace collapsed, ≤ 80 chars
  readonly crashed: Deferred.Deferred<string>
  readonly crash: CrashPoint | undefined
  readonly busy: { readonly match: RegExp; times: number } | undefined   // fail the next `times` matching writes
}
export const makeSqlFaults = (options: { crash?: CrashPoint; busy?: { match: RegExp; times: number } }) => Effect<SqlFaults>
export const withSqlFaults = (faults: SqlFaults) => <A, E, R>(effect: Effect<A, E, R>) =>
  Effect.provideService(effect, Statement.CurrentTransformer, transformer(faults))
export const withoutSqlFaults = <A, E, R>(effect: Effect<A, E, R>) => Effect.provideService(effect, Statement.CurrentTransformer, undefined)
```
Transformer: `(self, sql) => Effect.suspend(...)`: `if (faults.dead) return Effect.interrupt`; `const [text] = self.compile()`;
a write is `/^\s*(INSERT|UPDATE|DELETE)/i`; not armed or not a write → `Effect.succeed(self)`; push to `writes`; crash
when `writes.length === crash.write`, or when `text` matches `crash.match` for the `nth` (default 1) time → `faults.dead =
true; Deferred.succeed(crashed, text)` then `Effect.interrupt`. Busy: matching write with `busy.times > 0` → decrement and
return `Effect.succeed(sql.unsafe('SELECT faults_injected_sqlite_busy()'))` (fails with a `SqlError`, "no such function";
runs maps every `SqlError` to `JournalError`, it never inspects the reason — `grep -n LockTimeout plugins/runs/src` → none).
Imports: `import { Statement } from 'effect/sql'`. No `as` casts.

1.2 `test/faults/harness.ts`:
- Constants `LEASE = 1_000`, `HEARTBEAT = 400` → `runsPlugin({ lease: LEASE, heartbeat: HEARTBEAT, storageWarning: false })`.
- `Ledger`: `{ lifetime: number; entries: Array<{ lifetime; key; kind: 'do' | 'undo'; outcome: 'applied' | 'reconciled' }>;
  failures: Map<string, number>; hold: { key; reached: Deferred<void>; release: Deferred<void>; used: boolean } | undefined }`.
  An effect for key k: `applied` when no earlier `applied` entry has key k, else `reconciled` (idempotent side effect).
  `failures.get(k) > 0` → decrement and fail with `class StepFailed extends Schema.TaggedError` (typed, retryable).
  `hold?.key === k && !hold.used` → `used = true`, `Deferred.succeed(reached)`, `Deferred.await(release)` before applying.
- `faultsPlugin(ledger)`: kind `faults.saga`, `compensateOn` default, input `Schema.Struct({})`, output
  `Schema.Struct({ event: Schema.String })`. Body (two timers on purpose: B3 only spins when the run parks on a 2nd timer):
  `A` = step('A', compensable: undo key `r/A/compensate`) → `ev = awaitEvent('go', { timeout: '1 day' })` → `B` =
  step('B', compensable, `retry: Schedule.recurs(2)`) → `awaitTimer({ duration: '1 hour' })` → `C` = step('C') →
  `awaitTimer({ duration: '1 hour' })` → return `{ event: ev._tag === 'Received' ? JSON.stringify(ev.data) : 'timed-out' }`.
  Activity output `Schema.Struct({ key: Schema.String })`; idempotency key default `r/<name>` (runId is always `'r'`).
- `type Step = { _tag: 'start'; timeoutMillis?: number } | { _tag: 'signal'; data: number } | { _tag: 'jump'; millis: number }
  | { _tag: 'cancel' } | { _tag: 'restart' }`; `interface Schedule { steps; crashes: ReadonlyArray<{ lifetime: number; at: CrashPoint }>;
  busy?: { lifetime: number; match: RegExp; times: number }; stealAtB?: boolean; retryCrashedStep?: boolean /* default true */; failB?: number }`.
- `runSchedule(schedule): Effect<Outcome>`: scratch db (`fixtures.ts` `scratch`), fresh `Ledger`, step cursor `i`.
  Loop lifetimes `L = 0..steps.length + crashes.length + 1`:
  1. `faults = makeSqlFaults({ crash: crashes.find(entry => entry.lifetime === L)?.at, busy: busy?.lifetime === L ? busy : undefined })`.
  2. Boot exactly as the probe's `lifetime` (`probe-tc.ts:64-80`): `Layer.build(node({ filename: db }))`, `makeKernel([runsPlugin(…),
     faultsPlugin(ledger)])` inside `withSqlFaults(faults)`, then `faults.armed = true`; `ledger.lifetime = L`.
  3. Record `committedAtStart[L]` = activity names in `run_activities` (read under `withoutSqlFaults`).
  4. If `L > 0`: `TestClock.adjust(LEASE + 1)` (a crashed process's lease must lapse), `recoverRuns()`, `settle`.
  5. Run steps from `i`. Each step is forked (`Effect.forkChild`) and raced with `hold.reached` and `faults.crashed`;
     on `reached` → steal (below) then join. `start` → `runsStart { kind: 'faults.saga', input: {}, runId: 'r', timeoutMillis? }`;
     `signal` → `runsSignal { event: 'go', data }`; `cancel` → `runsCancel { runId: 'r' }`; `jump` → `i++` FIRST, then
     `TestClock.adjust(millis)` (time is never re-applied); `restart` → `i++`, end the lifetime cleanly. Step errors are
     data, not test failures: `StaleEpoch`, `JournalError` are recorded in `outcome.errors`. After each step: `settle`,
     then `checkQuiescent` (I6) → push violations; `i++` once the step ended without a crash (success or error).
  6. After the last step (and no crash): finalize — up to 3×: `TestClock.adjust('1 day')`, `settle`, stop once the run
     is final (`completed|failed|cancelled`) and `compensation` is not `pending|running`.
  7. `faults.armed = false` before the scope closes. If `faults.dead`: the lifetime crashed; if the crashed step was not
     a `jump` and `retryCrashedStep !== false`, keep `i` (re-issue it next lifetime) else `i++`; continue the loop.
- `settle = Effect.repeat(Effect.yieldNow, { times: 200 })` (proved in `probe-tc.ts`: every IO here is synchronous
  SQLite under `TestClock`, so yielding lets the timer fiber finish). Not a sleep.
- Steal (when `stealAtB` and B's first execution is held): build a 2nd kernel on the same db inside
  `withoutSqlFaults` (its own `SqlClient` ⇒ another lease owner), `runsResume { runId: 'r' }` from it, `settle`, close it,
  `Deferred.succeed(release)`, join the held step (expect `StaleEpoch` from process 1's commit).
- `Outcome` (read under `withoutSqlFaults` after the last lifetime): `state, reason, output, compensation,
  committed` (sorted names), `applied` (sorted `kind:key` of ledger entries with outcome `applied`), `wakeSignals`
  (`SELECT signal_id FROM run_signals WHERE kind='wake'`), `unconsumed` (count `consumed_at IS NULL AND kind != 'skip'`),
  `unsettledWaits` (keys), `epoch`, `errors`, `violations` (I6 during the run), `writes` (per lifetime, for messages).
- `checkInvariants(outcome, baseline, ledger, committedAtStart): ReadonlyArray<string>` — each string starts with its id:
  - **I1** no committed activity runs again: no `do` entry in lifetime L whose name ∈ `committedAtStart[L]`.
  - **I2** same end as crash-free: `state, reason, output, compensation, committed, applied` deep-equal `baseline`'s.
  - **I3** signals at most once: `wakeSignals` has no duplicate key; `unconsumed === 0` at the end.
  - **I4** compensation exactly for committed steps: `compensation === 'done'` ⇒ applied undo keys = committed
    compensable names (`A`,`B`); `state === 'completed'` ⇒ no undo applied.
  - **I5** no driver spin: final `epoch` ≤ `4 × (lifetimes + steps + 3)` (B3's spin makes it thousands; if a
    crash-free baseline exceeds the bound, raise the factor and say so in the commit, never per schedule).
  - **I6** (in `checkQuiescent`) unsettled `run_waits` rows: exactly 1 while `state === 'waiting'`, else 0.
- `baselineOf(steps)`: `runSchedule({ steps, crashes: [] })`, memoized in a `Map` keyed by `JSON.stringify(steps)`.
- `formatFailure({ seed?, schedule, outcome, violations })`: one string with the seed, the schedule as JSON, each
  lifetime's last 3 writes before the crash, and the violations. Every assertion message uses it.

1.3 `test/faults/crash-sweep.system.test.ts` (`it.effect`, `.pipe(Effect.provide(platform))`, timeout `120_000` with
the comment "sweeps every journal write of a run, ~100 schedules × 3 kernels"). Scenarios:
`cancel-parked` `[start, cancel]`; `timer-wakes` `[start, signal 1, jump 1h, jump 1h]`; `run-timeout`
`[start {timeoutMillis: 1_800_000}, jump 30 min]`; `duplicate-signals` `[start, signal 1, signal 2, signal 3]`.
For `k = 1, 2, …` run `{ steps, crashes: [{ lifetime: 0, at: { write: k } }] }` until a schedule ends without the crash firing; collect
`{ k, write: <crashing SQL ≤ 40 chars>, ids: violations.map(v => v.slice(0, 2)) }` for every failing k. Assert the
sweep visited ≥ 15 points (the transformer counted) and `deepStrictEqual(found, KNOWN[scenario])`.
`KNOWN` = what the run prints today, pasted verbatim, with a comment per entry naming B1/B2/B3 from §1. Expected
shape: `cancel-parked` 3 entries (I2+I4, B1), `run-timeout` ≥ 2 (I2, B2), `timer-wakes` ≥ 1 (I5/I6, B3),
`duplicate-signals` 0. An entry that is none of B1–B3 → stop and report it to the lead (a new finding), do not "fix" it.
Also one `it.effect('a crash-free schedule is deterministic')`: run `timer-wakes` twice, `deepStrictEqual` the
`writes` and the outcome.
Check: `pnpm exec vitest run --project system plugins/runs/test/faults/crash-sweep.system.test.ts` → pass; record the
wall time in the commit body.

## 4. Chunk 2 — fixes (flash-2), each with a unit regression that fails first

Write `test/faults/recovery.test.ts` (unit, `it.effect`, default 2 s; if a case needs more set `5_000` with the reason)
with R1–R4 BEFORE touching `src/`; run `pnpm exec vitest run plugins/runs/test/faults/recovery.test.ts` → 4 failures
(R1, R2a, R3, R4; paste them in the commit body). Each: `runSchedule` + assert `checkInvariants(...)` is `[]` and the named fields.
- R1 (B1) `[start, restart, cancel]`, crash in lifetime 1 at `{ match: /^\s*UPDATE runs SET compensation/ }` →
  `state 'cancelled'`, `compensation 'done'`, `applied` contains `undo:r/A/compensate`.
- R2 (B2) `[start {timeoutMillis: 1_800_000}, restart, jump 1_800_000]`, two cases, crash in lifetime 1 at
  R2a `{ match: /INTO run_signals/ }` (fails today: the deadline was already cleared) and R2b
  `{ match: /^\s*UPDATE runs SET deadline_at = NULL/ }` (passes today; guards the new order, needs F4) → both end
  `cancelled`, reason starts `timed out:`, `compensation 'done'`.
- R3 (B3) `[start, signal 1, restart, jump 3_600_000, jump 3_600_000]`, crash in lifetime 1 at
  `{ match: /^\s*UPDATE run_waits SET settled_at/ }` → no I5/I6 violation, `state 'completed'`.
- R4 (B4) `[start, restart, cancel]`, `retryCrashedStep: false`, crash at `{ match: /^\s*UPDATE runs SET epoch/ }`
  (the claim right after the cancel signal is recorded) → `state 'cancelled'`.
"Crash in lifetime 1" = `crashes: [{ lifetime: 1, at: … }]` (lifetime 0 ends at the `restart` step). Chunk 2 does not
edit `harness.ts`; anything missing there → ask flash-1 / the lead.

Fixes, in this order (F3 depends on F4):
- F4 (B4) `journal.ts`: add next to `settledChildWaits` (`:540`)
  `parkedWithSignals: query('parkedWithSignals')(Effect.flatMap(sql\`SELECT DISTINCT r.* FROM runs r JOIN run_signals s
  ON s.run_id = r.run_id WHERE s.consumed_at IS NULL AND s.kind != 'skip' AND r.state IN ('waiting', 'waitingApproval',
  'paused') LIMIT 1000\`, decodeRuns))`. `runs-plugin.ts` `recover` (`:900`), after the `stranded` forEach: for each row,
  `exclusiveIfFree(row.run_id, advanceOrLeased(row.run_id, { rePin: false, steal: false, respectLease: true }))`, mapped
  and error-caught exactly like `stranded` (same `resumed/leased/drifted/failed` tags), `notifyParent` on Advanced; push
  into `results`. Check: R4 passes; `pnpm exec vitest run plugins/runs` all pass (other tests assert exact `resumed` lists).
- F3 (B3) `journal.ts` `commitActivity` (`:343`): optional `settlesWait?: string`; inside its `atomically`, after
  `insertEvent`: `if (options.settlesWait !== undefined) yield* sql\`UPDATE run_waits SET settled_at = ${at} WHERE run_id =
  ${options.runId} AND key = ${options.settlesWait} AND settled_at IS NULL\``. `runs-plugin.ts` `commitOutcome` (`:251`)
  passes `settlesWait: key`. Keep the later `journal.settleWait` call at `:301` (child waits have no outcome). Check: R3.
- F2 (B2) `timeOutParked` (`:1045`): record the `cancel` signal FIRST, then `if (!(yield* journal.expireDeadline(…)))
  return`, then `kick`. Comment why: a crash after the signal keeps the deadline, so the next tick fires again and the
  signal id `cancel` makes it idempotent; a crash after the expiry leaves a pending signal F4 applies. Check: R2 ×2.
- F1 (B1) `journal.ts`: `undecidedSagas: query('undecidedSagas')(Effect.flatMap(sql\`SELECT * FROM runs r WHERE r.state IN
  ('failed', 'cancelled') AND r.compensation IS NULL AND EXISTS (SELECT 1 FROM run_activities a WHERE a.run_id = r.run_id
  AND a.compensable = 1) LIMIT 1000\`, decodeRuns))`. `runs-plugin.ts`: new `decideSaga(listed)` next to `resumeStranded`:
  under `exclusiveIfFree`: `load`; return none unless `compensation === null` and state is `failed|cancelled`; read
  `compensateOn` with `kernel.invoke(runsKinds, {}, { pin: pinOf(row) })` (same lookup as `afterSettled:520-523`); none
  unless it includes the state; `journal.claim({ …, respectLease: true })` (none → none); `addFinalizer(releaseLease)`;
  `afterSettled(row, epoch, pinOf(row))`; return `summary(yield* load(…))`; `Effect.scoped`. In `recover`, after the
  `sagas` pass: forEach `undecidedSagas` → `decideSaga` → `resumed`; `PlanDrift` → `drifted`, other → `failed`. Check: R1.
- Then set every `KNOWN[...]` in `crash-sweep.system.test.ts` to `[]` and run it → pass. Before: it fails listing the
  old entries as missing; that is the proof.
- README `plugins/runs/README.md` Design list: append item "Recovery closes crash windows" (3-5 lines: parked runs with
  pending signals are driven at recovery; a settled run whose saga was never decided is decided at recovery; a wait
  outcome and its `run_waits` row settle in one transaction; a timeout records its cancel before it clears the deadline;
  proven by `test/faults/`).

## 5. Chunk 3 — property test and injection layer (flash-1, after chunk 1)

5.1 `test/faults/crash-schedule.system.test.ts`, one `it.effect` (timeout `300_000`, comment: "N seeded schedules,
~0.3 s each"). Plan arbitrary (`Arbitrary.schema`, verified shape in `.tmp/faults-probe/runs/test/arb.ts`):
`crashes: Array(Int 1..90).check(Schema.isMaxLength(2))`, `duplicates: Int 1..3`, `jumps: Array(Literals([1_000,
3_600_000, 86_400_000])).check(isMaxLength(3))`, `cancelAt: NullOr(Int 1..6)`, `stealAtB: Boolean`.
`toSchedule(plan)`: steps `[start, signal 1 … signal duplicates, ...jumps]`, `cancel` inserted at index `min(cancelAt,
steps.length)`; `crashes[j]` → `{ lifetime: j, at: { write } }` (a crash ends lifetime j, so the 2nd hits the restart). Property: `violations = checkInvariants(...)`; fail with
`formatFailure`. Runner:
```ts
const seed = yield* Config.String('FAULTS_SEED').pipe(Config.withDefault('maocode-faults-1'))
const runs = yield* Config.Int('FAULTS_RUNS').pipe(Config.withDefault(30))
const result = yield* Arbitrary.checkEffect(arb, property, { runs, seed, maxShrinks: 200 })
if (result._tag !== 'Passed') assert.fail(`seed=${seed} runs=${runs}\n${Arbitrary.formatCheckFailure(result)}`)
```
(the falsified message carries the shrunk schedule and `Replay`; document `FAULTS_SEED`/`FAULTS_RUNS` in the file header).
Before chunk 2 lands it MUST falsify (proof it finds real bugs): paste the seed + shrunk schedule in the commit body.
After rebasing on chunk 2: `FAULTS_RUNS=300 pnpm exec vitest run --project system plugins/runs/test/faults/crash-schedule.system.test.ts`
→ pass; paste wall time. A falsification that is not B1–B4 → report to the lead with seed and shrunk schedule.
Legit divergence to exclude, not to hide: none expected (timers are 1 h/1 day, lease 1 s, so lease jumps never fire
them). If one shows, explain it in the report before changing the generator.

5.2 `test/faults/injection.test.ts` (unit, `it.effect`):
- steps `[start, restart]`, busy `{ lifetime: 0, match: /INTO run_activities/, times: 1 }` → `errors` contains
  `JournalError` (A's commit failed; the run stays `running`, lease released); lifetime 1's recovery resumes it → `state` `waiting` (parked on `go`), `applied` = `[do:r/A]` exactly once,
  `committed` = `[A]`, I1 holds (A re-ran but reconciled, it was not committed).
- steps `[start, restart, cancel, cancel, cancel, cancel]`, busy `{ lifetime: 1, match: /^\s*UPDATE runs SET snapshot/,
  times: 3 }` → three `JournalError`s, the 4th `cancel` succeeds → `cancelled` + saga done, I1–I6 hold.
- `failB: 2` (ledger `failures.set('r/B', 2)`) → `completed`, `runs.timeline` shows `step` B attempts 1,2 failed, 3
  committed; `failB: 3` → `failed`; then a `runsRetry` step (add `{ _tag: 'retry' }` to `Step` in harness.ts — the
  only harness edit chunk 3 makes, additive) → `completed`, `applied` has `do:r/B` once.
- crash-free `stealAtB` → `errors` has one `StaleEpoch`, final outcome equals baseline, `applied` has `do:r/B` once.
5.3 `VISION.md` line `8. ○ Crash-schedule property tests…` → `8. ✓ Crash-schedule property tests and fault injection
for runs.` (only after 5.1 passes on top of chunk 2). README: new last section "Testing faults" (commands, env vars).

## 6. Done criteria (each chunk, in its workspace)

1. `pnpm exec vitest run plugins/runs` → all pass (unit).
2. `pnpm exec vitest run --project system plugins/runs/test/faults` → all pass (chunk 1: with `KNOWN`; chunk 2/3: `KNOWN` empty).
3. `node --run typecheck` → 0 errors; `node --run lint` → 0 errors, no ratchet cap raised; `node --run fmt:check` → clean.
4. Chunk 2: the commit body has the R1, R2a, R3, R4 failure lines from before the fixes (red), then the green run.
5. `jj diff --stat` lists only the files of the chunk's row in §2.

## 7. Traps (all hit while probing)

1. Arm the transformer AFTER `makeKernel`: migrations `INSERT INTO _migrations`; a crash there hangs boot.
2. A crash must interrupt every later statement (`dead`): with `Effect.never` instead, a finalizer write
   (`releaseLease`) hangs the scope close forever and node exits 0 with NO output (no live handle). Silent exit = this.
3. After a crash the dead process still holds the lease: `TestClock.adjust(LEASE + 1)` before `recoverRuns`, else
   recovery reports `leased` and the run looks stuck.
4. Harness reads/writes (outcome queries, the steal kernel) go through `withoutSqlFaults`, or they count and crash.
5. `jump` is applied once: `i++` before `TestClock.adjust`, never re-issued after a crash.
6. Use `it.effect` (TestClock), never `it.live`; no `Effect.sleep` in tests; `settle` = 200 `yieldNow`.
7. A test past 2 s needs its own timeout with the reason; a load-induced timeout (`uptime` load was 27 while probing):
   rerun the file alone before debugging.
8. `node --run <script>`, not `pnpm run` (pnpm 12 reinstall wait); `node --run x -- args`.
9. `crypto.randomUUID` in the engine (owner, pause ids) does not change write counts; `awaitChild` keys are random —
   do not add child runs to the scenario.
10. No `node:*` imports, no `as` casts, no mocks: the ledger is a real idempotent effect, the DB is real SQLite.

## Decision 2026-11-26

The full sweep and the high-seed property test join `verify:periodic` as a `slow` check (run only when asked or
nightly, never on every lint/test), capped at ~5 min (`FAULTS_RUNS` sized to fit); the normal suites keep only the
regressions R1-R4 and a small fixed-seed run.
