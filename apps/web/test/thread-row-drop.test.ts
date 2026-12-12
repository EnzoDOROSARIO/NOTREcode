// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout/ui/model'
import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { Effect } from 'effect'
import { pageActions } from '../src/web/shell-actions.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'
import { commandMessages, shellRegistry } from './fixtures/shell-root.ts'

/**
 * A thread list row dropped on the layout is `page.thread.open` with the drop target (golden rule 12): the drag only
 * says where, the page command opens the thread there, so an agent or a test gets the same split without a mouse.
 */

const source = { kind: 'thread', params: { threadId: 'tA' }, title: 'Fix login' }
const rightOfMain = { _tag: 'Edge', group: 'g1', edge: 'right' } as const

const shell = () => {
  const actions = makeShellActions(Effect.succeed(pageActions))
  const update = makeShellUpdate({ registry: shellRegistry(), shellActions: actions, dialogs: makeDialogHost() })
  let model: ShellModel = update.init('').model
  const send = (message: ShellMessage) => {
    model = update.update(model, message).model
  }
  return { actions, send, model: () => model }
}

const panels = (message: LayoutMessage) => ShellMessage.GotPanelsMessage({ message })

/** The main area's groups, left to right, with the thread each tab shows. */
const mainThreads = (model: ShellModel) => {
  const layout = model.panels.layout
  const root = layout.root
  const groups =
    root === null ? [] : root._tag === 'Leaf' ? [root.group] : root.children.flatMap(child => (child.node._tag === 'Leaf' ? [child.node.group] : []))
  return groups.map(group => (layout.groups[group]?.panels ?? []).map(panel => layout.panels[panel]?.params['threadId']))
}

describe('a thread row dropped on the layout', () => {
  it.effect('runs page.thread.open with the drop target, which splits the main group with the thread on the right', () =>
    Effect.gen(function* () {
      const page = shell()
      page.send(panels(LayoutMessage.PressedSource({ source, x: 40, y: 200 })))
      page.send(panels(LayoutMessage.PointerMoved({ x: 900, y: 300, target: rightOfMain, extent: 0, width: 1000, height: 800 })))
      page.send(panels(LayoutMessage.PointerReleased()))
      // The actions' chunk has not arrived: the drop waits as the page command it is, and the gesture is over.
      assert.deepStrictEqual(page.model().pageRun, { id: 'page.thread.open', input: { threadId: 'tA', title: 'Fix login', to: rightOfMain } })
      assert.strictEqual(page.model().panels.gesture.value, 'idle')
      assert.deepStrictEqual(mainThreads(page.model()), [['']], 'nothing opened before the command ran')

      yield* page.actions.load
      page.send(ShellMessage.LoadedShellActions())
      assert.isNull(page.model().pageRun)
      assert.deepStrictEqual(mainThreads(page.model()), [[''], ['tA']])
      const layout = page.model().panels.layout
      const focused = layout.active === null ? undefined : layout.groups[layout.active]?.active
      assert.strictEqual(focused === undefined ? undefined : layout.panels[focused]?.params['threadId'], 'tA', 'the dropped thread has the focus')
    }),
  )

  it('opens the same split from the command alone, and moves a thread that is open already', () => {
    const page = shell()
    for (const message of commandMessages('thread.open', page.model(), { threadId: 'tA', to: rightOfMain })) page.send(message)
    assert.deepStrictEqual(mainThreads(page.model()), [[''], ['tA']])
    const left = { _tag: 'Edge', group: 'g1', edge: 'left' } as const
    for (const message of commandMessages('thread.open', page.model(), { threadId: 'tA', to: left })) page.send(message)
    assert.deepStrictEqual(mainThreads(page.model()), [['tA'], ['']], 'one tab per thread: it moved to the left of the main group')
  })

  it('leaves the layout alone on a press that never became a drag', () => {
    const page = shell()
    const before = page.model().panels.layout
    page.send(panels(LayoutMessage.PressedSource({ source, x: 40, y: 200 })))
    page.send(panels(LayoutMessage.PointerMoved({ x: 42, y: 201, target: rightOfMain, extent: 0, width: 1000, height: 800 })))
    page.send(panels(LayoutMessage.PointerReleased()))
    assert.isNull(page.model().pageRun)
    assert.strictEqual(page.model().panels.layout, before)
  })
})
