/**
 * What one tool call costs in a long turn: a run in a scratch home reports `calls` tool calls, each one a report that
 * it started, one journaled activity and a report that it finished, which is four journal events a call.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { activity, RunScope, runKind } from '../../../plugins/runs/src/authoring.ts'
import { runsPlugin, runsStart } from '../../../plugins/runs/src/index.ts'

export interface Measured {
  readonly events: number
  /** Mean milliseconds of one call, for each tenth of the run in order. */
  readonly msPerCall: ReadonlyArray<number>
  /** What the run added to the write-ahead log, per event: every page a commit touches is written whole. */
  readonly logBytesPerEvent: number
}

const turn = (options: { readonly calls: number; readonly marks: Array<number> }) =>
  definePlugin({
    id: 'bench-long-turn',
    version: '1.0.0',
    setup: Effect.succeed(
      runKind({
        kind: 'bench.turn',
        description: 'Reports many tool calls.',
        input: Schema.Struct({}),
        output: Schema.Struct({}),
        startOperation: null,
        run: () =>
          Effect.gen(function* () {
            const scope = yield* RunScope
            options.marks.push(performance.now())
            for (let call = 1; call <= options.calls; call++) {
              yield* scope.progress({ key: `call-${call}`, label: 'Bash', phase: 'started' })
              yield* activity(`tool-${call}`, Effect.succeed({}), { output: Schema.Struct({}) })
              yield* scope.progress({ key: `call-${call}`, label: 'Bash', phase: 'succeeded' })
              if (call % (options.calls / 10) === 0) options.marks.push(performance.now())
            }

            return {}
          }),
      }),
    ),
  })

export const measure = Effect.fn('bench run events')(
  function* (options: { readonly calls: number }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-run-events-bench-' }), 'notrecode.sqlite')
    const context = yield* Layer.build(SqlitePlatform.node({ filename }))
    const sql = yield* Effect.provideContext(Effect.service(SqlClient.SqlClient), context)
    // The log keeps every page written, so its size at the end is what the run wrote.
    yield* sql`PRAGMA wal_autocheckpoint = 0`
    const marks: Array<number> = []
    const kernel = yield* makeKernel([runsPlugin(), turn({ ...options, marks })]).pipe(Effect.provideContext(context))
    yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`
    yield* kernel.invoke(runsStart, { kind: 'bench.turn', input: {}, runId: 'bench' })
    const [counted] = yield* sql<{ readonly events: number }>`SELECT COUNT(*) AS events FROM run_events`
    const log = Number((yield* fs.stat(`${filename}-wal`)).size)
    const measured: Measured = {
      events: counted?.events ?? 0,
      msPerCall: marks.slice(1).map((mark, index) => Math.round(((mark - (marks[index] ?? mark)) / (options.calls / 10)) * 100) / 100),
      logBytesPerEvent: Math.round(log / Math.max(1, counted?.events ?? 0)),
    }

    return measured
  },
  Effect.scoped,
  Effect.provide(NodeServices.layer),
)
