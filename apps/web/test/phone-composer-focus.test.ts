// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { bootModel, shellUpdate } from './fixtures/shell-root.ts'

/**
 * Picking a thread or closing a sheet put the caret in the composer, so a phone's keyboard opened unasked over the
 * thread just picked (dogfood 2026-12-05 d-phone #5). A wide screen keeps that caret; a phone keeps the keyboard closed.
 * New thread still focuses the composer on both: the person is there to write.
 */
const shell = shellUpdate()

const switched = (model: ShellModel) =>
  shell.update(model, ShellMessage.PaletteRan({ action: { _tag: 'SwitchThread', threadId: 't2', title: 'Other' } })).commands
const closedSheet = (model: ShellModel) => {
  const opened = shell.update(model, ShellMessage.OpenedObjectPalette({ object: { kind: 'thread', id: 't2', label: 'Other' } })).model
  return shell.update(opened, ShellMessage.ClosedPalette()).commands
}
const focusesComposer = (commands: ReturnType<typeof switched>) => commands.some(command => JSON.stringify(command).includes('#message-draft'))

describe('web: the composer takes the caret on a wide screen only', () => {
  const wide = bootModel()
  const phone = { ...wide, panels: { ...wide.panels, phone: true } }

  it('a thread switch and a closed sheet focus the composer on a wide screen', () => {
    assert.isTrue(focusesComposer(switched(wide)))
    assert.isTrue(focusesComposer(closedSheet(wide)))
  })

  it('a phone leaves the focus alone after a thread switch or a closed sheet', () => {
    assert.isFalse(focusesComposer(switched(phone)), 'a picked thread opens no keyboard')
    assert.isFalse(focusesComposer(closedSheet(phone)), 'a closed sheet opens no keyboard')
  })

  it('Enter on a thread row is an explicit open: the composer takes the caret on a phone too', () => {
    const entered = shell.update(phone, ShellMessage.PaletteRan({ action: { _tag: 'SwitchThread', threadId: 't2', title: 'Other', focus: true } })).commands
    assert.isTrue(focusesComposer(entered))
  })
})
