import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { type WireError } from '@notrecode/kernel/errors'
import { CallerGrant, CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { CurrentPin } from '@notrecode/kernel/pin'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsPlugin } from '@notrecode/runs'
import { NotificationActionRefused, NotificationKinds, notifyAct, notifyPublish, notifyResolve } from '@notrecode/runtime-contracts/notifications'
import { threadsPlugin } from '@notrecode/threads'
import { threadsGet } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, Ref, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { makeInboxPlugin } from '../src/index.ts'
import { alice, aliceRef, bob, createThread, database, listInbox } from './harness.ts'

const decide = defineOperation({
  id: 'fixture.decide',
  kind: 'mutation',
  input: Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^ask$/)), approved: Schema.Boolean, reason: Schema.String }),
  output: Schema.Void,
})

const approve = {
  id: 'approve',
  label: 'Approve',
  operation: decide.id,
  fields: ['reason'],
  style: 'primary',
  confirmation: { title: 'Approve?', confirm: 'Approve' },
} as const
const deny = { id: 'deny', label: 'Deny', operation: decide.id, fields: ['reason'], style: 'danger' } as const
const open = { ...deny, id: 'open', label: 'Open' }
const kind = NotificationKinds.define({
  id: 'fixture.ask',
  title: 'A test notification',
  version: 1,
  producer: 'fixture',
  severity: 'blocking',
  payload: Schema.String,
  actions: [
    NotificationKinds.action({ descriptor: approve, target: decide, fixed: () => ({ id: 'ask', approved: true }) }),
    NotificationKinds.action({ descriptor: deny, target: decide, fixed: () => ({ id: 'ask', approved: false }) }),
    NotificationKinds.action({ descriptor: open, target: decide, fixed: () => ({ id: 'ask', approved: false }) }),
  ],
})

const event = {
  schemaVersion: 1,
  eventId: 'one',
  producer: kind.producer,
  kind: kind.id,
  kindVersion: kind.version,
  severity: kind.severity,
  sourceRevision: 1,
  occurredAt: 1,
  audience: { _tag: 'Participant', participant: 'alice' },
  subject: { kind: 'fixture', id: 'ask' },
  title: 'Approve?',
  body: 'Review the request',
  payload: 'fixture',
  actions: [approve, deny],
  groupKey: 'fixture',
  dedupeKey: 'ask',
  expiresAt: 1000,
} satisfies typeof notifyPublish.input.Type

const call = (kernel: KernelShape, id: string, patch: Record<string, Schema.Json> = {}, invocation = alice) =>
  kernel
    .invokeEncoded('inbox.act', { id, eventId: 'one', action: 'approve', confirm: true, fields: { reason: 'reviewed' }, ...patch })
    .pipe(withInvocation(invocation))

/** What an OS or other out-of-app channel sends: the event reference it showed, never a target operation. */
const deliveryClick = (kernel: KernelShape, patch: Partial<typeof notifyAct.input.Type> = {}, invocation = alice) =>
  kernel
    .invoke(notifyAct, {
      producer: kind.producer,
      kind: kind.id,
      kindVersion: kind.version,
      eventId: 'one',
      subjectId: 'ask',
      action: 'approve',
      confirm: true,
      fields: { reason: 'reviewed' },
      ...patch,
    })
    .pipe(withInvocation(invocation))

const refusalReason = (error: unknown) => (Schema.is(NotificationActionRefused)(error) ? error.reason : `not-a-neutral-refusal:${String(error)}`)

const refusedAs = (effect: Effect.Effect<unknown, unknown>, reason: string) =>
  effect.pipe(
    Effect.flip,
    Effect.tap(error => Effect.sync(() => assert.strictEqual(refusalReason(error), reason))),
    Effect.asVoid,
  )

const scenario = (
  title: string,
  run: (fixture: {
    readonly kernel: KernelShape
    readonly id: string
    readonly calls: Ref.Ref<ReadonlyArray<{ actor: string; approved: boolean }>>
    readonly threadGate: Ref.Ref<Effect.Effect<Verdict>>
    readonly reloadWithoutKind: Effect.Effect<unknown, unknown>
    readonly publish: (patch: Partial<typeof notifyPublish.input.Type>) => Effect.Effect<void, unknown>
  }) => Effect.Effect<void, unknown>,
  target = true,
) =>
  it.effect(title, () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make<ReadonlyArray<{ actor: string; approved: boolean }>>([])
      const threadGate = yield* Ref.make<Effect.Effect<Verdict>>(Effect.succeed(Verdict.defer))
      const permission = definePlugin({
        id: 'fixture-permission',
        version: '1',
        setup: Effect.succeed([contribute(threadsGet).admit({ name: 'thread-grant', guard: () => Effect.flatten(Ref.get(threadGate)) })]),
      })
      const source = definePlugin({
        id: 'fixture-source',
        version: '1',
        operations: [decide],
        setup: Effect.succeed([
          contribute(decide).impl({
            name: 'record',
            run: input =>
              Effect.gen(function* () {
                const actor = (yield* CurrentInvocation).participant.id
                yield* Ref.update(calls, all => [...all, { actor, approved: input.approved }])
              }),
          }),
        ]),
      })
      const plugins = [threadsPlugin, runsPlugin(), permission, ...(target ? [source] : [])]
      const kernel = yield* makeKernelWithBus([...plugins, makeInboxPlugin({ notificationKinds: [{ kind, owner: aliceRef }] })])
      const publish = (patch: Partial<typeof notifyPublish.input.Type>) =>
        kernel.invoke(notifyPublish, { ...event, ...patch }).pipe(
          withInvocation(alice),
          Effect.tap(receipt => Effect.sync(() => assert.strictEqual(receipt._tag, 'Accepted'))),
          Effect.asVoid,
        )
      yield* publish({})
      const id = (yield* listInbox(kernel)).items[0]?.id
      assert.isString(id)
      if (id === undefined) return yield* Effect.die('row did not project')
      yield* run({ kernel, id, calls, publish, threadGate, reloadWithoutKind: kernel.reload([...plugins, makeInboxPlugin()], { strict: true }) })
    }).pipe(Effect.provide(database)),
  )

const refusal = (effect: Effect.Effect<unknown, WireError>, tag: string) =>
  effect.pipe(
    Effect.flip,
    Effect.tap(error =>
      Effect.sync(() =>
        assert.strictEqual(
          error._tag === 'OperationFailed' && typeof error.error === 'object' && error.error !== null && '_tag' in error.error ? error.error._tag : error._tag,
          tag,
        ),
      ),
    ),
  )

describe('inbox action authorization', () => {
  scenario('invokes as the recipient and settles duplicate and conflicting clicks once', ({ kernel, id, calls }) =>
    Effect.gen(function* () {
      const outcomes = yield* Effect.all([call(kernel, id), call(kernel, id, { action: 'deny' }), call(kernel, id)].map(Effect.result), { concurrency: 3 })
      assert.lengthOf(
        outcomes.filter(outcome => outcome._tag === 'Success'),
        1,
      )
      const recorded = yield* Ref.get(calls)
      assert.lengthOf(recorded, 1)
      assert.strictEqual(recorded[0]?.actor, 'alice')
      yield* refusal(call(kernel, id), 'NotificationClosed')
    }),
  )

  scenario('rejects missing target before executing anything', ({ kernel, id }) => refusal(call(kernel, id), 'ActionNotAllowed').pipe(Effect.asVoid), false)

  scenario('honors caller grants and installation-scoped ownership on every click', ({ kernel, id, calls }) =>
    Effect.gen(function* () {
      yield* refusal(call(kernel, id, {}, bob), 'InboxItemNotFound')
      yield* refusal(call(kernel, id, {}, { ...alice, participant: { ...alice.participant, installation: 'other' } }), 'InboxItemNotFound')
      yield* refusal(call(kernel, id).pipe(Effect.provideService(CallerGrant, new Set(['inbox.act']))), 'ActionNotAllowed')
      assert.deepStrictEqual(yield* Ref.get(calls), [])
      yield* call(kernel, id, { action: 'deny' }).pipe(Effect.provideService(CallerGrant, new Set(['inbox.act', decide.id])))
      assert.deepStrictEqual(yield* Ref.get(calls), [{ actor: 'alice', approved: false }])
    }),
  )

  scenario('rejects unknown actions and confirmation, schema, fixed input, and identity overrides', ({ kernel, id, calls }) =>
    Effect.gen(function* () {
      yield* refusal(call(kernel, id, { action: 'unknown' }), 'ActionNotAllowed')
      yield* refusal(call(kernel, id, { confirm: false }), 'ActionNotAllowed')
      for (const field of ['id', 'approved', 'actor', 'operation', 'confirm', 'constructor', 'prototype', '__proto__']) {
        yield* refusal(call(kernel, id, { fields: { reason: 'reviewed', [field]: 'substitute' } }), 'ActionNotAllowed')
      }
      yield* refusal(call(kernel, id, { fields: { reason: 9 } }), 'ActionNotAllowed')
      assert.deepStrictEqual(yield* Ref.get(calls), [])
      yield* call(kernel, id)
      assert.deepStrictEqual(yield* Ref.get(calls), [{ actor: 'alice', approved: true }])
    }),
  )

  scenario('rejects stale, expired and source-resolved notifications', ({ kernel, id, calls, publish }) =>
    Effect.gen(function* () {
      yield* publish({ eventId: 'two', sourceRevision: 2, body: 'changed' })
      yield* refusal(call(kernel, id), 'NotificationClosed')
      yield* kernel
        .invoke(notifyResolve, {
          schemaVersion: 1,
          producer: kind.producer,
          kind: kind.id,
          dedupeKey: 'ask',
          sourceRevision: 3,
          resolution: 'resolved',
          resolvedAt: 0,
        })
        .pipe(withInvocation(alice))
      yield* refusal(call(kernel, id, { eventId: 'two' }), 'NotificationClosed')
      yield* publish({ eventId: 'three', sourceRevision: 4, body: 'reopened' })
      yield* TestClock.adjust('1 second')
      yield* refusal(call(kernel, id, { eventId: 'three' }), 'NotificationClosed')
      assert.deepStrictEqual(yield* Ref.get(calls), [])
    }),
  )

  scenario('rechecks a revoked thread grant at click time', ({ kernel, id, calls, publish, threadGate }) =>
    Effect.gen(function* () {
      const thread = yield* createThread(kernel)
      yield* publish({ eventId: 'two', sourceRevision: 2, subject: { ...event.subject, thread: thread.id } })
      assert.strictEqual((yield* listInbox(kernel)).items[0]?.notification?.eventId, 'two')
      yield* Ref.set(threadGate, Effect.succeed(Verdict.deny('thread grant revoked')))
      yield* refusal(call(kernel, id, { eventId: 'two' }), 'InboxItemNotFound')
      assert.deepStrictEqual(yield* Ref.get(calls), [])
    }),
  )

  scenario('fails closed if the registered kind disappears while a click is authorizing', ({ kernel, id, calls, publish, threadGate, reloadWithoutKind }) =>
    Effect.gen(function* () {
      const thread = yield* createThread(kernel)
      yield* publish({ eventId: 'two', sourceRevision: 2, subject: { ...event.subject, thread: thread.id } })
      const pin = yield* kernel.pin
      yield* refusal(call(kernel, id, { eventId: 'two' }).pipe(Effect.provideService(CurrentPin, pin)), 'ActionNotAllowed').pipe(Effect.ensuring(pin.release))
      const checking = yield* Deferred.make<void>()
      const resume = yield* Deferred.make<void>()
      yield* Ref.set(threadGate, Deferred.succeed(checking, undefined).pipe(Effect.andThen(Deferred.await(resume)), Effect.as(Verdict.defer)))
      const pending = yield* refusal(call(kernel, id, { eventId: 'two' }), 'ActionNotAllowed').pipe(Effect.forkChild)
      yield* Deferred.await(checking)
      yield* reloadWithoutKind
      yield* Deferred.succeed(resume, undefined)
      yield* Fiber.join(pending)
      yield* refusal(call(kernel, id, { eventId: 'two' }), 'ActionNotAllowed')
      assert.deepStrictEqual(yield* Ref.get(calls), [])
    }),
  )

  scenario('does not execute a substituted target or follow the row URL', ({ kernel, id, calls, publish }) =>
    Effect.gen(function* () {
      yield* publish({ eventId: 'two', sourceRevision: 2, url: '/not-a-command', actions: [open] })
      yield* refusal(call(kernel, id, { eventId: 'two', action: 'open' }), 'ActionNotAllowed')
      yield* publish({ eventId: 'three', sourceRevision: 3, actions: [{ ...approve, operation: 'fixture.shell' }] })
      yield* refusal(call(kernel, id, { eventId: 'three' }), 'ActionNotAllowed')
      assert.deepStrictEqual(yield* Ref.get(calls), [])
    }),
  )

  scenario('notify.act re-authorizes a delivery click as the recipient and refuses forged or stale references', ({ kernel, calls, publish }) =>
    Effect.gen(function* () {
      yield* refusedAs(deliveryClick(kernel, {}, bob), 'not-found')
      yield* refusedAs(deliveryClick(kernel, { subjectId: 'another-ask' }), 'not-found')
      yield* refusedAs(deliveryClick(kernel, { kindVersion: 2 }), 'not-found')
      yield* refusedAs(deliveryClick(kernel).pipe(Effect.provideService(CallerGrant, new Set(['inbox.act']))), 'denied')
      const pin = yield* kernel.pin
      yield* refusedAs(deliveryClick(kernel).pipe(Effect.provideService(CurrentPin, pin)), 'denied').pipe(Effect.ensuring(pin.release))
      yield* refusedAs(deliveryClick(kernel, { eventId: 'older' }), 'not-found')
      yield* TestClock.adjust('2 seconds')
      yield* refusedAs(deliveryClick(kernel), 'closed')
      yield* publish({ eventId: 'two', sourceRevision: 2, expiresAt: 1_000_000 })
      yield* deliveryClick(kernel, { eventId: 'two' })
      yield* refusedAs(deliveryClick(kernel, { eventId: 'two' }), 'closed')
      assert.deepStrictEqual(yield* Ref.get(calls), [{ actor: 'alice', approved: true }])
    }),
  )
})
