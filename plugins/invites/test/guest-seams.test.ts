import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { membersAdd, orgsCreate } from '@notrecode/members/contracts'
import { webGuestCode, webGuestDecide, webGuestRequests, webRedeem, webRequestStatus } from '@notrecode/web-auth/contracts'
import { Effect, Exit } from 'effect'
import { invitesApprove, invitesCode } from '../src/index.ts'
import { alice, as, createInvite, createThread, database, invitesKernel, open, root } from './harness.ts'

/**
 * web-auth's side of letting a guest in: deciding a waiting browser and minting an in-person code read who may share the
 * invitation's thread from members, like Share does. An agent has the rights of the person it acts for.
 */

const agentOf = (person: Invocation): Invocation => ({
  participant: { id: 'agent:helper', kind: 'agent', onBehalfOf: person.participant },
  scope: {},
  correlationId: `corr-agent-${person.participant.id}`,
})

/** One thread of `root`'s with a browser waiting on one invitation and another invitation nobody opened. */
const shared = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const thread = yield* createThread(kernel, root, 'Review')
    const named = yield* createInvite(kernel, root, { thread: thread.id, name: 'Ana' })
    const waiting = yield* Effect.flip(open(kernel, named.link))
    if (waiting._tag !== 'GuestWaiting') throw new Error(`expected GuestWaiting, got ${waiting._tag}`)
    const unopened = yield* createInvite(kernel, root, { thread: thread.id, name: 'Cy' })

    return { waiting, named: `guest:${named.invite.id}`, unopened: `guest:${unopened.invite.id}`, unopenedId: unopened.invite.id }
  })

const decide = (kernel: KernelShape, who: Invocation, input: typeof webGuestDecide.input.Type) =>
  Effect.exit(kernel.invoke(webGuestDecide, input).pipe(withInvocation(who)))

const code = (kernel: KernelShape, who: Invocation, prefix: string) => Effect.exit(kernel.invoke(webGuestCode, { prefix }).pipe(withInvocation(who)))

const stillWaiting = (kernel: KernelShape, prefix: string) =>
  kernel.invoke(webGuestRequests, { prefixes: [prefix] }).pipe(
    withInvocation(root),
    Effect.map(listed => listed.requests.length),
  )

/** `acme` exists, `mac` is a plain member and `ada` an admin: only `ada` may share `root`'s threads. */
const withOrg = (kernel: KernelShape) =>
  Effect.gen(function* () {
    yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
    yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'mac', role: 'member' }).pipe(withInvocation(root))
    yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'ada', role: 'admin' }).pipe(withInvocation(root))
  })

const mac = as('mac')
const ada = as('ada')

describe('web.guestDecide checks the right to share the thread', () => {
  it.effect('without an organization only the owner decides; anyone else changes nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* invitesKernel()
      const { waiting, named } = yield* shared(kernel)
      for (const who of [alice, agentOf(alice), as(`${named}:1`)])
        for (const decision of ['approve', 'deny'] as const)
          assert.isTrue(Exit.isFailure(yield* decide(kernel, who, { prefix: named, id: waiting.matchCode, decision })), `${who.participant.id} ${decision}`)
      assert.strictEqual(yield* stillWaiting(kernel, named), 1)
      assert.strictEqual((yield* kernel.invoke(webRequestStatus, { requestId: waiting.requestId }))._tag, 'Pending')

      assert.isTrue(Exit.isSuccess(yield* decide(kernel, root, { prefix: named, id: waiting.matchCode, decision: 'approve' })))
      assert.strictEqual((yield* kernel.invoke(webRequestStatus, { requestId: waiting.requestId }))._tag, 'Approved')
    }).pipe(Effect.provide(database)),
  )

  it.effect('in an organization a member who may not share is refused; an admin decides, directly and through Share', () =>
    Effect.gen(function* () {
      const kernel = yield* invitesKernel()
      yield* withOrg(kernel)
      const { waiting, named } = yield* shared(kernel)
      for (const who of [mac, agentOf(mac)])
        assert.isTrue(Exit.isFailure(yield* decide(kernel, who, { prefix: named, id: waiting.matchCode, decision: 'approve' })), who.participant.id)
      assert.strictEqual(yield* stillWaiting(kernel, named), 1)
      const approved = yield* kernel.invoke(invitesApprove, { code: waiting.matchCode }).pipe(withInvocation(ada))
      assert.strictEqual(approved.decision, 'approve')

      const second = yield* shared(kernel)
      assert.isTrue(Exit.isSuccess(yield* decide(kernel, ada, { prefix: second.named, id: second.waiting.matchCode, decision: 'deny' })))
    }).pipe(Effect.provide(database)),
  )
})

describe('web.guestCode checks the right to share the thread', () => {
  it.effect('without an organization only the owner gets a code, and a refused call leaves the earlier one working', () =>
    Effect.gen(function* () {
      const kernel = yield* invitesKernel()
      const { named, unopened, unopenedId } = yield* shared(kernel)
      const shown = yield* kernel.invoke(invitesCode, { id: unopenedId }).pipe(withInvocation(root))
      for (const who of [alice, agentOf(alice), as(`${named}:1`)]) assert.isTrue(Exit.isFailure(yield* code(kernel, who, unopened)), who.participant.id)
      const signedIn = yield* kernel.invoke(webRedeem, { code: shown.code, address: '203.0.113.9', userAgent: 'test-browser' })
      assert.strictEqual(signedIn.participant.id, `${unopened}:1`)
    }).pipe(Effect.provide(database)),
  )

  it.effect('in an organization a member who may not share gets none; an admin does, directly and through Share', () =>
    Effect.gen(function* () {
      const kernel = yield* invitesKernel()
      yield* withOrg(kernel)
      const { unopened, unopenedId } = yield* shared(kernel)
      for (const who of [mac, agentOf(mac)]) assert.isTrue(Exit.isFailure(yield* code(kernel, who, unopened)), who.participant.id)
      assert.isTrue(Exit.isSuccess(yield* code(kernel, ada, unopened)))
      yield* kernel.invoke(invitesCode, { id: unopenedId }).pipe(withInvocation(ada))
    }).pipe(Effect.provide(database)),
  )
})
