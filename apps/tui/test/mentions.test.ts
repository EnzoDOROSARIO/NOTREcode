import { assert, describe, it } from '@effect/vitest'
import type { Thread } from '@maocode/threads/contracts'
import type * as Terminal from 'effect/Terminal'
import { MentionsMenu } from '../src/app/mentions.ts'
import { step } from '../src/app/loop.ts'
import { type Command, type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { type Frame, view } from '../src/app/view.ts'
import { makeInputDecoder } from '../src/input/keys.ts'
import { Canvas } from '../src/render/screen.ts'
import { Text } from '../src/render/text.ts'
import { charInput, keyInput } from './harness.ts'

/**
 * VISION 4.14 in the terminal: `@` in the composer offers the thread workspace's files (`fs.mentions`), the other
 * threads and the agents a delegation can name, and picking one inserts the token the agent loop resolves
 * (`@maocode/runtime-contracts/mention-tokens`). Driven through the real decoder, `step` and `view`, so every assertion is
 * about the screen a person would see.
 */

const human = { id: 'local', kind: 'human' as const, installation: null }

const thread = (id: string, title: string, updatedAt: number): Thread => ({
  id,
  title,
  project: null,
  createdBy: human,
  createdAt: 0,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const base = (change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread('t1', 'Fix the flaky watcher test', 5), thread('t2', 'Port the inbox to the TUI', 4)],
  selected: 't1',
  agents: [{ id: 'default', description: '', model: null, systemPrompt: '', tools: [], approvalMode: 'inherit', maxSteps: 20, isDefault: true }],
  ...change,
})

/** The TUI's loop without a terminal: decoder → `step` → view, one input at a time. */
const drive = (start: Model) => {
  let model = start
  let frame: Frame = view(model, darkTheme)
  const commands: Array<Command> = []
  const decode = makeInputDecoder()
  const send = (msg: Msg) => {
    const next = step(model, msg, frame.hits)
    model = next.model
    commands.push(...next.commands)
    frame = view(model, darkTheme)
  }
  const feed = (inputs: ReadonlyArray<Terminal.UserInput>) => {
    for (const input of inputs) for (const event of decode(input)) send({ _tag: 'Input', event })
  }
  return {
    get model() {
      return model
    },
    get screen() {
      return Canvas.toPlainText(frame.screen)
    },
    commands,
    send,
    press: (...ids: ReadonlyArray<string>) => feed(ids.map(keyInput)),
    type: (text: string) => feed(Text.graphemes(text).map(charInput)),
  }
}

const loaded = (query: string, files: ReadonlyArray<string>) => ({ _tag: 'MentionsLoaded' as const, thread: 't1', query, files, error: '' })

describe('the TUI composer @ menu', () => {
  it('typing @ opens the menu, offers the other threads and the agents, and asks for the workspace paths', () => {
    const tui = drive(base())
    tui.type('read @')
    assert.isTrue(MentionsMenu.isOpen(tui.model))
    const read = tui.commands.filter(command => command._tag === 'LoadMentions')
    assert.deepStrictEqual(read, [{ _tag: 'LoadMentions', thread: 't1', query: '' }], 'the paths of the thread workspace are read once')
    const screen = tui.screen
    assert.include(screen, 'mentions 2', 'the other thread and the default agent, before any path arrived')
    assert.include(screen, 'Port the inbox to the TUI')
    assert.include(screen, 'default')
  })

  it('the read fills the file rows, and a read for another query is ignored', () => {
    const tui = drive(base())
    tui.type('@')
    tui.send(loaded('', ['src/main.ts', 'docs/README.md']))
    assert.include(tui.screen, 'src/main.ts')
    // The paths rank by query server-side; a stale read answers for a mention nobody types any more.
    tui.type('src')
    tui.send(loaded('stale', ['gone/from-an-older-query.ts']))
    assert.notInclude(tui.screen, 'gone/from-an-older-query.ts')
    assert.notInclude(tui.screen, 'src/main.ts')
  })

  it('a typed kind narrows the list, and only paths are ever read', () => {
    const tui = drive(base())
    tui.type('@thread:')
    const rows = MentionsMenu.rows(tui.model)
    assert.deepStrictEqual(
      rows.map(row => row.kind),
      ['thread'],
    )
    assert.deepStrictEqual(
      rows.map(row => row.target),
      ['t2'],
    )
    assert.isFalse(
      tui.commands.some(command => command._tag === 'LoadMentions' && command.query.startsWith('thread:')),
      'threads are already in the model: a typed @thread: asks the kernel for nothing',
    )
    // A target that matches nothing lists nothing, and the menu says so instead of drawing an empty workspace.
    tui.type('zzz')
    assert.deepStrictEqual(MentionsMenu.rows(tui.model), [])
    assert.include(tui.screen, 'nothing matches')
  })

  it('Enter inserts the picked row as a token and leaves the message unsent', () => {
    const tui = drive(base())
    tui.type('see @thread:port')
    tui.press('return')
    assert.strictEqual(tui.model.composer.text, 'see @thread:t2 ')
    assert.isFalse(MentionsMenu.isOpen(tui.model))
    assert.isFalse(
      tui.commands.some(command => command._tag === 'SendAndRun' || command._tag === 'CreateThread'),
      'a menu never sends the message',
    )
    assert.strictEqual(tui.model.composer.caret, 'see @thread:t2 '.length)
  })

  it('the arrows move the active row and Esc hides the menu keeping what was typed', () => {
    const tui = drive(base())
    tui.type('@')
    assert.strictEqual(tui.model.mentions.index, 0)
    tui.press('down')
    assert.strictEqual(tui.model.mentions.index, 1)
    tui.press('up', 'up')
    assert.strictEqual(tui.model.mentions.index, 1, 'the selection wraps over two rows')
    tui.press('escape')
    assert.isFalse(MentionsMenu.isOpen(tui.model))
    assert.strictEqual(tui.model.composer.text, '@', 'Esc leaves the text as typed')
    assert.notInclude(tui.screen, 'mentions')
  })

  it('@ inside a word stays the character typed', () => {
    const tui = drive(base())
    tui.type('mail me at a@b')
    assert.isFalse(MentionsMenu.isOpen(tui.model))
    assert.isFalse(tui.commands.some(command => command._tag === 'LoadMentions'))
    assert.strictEqual(tui.model.composer.text, 'mail me at a@b')
  })
})
