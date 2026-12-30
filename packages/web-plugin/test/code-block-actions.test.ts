import { assert, describe, it } from '@effect/vitest'
import type { CodeBlockAction } from '@notrecode/runtime-contracts/ui'
import { codeBlockButtons, pageCodeBlockActions } from '../src/code-block-actions.ts'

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

const openInApp: CodeBlockAction = {
  _tag: 'CodeBlockAction',
  plugin: 'terminal',
  id: 'open-app',
  title: 'Open in Ghostty',
  icon: 'terminal',
  languages: ['sh', 'bash'],
  command: 'page.terminal.openapp',
  input: { thread: '{threadId}' },
  // As the plugin ranks it: the block's own command leads, the window on the person's machine follows it.
  rank: 1,
  local: { asks: 'terminal.apps', path: 'here' },
}

describe('code block buttons', () => {
  it('draws the actions claiming the language, by rank, with the block filled in and page. left off', () => {
    assert.deepStrictEqual(codeBlockButtons({ actions: [run, explain], facts: { text: 'ls -la', language: 'SH', threadId: 't1' } }), [
      { id: 'assist/explain', title: 'Explain', icon: 'terminal', command: 'terminal.run', input: { about: 'sh: ls -la' } },
      { id: 'terminal/run', title: 'Run in terminal', icon: 'terminal', command: 'terminal.run', input: { thread: 't1', text: 'ls -la' } },
    ])
  })

  it('carries the operation a button prepares when it is reached', () => {
    const prepared: CodeBlockAction = { ...run, prepares: 'processes.prepare' }
    const [button] = codeBlockButtons({ actions: [prepared], facts: { text: 'ls -la', language: 'sh', threadId: 't1' } })
    assert.strictEqual(button?.prepares, 'processes.prepare')
  })

  it('draws none for another language, and leaves out an action naming a thread the text is in none of', () => {
    assert.deepStrictEqual(codeBlockButtons({ actions: [run], facts: { text: 'const a = 1', language: 'ts', threadId: 't1' } }), [])
    assert.deepStrictEqual(
      codeBlockButtons({ actions: [run, explain], facts: { text: 'ls', language: 'sh', threadId: '' } }).map(button => button.id),
      ['assist/explain'],
    )
  })

  // A window opens on the machine the server runs on: a page the server does not call its own draws no such button.
  it('draws a local action only where the read it names answered yes', () => {
    const facts = { text: 'pnpm dev', language: 'sh', threadId: 't1' }
    pageCodeBlockActions.provide(() => [openInApp, run])
    pageCodeBlockActions.answer('terminal.apps', false)
    assert.deepStrictEqual(
      pageCodeBlockActions.buttons(facts).map(button => button.id),
      ['terminal/run'],
      'not this machine: no window button',
    )
    pageCodeBlockActions.answer('terminal.apps', true)
    assert.deepStrictEqual(
      pageCodeBlockActions.buttons(facts).map(button => button.id),
      ['terminal/run', 'terminal/open-app'],
    )
  })

  // The answer arrives after the first draw: without a word to the views, the button waited for some other redraw.
  it('tells its readers when an answer changes, and only then', () => {
    pageCodeBlockActions.answer('demo.place', false)
    const heard: Array<number> = []
    const leave = pageCodeBlockActions.subscribe(() => heard.push(pageCodeBlockActions.version()))
    const before = pageCodeBlockActions.version()
    pageCodeBlockActions.answer('demo.place', true)
    pageCodeBlockActions.answer('demo.place', true)
    assert.deepStrictEqual(heard, [before + 1])
    leave()
    pageCodeBlockActions.answer('demo.place', false)
    assert.lengthOf(heard, 1)
  })
})
