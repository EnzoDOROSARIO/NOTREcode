// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@maocode/docklayout/ui/model'
import type { Schema } from 'effect'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { pageCommandId } from '../src/web/ui-control/palette-command.ts'
import { bootModel, shellUpdate } from './fixtures/shell-root.ts'

/**
 * What a plugin's island may ask of the page beyond the layout's own events (`IslandEvents`): run a page command, have
 * the page read what it wrote again, or apply a look. Each reaches the shell as the layout's `BodyEmitted`, so the shell
 * names no plugin: Usage and Traces start a thread, Settings › Budgets refreshes the header chip, Settings › Profile
 * repaints the page.
 */

const shell = shellUpdate()

const emitted = (event: Schema.Json) =>
  ShellMessage.GotPanelsMessage({ message: LayoutMessage.BodyEmitted({ instance: 'settings', body: 'slot:settings.sections:x', event }) })

/** Settings open as the dialog, as an island in one of its sections is drawn. */
const inSettings = (model: ShellModel): ShellModel => ({ ...model, settings: { ...model.settings, isOpen: true } })

describe('web: a plugin island asks the page through IslandEvents', () => {
  it('RunCommand runs the named page command (queued until the actions load) and Settings makes way for it', () => {
    const open = inSettings(bootModel())
    assert.isTrue(open.settings.isOpen)
    const next = shell.update(open, emitted({ _tag: 'RunCommand', command: 'thread.new', input: {} }))
    assert.deepStrictEqual(next.model.pageRun, { id: pageCommandId('thread.new'), input: {} })
    assert.isFalse(next.model.settings.isOpen)
  })

  it('Changed makes the shell read the budgets its header chip shows again', () => {
    const next = shell.update(bootModel(), emitted({ _tag: 'Changed' }))
    assert.deepStrictEqual(
      next.commands.map(command => command.name),
      ['LoadBudgets'],
    )
  })

  it('LookAsked is the look the page applies, and its owner keys the once-per-browser preset', () => {
    const next = shell.update(bootModel(), emitted({ _tag: 'LookAsked', owner: 'tester', theme: 'dusk', layout: 'focus' }))
    assert.deepStrictEqual(next.model.look, { owner: 'tester', theme: 'dusk', layout: 'focus' })
  })

  it('an event the page does not know stays the layout’s own and changes nothing else', () => {
    const before = bootModel()
    const next = shell.update(before, emitted({ _tag: 'Unknown' }))
    assert.strictEqual(next.model.look, before.look)
    assert.strictEqual(next.model.pageRun, before.pageRun)
  })
})
