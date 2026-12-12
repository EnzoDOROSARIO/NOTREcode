// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout/ui/model'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { RailOrganize } from '../src/web/shell/rail-organize.ts'
import { shellRegistry, shellUpdate } from './fixtures/shell-root.ts'

/**
 * A rail view whose plugin is gone (owner round 31, r31-img3: "traces" with no plugin): once the plugins' UI loaded,
 * Organize rail lists it greyed, switched off, with the reason, so its Remove can close it. Before the plugins load
 * nothing is unavailable yet: a plugin's kind arrives with them.
 */
describe('Organize rail with a view whose plugin is gone', () => {
  const update = shellUpdate()
  const withGone = (loaded: boolean): ShellModel => {
    const started = update.init('').model
    const opened = update.update(
      started,
      ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'traces', params: {}, to: { _tag: 'Dock', side: 'left', index: 0 } }) }),
    ).model
    return { ...opened, pluginsLoaded: loaded }
  }
  const rowOf = (model: ShellModel) => RailOrganize.propsOf(model, shellRegistry(), panel => panel.kind).rows.find(row => row.title === 'traces')

  it('names why it cannot open once the plugins loaded', () => {
    const row = rowOf(withGone(true))
    assert.isDefined(row)
    assert.include(row?.unavailable ?? '', 'traces')
  })

  it('says nothing while the plugins are still loading', () => {
    assert.strictEqual(rowOf(withGone(false))?.unavailable, '')
  })
})
