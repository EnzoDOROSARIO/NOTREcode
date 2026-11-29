import { describe, expect, it } from 'vitest'
import { Effect } from 'effect'
import { bisectLanding } from '../landing.ts'

describe('batch landing', () => {
  it('isolates a culprit among six and preserves each verdict', async () => {
    const calls: string[][] = []
    const result = await Effect.runPromise(
      bisectLanding({
        members: ['a', 'b', 'c', 'd', 'e', 'f'],
        attempt: members =>
          Effect.sync(() => {
            calls.push([...members])
            return members.includes('d') ? 'failed' : 'pushed'
          }),
      }),
    )
    expect(result).toEqual([
      { member: 'a', verdict: 'pushed' },
      { member: 'b', verdict: 'pushed' },
      { member: 'c', verdict: 'pushed' },
      { member: 'd', verdict: 'failed' },
      { member: 'e', verdict: 'pushed' },
      { member: 'f', verdict: 'pushed' },
    ])
    expect(calls).toEqual([['a', 'b', 'c', 'd', 'e', 'f'], ['a', 'b', 'c'], ['d', 'e', 'f'], ['d'], ['e', 'f']])
  })
  it('does not attempt an empty batch', async () => {
    const calls: string[][] = []
    expect(
      await Effect.runPromise(
        bisectLanding({
          members: [],
          attempt: members =>
            Effect.sync(() => {
              calls.push([...members])
              return 'pushed'
            }),
        }),
      ),
    ).toEqual([])
    expect(calls).toEqual([])
  })
})
