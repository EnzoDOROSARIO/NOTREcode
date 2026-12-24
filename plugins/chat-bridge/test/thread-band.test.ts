import { assert, describe, it } from '@effect/vitest'
import { ThreadBands } from '@notrecode/runtime-contracts/thread-bands'
import { chatBridgeBand } from '../src/ui-metadata.ts'

/** The bridge's card folds into the thread's one line (plans/work/web-thread-ux.md RM-8): what it says there. */
describe('the chat bridge’s band', () => {
  const pause = { pausedBy: 'alex' }
  const said = (offer: { readonly count: number } | null, paused: typeof pause | null) => {
    const view = ThreadBands.view(chatBridgeBand, { offer, pause: paused })
    return view === null ? null : [view.state, view.text]
  }

  it('needs the person for messages to catch up on, counts a pause, and says nothing otherwise', () => {
    assert.deepStrictEqual(said({ count: 1 }, null), ['needs', '1 chat message to catch up on'])
    assert.deepStrictEqual(said({ count: 4 }, pause), ['needs', '4 chat messages to catch up on'])
    assert.deepStrictEqual(said(null, pause), ['quiet', 'chat answers paused'])
    assert.isNull(said(null, null))
  })
})
