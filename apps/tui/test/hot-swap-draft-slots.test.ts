import { assert, describe, it } from '@effect/vitest'
import { DraftHistory } from '../src/app/draft-history.ts'
import { step } from '../src/app/loop.ts'
import { MODEL_VERSION } from '../src/app/model-version.ts'
import { type Model, TuiModel } from '../src/app/model.ts'
import { monoTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { attemptSwap } from '../src/hot/swap.ts'

/**
 * A swap that changes the model shape rebuilds it from `TuiModel.initial` plus the durable slice: the drafts left in
 * other threads are the person's own unsent text, so they come along — bounded — while a pending send, a history walk
 * and a reverse search do not (a send must not survive a reconnect).
 */

const base = (): Model => TuiModel.initial({ width: 100, height: 30, channel: 'local' })

/** A shape-changing candidate: `MODEL_VERSION + 1` means the new code cannot read the running model. */
const swapped = (model: Model) =>
  attemptSwap({
    candidate: { label: 'view.ts', modelVersion: MODEL_VERSION + 1, step, view },
    running: { label: 'base', modelVersion: MODEL_VERSION, step, view },
    model,
    theme: monoTheme,
  })

const slot = (thread: string, text: string) => ({
  thread,
  draft: { text, caret: text.length, pastes: [] },
})

describe('TUI model-shape swap', () => {
  it('a shape-changing swap keeps the drafts left in other threads, bounded, and no walk, search or send', () => {
    const initial = base()
    const model: Model = {
      ...initial,
      selected: 'thread-b',
      composer: { ...initial.composer, text: 'b draft', caret: 7 },
      drafts: {
        slots: [
          {
            thread: 'thread-a',
            draft: {
              text: 'see [paste #1] here',
              caret: 4,
              pastes: [{ marker: '[paste #1]', text: 'l1\nl2', expanded: false }],
            },
          },
        ],
        search: { query: 'x', index: 0 },
        inFlight: { thread: 'thread-b', text: 'sent', caret: 4, pastes: [] },
      },
    }

    const swap = swapped(model)
    assert.strictEqual(swap._tag, 'Swapped')
    if (swap._tag !== 'Swapped') return
    assert.isTrue(swap.carried, 'the candidate reads another model version, so the durable slice is carried')

    assert.deepStrictEqual(DraftHistory.of(swap.model.drafts, 'thread-a'), {
      text: 'see [paste #1] here',
      caret: 4,
      pastes: [{ marker: '[paste #1]', text: 'l1\nl2', expanded: false }],
    })
    assert.isUndefined(swap.model.drafts.search, 'a reverse search does not survive the swap')
    assert.isUndefined(swap.model.drafts.walk, 'a history walk does not survive the swap')
    assert.isUndefined(swap.model.drafts.inFlight, 'a pending send does not survive the swap')
  })

  it('the carried drafts are bounded by the store the composer restores from', () => {
    const initial = base()
    const slots = Array.from({ length: DraftHistory.limit + 1 }, (_, index) => slot(`thread-${index}`, `draft ${index}`))
    const swap = swapped({ ...initial, drafts: { slots } })

    assert.strictEqual(swap._tag, 'Swapped')
    if (swap._tag !== 'Swapped') return
    assert.strictEqual(swap.model.drafts.slots.length, DraftHistory.limit)
  })
})
