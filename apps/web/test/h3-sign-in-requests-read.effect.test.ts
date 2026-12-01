// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { AccessRequest } from '@maocode/web-app/contracts'
import { Effect } from 'effect'
import { AccessMessage, AccessRequestsNoDeps, Approve, Load } from '../src/web/views/islands/access-component.ts'

/**
 * Sign-in requests says what it knows (`apps/web/src/web/views/islands/access-component.ts`): the list is read every two
 * seconds, and the panel used to draw "Nobody is waiting to sign in." both while the first read ran and after a read was
 * refused. It now carries the read it is on (`read`), so a reading panel says it is reading, a refused one shows only
 * the alert, and a read that lands while the owner presses Approve or Deny keeps the pressed row's buttons off.
 */

/** One waiting request, as `web.accessRequests` lists it: the owner's handle, the two words and when it stops waiting. */
const request = (id: string): AccessRequest => ({
  id,
  name: null,
  userAgent: null,
  address: null,
  host: 'mao.local',
  matchCode: 'blue otter',
  createdAt: 1_760_000_000_000,
  expiresAt: 1_760_000_300_000,
})

const loaded = (requests: ReadonlyArray<AccessRequest>) => AccessMessage.Loaded({ requests: [...requests] })

/** The approve button of the row for `id`: the one a poll must not re-enable while its own decision runs. */
const approveIn = (id: string) => Locator.inside(Locator.attr('data-access-request', id), Locator.attr('data-access-action', 'approve'))

describe('Sign-in requests read truth', () => {
  it.effect('a read in flight says it is reading, never that nobody waits', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccessRequestsNoDeps, {})
      // No answer yet: the panel is on its first read.
      s.expect(Locator.text('Nobody is waiting to sign in.'))
        .toBeAbsent()
        .expect(Locator.attr('data-access-reading'))
        .toExist()
        .expect(HtmlLocator.role('alert'))
        .toBeAbsent()
      // Settling the read makes the record whole: an empty answer is the only one that claims nobody waits.
      s.resolve(Load, loaded([])).expect(Locator.text('Nobody is waiting to sign in.')).toExist()
    }),
  )

  it.effect('a refused first read shows the alert and no empty claim', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccessRequestsNoDeps, {})
      s.resolve(Load, AccessMessage.ListFailed({ message: 'OperationDenied: web.accessRequests' }))
        .expect(Locator.text('Nobody is waiting to sign in.'))
        .toBeAbsent()
        .expect(HtmlLocator.role('alert'))
        .toExist()
        .expect(Locator.attr('data-access-reading'))
        .toBeAbsent()
    }),
  )

  it.effect('a poll during a decision keeps the pressed row busy', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccessRequestsNoDeps, {})
      s.resolve(Load, loaded([request('r1')]))
        .click(approveIn('r1'))
        .expectHas(Approve.make({ id: 'r1' }))
        .keepPending(Approve)
      // The two-second poll lands while Approve still runs: the row's buttons stay off.
      s.subscription('access-requests:"waiting"', loaded([request('r1')]))
        .expect(approveIn('r1'))
        .toHaveAttribute('disabled', '')
      // Settle the decision so the record is whole; its failure is the alert, not a new read.
      s.resolve(Approve, AccessMessage.Failed({ message: 'OperationDenied: web.approveAccess' }))
    }),
  )
})
