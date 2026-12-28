import { assert, describe, it } from '@effect/vitest'
import { healthStartThread } from '@notrecode/runtime-contracts/health'
import { threadsCreate } from '@notrecode/threads/contracts'

/**
 * `health.startThread` asks the way `threads.create` asks: it is a write the person asked for, and it declares no ask,
 * no person-only and no file change of its own. Its member right is checked in `plugins/members/test/health-start-rights.test.ts`.
 */
describe('health.startThread declaration', () => {
  it('declares what threads.create declares: no ask, no person-only, no file change', () => {
    assert.strictEqual(healthStartThread.asksAs, threadsCreate.asksAs)
    assert.strictEqual(healthStartThread.personOnly, threadsCreate.personOnly)
    assert.strictEqual(healthStartThread.changesFiles, threadsCreate.changesFiles)
    assert.isUndefined(healthStartThread.asksAs)
    assert.isUndefined(healthStartThread.personOnly)
    assert.isUndefined(healthStartThread.changesFiles)
  })

  it('says in its description that it runs only when the user asked', () => {
    assert.include(healthStartThread.description, 'Runs only when the user asked.')
  })
})
