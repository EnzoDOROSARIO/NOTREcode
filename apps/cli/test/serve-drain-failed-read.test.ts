import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Duration, Effect, Logger, Option, Schema } from 'effect'
import { serveHandoff } from '../src/serve-handoff.ts'

/**
 * A draining `notre serve` that cannot read which runs it drives does not know that it drives none. It read a failure as
 * "no runs", so it could leave in the middle of a step, which its successor then ran again from the journal.
 */

const RunIds = Schema.Struct({ runIds: Schema.Array(Schema.String) })

const contractOf = <const Id extends string>(id: Id, kind: 'query' | 'mutation') =>
  defineOperation({ id, kind, description: 'fixture', input: Schema.Struct({}), output: RunIds, error: OperationDenied })

const drivingContract = contractOf('runs.driving', 'query')
const handoverContract = contractOf('runs.handover', 'mutation')

type Answer = 'fails' | ReadonlyArray<string>

/** A runs plugin that gives these answers in order, the last one for good; `reads` counts the driven-run reads. */
const fixture = (options: { readonly driving: ReadonlyArray<Answer>; readonly handover?: ReadonlyArray<Answer> }) => {
  const reads = { count: 0 }
  let handovers = 0
  const answer = (operationId: string, answers: ReadonlyArray<Answer>, index: number) => {
    const given = answers[Math.min(index, answers.length - 1)] ?? []
    return given === 'fails'
      ? Effect.fail(new OperationDenied({ operationId, reason: 'the database is locked', by: 'fixture' }))
      : Effect.succeed({ runIds: [...given] })
  }
  const plugin = definePlugin({
    id: 'fixture-failing-runs',
    version: '1.0.0',
    operations: [drivingContract, handoverContract],
    setup: Effect.succeed([
      contribute(drivingContract).impl({ name: 'fixture', run: () => Effect.suspend(() => answer('runs.driving', options.driving, reads.count++)) }),
      contribute(handoverContract).impl({ name: 'fixture', run: () => Effect.suspend(() => answer('runs.handover', options.handover ?? [[]], handovers++)) }),
    ]),
  })

  return { plugin, reads }
}

const warningsOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const warnings: Array<string> = []
    const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
      if (logLevel === 'Warn') warnings.push(String(message))
    })
    const value = yield* effect.pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))

    return { value, warnings }
  })

/** `finishRuns` with what it announced: the runs left, or none when nobody knows. */
const finishing = (kernel: Parameters<typeof serveHandoff.finishRuns>[0]['kernel'], cap: Duration.Duration) =>
  Effect.gen(function* () {
    const announced: Array<Option.Option<number>> = []
    const { capped } = yield* serveHandoff.finishRuns({
      kernel,
      handed: new Set(),
      cap,
      announce: left => Effect.sync(() => void announced.push(left)),
    })

    return { capped, announced }
  })

describe('serve handoff: a failed answer about the runs is not "no runs"', () => {
  it.live('the drain reads again after a failed read and ends once a read says nothing is left', () =>
    Effect.gen(function* () {
      const { plugin, reads } = fixture({ driving: ['fails', 'fails', ['mid-step'], []] })
      const kernel = yield* makeKernel([plugin])
      const { value, warnings } = yield* warningsOf(serveHandoff.drain({ kernel, handed: new Set(), cap: Duration.seconds(8) }))
      assert.isFalse(value.capped)
      assert.strictEqual(reads.count, 4, 'the drain ended on a read that failed')
      assert.strictEqual(warnings.length, 1, 'a failing read is logged once, not at every poll')
      assert.include(warnings[0] ?? '', 'the database is locked')
    }),
  )

  it.live('reads that never answer hold the drain until its cap', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([fixture({ driving: ['fails'] }).plugin])
      const drained = yield* serveHandoff.drain({ kernel, handed: new Set(), cap: Duration.millis(400) })
      assert.isTrue(drained.capped)
    }),
  )

  it.live('a handover that keeps failing says the runs are unknown and still waits for them', () =>
    Effect.gen(function* () {
      const { plugin, reads } = fixture({ driving: [['mid-step'], []], handover: ['fails'] })
      const kernel = yield* makeKernel([plugin])
      const { value, warnings } = yield* warningsOf(finishing(kernel, Duration.seconds(5)))
      assert.deepStrictEqual(value, { capped: false, announced: [Option.none()] })
      assert.strictEqual(reads.count, 2, 'the server left while a run was mid-step')
      assert.strictEqual(warnings.length, 1)
      assert.include(warnings[0] ?? '', 'the database is locked')
    }),
  )

  it.live('a handover that fails once is asked again, so the runs stop at their next step', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([fixture({ driving: [[]], handover: ['fails', ['mid-step']] }).plugin])
      const { value, warnings } = yield* warningsOf(finishing(kernel, Duration.seconds(5)))
      assert.deepStrictEqual(value, { capped: false, announced: [Option.some(1)] })
      assert.deepStrictEqual(warnings, [])
    }),
  )

  it.live('a server without the runs plugin has no runs: it ends at once and warns about nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([])
      const { value, warnings } = yield* warningsOf(finishing(kernel, Duration.seconds(5)))
      assert.deepStrictEqual(value, { capped: false, announced: [Option.some(0)] })
      assert.deepStrictEqual(warnings, [])
    }),
  )
})
