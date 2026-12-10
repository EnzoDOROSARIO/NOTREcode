import { assert, describe, it } from '@effect/vitest'
import { turnSubagentsItem, turnSubagentsLiveItem } from '../src/ui-metadata.ts'

describe('subagents move from the context card to the turn', () => {
  it('uses the same island for running and finished turns in their respective slots', () => {
    assert.deepStrictEqual([turnSubagentsLiveItem.slot, turnSubagentsItem.slot], ['timeline.turn.live', 'timeline.turn.footer'])
    assert.deepStrictEqual(turnSubagentsLiveItem.source, turnSubagentsItem.source)
    assert.notStrictEqual(turnSubagentsLiveItem.id, turnSubagentsItem.id)
  })
})
