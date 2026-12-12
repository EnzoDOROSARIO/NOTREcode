import { assert, describe, it } from '@effect/vitest'
import { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'
import { backlogList } from '../src/contracts.ts'
import { backlogPaletteScope, boardPanel } from '../src/ui-metadata.ts'

describe('the backlog’s palette scope', () => {
  it('decodes as a UI contribution, and its search is a backlog.list call the palette can send', () => {
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(backlogPaletteScope), backlogPaletteScope)
    assert.isTrue(Schema.is(backlogList.input)({ search: 'release', limit: 6 }))
    assert.deepStrictEqual(backlogPaletteScope.search.input, { search: '{query}', limit: '{limit}' })
    assert.strictEqual(backlogPaletteScope.prefix, 'b', '`b:` opens the tab, as `@b:` names an item in the composer')
  })

  it('a pick opens the board on that item, which the board panel takes as its item param', () => {
    assert.deepStrictEqual(backlogPaletteScope.open, { command: 'page.panel.open', input: { kind: 'backlog.board', params: { item: '{target}' } } })
    assert.deepStrictEqual(boardPanel.params, ['item'])
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(boardPanel), boardPanel)
  })
})
