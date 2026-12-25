import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { draftsList } from '../src/contracts.ts'
import { draftsPlugin } from '../src/index.ts'
import draftsScreen from '../src/tui/drafts.ts'
import { createDraft, database } from './harness.ts'

/**
 * `it.effect` holds the clock still, so every draft of a test carries the same millisecond, as drafts written in one turn
 * can. Only the order they were written in may decide then: not their title, not their random id.
 */

const titles = ['mango', 'apple', 'zebra', 'cedar', 'tiger', 'birch', 'whale', 'delta']

describe('drafts written in the same millisecond', () => {
  it.effect('drafts.list answers the last written first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([draftsPlugin])
      yield* Effect.forEach(titles, title => createDraft(kernel, { title }))

      const { drafts } = yield* kernel.invoke(draftsList, {})
      assert.deepStrictEqual(
        drafts.map(draft => draft.title),
        titles.toReversed(),
      )
    }).pipe(Effect.provide(database)),
  )

  it('the Drafts screen keeps the order the list answered, and still puts a later edit first', () => {
    const draft = (title: string, updatedAt: number) => ({ id: `draft-${title}`, title, thread: null, characters: 1, seq: 0, updatedAt })
    const labels = (drafts: ReadonlyArray<ReturnType<typeof draft>>) => draftsScreen.rows({ drafts }).map(row => row.label)
    assert.deepStrictEqual(labels([draft('mango', 5), draft('apple', 5)]), ['▤ mango', '▤ apple'])
    assert.deepStrictEqual(labels([draft('apple', 5), draft('mango', 5)]), ['▤ apple', '▤ mango'])
    assert.deepStrictEqual(labels([draft('apple', 5), draft('mango', 6)]), ['▤ mango', '▤ apple'])
  })
})
