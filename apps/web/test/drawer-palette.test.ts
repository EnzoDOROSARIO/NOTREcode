// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { shellUpdate } from './fixtures/shell-root.ts'

/**
 * A phone had no way to the command palette: no ⌘K, and the drawer listed views only (dogfood 2026-12-05 d-phone #3).
 * The drawer's Command palette row opens it, and the drawer closes so the palette's sheet is not under it.
 */
describe('the phone drawer opens the command palette', () => {
  const update = shellUpdate()

  it('opening the palette from the open drawer shows the palette and closes the drawer', () => {
    const drawer = update.update(update.init('').model, ShellMessage.ToggledSidebar()).model
    assert.isTrue(drawer.sidebarOpen)
    const opened = update.update(drawer, ShellMessage.OpenedPalette({ from: 'drawer-palette' })).model
    assert.isTrue(opened.palette.open, 'the palette is open')
    assert.isFalse(opened.sidebarOpen, 'the drawer closed under it')
  })
})
