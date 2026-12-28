import { assert, describe, it } from '@effect/vitest'
import { defaultOperationRights } from '../src/policy.ts'

/** A member starts a thread from a health row exactly when a member may create one: the same right, no more. */
describe('health.startThread member right', () => {
  it('is granted where threads.create is granted', () => {
    assert.strictEqual(defaultOperationRights['health.startThread'], defaultOperationRights['threads.create'])
  })
})
