// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Stream } from 'effect'
import { followingAttribute, followingSharedAttribute } from '../src/page-focus.ts'
import { followedIn, followedOf } from '../src/shared-panel.ts'

describe('who the page follows, for a view of a shared panel', () => {
  it('nobody, somebody elsewhere, or somebody in one panel of this kind', () => {
    assert.isNull(followedOf('', 'whiteboard board-1', 'whiteboard'), 'following nobody')
    assert.deepStrictEqual(followedOf('alice', '', 'whiteboard'), { participant: 'alice', id: null }, 'in no shared panel')
    assert.deepStrictEqual(followedOf('alice', 'page page-1', 'whiteboard'), { participant: 'alice', id: null }, 'in a panel of another kind')
    assert.deepStrictEqual(followedOf('alice', 'whiteboard board-1', 'whiteboard'), { participant: 'alice', id: 'board-1' })
  })

  it.effect('a view hears it at once and at each change the shell writes on the page', () =>
    Effect.gen(function* () {
      const root = document.documentElement
      root.setAttribute(followingAttribute, 'alice')
      root.setAttribute(followingSharedAttribute, '')
      const heard = yield* followedIn('whiteboard').pipe(Stream.take(3), Stream.runCollect, Effect.forkChild)
      yield* Effect.yieldNow
      root.setAttribute(followingSharedAttribute, 'whiteboard board-2')
      yield* Effect.yieldNow
      root.setAttribute(followingAttribute, '')
      root.setAttribute(followingSharedAttribute, '')
      assert.deepStrictEqual(yield* Fiber.join(heard), [{ participant: 'alice', id: null }, { participant: 'alice', id: 'board-2' }, null])
    }),
  )
})
