// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ownsAltArrows } from '../src/web/shell/alt-arrows.ts'

/**
 * Alt+↓ switched threads once: the switch focuses the composer, which owned Alt+↑/↓ for its caret, so the next press did
 * nothing (dogfood 2026-12-05 d-web #4). An empty field has no caret to move by line, so the page keeps the keys.
 */
describe('who answers Alt+↑/↓', () => {
  const field = (html: string) => {
    document.body.innerHTML = html
    return document.body.firstElementChild
  }

  it('an empty composer leaves them to the thread switch', () => {
    assert.isFalse(ownsAltArrows(field('<div contenteditable="true" id="message-draft"></div>')))
    assert.isFalse(ownsAltArrows(field('<textarea></textarea>')))
  })

  it('a field with text keeps them for its caret, and a control bound to them keeps them', () => {
    assert.isTrue(ownsAltArrows(field('<div contenteditable="true">first line<br>second line</div>')))
    const area = field('<textarea></textarea>')
    if (area instanceof HTMLTextAreaElement) area.value = 'a\nb'
    assert.isTrue(ownsAltArrows(area))
    assert.isTrue(ownsAltArrows(field('<button aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown">Queued</button>')))
  })
})
