import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { Resolve } from '../src/resolve.ts'

/**
 * `Resolve.trailerOf` reads the trailer block Git appends to a description, not any line that happens to look like the
 * key: a commit whose body quotes `Notrecode-Thread: …` (a commit message about the trailer, a changelog entry) would
 * otherwise resolve to the thread it quotes instead of the thread that wrote it.
 */
describe('team trailer block', () => {
  it('a trailer quoted in the body is not the commit trailer; the footer is', () => {
    // The last paragraph is prose that happens to contain the key, not a trailer block.
    assert.isTrue(Option.isNone(Resolve.trailerOf('fix: x\n\nFor example:\nNotrecode-Thread: notre://k/thread/t9\nthen the bot reads it.\n')))
  })

  it('reads the last trailer of the block, ignoring a CRLF description and keeping continuation lines', () => {
    // Git keeps the last trailer, so two notrecode trailers resolve to the later one, whatever follows it.
    assert.strictEqual(
      Option.getOrNull(
        Resolve.trailerOf('fix: x\n\nbody\n\nNotrecode-Thread: notre://k/thread/t1\nNotrecode-Thread: notre://k/thread/t2\nSigned-off-by: A <a@x>\n\n'),
      ),
      'notre://k/thread/t2',
    )
    // `jj log -T description` and `git log --format=%B` both hand back CRLF on Windows.
    assert.strictEqual(Option.getOrNull(Resolve.trailerOf('fix: x\r\n\r\nbody\r\n\r\nNotrecode-Thread: notre://k/thread/t1\r\n')), 'notre://k/thread/t1')
    // A continuation line belongs to its trailer and does not end the block.
    assert.strictEqual(
      Option.getOrNull(Resolve.trailerOf('fix: x\n\nNotrecode-Thread: notre://k/thread/t1\nCo-authored-by: A\n  continued\n')),
      'notre://k/thread/t1',
    )
    // No blank line before the line: it is the subject, which no commit carries a trailer in.
    assert.isTrue(Option.isNone(Resolve.trailerOf('Notrecode-Thread: notre://k/thread/t1')))
  })
})
