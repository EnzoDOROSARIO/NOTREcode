import { assert, describe, it } from '@effect/vitest'
import { callsOf, onFrames, replySizes } from '../src/page-calls.ts'

describe('callsOf', () => {
  it('gives each call of a joined message the text it has alone, and any other message as it is', () => {
    const read = '{"_tag":"Invoke","id":"r1","operation":"threads.facts","input":{"ids":["a"]}}'
    const feed = '{"_tag":"Stream","id":"s2","operation":"inbox.watch","input":{},"credit":64}'
    assert.deepStrictEqual(callsOf(`{"_tag":"Joined","id":"j1","calls":[${read},${feed}]}`), [read, feed])
    assert.deepStrictEqual(callsOf(read), [read])
    assert.deepStrictEqual(callsOf('not a frame'), ['not a frame'])
  })
})

describe('onFrames', () => {
  it('counts UTF-8 bytes separately for each selected reply in a joined message, even when another socket reuses its id', () => {
    const first = replySizes(operation => operation.startsWith('config.'))
    const second = replySizes(() => true)
    const call = { id: 'r1', operation: 'config.values', input: '{}', at: 1 }
    const later = { ...call, at: 2 }
    first.sent(call)
    first.sent({ ...call, id: 'r2', operation: 'agents.list' })
    second.sent(later)
    const result = '{"_tag":"Result","id":"r1","output":{"title":"été"}}'
    const unchanged = '{"_tag":"NotModified","id":"r1","etag":"abc"}'
    let deliver: (message: string) => void = () => undefined
    onFrames({ onMessage: listen => void (deliver = listen) }, first.answered)
    deliver(`{"_tag":"Result","id":"r2","output":[]}\n${result}`)
    second.answered(unchanged)
    assert.deepStrictEqual(first.received, [{ call, kind: 'Result', bytes: result.length + 2 }])
    assert.deepStrictEqual(second.received, [{ call: later, kind: 'NotModified', bytes: unchanged.length }])
  })

  it('hands over each frame of a server message on its own, in order', () => {
    let deliver: (message: string) => void = () => undefined
    const heard: Array<string> = []
    onFrames({ onMessage: listen => void (deliver = listen) }, frame => void heard.push(frame))
    deliver('{"_tag":"Element","id":"s2"}\n{"_tag":"Result","id":"r1"}')
    deliver('{"_tag":"Complete","id":"s2"}')
    assert.deepStrictEqual(heard, ['{"_tag":"Element","id":"s2"}', '{"_tag":"Result","id":"r1"}', '{"_tag":"Complete","id":"s2"}'])
  })
})
