/**
 * `runs.simulate`: a workflow run against an in-memory journal under virtual time, with the seed's crash or signal
 * schedule injected. Three claims (VISION 7.13): one seed's trace is the same byte for byte on every call, a crash only
 * changes the trace (the end matches the crash-free run of the same seed), and a duplicate signal lands at most once.
 */
import { assert, describe, it } from '@effect/vitest'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { runsSimulate } from '../src/simulate.ts'
import { platform, restart, scratch } from './fixtures.ts'

/** One call's input: a built-in workflow, the seed its schedule comes from, and the faults to inject. */
type Call = {
  readonly workflow: 'saga' | 'deploy'
  readonly seed: number
  readonly faults?: 'none' | 'crash' | 'signal'
}

/** What a caller sees: the trace to compare and the end to compare against the crash-free run. */
type Report = typeof runsSimulate.output.Type

/** One kernel on a scratch journal: the simulated run holds no row of its own, so the database stays empty. */
const calls = <A, E, R>(use: (kernel: KernelShape) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const { db } = yield* scratch
    return yield* restart({ db, use: session => use(session.kernel) })
  })

const simulate = (kernel: KernelShape, call: Call) => kernel.invoke(runsSimulate, call)

/**
 * Everything a crash must not change: the end, and every write of the journal as history. The absolute virtual
 * timestamps stay out, because a crash really does cost the re-run of the step it interrupted.
 */
const endOf = (report: Report) => ({
  state: report.state,
  reason: report.reason,
  output: report.output,
  writes: report.journal.map(entry => `${entry.step}:${entry.write}:${entry.name}:${entry.write === 'commit' ? JSON.stringify(entry.result) : ''}`),
})

describe('runs.simulate', () => {
  it.live('the same seed gives the same trace, byte for byte', () =>
    calls(kernel =>
      Effect.gen(function* () {
        const first = yield* simulate(kernel, { workflow: 'saga', seed: 7, faults: 'crash' })
        const second = yield* simulate(kernel, { workflow: 'saga', seed: 7, faults: 'crash' })
        assert.strictEqual(JSON.stringify(second), JSON.stringify(first), 'two calls of one seed must not differ by a byte')
        assert.deepStrictEqual(second, first)
        // The schedule really ran: a trace of a crash-free run would prove determinism of nothing.
        assert.strictEqual(first.crashes.length, 1, 'the crash schedule injected one crash')
        assert.isAtLeast(first.trace.length, 8)
        assert.isAbove(first.virtualMillis, 0)
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.live('two seeds crash at different writes and both end exactly like the crash-free run', () =>
    calls(kernel =>
      Effect.gen(function* () {
        const seven = yield* simulate(kernel, { workflow: 'saga', seed: 7, faults: 'crash' })
        const eight = yield* simulate(kernel, { workflow: 'saga', seed: 8, faults: 'crash' })
        const at = (crashes: Report['crashes']) => crashes.map(crash => `${crash.at} ${crash.before}`).join(', ')
        assert.notStrictEqual(at(seven.crashes), at(eight.crashes), 'the seed picks the crash point')
        for (const [seed, crashed] of [
          [7, seven],
          [8, eight],
        ] as const) {
          const clean = yield* simulate(kernel, { workflow: 'saga', seed, faults: 'none' })
          assert.strictEqual(clean.crashes.length, 0)
          assert.strictEqual(clean.state, 'completed')
          assert.deepStrictEqual(endOf(crashed), endOf(clean), `seed ${seed}: the crash changed the end`)
          assert.isAtLeast(crashed.virtualMillis, clean.virtualMillis, `seed ${seed}: a recovered run cannot be faster than the clean one`)
          // The interrupted step ran again and reconciled: one journal entry per step, never two.
          assert.strictEqual(crashed.trace.filter(entry => entry.outcome === 'reconciled').length, 1, `seed ${seed}: exactly one step re-ran`)
        }
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.live('a duplicate signal wakes the run once and is refused after that', () =>
    calls(kernel =>
      Effect.gen(function* () {
        const report = yield* simulate(kernel, { workflow: 'saga', seed: 3, faults: 'signal' })
        assert.strictEqual(report.crashes.length, 0)
        assert.strictEqual(report.state, 'completed')
        assert.isAtLeast(report.signals.length, 1)
        const duplicates = report.trace.filter(entry => entry.kind === 'signal' && entry.outcome === 'refused')
        assert.isAtLeast(duplicates.length, 1, 'the signal schedule delivered one signal twice')
        // One wake per event step: the refused duplicate never journaled a second one.
        assert.strictEqual(report.journal.filter(entry => entry.write === 'wake').length, report.journal.filter(entry => entry.write === 'wait').length)
      }),
    ).pipe(Effect.provide(platform)),
  )
})
