import { assert, describe, it } from '@effect/vitest'
import { ReadinessText } from '../src/readiness.ts'

/** A subscription-only installation, as `models.recommend` answers it after an adopted login. */
const subscriptionOnly = {
  id: null,
  usable: true,
  fallback: false,
  answering: ['codex-default (codex) answers via the Codex CLI'],
}

/** Before the fix, `notre status` read `none — nothing answers yet` while `notre -p` answered (QA 2026-12-09, finding 3). */
describe('models.readiness names the subscription that answers', () => {
  it('the model row names the subscription, not "nothing answers yet"', () => {
    assert.strictEqual(ReadinessText.model(subscriptionOnly), 'codex-default (codex) answers via the Codex CLI')
    // The row keeps its own words when a model answers: the subscription is only the reason nothing is named.
    assert.strictEqual(ReadinessText.model({ ...subscriptionOnly, id: 'deepseek/deepseek-chat' }), 'deepseek/deepseek-chat')
    assert.strictEqual(ReadinessText.model({ id: null, usable: false, fallback: false, answering: [] }), 'none — nothing answers yet')
  })

  it('has no verdict once a subscription answers, and names the account command when nothing does', () => {
    assert.isNull(ReadinessText.verdict({ model: subscriptionOnly, blocking: 0 }))
    assert.strictEqual(
      ReadinessText.verdict({ model: { id: null, usable: false, fallback: false, answering: [] }, blocking: 0 }),
      'needs an account — nothing answers yet: run notre accounts adopt, or notre setup to add one',
    )
    // Setup finished and the chosen model has no account: the account is owed, never setup again (dogfood 2026-12-01).
    assert.include(
      ReadinessText.verdict({ model: { id: 'anthropic/x', usable: false, fallback: false, answering: [] }, blocking: 0 }) ?? '',
      'notre accounts adopt',
    )
    assert.strictEqual(
      ReadinessText.verdict({ model: { id: 'anthropic/x', usable: false, fallback: false, answering: [] }, blocking: 1 }),
      'needs setup — run notre setup to pick a model',
    )
  })
})
