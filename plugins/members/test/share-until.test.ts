import { assert, describe, it } from '@effect/vitest'
import { type InvokeError } from '@notrecode/kernel/errors'
import { withInvocation } from '@notrecode/kernel/invocation'
import { messagesWatch } from '@notrecode/threads/contracts'
import { Effect, Exit } from 'effect'
import { TestClock } from 'effect/testing'
import {
  type MembersFailure,
  membersAdd,
  threadsDecide,
  threadsRequest,
  threadsRequests,
  orgsCreate,
  threadsAccess,
  threadsShare,
  threadsUnshare,
} from '../src/contracts.ts'
import { alice, bob, carol, createThread, database, dave, membersKernel, open, root, send } from './harness.ts'

const minute = 60_000
const start = 1_700_000_000_000

/** `root` owns `acme`: alice and carol are members, dave reads; bob is not a member, so a share decides everything he may do. */
const acme = Effect.gen(function* () {
  const kernel = yield* membersKernel()
  yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'carol', role: 'member' }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'dave', role: 'viewer' }).pipe(withInvocation(root))

  return kernel
})

const reasonOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) return assert.fail('expected a refusal')
  return JSON.stringify(exit.cause)
}

/** A membership refusal's reason, or the kernel error's tag when the refusal is another one. */
const why = (error: MembersFailure | InvokeError) => (error._tag === 'MembersFailure' ? error.reason : error._tag)

describe('a share with a deadline', () => {
  it.effect('grants its rights until the deadline, then refuses the caller and ends its live streams', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const kernel = yield* acme
      const thread = yield* createThread(kernel, alice)
      yield* send(kernel, thread.id, alice, 'plan')

      const until = start + 5 * minute
      const shared = yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read', 'queue'], until }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        shared.grants.map(grant => [grant.participant, grant.rights, grant.until]),
        [['bob', ['read', 'queue'], until]],
        'the share carries the deadline it was granted with',
      )

      const watch = yield* open(kernel.stream(messagesWatch, { thread: thread.id }), bob)
      assert.strictEqual((yield* watch.take)._tag, 'Snapshot', 'the time-boxed grant lets bob watch')
      yield* send(kernel, thread.id, bob, 'while it lasts')
      // The message bob just sent is on the watch too: take it, so the next element is the refusal the deadline brings.
      assert.notStrictEqual((yield* watch.take)._tag, 'Snapshot')

      // The deadline passes with no call and no traffic: the clock alone ends the share.
      yield* TestClock.setTime(until + minute)

      assert.include(reasonOf(yield* Effect.exit(watch.take)), 'bob is not a member of organization acme')
      const refused = yield* Effect.exit(send(kernel, thread.id, bob, 'too late'))
      assert.isTrue(Exit.isFailure(refused), 'an expired share queues nothing')
      assert.include(reasonOf(refused), 'bob is not a member of organization acme')
      assert.isTrue(Exit.isFailure(yield* Effect.exit(kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob)))))
      const access = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(alice))
      assert.deepStrictEqual(access.grants, [], 'an expired share is gone, not merely ignored')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('is refused when it ends in the past or more than seven days ahead, and a share without it clears the deadline', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const kernel = yield* acme
      const thread = yield* createThread(kernel, alice)
      const share = (input: { readonly with?: string; readonly until?: number }) =>
        kernel.invoke(threadsShare, { thread: thread.id, rights: ['read', 'queue'], ...input }).pipe(withInvocation(alice))

      const past = yield* Effect.flip(share({ with: 'bob', until: start - minute }))
      assert.strictEqual(why(past), 'invalid')
      assert.include(past.hint, 'later than now')
      const far = yield* Effect.flip(share({ with: 'bob', until: start + 8 * 24 * 60 * minute }))
      assert.strictEqual(why(far), 'invalid')
      assert.include(far.hint, 'seven days')
      const nowhere = yield* Effect.flip(share({ until: start + minute }))
      assert.strictEqual(why(nowhere), 'invalid', 'a deadline belongs to a share with someone')

      const until = start + 5 * minute
      yield* share({ with: 'bob', until })
      yield* kernel.invoke(threadsUnshare, { thread: thread.id, with: 'bob' }).pipe(withInvocation(alice))
      yield* share({ with: 'bob' })
      yield* TestClock.setTime(until + minute)
      const access = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        access.grants.map(grant => grant.rights),
        [['read', 'queue']],
        'sharing again without a deadline clears the one the earlier share carried',
      )
      yield* send(kernel, thread.id, bob, 'still here')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a steer request is decided by the thread’s manager into a time-boxed share', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const kernel = yield* acme
      const thread = yield* createThread(kernel, alice)

      const asked = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'steer', minutes: 5, note: 'ship the fix' }).pipe(withInvocation(bob))
      assert.deepInclude(asked, { thread: thread.id, kind: 'steer', minutes: 5, status: 'pending', createdBy: 'bob', decidedBy: null })

      assert.deepStrictEqual(
        (yield* kernel.invoke(threadsRequests, { thread: thread.id }).pipe(withInvocation(carol))).requests.map(request => request.id),
        [],
        'a member who neither manages the thread nor asked sees nothing',
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(threadsRequests, { thread: thread.id }).pipe(withInvocation(alice))).requests.map(request => request.id),
        [asked.id],
        'the thread’s creator decides',
      )

      const byCarol = yield* Effect.flip(kernel.invoke(threadsDecide, { request: asked.id, allow: true }).pipe(withInvocation(carol)))
      assert.strictEqual(why(byCarol), 'forbidden')

      const decided = yield* kernel.invoke(threadsDecide, { request: asked.id, allow: true }).pipe(withInvocation(alice))
      assert.deepInclude(decided, { status: 'allowed', decidedBy: 'alice', until: start + 5 * minute })
      yield* send(kernel, thread.id, bob, 'steering')
      assert.deepStrictEqual(
        (yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))).grants.map(grant => grant.rights),
        [['read', 'queue', 'steer']],
        'allowing a steer request grants the queue too, for the minutes it asked for',
      )

      yield* TestClock.setTime(start + 5 * minute + minute)
      assert.isTrue(Exit.isFailure(yield* Effect.exit(send(kernel, thread.id, bob, 'past the deadline'))), 'the share the decision issued is time-boxed')

      const again = yield* Effect.flip(kernel.invoke(threadsDecide, { request: asked.id, allow: false }).pipe(withInvocation(alice)))
      assert.strictEqual(why(again), 'conflict', 'a request is decided once')
      const denied = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'steer' }).pipe(withInvocation(dave))
      assert.strictEqual(denied.minutes, 60, 'a steer request without minutes asks for an hour')
      assert.strictEqual((yield* kernel.invoke(threadsDecide, { request: denied.id, allow: false }).pipe(withInvocation(alice))).status, 'denied')
      const byCreator = yield* Effect.flip(kernel.invoke(threadsRequest, { thread: thread.id, kind: 'steer' }).pipe(withInvocation(alice)))
      assert.strictEqual(why(byCreator), 'invalid', 'someone who steers there already has nothing to ask for')
      assert.include(byCreator.hint, 'already')
    }).pipe(Effect.provide(database)),
  )
})
