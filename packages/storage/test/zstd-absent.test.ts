import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { packed, unpacked } from '../src/zstd-absent.ts'

// What a Worker build answers for `#zstd`: cold segments are never packed there, and a call says where to run it.
describe('cold segment packing in a Worker', () => {
  it.effect('refuses to pack or read with a typed error that names the next step', () =>
    Effect.gen(function* () {
      for (const attempt of [packed('{"id":1}\n'), unpacked(new Uint8Array([1, 2, 3]))]) {
        const failure = yield* Effect.flip(attempt)
        assert.strictEqual(failure._tag, 'ZstdUnavailable')
        assert.include(failure.message, 'cannot pack or read cold segments')
        assert.strictEqual(failure.hint, 'Run the archive on the Node or Bun server that keeps the segments.')
      }
    }),
  )
})
