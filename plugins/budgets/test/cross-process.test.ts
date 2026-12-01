import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { memoryUsageStore, usagePlugin, usageRecord } from '@maocode/observability'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { type Budget, budgetsPlugin, budgetsStatus } from '../src/index.ts'

const echo = defineOperation({
  id: 'echo.run',
  kind: 'mutation',
  description: 'Echoes its text. Runs only when the user asked.',
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.String,
})

const echoPlugin = definePlugin({
  id: 'echo',
  version: '1.0.0',
  operations: [echo],
  setup: Effect.succeed([contribute(echo).impl({ name: 'echo', run: input => Effect.succeed(input.text) })]),
})

/** One call's spend: a token count, at no price, so the budget below counts calls. */
const oneCall = { provider: 'scripted', model: 'scripted/default', inputTokens: 40, outputTokens: 10, cachedTokens: 0, costMicros: 7, measured: true }

/**
 * A kernel on the SQLite file `filename`: its own connection, store, cached totals and definitions, sharing nothing with
 * the other kernel but the file — which is what a second process shares.
 */
const kernelOn = (filename: string, budgets: ReadonlyArray<Budget>) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename }), memoryUsageStore))
    return yield* makeKernel([usagePlugin, echoPlugin, budgetsPlugin({ operations: ['echo.run'], budgets })]).pipe(Effect.provideContext(services))
  }).pipe(Effect.provide(NodeServices.layer))

describe('budgets across two kernels on one SQLite file', () => {
  it.live(
    're-reads a cached total when a second kernel on the same file records spend (two kernels in one process stand in for two processes; the check tested is the SQLite MAX(seq) one)',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-budgets-cross-' })
        const filename = path.join(root, 'budgets.db')
        const budgets: ReadonlyArray<Budget> = [{ id: 'daily', scope: 'installation', metric: 'calls', window: 'day', limit: 1 }]

        // A reads the total, caches it with the newest sequence number in the ledger (0: nothing spent yet).
        const first = yield* kernelOn(filename, budgets)
        assert.deepStrictEqual(
          (yield* first.invoke(budgetsStatus, {})).map(status => [status.spent, status.percent]),
          [[0, 0]],
        )

        // B, a separate kernel on the same file, records the spend row A never counted.
        const second = yield* kernelOn(filename, budgets)
        yield* second.invoke(usageRecord, oneCall)
        assert.deepStrictEqual(
          (yield* second.invoke(budgetsStatus, {})).map(status => status.spent),
          [1],
          'the ledger holds one call, written by the second kernel',
        )

        // A's next admit reads MAX(seq) again, sees a row it never counted and refuses, rather than trusting its cached 0.
        const outcome = yield* Effect.result(first.invoke(echo, { text: 'spend anyway' }))
        assert.strictEqual(outcome._tag, 'Failure', "the second kernel's spend reached the guard that cached the total")
        assert.strictEqual(outcome._tag === 'Failure' ? outcome.failure._tag : 'Allowed', 'OperationDenied')
        assert.include(
          outcome._tag === 'Failure' && 'reason' in outcome.failure ? String(outcome.failure.reason) : '',
          'budget daily (installation): 1 calls of 1 calls spent in this day',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two kernels boot and migrate the same SQLite file: above the 10 s budget only on a loaded machine.
    20_000,
  )
})
