// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { sharedIdAttribute, sharedPanelAttribute } from '@notrecode/web-plugin/page-focus'
import { PageReads } from '../src/ui/page-reads.ts'

/** A shared panel drawn on the page, with a control to work in it. */
const panelOn = (parent: Element, kind: string, id: string) => {
  const panel = document.createElement('section')
  panel.setAttribute(sharedPanelAttribute, kind)
  panel.setAttribute(sharedIdAttribute, id)
  const control = document.createElement('button')
  panel.append(control)
  parent.append(panel)
  return control
}

describe('where this tab is, with a shared panel', () => {
  it('a board worked in is the place itself; a page in a message is that message, and the panel too; leaving it forgets it', () => {
    const board = panelOn(document.body, 'whiteboard', 'board-1')
    board.focus()
    assert.deepStrictEqual(PageReads.focusNow(), { panel: 'shared', anchor: null, shared: { kind: 'whiteboard', id: 'board-1' } })

    const message = document.createElement('div')
    message.setAttribute('data-message-id', 'message-3')
    document.body.append(message)
    const page = panelOn(message, 'page', 'page-1')
    page.focus()
    assert.deepStrictEqual(PageReads.focusNow(), { panel: 'thread', anchor: 'message-3', shared: { kind: 'page', id: 'page-1' } })

    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    elsewhere.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    elsewhere.focus()
    assert.deepStrictEqual(PageReads.focusNow(), { panel: 'thread', anchor: null }, 'no shared panel, and no thread drawn')
  })
})
