import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { ToolViews } from '../src/tool-view.ts'
import { UiContribution, type ToolView } from '../src/ui.ts'

/** A `ToolView`'s templates read over one call: the first whose every field is there is the line. */

const grep: ToolView = {
  _tag: 'ToolView',
  plugin: 'demo',
  id: 'demo.view.grep',
  tool: 'fs.grep',
  label: 'Grep',
  summary: ['{input.pattern} in {input.path}', '{input.pattern}'],
  result: ['{output.matches.length} matches', '{output.total} total'],
}

describe('ToolViews', () => {
  it('draws the first template every field fills, counts a list with .length, and nothing before the answer', () => {
    assert.strictEqual(ToolViews.summary(grep, { input: { pattern: 'TODO', path: 'src' } }), 'TODO in src')
    assert.strictEqual(ToolViews.summary(grep, { input: { pattern: 'TODO' } }), 'TODO', 'a missing path falls back to the next template')
    assert.strictEqual(ToolViews.summary(grep, { input: {} }), '', 'no template fills: no line')
    assert.strictEqual(ToolViews.result(grep, { input: {} }), '', 'no answer yet: no result line')
    assert.strictEqual(ToolViews.result(grep, { input: {}, output: { matches: [1, 2, 3], total: 3 } }), '3 matches')
    assert.strictEqual(ToolViews.result(grep, { input: {}, output: { total: 0 } }), '0 total', 'zero is a value')
    assert.strictEqual(ToolViews.summary({ ...grep, summary: ['{input.query}'] }, { input: { query: { nested: true } } }), '', 'an object is not a line')
  })

  it('is a UI contribution any client decodes', () => {
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(grep), grep)
  })
})
