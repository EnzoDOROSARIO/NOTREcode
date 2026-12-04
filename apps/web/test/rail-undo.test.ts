// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Layouts } from '@maocode/docklayout/tree'
import { LayoutMessage } from '@maocode/docklayout/ui/model'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { shellUpdate } from './fixtures/shell-root.ts'

/**
 * The rail's × is one pixel from its icon (dogfood 2026-12-04 #13): hiding a view leaves a toast whose Undo brings it
 * back through `page.rail.hide { hidden: false }`, and the toast goes on its own.
 */
describe('hiding a rail view offers Undo', () => {
  const update = shellUpdate()
  const boot = () => {
    const started = update.init('').model
    const model = update.update(
      started,
      ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'settings', params: {}, to: { _tag: 'Dock', side: 'left', index: 0 } }) }),
    ).model
    const panel = Object.values(model.panels.layout.panels).find(candidate => candidate.kind === 'settings')?.id ?? ''
    return { model, panel }
  }
  const hidden = (model: ShellModel) => Layouts.docksOf(model.panels.layout).left.hidden ?? []
  const hide = (model: ShellModel, panel: string) =>
    update.update(model, ShellMessage.GotPanelsMessage({ message: LayoutMessage.EditedRail({ edit: { _tag: 'SetHidden', panel, hidden: true } }) })).model

  it('the × hides the view and names it in the toast; Undo shows it again and closes the toast', () => {
    const { model, panel } = boot()
    assert.notStrictEqual(panel, '')
    const after = hide(model, panel)
    assert.include(hidden(after), panel)
    assert.deepStrictEqual(after.railUndo, { panel, title: 'Settings' })
    const undone = update.update(after, ShellMessage.UndidRailHide())
    // The Undo is the page command: run at once once the actions are loaded, else waiting for them.
    const waiting = undone.model.pageRun
    if (waiting === null) assert.notInclude(hidden(undone.model), panel, 'shown again')
    else assert.deepStrictEqual(waiting, { id: 'page.rail.hide', input: { panel, hidden: false } })
    assert.isNull(undone.model.railUndo)
  })

  it('the toast goes after its moment, and an older moment leaves a newer toast alone', () => {
    const { model, panel } = boot()
    const after = hide(model, panel)
    assert.deepStrictEqual(update.update(after, ShellMessage.SettledRailUndo({ panel: 'another' })).model.railUndo, after.railUndo)
    assert.isNull(update.update(after, ShellMessage.SettledRailUndo({ panel })).model.railUndo)
  })
})
