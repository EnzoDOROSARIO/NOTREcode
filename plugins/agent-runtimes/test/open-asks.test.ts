import { assert, describe, it } from '@effect/vitest'
import { makeOpenAsks } from '../src/keeper/open-asks.ts'

const ask = (id: string) => JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool' } })
const answer = (id: string) => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id } })

describe('what a warm CLI waits on', () => {
  it('is every ask nobody answered: one answer of two leaves the CLI waiting', () => {
    const asks = makeOpenAsks()
    assert.isFalse(asks.waiting())
    asks.printed(ask('a'), 1, 100)
    asks.printed(ask('b'), 2, 200)
    asks.written(`${JSON.stringify({ type: 'user' })}\n${answer('a')}\n`)
    assert.isTrue(asks.waiting())
    asks.written(`${answer('b')}\n`)
    assert.isFalse(asks.waiting())
  })

  it('ends when the CLI takes the ask back or ends its turn', () => {
    const asks = makeOpenAsks()
    asks.printed(ask('a'), 3, 300)
    asks.printed(JSON.stringify({ type: 'control_cancel_request', request_id: 'a' }), 4, 400)
    assert.isFalse(asks.waiting())
    asks.printed(ask('b'), 5, 500)
    asks.printed(JSON.stringify({ type: 'result', subtype: 'success' }), 6, 600)
    assert.isFalse(asks.waiting())
  })

  it("is not moved by a server's own request, by its answer, or by a line that is no frame", () => {
    const asks = makeOpenAsks()
    asks.written(`${ask('interrupt-1')}\n`)
    asks.printed(answer('interrupt-1'), 7, 700)
    asks.printed('not json', 8, 800)
    assert.isFalse(asks.waiting())
    asks.printed(ask('a'), 9, 900)
    asks.written(answer('interrupt-1'))
    assert.isTrue(asks.waiting())
  })

  it('tells when it last asked, not when it last printed', () => {
    const asks = makeOpenAsks()
    asks.printed(ask('a'), 1, 100)
    asks.printed(ask('b'), 2, 200)
    asks.printed('not json', 3, 300)
    assert.strictEqual(asks.askedAt(), 200)
  })

  it('is listed with its line, so a turn that attaches later can ask for it', () => {
    const asks = makeOpenAsks()
    asks.printed(ask('a'), 7, 700)
    asks.printed(ask('b'), 9, 900)
    asks.written(answer('a'))
    assert.deepStrictEqual(asks.list(), [{ seq: 9, text: ask('b') }])
  })
})
