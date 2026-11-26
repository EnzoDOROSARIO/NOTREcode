import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { recordOutput, runCliIn, scratch } from './harness.ts'

describe('self-improve: a built-in, on by default, recording only', () => {
  it.live(
    'records friction on a fresh home, renders it as text, and `mao plugins disable/enable self-improve` switch it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        // Dogfooding F4: `mao plugins enable self-improve` answered "no plugin named self-improve".
        const listed = yield* mao('plugins', 'list')
        assert.match(listed.stdout, /self-improve/u)

        // A mutation that fails is friction; the same miss from a query (`runs show`) is a lookup, not recorded.
        assert.isFalse((yield* mao('runs', 'approve', 'no-such-run')).success)
        assert.isFalse((yield* mao('runs', 'show', 'no-such-run')).success)
        const signals = yield* mao('improve', 'signals')
        assert.isTrue(signals.success, signals.output)
        assert.match(signals.stdout, /^HITS\s+THREADS\s+RECURRING\s+KEY$/mu)
        assert.match(signals.stdout, /^1\s+1\s+-\s+failure:runs\.approve:\w+$/mu)
        assert.notInclude(signals.stdout, 'runs.get')
        yield* recordOutput({ name: 'improve-signals', command: 'mao improve signals', text: signals.output, replace: [] })

        // No model review by default: nothing recurs yet, and the review says why instead of an empty list.
        const review = yield* mao('improve', 'review')
        assert.isTrue(review.success, review.output)
        assert.include(review.stdout, 'no proposals')
        assert.include(review.stderr, 'warning: no signal is recurring yet: 1 key(s)')
        yield* recordOutput({ name: 'improve-review', command: 'mao improve review', text: review.output, replace: [] })

        const disabled = yield* mao('plugins', 'disable', 'self-improve')
        assert.isTrue(disabled.success, disabled.output)
        assert.isFalse((yield* mao('improve', 'signals')).success, 'disabled: its commands are gone')
        const enabled = yield* mao('plugins', 'enable', 'self-improve')
        assert.isTrue(enabled.success, enabled.output)
        assert.isTrue((yield* mao('improve', 'signals')).success)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // About ten in-process boots of the full CLI profile on a temp home.
    30_000,
  )

  it.live('`mao accounts list` prints a table, not JSON (dogfooding F19)', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['accounts', 'list'] })
      assert.isTrue(listed.success, listed.output)
      assert.include(listed.stdout, 'no accounts; `mao setup` adopts the CLI logins it finds')
      assert.notInclude(listed.stdout, '[]')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
