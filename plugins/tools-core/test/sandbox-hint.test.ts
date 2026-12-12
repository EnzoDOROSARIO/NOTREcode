import { assert, describe, it } from '@effect/vitest'
import { memoryCapHint } from '../src/sandbox.ts'

/**
 * The memory-cap hint is one line appended to a killed command's stderr, and its code spans are commands a person
 * copies: `notre config set tools.sandbox '<json>'` parses the value it is given. A sentence's full stop inside the span
 * travels with the copy and makes the JSON invalid, so the span ends at the command and the sentence ends after it.
 */
const spansOf = (hint: string) => [...hint.matchAll(/`([^`]+)`/gu)].map(match => match[1] ?? '')

/**
 * The value the shell passes when the span is pasted: everything from the opening quote on, with the quotes removed —
 * the shell joins `'…'` and whatever follows it into one word, so a full stop after the closing quote joins the JSON.
 */
const valueOf = (command: string) => command.slice(command.indexOf("'") + 1).replaceAll("'", '')

const parsed = (json: string | undefined) => {
  try {
    return JSON.parse(json ?? '')
  } catch {
    return undefined
  }
}

describe('memory-cap hint', () => {
  it("ends its code spans at the command, never at the sentence's full stop", () => {
    const hint = memoryCapHint(64)
    assert.include(hint, 'killed: memory cap 64 MB')
    for (const span of spansOf(hint)) assert.isFalse(span.endsWith('.'), `the span ends at the command: ${span}`)
    assert.isTrue(hint.endsWith('`.'), 'the sentence keeps its full stop, outside the span')
  })

  it('quotes the drop-cap command as the JSON `notre config set` accepts', () => {
    const hint = memoryCapHint(64)
    const drop = spansOf(hint).find(span => span.startsWith('notre config set tools.sandbox') && !span.includes('<n>'))
    assert.isDefined(drop, 'the hint names the command that drops the cap')
    assert.deepStrictEqual(parsed(valueOf(drop ?? '')), { mode: 'enforce' })
  })
})
