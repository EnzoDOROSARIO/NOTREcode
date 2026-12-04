import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { ModelId, providerOf } from '../src/contracts.ts'

const accepts = Schema.is(ModelId)

describe('ModelId', () => {
  it('takes a provider with "_", as DSH names its account routes (claude_work_<id>/claude-opus-5-5)', () => {
    for (const id of ['claude_work_51c00034cc344e32b40449e27f2be4d9/claude-opus-5-5', 'opencode-go_mathias/deepseek-v4.1-flash', 'anthropic/claude-opus-4'])
      assert.isTrue(accepts(id), id)
    assert.strictEqual(providerOf('claude_work_51c00034cc344e32b40449e27f2be4d9/claude-opus-5-5'), 'claude_work_51c00034cc344e32b40449e27f2be4d9')
  })

  it('still refuses a provider that starts with "_" or "-", has upper case, or is missing', () => {
    for (const id of ['_work/x', '-work/x', 'Claude_work/x', '/x', 'anthropic']) assert.isFalse(accepts(id), id)
  })
})
