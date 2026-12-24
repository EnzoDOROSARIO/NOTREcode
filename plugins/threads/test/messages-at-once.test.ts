import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { messagesList } from '../src/contracts.ts'
import messagesAtOnce from '../src/web-client/messages-at-once.ts'

describe('the reads that leave at once', () => {
  it.effect('name the page of messages by its operation id', () =>
    Effect.gen(function* () {
      const part = yield* messagesAtOnce
      assert.deepStrictEqual(Option.getOrThrow(part).readsAtOnce, [messagesList.id])
    }).pipe(Effect.scoped),
  )
})
