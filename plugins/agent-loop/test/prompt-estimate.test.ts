import { assert, describe, it } from '@effect/vitest'
import type { ModelMessage, ToolSpec } from '@notrecode/models/contracts'
import { Conversation } from '../src/history.ts'

const spec = (index: number): ToolSpec => ({
  name: `tool_${index}`,
  description: `Does the ${index}th thing. `.repeat(4),
  parameters: { type: 'object', properties: { id: { type: 'string' } } },
})
const message = (index: number): ModelMessage => ({ role: 'user', content: `Message ${index} `.repeat(10) })

/** The estimate is `JSON.stringify(prompt).length / 4`: this is the definition it has to keep answering. */
const truth = (prompt: { readonly system: string; readonly messages: ReadonlyArray<ModelMessage>; readonly tools: ReadonlyArray<ToolSpec> }) =>
  Math.ceil(JSON.stringify(prompt).length / 4)

/**
 * `estimateTokens` measures tool specs once each, because a prompt's schemas are about two thirds of its bytes and a step
 * assembles one to three prompts (`verification/bench/perf-hunt/prompt-estimate.ts`: 178 -> 30 us per call at 290 tools). The
 * measured path must still answer the definition, including the framing cases a decomposition gets wrong.
 */
describe('prompt token estimate', () => {
  const system = 'You are an agent. '.repeat(20)

  it('answers exactly what serializing the whole prompt answers', () => {
    const cases: ReadonlyArray<{ readonly system: string; readonly messages: ReadonlyArray<ModelMessage>; readonly tools: ReadonlyArray<ToolSpec> }> = [
      { system, messages: [message(1), message(2)], tools: [spec(1), spec(2)] },
      { system, messages: [], tools: [spec(1)] },
      { system, messages: [message(1)], tools: [] },
      { system: '', messages: [], tools: [] },
      // One spec object shared twice: `tools.ts` hands the same object to every step, so this is the real shape.
      { system, messages: [message(1)], tools: [spec(1), spec(1)] },
    ]
    for (const prompt of cases)
      assert.strictEqual(Conversation.estimateTokens(prompt), truth(prompt), `${prompt.tools.length} tools, ${prompt.messages.length} messages`)
  })

  it('keeps the answer when a spec it already measured comes back with different content', () => {
    // A spec object is immutable once built; the WeakMap keys on identity, so a fresh object is measured again.
    const first = spec(1)
    const prompt = { system, messages: [message(1)], tools: [first] }
    assert.strictEqual(Conversation.estimateTokens(prompt), truth(prompt))
    const changed = { ...first, description: 'A different description entirely.' }
    const after = { system, messages: [message(1)], tools: [changed] }
    assert.strictEqual(Conversation.estimateTokens(after), truth(after))
    assert.notStrictEqual(Conversation.estimateTokens(after), Conversation.estimateTokens(prompt))
  })
})
