import { assert, describe, it } from '@effect/vitest'
import { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'
import { fsMentions } from '../src/contracts.ts'
import { filesPaletteScope } from '../src/ui-metadata.ts'

describe('the files palette scope', () => {
  it('searches the focused thread’s files with fs.mentions, and a pick mentions the file in its message box', () => {
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(filesPaletteScope), filesPaletteScope)
    assert.isTrue(Schema.is(fsMentions.input)({ query: 'main', limit: 6 }))
    assert.deepStrictEqual(filesPaletteScope.search.input, { query: '{query}', limit: '{limit}' })
    assert.deepStrictEqual(filesPaletteScope.open, { command: 'page.composer.type', input: { text: ' @file:{target} ', append: true } })
    assert.isTrue(filesPaletteScope.needsThread)
  })
})
