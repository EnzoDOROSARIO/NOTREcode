import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { runKind, runsList, runsStart } from '../src/index.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

const plugin = definePlugin({
  id: 'fixture-owner-start',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'fixture.owner-only',
      description: 'Requires the owner.',
      input: Schema.Struct({}),
      output: Schema.Struct({ ok: Schema.Boolean }),
      startOperation: 'agent.run',
      ...{ ownerOnly: true },
      run: () => Effect.succeed({ ok: true }),
    }),
  ),
})

describe('owner-only run kinds', () => {
  it.effect('refuses a generic grant even when it includes the start operation', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const kernel = yield* bootKernel({ db: dirs.db, plugins: [plugin] })
        const result = yield* Effect.result(
          kernel
            .invoke(runsStart, { kind: 'fixture.owner-only', input: {}, runId: 'guest' })
            .pipe(Effect.provideService(CallerGrant, new Set(['runs.start', 'agent.run']))),
        )
        assert.strictEqual(result._tag, 'Failure')
        assert.deepStrictEqual(yield* kernel.invoke(runsList, {}), [])
      }),
    ).pipe(Effect.provide(platform)),
  )
})
