import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { Resolve } from '../src/resolve.ts'

/**
 * `Resolve.trailerOf` reads the trailer block Git appends to a description, not any line that happens to look like the
 * key: a commit whose body quotes `Maocode-Thread: …` (a commit message about the trailer, a changelog entry) would
 * otherwise resolve to the thread it quotes instead of the thread that wrote it.
 */
describe('team trailer block', () => {
  it('a trailer quoted in the body is not the commit trailer; the footer is', () => {
    // The last paragraph is prose that happens to contain the key, not a trailer block.
    assert.isTrue(Option.isNone(Resolve.trailerOf('fix: x\n\nFor example:\nMaocode-Thread: mao://k/thread/t9\nthen the bot reads it.\n')))
  })
})
