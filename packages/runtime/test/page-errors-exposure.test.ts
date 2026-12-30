import { assert, describe, it } from '@effect/vitest'
import { expand } from './distributed-operations.ts'

/**
 * Who may count, read and tell what a page drawn in a card reported (pages-that-remember slice 5b): every client that
 * shows the card, as `artifacts.get` that draws it. The card's island calls them itself, and a call the page's
 * connection is not served takes the card out of its slot, so an unexposed report hid the page it reported on.
 */
describe('artifacts.pageErrors exposure', () => {
  it('serves @default and keeps a guest out until the guest list names them', () => {
    for (const operation of ['artifacts.pageErrors.report', 'artifacts.pageErrors.get', 'artifacts.pageErrors.tell']) {
      assert.include(expand(['@default']), operation)
      assert.notInclude(expand(['@guest']), operation)
    }
  })
})
