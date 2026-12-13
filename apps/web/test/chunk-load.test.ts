import { assert, describe, it } from '@effect/vitest'
import { ChunkLoadFailed, loadChunk } from '@notrecode/web-plugin/chunk-load'
import { Effect } from 'effect'

/** The chunks a view fetches on first use can fail without the page being wrong: a typed failure, never a dead fiber. */

describe('a chunk the page fetches on first use', () => {
  it.effect('a rejected chunk load fails as a reload, not as a defect', () =>
    Effect.gen(function* () {
      const failure = yield* loadChunk(() => Promise.reject(new Error('Failed to fetch dynamically imported module'))).pipe(Effect.flip)
      assert.instanceOf(failure, ChunkLoadFailed)
      assert.strictEqual(failure.hint, 'reload the page')
      assert.include(failure.message, 'Failed to fetch dynamically imported module')
    }),
  )

  it.effect('a chunk that loads answers its module', () =>
    Effect.gen(function* () {
      const loaded = yield* loadChunk(() => Promise.resolve({ answer: 42 }))
      assert.strictEqual(loaded.answer, 42)
    }),
  )
})
