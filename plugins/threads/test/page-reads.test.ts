import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { messagesList, threadsList } from '../src/contracts.ts'
import { threadsFacts } from '../src/facts-contracts.ts'
import pageReads from '../src/web-client/page-reads.ts'

describe('the reads the threads plugin tells the page about', () => {
  it.effect('name what leaves at once and what the tab keeps by their operation ids', () =>
    Effect.gen(function* () {
      const part = yield* pageReads
      const { readsAtOnce, keptInTab } = Option.getOrThrow(part)
      assert.deepStrictEqual(readsAtOnce, [messagesList.id, 'fs.readImage'])
      assert.deepStrictEqual(keptInTab, [threadsList.id, threadsFacts.id])
    }).pipe(Effect.scoped),
  )
})
