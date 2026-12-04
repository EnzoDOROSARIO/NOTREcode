// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { bootModel, shellUpdate } from './fixtures/shell-root.ts'

/**
 * Settings opened on a wide screen puts the caret in its search (dogfood #15, VS Code's settings editor): typing finds a
 * setting at once. A phone keeps the focus where it was, so the on-screen keyboard does not cover the list.
 */

const shell = shellUpdate()

const ranOn = (model: ShellModel) => shell.update(model, ShellMessage.OpenedSettings()).commands.map(command => command.name)

describe('web: opening Settings', () => {
  it('focuses the search on a wide screen, as a tab and as the dialog', () => {
    const wide = bootModel()
    assert.include(ranOn(wide), 'FocusSettingsSearch')
    assert.include(ranOn({ ...wide, settingsOpensIn: 'overlay' }), 'FocusSettingsSearch')
  })

  it('leaves the focus alone on a phone', () => {
    const phone = bootModel()
    assert.notInclude(ranOn({ ...phone, panels: { ...phone.panels, phone: true } }), 'FocusSettingsSearch')
  })
})
