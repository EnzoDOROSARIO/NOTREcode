import { assert, describe, it } from '@effect/vitest'
import { ComposerCommands } from '../src/composer-commands.ts'

const compact = {
  _tag: 'ComposerCommand',
  plugin: 'agent-loop',
  id: 'agent-loop.compact',
  slash: 'compact',
  title: 'Compact',
  icon: 'compact',
  section: 'commands',
  run: { _tag: 'Operation', operation: 'context.compact', input: { threadId: '{threadId}', force: true } },
}

const rewind = {
  _tag: 'ComposerCommand',
  plugin: 'checkpoints',
  id: 'checkpoints.rewind-to',
  slash: 'rewind',
  title: 'Rewind to an earlier turn…',
  section: 'thread',
  run: { _tag: 'Page', command: 'page.panel.open', input: { kind: 'checkpoints' } },
  needsThread: true,
}

const status = {
  _tag: 'StatusItem',
  plugin: 'x',
  id: 'x.status',
  title: 'X',
  query: { operation: 'x.get' },
  label: ['{text}'],
}

describe('composer commands a terminal runs', () => {
  it('reads the operation commands of ui.contributions and skips page commands and other contributions', () => {
    assert.deepStrictEqual(
      ComposerCommands.read([status, rewind, compact]).map(command => command.slash),
      ['compact'],
    )
    assert.deepStrictEqual(ComposerCommands.read({ not: 'a list' }), [])
  })

  it('fills {threadId} from the open thread, and runs nothing that needs one while none is open', () => {
    const [command] = ComposerCommands.read([compact])
    if (command === undefined) return assert.fail('compact is read')
    assert.isTrue(ComposerCommands.needsThread(command))
    assert.deepStrictEqual(ComposerCommands.input(command, 't-1'), { threadId: 't-1', force: true })
    assert.isNull(ComposerCommands.input(command, null))
  })
})
