// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { WebCommands } from '../src/web/ui-control/commands.ts'
import { commandMessages, shellUpdate } from './fixtures/shell-root.ts'

/**
 * Alt+↑/↓ step through the threads the list draws (Slack's and VS Code's keys) and `/` searches them (Linear's), each a
 * page command a driver runs the same way (plans/work/web-keyboard-and-navigation.md, S3).
 */
describe('next and previous thread, and the list search', () => {
  const update = shellUpdate()

  /** Runs one page command to its end: the thread switch it asks for is applied as the subscription applies it. */
  const run = (model: ShellModel, name: string): ShellModel => {
    let next = model
    for (const message of commandMessages(name, next)) next = update.update(next, message).model
    const request = next.threadPanelRequest
    return request === null ? next : update.update(next, ShellMessage.RequestedThreadPanel({ request })).model
  }
  const shown = (model: ShellModel) => ShellRead.focusedUrlState(model).thread

  const listed = () => update.update(update.init('').model, ShellMessage.ReceivedThreadOrder({ threads: ['tA', 'tB', 'tC'] })).model

  it('walks the drawn order from the new-thread page, and stays put at either end', () => {
    const first = run(listed(), 'thread.next')
    assert.strictEqual(shown(first), 'tA', 'down from the new-thread page starts at the top')
    const second = run(first, 'thread.next')
    assert.strictEqual(shown(second), 'tB')
    assert.strictEqual(shown(run(second, 'thread.previous')), 'tA')
    assert.deepStrictEqual(commandMessages('thread.previous', first), [], 'nothing above the top')
    assert.strictEqual(shown(run(listed(), 'thread.previous')), 'tC', 'up from the new-thread page starts at the bottom')
  })

  it('names the next step when there is no thread at all', () => {
    assert.throws(() => commandMessages('thread.next', update.init('').model), /page\.thread\.new/u)
  })

  it('/ shows the thread list and asks for the caret in its search', () => {
    const messages = commandMessages('threads.search.focus', update.init('').model)
    assert.deepStrictEqual(
      messages.map(message => message._tag),
      ['GotPanelsMessage', 'FocusedThreadSearch'],
    )
  })

  it('binds the keys to the commands', () => {
    const command = (keys: string) => WebCommands.keys([]).find(binding => binding.keys === keys)?.command
    assert.strictEqual(command('Alt+ArrowDown'), 'page.thread.next')
    assert.strictEqual(command('Alt+ArrowUp'), 'page.thread.previous')
    assert.strictEqual(command('/'), 'page.threads.search.focus')
  })
})
