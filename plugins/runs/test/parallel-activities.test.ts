import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { invoke, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { Deferred, Effect, Schema } from 'effect'
import { activity, awaitApproval, runKind } from '../src/authoring.ts'
import { runsApprove, runsGet, runsStart } from '../src/index.ts'
import { fileLines, fixtureAppend, platform, restart, scratch } from './fixtures.ts'

const AppendResult = Schema.Struct({ idempotencyKey: Schema.String, outcome: Schema.Literals(['appended', 'reconciled']) })

/** One approval per step, both steps in flight at once: the wait keys have to name each step, not their call order. */
const parallelPlugin = definePlugin({
  id: 'fixture-parallel',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'fixture.parallel',
      description: 'Two steps in one `Effect.all`, each waiting for its own approval, then appending the approver.',
      input: Schema.Struct({ path: Schema.String }),
      output: Schema.Struct({ steps: Schema.Array(Schema.String) }),
      run: input =>
        Effect.gen(function* () {
          const alphaIn = yield* Deferred.make<void>()
          const betaIn = yield* Deferred.make<void>()
          // Each step enters its activity and waits for the other: a body that ran them one after the other deadlocks.
          const step = (name: string, mine: Deferred.Deferred<void>, other: Deferred.Deferred<void>) =>
            Effect.gen(function* () {
              const approved = yield* awaitApproval(`${name} needs a human`, { key: name })
              yield* activity(
                `step:${name}`,
                Effect.gen(function* () {
                  yield* Deferred.succeed(mine, undefined)
                  yield* Deferred.await(other)
                  yield* invoke(fixtureAppend, { path: input.path, line: `${name}:${approved.by}`, idempotencyKey: `${name}` })

                  return { idempotencyKey: name, outcome: 'appended' as const }
                }),
                { output: AppendResult },
              )

              return name
            })
          const steps = yield* Effect.all([step('alpha', alphaIn, betaIn), step('beta', betaIn, alphaIn)], { concurrency: 2 })

          return { steps }
        }),
    }),
  ),
})

const plugins = [parallelPlugin]

/** The step a pending key names: `approval:alpha` is alpha's wait, whoever reaches the journal first. */
const stepOf = (key: string) => key.slice('approval:'.length)

const approve = (session: { readonly kernel: KernelShape }, runId: string, key: string, by: string) =>
  session.kernel.invoke(runsApprove, { runId, approval: key }).pipe(withInvocation(human(by)))

describe('parallel activities in one run body', () => {
  it.live('two `Effect.all` steps get distinct approval keys, each answered by its own approver', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const parked = yield* restart({
        db,
        plugins,
        use: session => session.kernel.invoke(runsStart, { kind: 'fixture.parallel', input: { path: file }, runId: 'par-1' }),
      })
      assert.strictEqual(parked.state, 'waitingApproval')
      const first = parked.pendingApproval
      assert.isNotNull(first, 'the run parks on one of the two waits')
      const firstKey = first.key
      // Whoever got there first, the key names the step that asked: never the order the body happened to call in.
      assert.include(['approval:alpha', 'approval:beta'], firstKey)

      const second = yield* restart({
        db,
        plugins,
        use: session => approve(session, 'par-1', firstKey, `reviewer-${stepOf(firstKey)}`),
      })
      assert.strictEqual(second.run.state, 'waitingApproval', 'the second step asks once the first is answered')
      const secondKey = second.run.pendingApproval?.key
      assert.isDefined(secondKey)
      assert.notStrictEqual(secondKey, firstKey, 'the two steps wait on two keys, not one shared slot')
      assert.deepStrictEqual([firstKey, secondKey].toSorted(), ['approval:alpha', 'approval:beta'], 'each wait is journaled under the step that asked for it')

      const done = yield* restart({
        db,
        plugins,
        use: session =>
          Effect.gen(function* () {
            const approved = yield* approve(session, 'par-1', secondKey, `reviewer-${stepOf(secondKey)}`)
            const detail = yield* session.kernel.invoke(runsGet, { runId: 'par-1' })

            return { approved, detail }
          }),
      })
      assert.strictEqual(done.approved.run.state, 'completed')
      assert.deepStrictEqual(done.detail.output, { steps: ['alpha', 'beta'] })
      // Each decision reached the step that asked for it, and ran while the other step was in flight.
      assert.deepStrictEqual((yield* fileLines(file)).map(line => line.slice(line.indexOf('\t') + 1)).toSorted(), [
        'alpha:reviewer-alpha',
        'beta:reviewer-beta',
      ])
      assert.deepStrictEqual(done.detail.activities.map(entry => entry.name).toSorted(), ['approval:alpha', 'approval:beta', 'step:alpha', 'step:beta'])
    }).pipe(Effect.provide(platform)),
  )
})
