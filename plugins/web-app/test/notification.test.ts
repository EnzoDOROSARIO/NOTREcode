import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, CurrentInvocation, definePlugin, type Invocation, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { NotificationKinds, type NotificationEvent, notifyPublish, notifyResolve, type ResolveEvent } from '@maocode/runtime-contracts/notifications'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Path, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { type WebAppPluginOptions, webAccessRequests, webAppPlugin, webRequestAccess, webRequestStatus } from '../src/index.ts'
import { webAccessRequestKind } from '../src/notification.ts'

const owner: Invocation = { participant: { id: 'owner', kind: 'human' }, scope: {}, correlationId: 'corr-owner' }
const start = 1_000_000

type Published = ReadonlyArray<{ readonly event: NotificationEvent; readonly by: string }>

interface Received {
  readonly published: Ref.Ref<Published>
  readonly resolved: Ref.Ref<ReadonlyArray<ResolveEvent>>
}

/** A stand-in receiver (not the inbox): records each event and who published it. */
const recordingReceiver = (received: Received) =>
  definePlugin({
    id: 'recording-receiver',
    version: '1',
    operations: [notifyPublish, notifyResolve],
    setup: Effect.succeed([
      contribute(notifyPublish).impl({
        name: 'record',
        run: event =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            yield* Ref.update(received.published, all => [...all, { event, by: invocation.participant.id }])
            return { _tag: 'Accepted' as const }
          }),
      }),
      contribute(notifyResolve).impl({
        name: 'record',
        run: input => Ref.update(received.resolved, all => [...all, input]).pipe(Effect.as({ _tag: 'Accepted' as const })),
      }),
    ]),
  })

const scenario = (title: string, body: (kernel: KernelShape, received: Received) => Effect.Effect<void, unknown>, options: WebAppPluginOptions = {}) =>
  it.effect(title, () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'web-app.db')
      yield* TestClock.setTime(start)
      const received: Received = { published: yield* Ref.make<Published>([]), resolved: yield* Ref.make<ReadonlyArray<ResolveEvent>>([]) }
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([recordingReceiver(received), webAppPlugin({ ownerParticipant: owner.participant, ...options })])
        yield* body(kernel, received)
      }).pipe(Effect.provide(node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

/** What a surface does on a click: the action's operation, by id, with the input the contract builds, as the clicker. */
const click = (kernel: KernelShape, event: NotificationEvent, actionId: string, as: Invocation = owner) =>
  Effect.gen(function* () {
    const action = event.actions.find(candidate => candidate.id === actionId)
    assert.isDefined(action)
    if (action === undefined) return yield* Effect.die('no such action')
    return yield* kernel.invokeEncoded(action.operation, NotificationKinds.actionInput({ subject: event.subject, action })).pipe(withInvocation(as))
  })

const onlyEvent = (received: Received) =>
  Effect.gen(function* () {
    const published = yield* Ref.get(received.published)
    assert.strictEqual(published.length, 1)
    const first = published[0]
    if (first === undefined) return yield* Effect.die('nothing published')
    return first
  })

describe('web.access-request notification', () => {
  scenario('a request publishes one owner notification with Approve and Deny, and never the browser’s request id', (kernel, received) =>
    Effect.gen(function* () {
      const created = yield* kernel.invoke(webRequestAccess, { name: 'Laptop', address: '203.0.113.9', host: '127.0.0.1:3000' })
      const { event, by } = yield* onlyEvent(received)
      const pending = (yield* kernel.invoke(webAccessRequests, {}).pipe(withInvocation(owner))).requests[0]
      assert.strictEqual(by, 'web-app', 'published as the kind’s in-process producer, not the anonymous browser')
      assert.strictEqual(event.kind, webAccessRequestKind.id)
      assert.strictEqual(event.severity, 'blocking')
      assert.deepStrictEqual(event.audience, { _tag: 'Owner' })
      assert.deepStrictEqual(event.subject, { kind: 'web.access-request', id: pending?.id ?? '', label: created.matchCode })
      assert.deepStrictEqual(event.payload, { matchCode: created.matchCode, host: '127.0.0.1:3000', name: 'Laptop' })
      assert.deepStrictEqual(
        event.actions.map(action => [action.id, action.operation, action.style]),
        [
          ['approve', 'web.approveAccess', 'primary'],
          ['deny', 'web.denyAccess', 'danger'],
        ],
      )
      assert.strictEqual(event.expiresAt, created.expiresAt)
      assert.notInclude(JSON.stringify(event), created.requestId, 'the browser’s secret request id stays in the browser')
    }),
  )

  scenario('Approve runs web.approveAccess as the clicker, signs the browser in and closes the notification', (kernel, received) =>
    Effect.gen(function* () {
      const created = yield* kernel.invoke(webRequestAccess, { address: '203.0.113.9' })
      const { event } = yield* onlyEvent(received)
      const approved = yield* click(kernel, event, 'approve')
      assert.include(JSON.stringify(approved), '"participant":{"id":"owner","kind":"human"}', 'the session speaks for whoever clicked')
      const status = yield* kernel.invoke(webRequestStatus, { requestId: created.requestId })
      assert.strictEqual(status._tag, 'Approved')
      assert.deepStrictEqual(
        (yield* Ref.get(received.resolved)).map(resolve => [resolve.kind, resolve.dedupeKey, resolve.resolution]),
        [['web.access-request', `web.access-request:${event.subject.id}`, 'resolved']],
      )
    }),
  )

  scenario('Deny closes it too, and a later Approve on the same notification is refused by the operation’s own re-check', (kernel, received) =>
    Effect.gen(function* () {
      const created = yield* kernel.invoke(webRequestAccess, { address: '203.0.113.9' })
      const { event } = yield* onlyEvent(received)
      yield* click(kernel, event, 'deny')
      const late = yield* Effect.flip(click(kernel, event, 'approve'))
      assert.include(JSON.stringify(late), 'already refused')
      assert.strictEqual((yield* kernel.invoke(webRequestStatus, { requestId: created.requestId }))._tag, 'Denied')
      assert.strictEqual((yield* Ref.get(received.resolved)).length, 1)
    }),
  )

  scenario('an expired request cannot be approved from its notification', (kernel, received) =>
    Effect.gen(function* () {
      yield* kernel.invoke(webRequestAccess, { address: '203.0.113.9' })
      const { event } = yield* onlyEvent(received)
      yield* TestClock.adjust('6 minutes')
      const late = yield* Effect.flip(click(kernel, event, 'approve'))
      assert.include(JSON.stringify(late), 'expired')
    }),
  )

  scenario(
    'with no owner configured nothing is published and the request still waits',
    (kernel, received) =>
      Effect.gen(function* () {
        yield* kernel.invoke(webRequestAccess, { address: '203.0.113.9' })
        assert.deepStrictEqual(yield* Ref.get(received.published), [])
        assert.strictEqual((yield* kernel.invoke(webAccessRequests, {}).pipe(withInvocation(owner))).requests.length, 1)
      }),
    { ownerParticipant: undefined },
  )
})
