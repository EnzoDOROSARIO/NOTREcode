/**
 * How long archiving finished runs holds up the process: a timer due every millisecond notes how late it fires while
 * one archive reads its runs, packs them and writes the segment.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { migrate, transaction } from '@notrecode/storage'
import { Effect, FileSystem, Option, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeJournal, migrations } from '../../../plugins/runs/src/journal.ts'
import { makeRunArchive } from '../../../plugins/runs/src/run-archive.ts'
import { RunLifecycle } from '../../../plugins/runs/src/run-machine.ts'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'

interface Measured {
  readonly totalMs: number
  /** The longest times nothing else ran, longest first. */
  readonly longestPausesMs: ReadonlyArray<number>
}

/** A body of about 700 bytes that packs no better than text does. */
const label = () => Array.from({ length: 60 }, () => WallClock.randomFloat().toString(36)).join(' ')

const seed = Effect.fn('bench archive seed')(function* (options: { readonly runs: number; readonly events: number }) {
  const sql = yield* SqlClient.SqlClient
  yield* migrate({ plugin: 'runs', migrations })
  const journal = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void })
  const runIds = Array.from({ length: options.runs }, (_, index) => `run-${index}`)
  yield* Effect.forEach(
    runIds,
    runId =>
      Effect.andThen(
        journal.createRun({
          runId,
          kind: 'bench',
          threadId: null,
          input: null,
          snapshot: RunLifecycle.initial(runId).persisted,
          pin: { identity: 'bench', plugins: [] },
        }),
        transaction(
          Effect.forEach(
            Array.from({ length: options.events }, (_, index) =>
              JSON.stringify({ _tag: 'Progress', key: `${runId}-${index}`, label: label(), phase: 'started' }),
            ),
            body => sql`INSERT INTO run_events (run_id, at, body) VALUES (${runId}, 1, ${body})`,
            { discard: true },
          ),
        ),
      ),
    { discard: true },
  )

  return runIds
})

const round = (work: Effect.Effect<unknown, { readonly message: string }>) =>
  Effect.gen(function* () {
    const pauses: Array<number> = []
    let last = performance.now()
    const timer = setInterval(() => {
      const now = performance.now()
      pauses.push(now - last)
      last = now
    }, 1)
    yield* Effect.sleep('50 millis')
    pauses.length = 0
    const start = performance.now()
    yield* work
    const totalMs = Math.round(performance.now() - start)
    yield* Effect.sleep('20 millis')
    clearInterval(timer)
    const measured: Measured = {
      totalMs,
      longestPausesMs: pauses
        .sort((a, b) => b - a)
        .slice(0, 4)
        .map(Math.round),
    }

    return measured
  })

export const measure = Effect.fn('bench archive sweep')(
  function* (options: { readonly runs: number; readonly events: number; readonly rounds: number }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-archive-bench-' }), 'notrecode.sqlite')

    return yield* Effect.gen(function* () {
      const runIds = yield* seed(options)
      const archive = Option.getOrThrow(yield* makeRunArchive())

      return yield* Effect.forEach(Array.from({ length: options.rounds }), () => round(archive.archive(runIds)))
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  },
  Effect.scoped,
  Effect.provide(NodeServices.layer),
)
