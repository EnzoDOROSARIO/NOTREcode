import { assert, describe, it } from '@effect/vitest'
import { makePrepareCalls } from '../src/ui/prepare-calls.ts'

/** The page asks a `prepares` operation once on approach, never twice at once, and again only after a minute. */
describe('code block prepare calls', () => {
  const minute = 60_000

  it('asks each distinct operation once, never while its call is under way, and again once the minute passed', () => {
    const calls = makePrepareCalls()

    assert.deepStrictEqual(calls.due(['processes.prepare', 'processes.prepare', 'demo.other'], 0), ['processes.prepare', 'demo.other'])
    assert.deepStrictEqual(calls.due(['processes.prepare'], 1_000), [], 'a call is still under way')
    assert.deepStrictEqual(calls.due(['processes.prepare'], minute), [], 'a call is still under way after a minute')
    calls.ended('processes.prepare')
    calls.ended('demo.other')
    assert.deepStrictEqual(calls.due(['processes.prepare'], minute - 1), [], 'inside the minute')
    assert.deepStrictEqual(calls.due(['processes.prepare'], minute), ['processes.prepare'], 'the minute passed')
  })
})
