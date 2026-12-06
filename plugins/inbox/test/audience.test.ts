import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { runsPlugin } from '@maocode/runs'
import { NotificationAudienceUnsupported, NotificationKinds, notifyPublish, type RouteRequest } from '@maocode/runtime-contracts/notifications'
import { threadsPlugin } from '@maocode/threads'
import { Effect, Schema } from 'effect'
import type { AudienceResolver } from '../src/center/storage-contract.ts'
import { makeInboxPlugin } from '../src/index.ts'
import { alice, aliceRef, bob, bobRef, database, listInbox } from './harness.ts'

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
})
