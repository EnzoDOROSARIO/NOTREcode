// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ContextColumnBounds } from '@notrecode/web-plugin/context-column'
import { contextColumnDefault, ContextColumnStore } from '../src/web/shell/context-column-state.ts'

/** The context column's fold and its folded cards, kept per browser (owner round 39: "remembered"). */
describe('the context column on this device', () => {
  it('folds and opens one card at a time, keeping the others', () => {
    const one = ContextColumnStore.foldedCard(contextColumnDefault, { card: 'host-open.where', folded: true })
    const two = ContextColumnStore.foldedCard(one, { card: 'agent-plan.plan', folded: true })
    assert.deepStrictEqual(two.folded, ['host-open.where', 'agent-plan.plan'])
    assert.deepStrictEqual(ContextColumnStore.foldedCard(two, { card: 'host-open.where', folded: false }).folded, ['agent-plan.plan'])
    assert.deepStrictEqual(
      ContextColumnStore.foldedCard(two, { card: 'agent-plan.plan', folded: true }).folded,
      ['host-open.where', 'agent-plan.plan'],
      'folding twice keeps one',
    )
  })

  it('keeps a dragged width inside its bounds without folding, and resets to the default', () => {
    assert.strictEqual(ContextColumnStore.resized(contextColumnDefault, 400).width, 400)
    // A wide window's drag is kept whole (owner 2026-12-17: 520 was too narrow); the room decides what is drawn.
    assert.strictEqual(ContextColumnStore.resized(contextColumnDefault, 900).width, 900)
    assert.strictEqual(ContextColumnStore.resized(contextColumnDefault, 9000).width, 2400)
    assert.deepInclude(ContextColumnStore.resized({ open: true, folded: [], width: 400 }, 60), { open: true, width: 240 })
    assert.strictEqual(ContextColumnStore.resized({ open: true, folded: [], width: 400 }, null).width, null)
  })

  it('may be drawn as wide as half the window while the conversation keeps 400 px, never under 240', () => {
    assert.strictEqual(ContextColumnBounds.widest({ stage: 2100, viewport: 2560 }), 1280)
    assert.strictEqual(ContextColumnBounds.widest({ stage: 980, viewport: 1280 }), 580)
    assert.strictEqual(ContextColumnBounds.widest({ stage: 500, viewport: 1280 }), 240)
  })

  it('reads what this browser kept, and the default for nothing or a value that is not ours', () => {
    globalThis.localStorage.removeItem('notrecode.context-column')
    assert.deepStrictEqual(ContextColumnStore.read(), contextColumnDefault)
    globalThis.localStorage.setItem('notrecode.context-column', JSON.stringify({ open: false, width: null, folded: ['delegation.subagents'] }))
    assert.deepStrictEqual(ContextColumnStore.read(), { open: false, width: null, folded: ['delegation.subagents'] })
    globalThis.localStorage.setItem('notrecode.context-column', '{"open":"yes"}')
    assert.deepStrictEqual(ContextColumnStore.read(), contextColumnDefault)
  })
})
