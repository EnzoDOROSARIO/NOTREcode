import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { WorkflowRunInput } from '../src/contracts.ts'

/**
 * How many steps of one layer a workflow runs at once is a choice, not a ceiling the contract hard-codes: a call may ask
 * for up to 32, and the workflows concurrency setting (default 4) answers when it asks for nothing. Spend is the budgets
 * plugin's to limit.
 */
describe('workflows.run input', () => {
  const steps = [{ id: 'a', prompt: 'Do a' }]
  const decodes = (concurrency: number) => Schema.decodeUnknownExit(WorkflowRunInput)({ steps, concurrency })._tag === 'Success'

  it('accepts up to 32 steps at once and refuses more', () => {
    assert.isTrue(decodes(16))
    assert.isTrue(decodes(32))
    assert.isFalse(decodes(33))
    assert.isFalse(decodes(0))
  })
})
