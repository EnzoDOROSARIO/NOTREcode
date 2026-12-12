// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout/ui/model'
import { IslandEvents } from '@notrecode/web-plugin'
import { Schema } from 'effect'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { bootModel, commandMessages, shellUpdate } from './fixtures/shell-root.ts'

/**
 * The shell's half of the threads plugin's list (PP8 stage a): the list is a plugin panel, so what it asks reaches the
 * page as `IslandEvents` a panel body emits, and an archive is heard from `threads.watch` rather than from the list.
 */

const shell = shellUpdate()

const ran = (model: ShellModel, messages: ReadonlyArray<ShellMessage>) => messages.reduce((current, message) => shell.update(current, message).model, model)

/** The event a body in the threads panel emits, as the layout hands it to the shell. */
const emitted = (event: IslandEvents) =>
  ShellMessage.GotPanelsMessage({ message: LayoutMessage.BodyEmitted({ instance: 'p2', body: 'threads', event: Schema.encodeSync(IslandEvents)(event) }) })

describe('the page hosts the threads plugin’s list', () => {
  it('a row pressed in the list starts the layout’s drag of that thread, as a tab press does', () => {
    const next = shell.update(
      bootModel(),
      emitted(IslandEvents.PressedSource({ kind: 'thread', params: { threadId: 't1' }, title: 'One', x: 10, y: 20 })),
    ).model
    assert.strictEqual(next.panels.gesture.value, 'pressed')
    assert.deepStrictEqual(next.panels.gesture.context.source, { kind: 'thread', params: { threadId: 't1' }, title: 'One' })
  })

  it('a row picked runs page.thread.open, the command a palette row runs', () => {
    const next = shell.update(bootModel(), emitted(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 't1', title: 'One' } }))).model
    // The actions' chunk loads after boot: the command waits for it, then runs once (`page-run`).
    assert.deepStrictEqual(next.pageRun, { id: 'page.thread.open', input: { threadId: 't1', title: 'One' } })
  })

  it('a thread that left the list (archived anywhere) closes its tabs', () => {
    const open = ran(bootModel(), commandMessages('thread.open', bootModel(), { threadId: 't1', title: 'One' }))
    const next = shell.update(open, ShellMessage.ThreadLeftList({ threadId: 't1' })).model
    assert.deepStrictEqual(next.closedThreads, ['t1'])
  })
})
