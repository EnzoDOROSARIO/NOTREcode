// @vitest-environment happy-dom
import { Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Recap } from '@maocode/catch-up/contracts'
import { BarMessage, CatchUpBarNoDeps, ReadRecap, recapFacts, RememberDismissed } from '@maocode/catch-up/ui/bar'
import { Effect } from 'effect'

/**
 * The catch-up row: it keeps what it read while the server is away, stays hidden once dismissed for that place, and
 * comes back for a newer place.
 */

const recap = (overrides: Partial<Recap> = {}): Recap => ({
  threadId: 't1',
  after: 3,
  messages: 4,
  turns: 2,
  toolCalls: 1,
  changedFiles: [],
  status: 'done',
  lastAnswer: 'All done.',
  since: 1_000,
  complete: true,
  ...overrides,
})

const landed = (after: number) => BarMessage.Reported({ report: { _tag: 'Landed', seq: after } })

describe('the catch-up row', () => {
  it.effect('a recap that cannot be read again (the server restarting) keeps the row it drew', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CatchUpBarNoDeps, {})
      s.send(landed(3)).expectExact(ReadRecap.make({ after: 3 }))
      s.resolve(ReadRecap, BarMessage.GotRecap({ recap: recap(), dismissed: false }))
      s.send(BarMessage.Reported({ report: { _tag: 'Grew' } })).expectExact(ReadRecap.make({ after: 3 }))
      s.resolve(ReadRecap, BarMessage.RecapFailed({ message: 'TransportError: socket closed' }))
      assert.strictEqual(s.model.recap?.lastAnswer, 'All done.')
    }),
  )

  it.effect('× is remembered for that place: a remounted row stays away, a newer place shows again', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CatchUpBarNoDeps, {})
      s.send(landed(3))
      s.resolve(ReadRecap, BarMessage.GotRecap({ recap: recap(), dismissed: false }))
      s.send(BarMessage.Dismissed()).expectExact(RememberDismissed.make({ after: 3 }))
      s.resolve(RememberDismissed, BarMessage.Remembered())
      assert.isTrue(s.model.dismissed)
      const again = yield* Story.make(CatchUpBarNoDeps, {})
      again.send(landed(3))
      again.resolve(ReadRecap, BarMessage.GotRecap({ recap: recap(), dismissed: true }))
      assert.isTrue(again.model.dismissed, 'the same place stays dismissed')
      again.send(landed(9))
      again.resolve(ReadRecap, BarMessage.GotRecap({ recap: recap({ after: 9 }), dismissed: false }))
      assert.isFalse(again.model.dismissed, 'a newer place shows the row again')
    }),
  )

  it('counts past the pages read are a floor', () => {
    assert.deepStrictEqual(recapFacts(recap({ complete: false, turns: 1 })), ['1+ turns', '1+ tool calls'])
  })
})
