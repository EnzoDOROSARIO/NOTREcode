import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Cause, Effect, Exit, Option, Ref, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { runChild, runKind } from '../src/authoring.ts'
import { runsGet, runsStart } from '../src/index.ts'
import { RunScope } from '../src/run-scope.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

const Empty = Schema.Struct({})
const ChildOutput = Schema.Struct({})

/**
 * Two kinds where the child deletes its own run row while it is being driven: the parent's drive then reads a table
 * that no longer holds the child it just advanced. A storage-level accident a person can act on (a pruned table, a
 * second process), never a bug in the engine.
 */
const vanishingChild = (captured: Ref.Ref<Option.Option<SqlClient.SqlClient>>) =>
  definePlugin({
    id: 'fixture-vanishing-child',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* Ref.set(captured, Option.some(sql))

      return [
        ...runKind({
          kind: 'fixture.parent-of-gone',
          description: 'Runs fixture.gone as a child and returns its output.',
          input: Empty,
          output: ChildOutput,
          run: () => runChild('fixture.gone', {}, { input: Empty, output: ChildOutput }),
        }),
        ...runKind({
          kind: 'fixture.gone',
          description: 'Deletes its own run row while it is driven, so the parent cannot read the child it advanced.',
          input: Empty,
          output: ChildOutput,
          run: () =>
            Effect.gen(function* () {
              const scope = yield* RunScope
              const sql = Option.getOrThrow(yield* Ref.get(captured))
              yield* sql`DELETE FROM runs WHERE run_id = ${scope.runId}`

              return {}
            }),
        }),
      ]
    }),
  })

describe('a child run that cannot be driven', () => {
  it.live('fails its parent with a tagged error on the failure channel, not a defect', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const captured = yield* Ref.make(Option.none<SqlClient.SqlClient>())
      const kernel = yield* bootKernel({ db, plugins: [vanishingChild(captured)] })
      const started = yield* Effect.exit(kernel.invoke(runsStart, { kind: 'fixture.parent-of-gone', input: {}, runId: 'gone-1' }))
      assert.isTrue(Exit.isSuccess(started), 'the drive settles the parent; it does not escape as a defect')
      assert.isFalse(Exit.isFailure(started) && Cause.hasDies(started.cause), 'no defect: a vanished child row is a recoverable failure')
      const parent = yield* kernel.invoke(runsGet, { runId: 'gone-1' })
      assert.strictEqual(parent.state, 'failed')
      assert.match(parent.reason ?? '', /^ChildRunFailed: /, 'the reason names the tagged error, not `defect:`')
      assert.notInclude(parent.reason ?? '', 'defect:')
      assert.include(parent.reason ?? '', 'could not be driven: StaleEpoch:')
      assert.include(parent.reason ?? '', 'Another process resumed this run', "the child failure's own hint is kept")
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
