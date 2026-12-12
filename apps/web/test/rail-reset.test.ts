// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout/ui/model'
import { pageActions } from '../src/web/shell-actions.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { RailOrganize } from '../src/web/shell/rail-organize.ts'
import { shellRegistry, shellUpdate } from './fixtures/shell-root.ts'

/**
 * Reset to default pressed twice (owner round 31, r31-img1): the second press had nothing to undo and the palette footer
 * showed the page command's developer refusal. A rail already at its default disables the button, and the reset itself
 * is silent: it changes nothing and says nothing.
 */
describe('resetting a rail that is already at its default', () => {
  const update = shellUpdate()
  const reset = (model: ShellModel) => {
    const action = pageActions().find(candidate => candidate.name === 'rail.reset')
    if (action === undefined) throw new Error('rail.reset is not a page command')
    return action.run({ m: ShellMessage, model, correlationId: '', input: {} })
  }
  const folded = () => {
    const model = update.init('').model
    const settings = update.update(
      model,
      ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'settings', params: {}, to: { _tag: 'Dock', side: 'left', index: 0 } }) }),
    ).model
    const panel = Object.values(settings.panels.layout.panels).find(candidate => candidate.kind === 'settings')?.id ?? ''
    return update.update(settings, ShellMessage.GotPanelsMessage({ message: LayoutMessage.EditedRail({ edit: { _tag: 'SetHidden', panel, hidden: true } }) }))
      .model
  }
  const title = () => 'View'

  it('runs as a silent no-op instead of a refusal the palette would show', () => {
    assert.deepStrictEqual(reset(update.init('').model), [])
  })

  it('Organize rail offers Reset only while there is something to reset', () => {
    assert.isFalse(RailOrganize.propsOf(update.init('').model, shellRegistry(), title).resettable)
    const hidden = folded()
    assert.isTrue(RailOrganize.propsOf(hidden, shellRegistry(), title).resettable)
    const ran = reset(hidden)
    assert.notStrictEqual(typeof ran, 'string')
  })
})
