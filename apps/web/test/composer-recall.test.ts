import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { type ComposerRecall, PromptRecall, type RecallStep } from '@notrecode/threads/web/composer-recall'

/**
 * ↑ in an empty message box recalls the thread's own earlier messages, as DSH's rich composer, a shell and Claude Code
 * do: newest first, each text once; ↓ walks back to the empty draft, Escape leaves at once, editing ends the recall.
 */

const sent = (seq: number, text: string, kind: 'human' | 'agent' = 'human'): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text }],
  author: { id: kind === 'human' ? 'alice' : 'assistant', kind, installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const messages = [sent(1, 'first'), sent(2, 'an answer', 'agent'), sent(3, 'look at @file:src/a.ts'), sent(4, 'first'), sent(5, 'last')]

interface Box {
  readonly draft: string
  readonly recall: ComposerRecall
}

const press = (box: Box, step: RecallStep): Box => PromptRecall.step({ ...box, step, prompts: PromptRecall.prompts(messages) }) ?? box

describe('composer recall', () => {
  it('lists the person’s messages newest first, each text once, mentions kept as their tokens', () => {
    assert.deepStrictEqual(PromptRecall.prompts(messages), ['last', 'first', 'look at @file:src/a.ts'])
  })

  it('↑ walks back from an empty draft, ↓ walks forward and past the newest back to the empty draft', () => {
    const empty: Box = { draft: '', recall: null }
    const once = press(empty, 'older')
    assert.strictEqual(once.draft, 'last')
    const twice = press(once, 'older')
    assert.strictEqual(twice.draft, 'first')
    const thrice = press(twice, 'older')
    assert.strictEqual(thrice.draft, 'look at @file:src/a.ts')
    assert.strictEqual(press(thrice, 'older').draft, thrice.draft, 'the oldest stays')
    assert.strictEqual(press(thrice, 'newer').draft, 'first')
    const back = press(press(once, 'newer'), 'newer')
    assert.deepStrictEqual(press(once, 'newer'), { draft: '', recall: null })
    assert.deepStrictEqual(back, { draft: '', recall: null })
  })

  it('Escape leaves the recall for the empty draft; a draft of the person’s own is never replaced', () => {
    assert.deepStrictEqual(press(press(press({ draft: '', recall: null }, 'older'), 'older'), 'leave'), { draft: '', recall: null })
    assert.isNull(PromptRecall.step({ draft: 'typing', recall: null, step: 'older', prompts: PromptRecall.prompts(messages) }))
    assert.isNull(PromptRecall.step({ draft: '', recall: null, step: 'newer', prompts: PromptRecall.prompts(messages) }))
    assert.isNull(PromptRecall.step({ draft: '', recall: null, step: 'older', prompts: [] }), 'nothing sent yet')
  })

  it('editing the recalled text ends the recall: the arrows are the caret’s again', () => {
    const recalled = press({ draft: '', recall: null }, 'older')
    assert.isNull(PromptRecall.step({ draft: `${recalled.draft}!`, recall: recalled.recall, step: 'older', prompts: PromptRecall.prompts(messages) }))
    assert.isNull(PromptRecall.step({ draft: `${recalled.draft}!`, recall: recalled.recall, step: 'leave', prompts: PromptRecall.prompts(messages) }))
  })
})
