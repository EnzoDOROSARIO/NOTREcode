import { assert, describe, it } from '@effect/vitest'
import { steerAlias, steerAsk, steerMinutes, steerRights, steerShare } from '../src/steer.ts'
import { Visibility } from '../src/visibility.ts'

/**
 * A team steer ask is membership's request, and the grant it produces is a time-boxed share. These pin the shape the
 * team plugin hands to `threads.request` / `threads.share`: the members plugin proves the rights and the deadline end
 * to end (`plugins/members/test/share-until.test.ts`), this pins that a team asks for exactly that.
 */
describe('a team steer ask', () => {
  it('is a members steer request, an hour by default and never more than a week', () => {
    assert.deepStrictEqual(steerAsk({ thread: 't-1' }), { thread: 't-1', kind: 'steer', minutes: 60 })
    assert.deepStrictEqual(steerAsk({ thread: 't-1', minutes: 5, note: 'ship the fix' }), {
      thread: 't-1',
      kind: 'steer',
      minutes: 5,
      note: 'ship the fix',
    })
    assert.strictEqual(steerAsk({ thread: 't-1', minutes: 30 * 24 * 60 }).minutes, steerMinutes.max, 'a week is the longest ask')
  })

  it('asks for the steerable preset: read, queue and steer, never approve', () => {
    assert.deepStrictEqual(steerRights, Visibility.rights('steerable'))
    assert.deepStrictEqual([...steerRights], ['read', 'queue', 'steer'])
    assert.notInclude([...steerRights], 'approve', 'approving a run stays the owner’s, whatever a teammate asks for')
  })

  it('becomes a share that ends, counted from the decision', () => {
    const now = 1_700_000_000_000
    assert.deepStrictEqual(steerShare({ participant: 'did:key:bob', now, minutes: 5 }), {
      with: 'did:key:bob',
      rights: ['read', 'queue', 'steer'],
      until: now + 5 * 60_000,
    })
    assert.strictEqual(
      steerShare({ participant: 'did:key:bob', now, minutes: 30 * 24 * 60 }).until,
      now + steerMinutes.max * 60_000,
      'a week is the longest a grant may stand',
    )
  })

  it('resolves every team steer call to a membership operation, with no steer table of its own', () => {
    assert.deepStrictEqual(steerAlias, {
      ask: 'threads.request',
      pending: 'threads.requests',
      decide: 'threads.decide',
      share: 'threads.share',
    })
  })
})
