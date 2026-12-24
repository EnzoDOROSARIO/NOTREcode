import { assert, describe, it } from '@effect/vitest'
import { callsOf } from '../src/page-calls.ts'

describe('callsOf', () => {
  it('gives each call of a joined message the text it has alone, and any other message as it is', () => {
    const read = '{"_tag":"Invoke","id":"r1","operation":"threads.facts","input":{"ids":["a"]}}'
    const feed = '{"_tag":"Stream","id":"s2","operation":"inbox.watch","input":{},"credit":64}'
    assert.deepStrictEqual(callsOf(`{"_tag":"Joined","id":"j1","calls":[${read},${feed}]}`), [read, feed])
    assert.deepStrictEqual(callsOf(read), [read])
    assert.deepStrictEqual(callsOf('not a frame'), ['not a frame'])
  })
})
