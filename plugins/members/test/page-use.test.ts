import { assert, describe, it } from '@effect/vitest'
import { countRead, noUse, type PageRead } from '../src/page-use.ts'

const day = 24 * 60 * 60 * 1000
const start = 1_000_000
const read = (part: Partial<PageRead>): PageRead => ({ source: 'device', millis: 30, at: start, ...part })

describe('the use count of stored pages', () => {
  it('adds each read to its source, with its time and the bound it falls within', () => {
    const use = [read({}), read({ millis: 50 }), read({ millis: 5000 }), read({ source: 'server', millis: 10 })].reduce(countRead, noUse)
    assert.deepStrictEqual(use.device, { reads: 3, millis: 5080, within: [0, 2, 0, 0, 0, 0, 0, 1] })
    assert.deepStrictEqual(use.server, { reads: 1, millis: 10, within: [1, 0, 0, 0, 0, 0, 0, 0] })
    assert.strictEqual(use.since, start)
  })

  it('stops two weeks after the first read', () => {
    const first = countRead(noUse, read({}))
    assert.strictEqual(countRead(first, read({ at: start + 14 * day - 1 })).device.reads, 2)
    assert.strictEqual(countRead(first, read({ at: start + 14 * day })), first)
  })
})
