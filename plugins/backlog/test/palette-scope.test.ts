import { assert, describe, it } from '@effect/vitest'
import { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'
import { backlogCapture, backlogList } from '../src/contracts.ts'
import { boardPanel, backlogPaletteScope } from '../src/ui-metadata.ts'
import { defaultColumns } from '../src/settings.ts'

const scope = backlogPaletteScope(defaultColumns)

describe('the backlog’s palette scope', () => {
  it('decodes as a UI contribution, and its search is a backlog.list call the palette can send', () => {
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(scope), scope)
    assert.isTrue(Schema.is(backlogList.input)({ search: 'release', limit: 6 }))
    assert.deepStrictEqual(scope.search.input, { search: '{query}', limit: '{limit}' })
    assert.strictEqual(scope.prefix, 'b', '`b:` opens the tab, as `@b:` names an item in the composer')
  })

  it('a pick opens the board on that item, which the board panel takes as its item param', () => {
    assert.deepStrictEqual(scope.open, { command: 'page.panel.open', input: { kind: 'backlog.board', params: { item: '{target}' } } })
    assert.deepStrictEqual(boardPanel.params, ['item'])
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(boardPanel), boardPanel)
  })

  // Owner ask 2026-12-14: "an easy way to add an item into the backlog from the cmd+k (kinda like the feed view!)".
  it('captures from the palette through backlog.capture, over the board’s own columns', () => {
    assert.deepStrictEqual(scope.capture?.operation, backlogCapture.id)
    assert.deepStrictEqual(
      scope.capture?.statuses.map(status => status.value),
      defaultColumns.map(column => column.id),
      'one quick-add row per configured column, the first column the one Enter adds to',
    )
    assert.strictEqual(scope.capture?.title, 'New backlog item')
  })
})
