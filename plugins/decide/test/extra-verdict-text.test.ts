import { assert, describe, it } from '@effect/vitest'
import { readVerdict } from '../src/index.ts'

/**
 * The judge protocol is one JSON object and nothing else. Text the model wrapped around that object is not a verdict:
 * a reader that hunts for the first `{` and the last `}` turns a chatty or fenced answer into a pass.
 */
describe('readVerdict takes the whole answer', () => {
  it('refuses prose or a Markdown fence around a verdict object', () => {
    assert.deepInclude(readVerdict('Verdict: {"verdict":"pass"}'), { _tag: 'Unreadable' })
    assert.deepInclude(readVerdict('```json\n{"verdict":"pass"}\n```'), { _tag: 'Unreadable' })
  })

  it('reads a lone object with surrounding whitespace, braces in the reason included', () => {
    assert.deepInclude(readVerdict('\n  {"verdict":"fail","reason":"missing {x} in output"}  \n'), {
      _tag: 'Verdict',
      verdict: 'fail',
      reason: 'missing {x} in output',
    })
  })
})
