import { assert, describe, it } from '@effect/vitest'
import { makeMasker } from '../src/mask.ts'

const feed = (chunks: ReadonlyArray<string>, values: ReadonlyArray<{ readonly name: string; readonly value: string }>) => {
  const masker = makeMasker(values)
  return chunks.map(chunk => masker.push(chunk)).join('') + masker.flush()
}

describe('output masking', () => {
  it('replaces a known value with its name', () => {
    assert.strictEqual(feed(['token=s3cr3t-value done'], [{ name: 'API', value: 's3cr3t-value' }]), 'token=[redacted:API] done')
  })

  it('masks a value split across chunks, so no prefix and suffix pair leaks', () => {
    const out = feed(['a s3c', 'r3t-va', 'lue b'], [{ name: 'API', value: 's3cr3t-value' }])
    assert.strictEqual(out, 'a [redacted:API] b')
    assert.notInclude(out, 's3c')
  })

  it('masks every value, the longest first when one contains another', () => {
    const out = feed(
      ['x abcdef y abcd z'],
      [
        { name: 'SHORT', value: 'abcd' },
        { name: 'LONG', value: 'abcdef' },
      ],
    )
    assert.strictEqual(out, 'x [redacted:LONG] y [redacted:SHORT] z')
  })

  it('passes text through untouched when no value is known, and flushes what it held back', () => {
    const masker = makeMasker([{ name: 'API', value: 'zzzzzz' }])
    assert.strictEqual(masker.push('ends with zz'), 'ends with ')
    assert.strictEqual(masker.flush(), 'zz')
    assert.strictEqual(feed(['plain'], []), 'plain')
  })
})
