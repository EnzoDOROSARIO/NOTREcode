// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { contextColumnDefault, foldedCard, readContextColumn } from '../src/web/shell/context-column-state.ts'

/** The context column's fold and its folded cards, kept per browser (owner round 39: "remembered"). */
describe('the context column on this device', () => {
  it('folds and opens one card at a time, keeping the others', () => {
    const one = foldedCard(contextColumnDefault, { card: 'host-open.where', folded: true })
    const two = foldedCard(one, { card: 'agent-plan.plan', folded: true })
    assert.deepStrictEqual(two.folded, ['host-open.where', 'agent-plan.plan'])
    assert.deepStrictEqual(foldedCard(two, { card: 'host-open.where', folded: false }).folded, ['agent-plan.plan'])
    assert.deepStrictEqual(foldedCard(two, { card: 'agent-plan.plan', folded: true }).folded, ['host-open.where', 'agent-plan.plan'], 'folding twice keeps one')
  })

  it('reads what this browser kept, and the default for nothing or a value that is not ours', () => {
    globalThis.localStorage.removeItem('notrecode.context-column')
    assert.deepStrictEqual(readContextColumn(), contextColumnDefault)
    globalThis.localStorage.setItem('notrecode.context-column', JSON.stringify({ open: false, folded: ['delegation.subagents'] }))
    assert.deepStrictEqual(readContextColumn(), { open: false, folded: ['delegation.subagents'] })
    globalThis.localStorage.setItem('notrecode.context-column', '{"open":"yes"}')
    assert.deepStrictEqual(readContextColumn(), contextColumnDefault)
  })
})
