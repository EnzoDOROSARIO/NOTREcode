import { assert, describe, it } from '@effect/vitest'
import { Result } from 'effect'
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
  terminal: { _tag: 'Operation', operation: 'checkpoints.rewind', input: { files: true, conversation: true, confirm: true } },
  opens: 'conversation.threadId',
  needsThread: true,
}

const pageOnly = { ...rewind, id: 'x.page', slash: 'page', terminal: undefined, opens: undefined }

const status = { _tag: 'StatusItem', plugin: 'x', id: 'x.status', title: 'X', query: { operation: 'x.get' }, label: ['{text}'] }

describe('composer commands a terminal runs', () => {
  it('reads each command’s operation (its run, else its terminal run) and skips page-only commands and other contributions', () => {
    const read = ComposerCommands.read([status, pageOnly, rewind, compact])
    assert.deepStrictEqual(
      read.map(command => [command.slash, command.operation, command.opens]),
      [
        ['rewind', 'checkpoints.rewind', 'conversation.threadId'],
        ['compact', 'context.compact', undefined],
      ],
    )
    assert.deepStrictEqual(ComposerCommands.read({ not: 'a list' }), [])
  })

  it('fills {threadId} from the open thread, and runs nothing that needs one while none is open', () => {
    const [, command] = ComposerCommands.read([rewind, compact])
    if (command === undefined) return assert.fail('compact is read')
    assert.isTrue(command.needsThread)
    assert.deepStrictEqual(ComposerCommands.input(command, 't-1'), { threadId: 't-1', force: true })
    assert.isNull(ComposerCommands.input(command, null))
  })

  it('reads the thread `opens` names in the answer, and fails with a hint when the answer has none there', () => {
    const [command] = ComposerCommands.read([rewind])
    if (command === undefined) return assert.fail('rewind is read')
    assert.deepStrictEqual(ComposerCommands.opened(command, { conversation: { threadId: 't-2' } }), Result.succeed('t-2'))
    const missing = ComposerCommands.opened(command, { conversation: null })
    assert.isTrue(Result.isFailure(missing))
    if (Result.isFailure(missing)) {
      assert.strictEqual(missing.failure._tag, 'ComposerOpensMissing')
      assert.include(missing.failure.hint, 'notre threads list')
    }
    const [plain] = ComposerCommands.read([compact])
    if (plain !== undefined) assert.deepStrictEqual(ComposerCommands.opened(plain, { compacted: true }), Result.succeed(undefined))
  })
})
