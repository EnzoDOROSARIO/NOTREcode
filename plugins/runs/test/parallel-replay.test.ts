import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Ref, Schema } from 'effect'
import { activity, runKind } from '../src/authoring.ts'
import { runsReplay, runsStart } from '../src/index.ts'
import { platform, restart, scratch } from './fixtures.ts'

const Step = Schema.Struct({ n: Schema.Number })

/**
 * Two steps in one `Effect.all` that commit in the reverse of the order the body reaches them: `step:alpha` keeps its
 * activity open until `step:beta` has committed, so the journal commits `step:beta, step:alpha` while the body enters
 * alpha first. `commits` records the order the activities returned in, which is the order they were committed in — kept
 * out of the run's output, since a replay answers them in the body's order and its output would then differ.
 *
 * A gate rather than two approvals answered out of order: the engine only answers the approval it is parked on, so a
 * test cannot choose which of two parallel steps commits first any other way.
 */
const parallelPlugin = (options: { readonly commits: Ref.Ref<ReadonlyArray<string>>; readonly alpha?: string }) =>
  definePlugin({
    id: 'fixture-parallel-replay',
    version: '1.0.0',
    setup: Effect.succeed(
      runKind({
        kind: 'fixture.parallel-replay',
        description: 'Two `Effect.all` steps whose commits land in the reverse of the order the body enters them.',
        input: Schema.Struct({}),
        output: Schema.Struct({ total: Schema.Number }),
        run: () =>
          Effect.gen(function* () {
            const betaCommitted = yield* Deferred.make<void>()
            const step = (name: string, effect: Effect.Effect<typeof Step.Type>) =>
              Effect.tap(activity(name, effect, { output: Step }), () => Ref.update(options.commits, names => [...names, name]))
            const [alpha, beta] = yield* Effect.all(
              [
                step(options.alpha ?? 'step:alpha', Effect.as(Deferred.await(betaCommitted), { n: 1 })),
                Effect.gen(function* () {
                  const value = yield* step('step:beta', Effect.succeed({ n: 2 }))
                  yield* Deferred.succeed(betaCommitted, undefined)

                  return value
                }),
              ],
              { concurrency: 2 },
            )

            return { total: alpha.n + beta.n }
          }),
      }),
    ),
  })

describe('replaying a body whose steps ran in parallel', () => {
  it.live('answers each step by its key, whatever order the journal committed them in', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const commits = yield* Ref.make<ReadonlyArray<string>>([])
      const started = yield* restart({
        db,
        plugins: [parallelPlugin({ commits })],
        use: session => session.kernel.invoke(runsStart, { kind: 'fixture.parallel-replay', input: {}, runId: 'par-rp-1' }),
      })
      assert.strictEqual(started.state, 'completed')
      assert.deepStrictEqual(yield* Ref.get(commits), ['step:beta', 'step:alpha'], 'the commits cross the entry order')

      const report = yield* restart({
        db,
        plugins: [parallelPlugin({ commits })],
        use: session => session.kernel.invoke(runsReplay, { runId: 'par-rp-1' }),
      })
      assert.deepInclude(report, { outcome: 'identical', journaled: 2, divergence: null, planDrift: null })
      assert.deepStrictEqual(report.replayed, ['step:alpha', 'step:beta'], 'the body enters alpha first; the journal holds beta first')
    }).pipe(Effect.provide(platform)),
  )

  it.live('a body that renamed a step still diverges, naming the key it asked for', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const commits = yield* Ref.make<ReadonlyArray<string>>([])
      yield* restart({
        db,
        plugins: [parallelPlugin({ commits })],
        use: session => session.kernel.invoke(runsStart, { kind: 'fixture.parallel-replay', input: {}, runId: 'par-rp-2' }),
      })
      const report = yield* restart({
        db,
        plugins: [parallelPlugin({ commits, alpha: 'step:gamma' })],
        use: session => session.kernel.invoke(runsReplay, { runId: 'par-rp-2' }),
      })
      assert.strictEqual(report.outcome, 'diverged')
      assert.deepInclude(report.divergence, { kind: 'activity', activity: 'step:gamma', expected: 'step:beta' })
      assert.include(report.message, 'took a different path')
    }).pipe(Effect.provide(platform)),
  )
})
