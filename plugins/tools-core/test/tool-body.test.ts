import { assert, describe, it } from '@effect/vitest'
import type { Schema } from 'effect'
import { toolBodyOf } from '../src/ui/tool-body-data.ts'
import { toolBodies } from '../src/tool-views.ts'

/** What an opened file or shell row shows, decoded with the tool's own contract from the call the page passed. */

const call = (tool: string, input: Schema.Json, output?: Schema.Json, isError = false) => ({
  tool,
  input: JSON.stringify(input),
  output: output === undefined ? '' : JSON.stringify(output),
  isError,
})

describe('tool bodies', () => {
  it('reads a file as numbered lines, with its note', () => {
    const body = toolBodyOf(
      call(
        'fs.read',
        { path: 'a.ts' },
        { path: 'a.ts', content: '1: const a = 1\n2: export { a }', startLine: 1, endLine: 2, totalLines: 9, note: 'Showing lines 1-2 of 9.' },
      ),
    )
    assert.deepStrictEqual(body, {
      _tag: 'Lines',
      lines: [
        { gutter: '1', text: 'const a = 1', tone: 'plain' },
        { gutter: '2', text: 'export { a }', tone: 'plain' },
      ],
      note: 'Showing lines 1-2 of 9.',
    })
  })

  it('draws an edit as removed then added lines, one block per edit', () => {
    const body = toolBodyOf(
      call('fs.edit', {
        path: 'a.ts',
        edits: [
          { old: 'a', new: 'b' },
          { old: 'c', new: 'd\ne' },
        ],
      }),
    )
    assert.strictEqual(body._tag, 'Lines')
    if (body._tag !== 'Lines') return
    assert.deepStrictEqual(
      body.lines.map(line => `${line.gutter}${line.text}`),
      ['-a', '+b', '⋯', '-c', '+d', '+e'],
    )
  })

  it('shows a command with its output and exit, and a search by file', () => {
    assert.deepStrictEqual(
      toolBodyOf(
        call(
          'shell.run',
          { command: 'pnpm test' },
          { _tag: 'Completed', status: 'exited', exitCode: 1, stdout: 'ok\n', stderr: 'boom\n', stdoutDropped: 0, stderrDropped: 0 },
        ),
      ),
      { _tag: 'Output', command: 'pnpm test', stdout: 'ok\n', stderr: 'boom\n', exit: 'exit 1' },
    )
    const grep = toolBodyOf(
      call(
        'fs.grep',
        { pattern: 'x' },
        {
          matches: [
            { path: 'a.ts', line: 3, text: 'x' },
            { path: 'a.ts', line: 7, text: 'xx' },
            { path: 'b.ts', line: 1, text: 'x' },
          ],
          total: 3,
          truncated: false,
        },
      ),
    )
    assert.strictEqual(grep._tag, 'Lines')
    if (grep._tag !== 'Lines') return
    assert.deepStrictEqual(
      grep.lines.map(line => `${line.gutter}|${line.text}`),
      ['|a.ts', '3|x', '7|xx', '|b.ts', '1|x'],
    )
  })

  it('falls back to the call’s text when it fails or does not decode', () => {
    assert.deepStrictEqual(toolBodyOf(call('fs.read', { path: 'a.ts' }, { message: 'not found' }, true)), {
      _tag: 'Text',
      text: '{"path":"a.ts"}\n\n{"message":"not found"}',
      failed: true,
    })
    assert.strictEqual(toolBodyOf(call('fs.read', { path: 'a.ts' }, { unexpected: true }))._tag, 'Text')
    assert.strictEqual(toolBodyOf(call('demo.write', { text: 'hi' }))._tag, 'Text')
  })

  it('fills one body slot per tool it draws, from one island', () => {
    assert.deepStrictEqual(
      toolBodies.map(entry => (entry._tag === 'SlotItem' ? entry.slot : '')),
      ['fs.read', 'fs.write', 'fs.edit', 'fs.applyPatch', 'fs.grep', 'fs.glob', 'shell.run', 'shell.output'].map(tool => `timeline.tool.body:${tool}`),
    )
  })
})
