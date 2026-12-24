import { assert, describe, it } from '@effect/vitest'
import { questionStatusItem } from '@notrecode/agent-loop/ui-metadata'
import { SlotReads } from '../src/web/shell/slot-reads.ts'

describe('SlotReads', () => {
  it('waits for the messages in the header, the status bar and a folded band', () => {
    assert.isTrue(SlotReads.wait({ slot: 'thread.header.actions' }))
    assert.isTrue(SlotReads.wait({ slot: 'statusbar.items' }))
    assert.isTrue(SlotReads.wait({ slot: 'thread.composer.dock', folds: true }))
  })

  it('never waits for what the person must answer, writes with or opened', () => {
    assert.isFalse(SlotReads.wait(questionStatusItem), 'questions kept for later still wait for the person')
    assert.isFalse(SlotReads.wait({ slot: 'thread.composer.dock' }), 'a band that does not fold waits for an answer')
    assert.isFalse(SlotReads.wait({ slot: 'thread.composer.end' }))
    assert.isFalse(SlotReads.wait({ slot: 'thread.row.badges' }), 'which threads wait for an answer')
    assert.isFalse(SlotReads.wait({ slot: 'context.card:triggers.automations' }))
  })
})
