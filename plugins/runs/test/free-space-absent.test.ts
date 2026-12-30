import { assert, describe, it } from '@effect/vitest'
import { freeBytes } from '../src/free-space-absent.ts'

// What a Worker build answers for `#free-space`: no number, so the vacuum reports the free space as unknown.
describe('free space in a Worker', () => {
  it('is unknown rather than a guessed number', async () => {
    const answer = await freeBytes('/data').then(
      bytes => ({ bytes }),
      (error: unknown) => ({ error: String(error) }),
    )
    assert.deepStrictEqual(answer, { error: 'Error: the free space is unknown in a Worker, which has no local disk' })
  })
})
