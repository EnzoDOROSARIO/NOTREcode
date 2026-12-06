// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LocateUi } from '../src/web/shell/locate-ui.ts'

/**
 * Owner round 33 items 16/17: a plugin's UI item is shown where it lives (Chrome's "Inspect views", Figma's layer
 * highlight): the item in its region, else the region itself, outlined until the next press or key.
 */

const page = () => {
  document.body.innerHTML = `
    <div data-ui-region="statusbar.items">
      <div data-ui-item="accounts.status"><button>2 accounts</button></div>
      <div data-ui-item="keep-awake.chip"><button>Awake</button></div>
    </div>
    <div data-ui-region="thread.header.actions" style="display: contents"></div>
    <ul><li><span data-slot-item="inbox.badge">2</span></li></ul>`
}

const located = () =>
  [...document.querySelectorAll('[data-ui-located]')].map(
    element => element.closest('[data-ui-item]')?.getAttribute('data-ui-item') ?? element.getAttribute('data-ui-region'),
  )

describe('locating a UI item in the page', () => {
  it('outlines the item in its region, and only it', () => {
    page()
    assert.strictEqual(LocateUi.run(document, { slot: 'statusbar.items', item: 'accounts.status' }), 'item')
    assert.deepStrictEqual(located(), ['accounts.status'])
  })

  it('falls back to the region when the item is not drawn, and says when nothing of it is on screen', () => {
    page()
    assert.strictEqual(LocateUi.run(document, { slot: 'statusbar.items', item: 'accounts.mark' }), 'region')
    assert.deepStrictEqual(located(), ['statusbar.items'])
    assert.strictEqual(LocateUi.run(document, { slot: 'sidebar.sections', item: 'x' }), 'absent')
    assert.deepStrictEqual(located(), [], 'a new locate clears the last one')
    // An empty region drawn without a box of its own shows nothing to outline.
    assert.strictEqual(LocateUi.run(document, { slot: 'thread.header.actions', item: 'accounts.mark' }), 'absent')
  })

  it('finds an item a plugin view draws in its own slot (a thread row badge) by its item id', () => {
    page()
    assert.strictEqual(LocateUi.run(document, { slot: 'thread.row.badges', item: 'inbox.badge' }), 'item')
    assert.deepStrictEqual(
      [...document.querySelectorAll('[data-ui-located]')].map(element => element.getAttribute('data-slot-item')),
      ['inbox.badge'],
    )
  })

  it('clears the outline on the next press or key', () => {
    page()
    LocateUi.run(document, { slot: 'statusbar.items', item: 'keep-awake.chip' })
    document.dispatchEvent(new Event('pointerdown'))
    assert.deepStrictEqual(located(), [])
    LocateUi.run(document, { slot: 'statusbar.items', item: 'keep-awake.chip' })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    assert.deepStrictEqual(located(), [])
  })
})
