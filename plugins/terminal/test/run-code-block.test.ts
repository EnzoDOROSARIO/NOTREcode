import { assert, describe, it } from '@effect/vitest'
import { UiContribution } from '@notrecode/runtime-contracts/ui-contribution'
import { Schema } from 'effect'
import { terminalRun } from '../src/contracts.ts'
import { inputPieces } from '../src/run-in-terminal.ts'
import { runCodeBlock, runInTerminalCommand, terminalPanel } from '../src/ui-metadata.ts'

/**
 * Run in terminal on a shell block of an answer (additions A6, opencode's `CodeBlockAction`): data the page draws as a
 * button before Copy, running the terminal's own page command: the thread's open terminal takes the code, a new one if none is free.
 */
describe('Run in terminal', () => {
  it('decodes as UI any client reads', () => {
    for (const entry of [runCodeBlock, runInTerminalCommand]) assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(entry), entry)
  })

  it('acts on shell blocks with the block and its thread, and goes to the open terminal of the thread, else a new one', () => {
    assert.includeMembers([...runCodeBlock.languages], ['sh', 'bash'])
    assert.notInclude([...runCodeBlock.languages], 'console', 'a console transcript holds prompts and output, not a script')
    assert.strictEqual(runCodeBlock.command, runInTerminalCommand.id)
    assert.deepStrictEqual(runCodeBlock.input, { thread: '{threadId}', text: '{text}' })
    assert.deepStrictEqual(runInTerminalCommand.run, {
      _tag: 'OpenPanel',
      kind: terminalPanel.id,
      params: { thread: '{input.thread}' },
      // The code goes to the operation alone: a panel's params are saved, so a reload would run it again from there.
      from: {
        operation: terminalRun.id,
        input: { thread: '{input.thread}', text: '{input.text}', folder: '{input.folder}', open: '{open.key}' },
        params: { key: 'key' },
      },
    })
    assert.strictEqual(runInTerminalCommand.authority, 'human')
  })
})

describe('inputPieces', () => {
  it('cut long typed code at 65,536 characters in order and never between a surrogate pair', () => {
    const data = `${'a'.repeat(65_535)}😀${'b'.repeat(100)}`
    const pieces = inputPieces(data)
    assert.deepStrictEqual(
      pieces.map(piece => piece.length),
      [65_535, 102],
    )
    assert.isTrue(pieces[1]?.startsWith('😀'))
    assert.isTrue(pieces.join('') === data)

    const long = 'x'.repeat(70_000)
    const parts = inputPieces(long)
    assert.deepStrictEqual(
      parts.map(piece => piece.length),
      [65_536, 4_464],
    )
    assert.isTrue(parts.join('') === long)
    for (const piece of [...pieces, ...parts]) assert.isTrue(piece.length <= 65_536)
  })
})
