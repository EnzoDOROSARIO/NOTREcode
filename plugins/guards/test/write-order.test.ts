import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Ref } from 'effect'
import { guardsCreate, guardsList } from '../src/contracts.ts'
import { guardsPlugin } from '../src/index.ts'
import { database, fixture, type Page } from './harness.ts'

const objectives = ['mango', 'apple', 'zebra', 'cedar', 'tiger', 'birch', 'whale', 'delta']

describe('guards written in the same millisecond', () => {
  // `it.effect` holds the clock still: only the order the guards were written in may decide, never their random id.
  it.effect('guards.list answers the last written first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([fixture(yield* Ref.make<Page>({ items: [], next: null }), yield* Ref.make(0)), guardsPlugin()])
      yield* Effect.forEach(objectives, objective =>
        kernel.invoke(guardsCreate, {
          objective,
          reads: [{ as: 'prs', op: 'fixture.prs', complete: { _tag: 'Cursor', path: 'next' } }],
          scope: 'prs.items',
          label: 'title',
          satisfies: 'all',
          clauses: [{ path: 'item.draft', equals: false }],
        }),
      )

      const { guards } = yield* kernel.invoke(guardsList, {})
      assert.deepStrictEqual(
        guards.map(guard => guard.objective),
        objectives.toReversed(),
      )
    }).pipe(Effect.provide(database)),
  )
})
