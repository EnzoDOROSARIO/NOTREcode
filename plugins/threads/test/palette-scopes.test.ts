import { assert, describe, it } from '@effect/vitest'
import { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'
import { threadsList, threadsSearch } from '../src/contracts.ts'
import { threadsFacts } from '../src/facts-contracts.ts'
import { messagesPaletteScope, threadsPaletteScope } from '../src/ui-metadata.ts'

/** The palette's Threads and Messages tabs: each query the page fills in is one these operations take. */

const filled = (input: Readonly<Record<string, Schema.Json>>) =>
  Object.fromEntries(
    Object.entries(input).map(([key, value]) => [key, value === '{limit}' ? 6 : value === '{targets}' ? ['t1'] : value === '{query}' ? 'release' : value]),
  )

describe('the threads plugin’s palette scopes', () => {
  it('decode as UI contributions, and every query they name takes the input the palette sends', () => {
    for (const scope of [threadsPaletteScope, messagesPaletteScope]) assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(scope), scope)
    assert.isTrue(Schema.is(threadsSearch.input)(filled(threadsPaletteScope.search.input)))
    assert.isTrue(Schema.is(threadsList.input)(filled(threadsPaletteScope.recent.input)))
    assert.isTrue(Schema.is(threadsFacts.input)(filled(threadsPaletteScope.facts.input)))
    assert.isTrue(Schema.is(threadsSearch.input)(filled(messagesPaletteScope.search.input)))
    assert.deepStrictEqual(
      [threadsPaletteScope.prefix, messagesPaletteScope.prefix, threadsPaletteScope.open.command],
      ['t', 'm', 'page.thread.open'],
      '`t:` and `m:` open the tabs, and a pick opens the thread',
    )
  })
})
