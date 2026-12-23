import { assert, describe, it } from '@effect/vitest'
import { slotWhenHolds } from '@notrecode/runtime-contracts/slot-when'
import { questionDockItem, questionStatusItem } from '../src/ui-metadata.ts'

/**
 * A new thread's page (`scope: draft` until its first send, `threadScope` in thread-regions.ts) has no question to answer,
 * so the dock's card and its answer form stay off it (lazy loading audit 2026-12-19).
 */
describe('the questions dock on a new thread', () => {
  it('draws on a thread with turns, not on a draft', () => {
    for (const item of [questionDockItem, questionStatusItem]) {
      assert.isFalse(slotWhenHolds({ when: item.when, params: { threadId: '', scope: 'draft' } }), item.id)
      assert.isTrue(slotWhenHolds({ when: item.when, params: { threadId: 't1' } }), item.id)
    }
  })
})
