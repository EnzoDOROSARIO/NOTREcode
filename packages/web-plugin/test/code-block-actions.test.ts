import { assert, describe, it } from '@effect/vitest'
import type { CodeBlockAction } from '@notrecode/runtime-contracts/ui'
import { codeBlockButtons } from '../src/code-block-actions.ts'

/** The buttons a fenced block's bar draws (additions A6): the actions claiming its language, filled from the block. */

const run: CodeBlockAction = {
  _tag: 'CodeBlockAction',
  plugin: 'terminal',
  id: 'run',
  title: 'Run in terminal',
  icon: 'terminal',
  languages: ['sh', 'bash'],
  command: 'page.terminal.run',
  input: { thread: '{threadId}', text: '{text}' },
}
const explain: CodeBlockAction = {
  ...run,
  plugin: 'assist',
  id: 'explain',
  title: 'Explain',
  languages: ['sh', 'ts'],
  rank: -1,
  input: { about: '{language}: {text}' },
}

describe('code block buttons', () => {
  it('draws the actions claiming the language, by rank, with the block filled in and page. left off', () => {
    assert.deepStrictEqual(codeBlockButtons({ actions: [run, explain], facts: { text: 'ls -la', language: 'SH', threadId: 't1' } }), [
      { id: 'assist/explain', title: 'Explain', icon: 'terminal', command: 'terminal.run', input: { about: 'sh: ls -la' } },
      { id: 'terminal/run', title: 'Run in terminal', icon: 'terminal', command: 'terminal.run', input: { thread: 't1', text: 'ls -la' } },
    ])
  })

  it('draws none for another language, and leaves out an action naming a thread the text is in none of', () => {
    assert.deepStrictEqual(codeBlockButtons({ actions: [run], facts: { text: 'const a = 1', language: 'ts', threadId: 't1' } }), [])
    assert.deepStrictEqual(
      codeBlockButtons({ actions: [run, explain], facts: { text: 'ls', language: 'sh', threadId: '' } }).map(button => button.id),
      ['assist/explain'],
    )
  })
})
