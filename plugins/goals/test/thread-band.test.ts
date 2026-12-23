import { assert, describe, it } from '@effect/vitest'
import { ThreadBands } from '@notrecode/runtime-contracts/thread-bands'
import { goalBand } from '../src/ui-metadata.ts'

/** The goal folds into the thread's one line (plans/work/web-thread-ux.md RM-4): what it says there. */
describe('the goal’s band', () => {
  const said = (phase: string, code?: string) => {
    const view = ThreadBands.view(goalBand, { goal: { phase, reason: code === undefined ? null : { code, message: 'why' } } })
    return view === null ? null : [view.state, view.text]
  }

  it('says why a goal stopped before the bare phase, and only counts one that runs, was paused or is done', () => {
    assert.deepStrictEqual(said('blocked', 'round-limit'), ['needs', 'Goal at its round limit'])
    assert.deepStrictEqual(said('paused', 'budget'), ['needs', 'Goal out of budget'])
    assert.deepStrictEqual(said('blocked', 'stalled'), ['needs', 'Goal blocked'])
    assert.deepStrictEqual(said('active'), ['quiet', '1 goal'])
    assert.deepStrictEqual(said('paused', 'user'), ['quiet', '1 goal paused'])
    assert.deepStrictEqual(said('complete'), ['quiet', '1 goal done'])
    assert.isNull(ThreadBands.view(goalBand, { goal: null }))
  })
})
