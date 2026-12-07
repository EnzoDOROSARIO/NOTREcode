import { assert, describe, it } from '@effect/vitest'
import { ComposerCommands } from '@maocode/cli-plugin/composer-commands'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { Slash } from '../src/app/slash.ts'
import { Update } from '../src/app/update.ts'

/**
 * A plugin adds a TUI slash command the way it adds one to the web composer: a `ComposerCommand` whose `run` is one
 * operation (ownership-round-2 S3). The TUI lists it while the connection exposes that operation and the thread it needs
 * is open, and Enter runs the operation with `{threadId}` filled — no TUI table names it.
 */

const tool = (operation: string) => ({
  operation,
  kind: 'mutation' as const,
  description: 'Tidy the thread.',
  readOnly: false,
  destructive: false,
  inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'] },
  outputSchema: {},
})

const [tidy] = ComposerCommands.read([
  {
    _tag: 'ComposerCommand',
    plugin: 'fixture',
    id: 'fixture.tidy',
    slash: 'tidy',
    title: 'Tidy',
    description: 'Tidy this thread',
    section: 'commands',
    run: { _tag: 'Operation', operation: 'fixture.tidy', input: { threadId: '{threadId}', deep: true } },
    needsThread: true,
  },
])

const model = (change: Partial<Model>): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  tools: [tool('fixture.tidy')],
  composer: { text: '/', caret: 1 },
  focus: 'composer',
  ...(tidy === undefined ? {} : { composerCommands: [tidy] }),
  ...change,
})

const char = (text: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })
const key = (id: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } })

describe('slash commands plugins contribute', () => {
  it('lists a contributed command while its operation is exposed and its thread is open', () => {
    const names = (change: Partial<Model>) => Slash.rows(model(change)).map(row => row.name)
    assert.include(names({ selected: 't-1' }), 'tidy')
    assert.notInclude(names({ selected: null }), 'tidy', 'it acts on the open thread')
    assert.notInclude(names({ selected: 't-1', tools: [] }), 'tidy', 'a connection that does not expose fixture.tidy offers no dead row')
  })

  it('Enter runs its operation with the open thread filled in', () => {
    let next = model({ selected: 't-1', composer: { text: '', caret: 0 } })
    for (const character of '/tidy') next = Update.apply(next, char(character)).model
    const ran = Update.apply(next, key('return'))
    assert.deepStrictEqual(
      ran.commands.map(command => (command._tag === 'Invoke' ? { operation: command.operation, input: JSON.parse(command.input) } : command._tag)),
      [{ operation: 'fixture.tidy', input: { threadId: 't-1', deep: true } }],
    )
  })
})
