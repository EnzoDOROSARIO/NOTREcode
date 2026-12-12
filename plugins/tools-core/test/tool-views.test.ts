import { assert, describe, it } from '@effect/vitest'
import { ToolViews } from '@notrecode/runtime-contracts/tool-view'
import { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'
import { toolViews } from '../src/tool-views.ts'

/** The core tools describe their own timeline rows, through the same contribution as any plugin (PRINCIPLES 11). */

const viewOf = (tool: string) => {
  const found = toolViews.find(view => view.tool === tool)
  assert.isDefined(found, `${tool} has a view`)
  return found ?? toolViews[0]!
}

describe('tools-core tool views', () => {
  it('describes each agent-facing tool as a decodable contribution', () => {
    for (const view of toolViews) assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(view), view)
    assert.deepStrictEqual(
      toolViews.map(view => view.tool),
      ['fs.read', 'fs.write', 'fs.edit', 'fs.applyPatch', 'fs.glob', 'fs.grep', 'shell.run', 'shell.output', 'shell.kill'],
    )
  })

  it('reads a call the way a person names it: the command, the file, the pattern and what came back', () => {
    const run = viewOf('shell.run')
    assert.strictEqual(run.label, 'Run')
    assert.strictEqual(ToolViews.summary(run, { input: { command: 'pnpm test' } }), 'pnpm test')
    assert.strictEqual(ToolViews.result(run, { input: {}, output: { status: 'exited', exitCode: 1 } }), 'exit 1')
    assert.strictEqual(ToolViews.result(run, { input: {}, output: { status: 'running', exitCode: null } }), 'running', 'still running: its status')
    assert.strictEqual(ToolViews.summary(viewOf('fs.read'), { input: { path: 'src/a.ts' } }), 'src/a.ts')
    assert.strictEqual(ToolViews.result(viewOf('fs.grep'), { input: {}, output: { matches: [], total: 12, truncated: false } }), '12 found')
  })
})
