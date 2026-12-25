import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect } from 'effect'
import { whiteboardCreate, whiteboardList } from '../src/contracts.ts'
import { whiteboardPlugin } from '../src/index.ts'
import { database } from './harness.ts'

const titles = ['mango', 'apple', 'zebra', 'cedar', 'tiger', 'birch', 'whale', 'delta']

describe('boards written in the same millisecond', () => {
  // `it.effect` holds the clock still: only the order the boards were written in may decide, never their random id.
  it.effect('whiteboard.list answers the last written first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([whiteboardPlugin()])
      yield* Effect.forEach(titles, title => kernel.invoke(whiteboardCreate, { title, project: 'p1' }))

      const { boards } = yield* kernel.invoke(whiteboardList, { project: 'p1' })
      assert.deepStrictEqual(
        boards.map(board => board.title),
        titles.toReversed(),
      )
    }).pipe(Effect.provide(database)),
  )
})
