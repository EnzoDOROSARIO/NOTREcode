import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { runsPlugin } from '@notrecode/runs'
import { NotificationAudienceUnsupported, NotificationKinds, notifyPublish, type RouteRequest } from '@notrecode/runtime-contracts/notifications'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Schema } from 'effect'
import type { AudienceResolver } from '../src/center/storage-contract.ts'
import { makeInboxPlugin } from '../src/index.ts'
import { human } from '@notrecode/kernel-test/invocation'
import { alice, aliceRef, approve, bob, bobRef, createThread, database, fixtureKinds, listInbox, startRun, takeUntil, watchInbox } from './harness.ts'

const kind = NotificationKinds.define({
  id: 'fixture.thread',
  title: 'A test notification',
  version: 1,
  producer: 'fixture',
  severity: 'ready',
  payload: Schema.String,
})

const event = (audience: RouteRequest['audience'], eventId = 'one') =>
  ({
    schemaVersion: 1,
    eventId,
    producer: kind.producer,
    kind: kind.id,
    kindVersion: kind.version,
    severity: kind.severity,
    occurredAt: 1,
    audience,
    subject: { kind: 'fixture', id: 'ask' },
    title: 'A thread happened',
    body: 'detail',
    payload: 'safe',
    actions: [],
    groupKey: 'fixture',
    dedupeKey: eventId,
  }) satisfies typeof notifyPublish.input.Type

/** The neutral routing contract's question, answered by a resolver the router and the center both accept. */
const request = (audience: RouteRequest['audience']): RouteRequest => ({
  audience,
  kind: kind.id,
  severity: kind.severity,
  subject: { kind: 'fixture', id: 'ask' },
})

const threadAudience: AudienceResolver = ({ request: asked }) =>
  asked.audience._tag === 'Thread'
    ? Effect.succeed([
        { id: 'alice', kind: 'human', installation: null },
        { id: 'bob', kind: 'human', installation: null },
      ])
    : Effect.fail(
        new NotificationAudienceUnsupported({
          audience: asked.audience._tag,
          message: 'the fixture only resolves a Thread audience',
          hint: 'Send a Thread audience here; the fixture names alice and bob.',
        }),
      )

const boot = (resolveAudience: AudienceResolver) =>
  makeKernelWithBus([threadsPlugin, runsPlugin(), makeInboxPlugin({ notificationKinds: [{ kind, owner: aliceRef }], resolveAudience })])

describe('the center takes the routing contract’s audience resolver', () => {
  it.effect('a Thread audience reaches one row per named recipient, and the resolver never sees the body', () =>
    Effect.gen(function* () {
      const seen: Array<RouteRequest> = []
      const recording: AudienceResolver = input =>
        Effect.gen(function* () {
          seen.push(input.request)
          return yield* threadAudience(input)
        })
      const kernel = yield* boot(recording)
      assert.strictEqual((yield* kernel.invoke(notifyPublish, event({ _tag: 'Thread', thread: 't1' })).pipe(withInvocation(alice)))._tag, 'Accepted')
      assert.deepStrictEqual(
        (yield* listInbox(kernel)).items.map(item => item.participant.id),
        ['alice'],
      )
      assert.deepStrictEqual(
        (yield* listInbox(kernel, {}, bob)).items.map(item => item.participant.id),
        ['bob'],
      )
      assert.deepStrictEqual(seen, [request({ _tag: 'Thread', thread: 't1' })], 'the center asks the routing contract’s question')
      assert.notInclude(JSON.stringify(seen), 'detail', 'the body never reaches a resolver')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a resolver that refuses fails the publish with its own message and hint, and stores nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* boot(threadAudience)
      const receipt = yield* kernel.invoke(notifyPublish, event({ _tag: 'Owner' })).pipe(withInvocation(alice))
      assert.strictEqual(receipt._tag, 'Failed')
      if (receipt._tag !== 'Failed') return
      assert.include(receipt.message, 'Owner: the fixture only resolves a Thread audience')
      assert.include(receipt.message, 'Send a Thread audience here')
      assert.deepStrictEqual((yield* listInbox(kernel)).items, [])
    }).pipe(Effect.provide(database)),
  )

  it.effect('a recipient named with a participant kind this installation does not know is refused, never decoded as a human', () =>
    Effect.gen(function* () {
      const kernel = yield* boot(() => Effect.succeed([{ id: 'bob', kind: 'gizmo', installation: null }]))
      const receipt = yield* kernel.invoke(notifyPublish, event({ _tag: 'Thread', thread: 't1' })).pipe(withInvocation(alice))
      assert.strictEqual(receipt._tag, 'Failed')
      if (receipt._tag !== 'Failed') return
      assert.include(receipt.message, 'bob was named with the participant kind gizmo')
      assert.deepStrictEqual((yield* listInbox(kernel, {}, bob)).items, [])
    }).pipe(Effect.provide(database)),
  )

  it.effect('a resolver naming both people twice stores one row each: the recipient key is participant and installation', () =>
    Effect.gen(function* () {
      const kernel = yield* boot(() => Effect.succeed([aliceRef, bobRef, { ...aliceRef }]))
      assert.strictEqual((yield* kernel.invoke(notifyPublish, event({ _tag: 'Thread', thread: 't1' })).pipe(withInvocation(alice)))._tag, 'Accepted')
      assert.strictEqual((yield* listInbox(kernel)).items.length, 1)
      assert.strictEqual((yield* listInbox(kernel, {}, bob)).items.length, 1)
    }).pipe(Effect.provide(database)),
  )

  it.live('an approval reaches only the deciders the resolver names, and clears for all of them once answered (multiplayer M10)', () =>
    Effect.gen(function* () {
      const carol = human('carol')
      const asked: Array<RouteRequest['audience']> = []
      // Membership's answer for a thread Alice shared with Bob (approve) and Carol (a viewer): Alice and Bob decide.
      const deciders: AudienceResolver = ({ request: question }) =>
        Effect.sync(() => {
          asked.push(question.audience)
          return question.audience._tag === 'Deciders' ? [aliceRef, bobRef] : []
        })
      const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), makeInboxPlugin({ resolveAudience: deciders }), fixtureKinds()])
      const thread = yield* createThread(kernel)
      const bobs = yield* watchInbox(kernel, {}, bob)
      // Carol's turn asks: she is named as its starter, and the resolver leaves her out because she cannot approve.
      const run = yield* startRun(kernel, { kind: 'fixture.approval', input: { label: 'ship' }, threadId: thread.id }, carol)
      assert.strictEqual(run.state, 'waitingApproval')
      yield* takeUntil(bobs.next, event => event._tag === 'Upserted' && event.item.kind === 'needsApproval')
      assert.deepStrictEqual(asked, [{ _tag: 'Deciders', thread: thread.id, starter: 'carol' }])
      for (const [who, expected] of [
        [alice, ['needsApproval']],
        [bob, ['needsApproval']],
        [carol, []],
      ] as const)
        assert.deepStrictEqual(
          (yield* listInbox(kernel, { status: 'all' }, who)).items.map(item => item.kind),
          [...expected],
          who.participant.id,
        )

      // Bob answers: nobody is asked anymore. Alice keeps the run's outcome as its creator, Bob's ask is gone.
      yield* approve(kernel, run.runId, bob)
      yield* takeUntil(bobs.next, event => event._tag === 'Removed')
      assert.deepStrictEqual((yield* listInbox(kernel, { status: 'all' }, bob)).items, [])
      assert.notInclude(
        (yield* listInbox(kernel, { status: 'all' }, alice)).items.map(item => item.kind),
        'needsApproval',
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('a resolver that refuses the Deciders audience leaves the ask with the starter and the creator, as without membership', () =>
    Effect.gen(function* () {
      const carol = human('carol')
      const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), makeInboxPlugin({ resolveAudience: threadAudience }), fixtureKinds()])
      const thread = yield* createThread(kernel)
      const carols = yield* watchInbox(kernel, {}, carol)
      yield* startRun(kernel, { kind: 'fixture.approval', input: { label: 'ship' }, threadId: thread.id }, carol)
      yield* takeUntil(carols.next, event => event._tag === 'Upserted' && event.item.kind === 'needsApproval')
      assert.lengthOf((yield* listInbox(kernel, { status: 'all' }, alice)).items, 1)
      assert.deepStrictEqual((yield* listInbox(kernel, { status: 'all' }, bob)).items, [])
    }).pipe(Effect.provide(database)),
  )
})
