/**
 * What one look of the watchdog costs: `runs` running runs in a scratch home, each with `calls` finished tool calls (four
 * journal events a call) and one open call. Prints the milliseconds of the first look and the median of the next ones.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Option, Path, Stdio } from 'effect'
import { SqlClient } from 'effect/sql'
import { migrate } from '../../../packages/storage/src/index.ts'
import { makeJournal, migrations } from '../../../plugins/runs/src/journal.ts'
import { RunLifecycle } from '../../../plugins/runs/src/run-machine.ts'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'

const looks = 5

const measure = Effect.fn('bench watchdog')(function* (options: { readonly runs: number; readonly calls: number }) {
  yield* migrate({ plugin: 'runs', migrations })
  const sql = yield* SqlClient.SqlClient
  const journal = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void })
  const now = yield* Clock.currentTimeMillis
  const epochs: Array<{ readonly runId: string; readonly epoch: number }> = []
  for (let index = 0; index < options.runs; index++) {
    const runId = `run-${index}`
    const snapshot = RunLifecycle.initial(runId).persisted
    yield* journal.createRun({ runId, kind: 'k', threadId: null, input: null, snapshot, pin: { identity: 'x', plugins: [] } })
    const { epoch } = Option.getOrThrow(yield* journal.claim({ runId, owner: 'a', leaseMillis: 1_000, respectLease: false }))
    epochs.push({ runId, epoch })
    yield* sql`WITH RECURSIVE calls(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM calls WHERE n < ${options.calls}),
        parts(part) AS (VALUES (1), (2), (3), (4))
      INSERT INTO run_events (run_id, at, body) SELECT ${runId}, ${now}, CASE part
        WHEN 1 THEN json_object('_tag', 'Progress', 'key', 'call-' || n, 'label', 'Bash', 'phase', 'started')
        WHEN 4 THEN json_object('_tag', 'Progress', 'key', 'call-' || n, 'label', 'Bash', 'phase', 'succeeded')
        ELSE json_object('_tag', 'Activity', 'name', 'tool', 'idempotencyKey', 'k-' || n, 'status', iif(part = 2, 'started', 'completed'), 'error', NULL, 'attempt', 1) END
      FROM calls, parts ORDER BY n, part`
    yield* sql`INSERT INTO run_events (run_id, at, body)
      VALUES (${runId}, ${now}, json_object('_tag', 'Progress', 'key', 'open', 'label', 'Bash', 'phase', 'started'))`
  }
  yield* sql`UPDATE runs SET state = 'running', last_activity_at = ${now}, updated_at = ${now}`

  const timed = Effect.fn('bench timed')(function* <A, E>(work: Effect.Effect<A, E>) {
    const times: Array<number> = []
    for (let look = 0; look <= looks; look++) {
      const start = performance.now()
      yield* work
      times.push(performance.now() - start)
    }
    const round = (value: number | undefined) => Math.round((value ?? 0) * 100) / 100

    return { first: round(times[0]), next: round(times.slice(1).toSorted((left, right) => left - right)[Math.floor(looks / 2)]) }
  })

  return {
    ...options,
    hungCalls: yield* timed(journal.hungCalls({ before: now, now, limit: 100, among: undefined })),
    // The runs are busy: their last event is newer than `before`.
    stalledRunsBusy: yield* timed(
      Effect.andThen(sql`UPDATE runs SET updated_at = ${now - 2}`, journal.stalledRuns({ before: now - 1, limit: 100, among: undefined })),
    ),
    stalledRunsQuiet: yield* timed(journal.stalledRuns({ before: now, limit: 100, among: undefined })),
    countRedrive: yield* timed(Effect.forEach(epochs, run => journal.countRedrive({ ...run, handedOver: false }))),
  }
})

const program = Effect.gen(function* () {
  const [runs, calls] = yield* (yield* Stdio.Stdio).args
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-watchdog-bench-' }), 'notrecode.sqlite')
  const measured = yield* measure({ runs: Number(runs ?? 10), calls: Number(calls ?? 1000) }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  yield* Console.log(JSON.stringify(measured))
})

program.pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
