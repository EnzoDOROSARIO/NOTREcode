import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel, makeKernel } from '@maocode/kernel'
import { Effect, Option, Queue, Ref, Schema } from 'effect'
import {
  NotificationKindConflict,
  NotificationKinds,
  notifyPublish,
  notifyReconcile,
  notifyResolve,
  PublishReceipt,
  type NotificationEvent,
} from '../src/notifications.ts'

const ApprovalPayload = Schema.Struct({ runId: Schema.String, tool: Schema.String })

/** A kind its producer declares in its own plugin; only the declaration travels into this contract. */
const runApprovalKind = NotificationKinds.define({
  id: 'runs.approval',
  version: 1,
  producer: 'runs',
  payload: ApprovalPayload,
  severity: 'blocking',
})

const approvalInput = {
  kind: runApprovalKind,
  payload: { runId: 'r1', tool: 'pytest' },
  audience: { _tag: 'Caller' as const },
  eventId: 'run:r1:approval',
  subject: { kind: 'run', id: 'r1', thread: 't1' },
  title: 'Approve pytest?',
  occurredAt: 1_000,
  dedupeKey: 'run:r1',
}

const bare = definePlugin({ id: 'bare', version: '1', setup: Effect.succeed([]) })

const accepted = PublishReceipt.make({ _tag: 'Accepted' })

/** Records every event it receives: a stand-in for the center, deliberately not the inbox. */
const recordingReceiver = (seen: Ref.Ref<ReadonlyArray<NotificationEvent>>) =>
  definePlugin({
    id: 'recording-receiver',
    version: '1',
    operations: [notifyPublish, notifyResolve, notifyReconcile],
    setup: Effect.succeed([
      contribute(notifyPublish).impl({
        name: 'record',
        run: input => Ref.update(seen, events => [...events, input]).pipe(Effect.as(accepted)),
      }),
    ]),
  })

/** Registers the read side only, so a real generation reports `MissingImpl` for it. */
const readOnlyReceiver = definePlugin({ id: 'read-only', version: '1', operations: [notifyPublish], setup: Effect.succeed([]) })

const withKernel = <A, E>(plugin: Parameters<typeof makeKernel>[0], effect: Effect.Effect<A, E, Kernel>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const kernel = yield* makeKernel(plugin)
      return yield* Effect.provideService(effect, Kernel, kernel)
    }),
  )

const freshSeen = (): Ref.Ref<ReadonlyArray<NotificationEvent>> => Ref.makeUnsafe<ReadonlyArray<NotificationEvent>>([])

describe('notification contract: no receiver registered', () => {
  it.live('answers NoAdapter and invokes nothing', () =>
    withKernel([bare], NotificationKinds.publish(approvalInput)).pipe(
      Effect.map(receipt => {
        assert.deepStrictEqual(receipt, { _tag: 'NoAdapter' })
      }),
    ),
  )

  it.live('reports MissingImpl as Failed, never as Accepted, when notify.publish is registered without an impl', () =>
    withKernel([readOnlyReceiver], NotificationKinds.publish(approvalInput)).pipe(
      Effect.map(receipt => {
        assert.strictEqual(receipt._tag, 'Failed')
        if (receipt._tag === 'Failed') assert.include(receipt.message, 'MissingImpl')
      }),
    ),
  )

  it.live('costs one operation lookup when absent: no plan is compiled for it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([bare])
        const before = yield* kernel.planCache
        yield* Effect.provideService(NotificationKinds.publish(approvalInput), Kernel, kernel)
        const after = yield* kernel.planCache
        assert.deepStrictEqual(after, before)
      }),
    ),
  )
})

describe('notification contract: a registered receiver', () => {
  it.live('receives one validated envelope carrying its declared kind, payload and dedupe key', () => {
    const seen = freshSeen()
    return withKernel(
      [recordingReceiver(seen)],
      NotificationKinds.publish({
        ...approvalInput,
        actions: [{ id: 'approve', label: 'Approve', operation: 'runs.approve', fields: [], style: 'primary' }],
      }),
    ).pipe(
      Effect.flatMap(receipt =>
        Effect.map(Ref.get(seen), events => {
          assert.deepStrictEqual(receipt, { _tag: 'Accepted' })
          assert.strictEqual(events.length, 1)
          const [event] = events
          assert.strictEqual(event?.producer, 'runs')
          assert.strictEqual(event?.kind, 'runs.approval')
          assert.strictEqual(event?.severity, 'blocking')
          assert.strictEqual(event?.dedupeKey, 'run:r1')
          assert.deepStrictEqual(event?.payload, { runId: 'r1', tool: 'pytest' })
          assert.deepStrictEqual(
            event?.actions.map(action => action.operation),
            ['runs.approve'],
          )
        }),
      ),
    )
  })

  it.live('refuses a payload its kind does not declare, at the boundary, without invoking the receiver', () => {
    const seen = freshSeen()
    // SAFETY: a producer at a runtime boundary (a wire message, a JS caller) can send any JSON; the helper must refuse it.
    const malformed = { ...approvalInput, payload: { runId: 'r1' } } as unknown as Parameters<typeof NotificationKinds.publish>[0]
    return withKernel([recordingReceiver(seen)], NotificationKinds.publish(malformed)).pipe(
      Effect.flatMap(receipt =>
        Effect.map(Ref.get(seen), events => {
          assert.strictEqual(receipt._tag, 'Failed')
          assert.deepStrictEqual(events, [])
        }),
      ),
    )
  })

  it.live('a replacement adapter receives the event with no inbox plugin loaded', () => {
    const seen = freshSeen()
    const replacement = definePlugin({
      id: 'third-party-center',
      version: '1',
      operations: [notifyPublish],
      setup: Effect.succeed([
        contribute(notifyPublish).impl({ name: 'replace', run: input => Ref.update(seen, events => [...events, input]).pipe(Effect.as(accepted)) }),
      ]),
    })
    return withKernel([replacement], NotificationKinds.publish(approvalInput)).pipe(
      Effect.flatMap(receipt =>
        Effect.map(Ref.get(seen), events => {
          assert.deepStrictEqual(receipt, { _tag: 'Accepted' })
          assert.strictEqual(events.length, 1)
        }),
      ),
    )
  })

  it.live('a registered receiver with a failing impl is reported as Failed, never as Accepted', () => {
    const failing = definePlugin({
      id: 'failing-center',
      version: '1',
      operations: [notifyPublish],
      setup: Effect.succeed([
        contribute(notifyPublish).impl({ name: 'boom', run: () => Effect.fail({ _tag: 'StorageDown' as const, message: 'disk full' } as never) }),
      ]),
    })
    return withKernel([failing], NotificationKinds.publish(approvalInput)).pipe(
      Effect.map(receipt => {
        assert.strictEqual(receipt._tag, 'Failed')
      }),
    )
  })

  it.live('a simultaneous fan-out: a no-op default impl plus an independent observer channel composes', () =>
    Effect.gen(function* () {
      // Kernel observe taps are detached, so the observer signals the test instead of the test racing it.
      const started = yield* Queue.unbounded<NotificationEvent>()
      const channel = definePlugin({
        id: 'terminal-channel',
        version: '1',
        operations: [notifyPublish],
        setup: Effect.succeed([
          contribute(notifyPublish).observe({
            name: 'tap',
            tap: event => (event._tag === 'Started' ? Queue.offer(started, event.input).pipe(Effect.asVoid) : Effect.void),
          }),
        ]),
      })
      const noopCenter = definePlugin({
        id: 'noop-center',
        version: '1',
        operations: [notifyPublish],
        setup: Effect.succeed([contribute(notifyPublish).impl({ name: 'noop', run: () => Effect.succeed(accepted) })]),
      })
      const kernel = yield* makeKernel([noopCenter, channel])
      const receipt = yield* NotificationKinds.publish(approvalInput).pipe(Effect.provideService(Kernel, kernel))
      const delivered = yield* Effect.timeoutOption(Queue.take(started), '1 second')
      assert.deepStrictEqual(receipt, { _tag: 'Accepted' })
      assert.isTrue(Option.isSome(delivered))
    }).pipe(Effect.scoped),
  )
})

describe('notification contract: kind registration', () => {
  it.live('rejects an incompatible duplicate, is idempotent for the same declaration, and scopes by owner', () =>
    Effect.gen(function* () {
      yield* NotificationKinds.register({ kind: runApprovalKind, owner: 'runs' })
      assert.isTrue(NotificationKinds.isRegistered({ kind: runApprovalKind, owner: 'runs' }))
      yield* NotificationKinds.register({ kind: runApprovalKind, owner: 'runs' })

      const competing = NotificationKinds.define({
        id: 'runs.approval',
        version: 1,
        producer: 'runs',
        payload: Schema.Struct({ somethingElse: Schema.Boolean }),
        severity: 'info',
      })
      const conflict = yield* Effect.flip(NotificationKinds.register({ kind: competing, owner: 'runs' }))
      assert.instanceOf(conflict, NotificationKindConflict)
      assert.strictEqual(conflict.kind, 'runs.approval')
      assert.isFalse(NotificationKinds.isRegistered({ kind: competing, owner: 'runs' }))
      assert.isFalse(NotificationKinds.isRegistered({ kind: runApprovalKind, owner: 'another-owner' }))
    }),
  )
})

describe('notification contract: inert until a receiver registers it', () => {
  it.live('a bare kernel registers none of the three neutral operations', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([bare])
        assert.isTrue(Option.isNone(yield* Effect.option(kernel.operation(notifyPublish.id))))
        assert.isTrue(Option.isNone(yield* Effect.option(kernel.operation(notifyResolve.id))))
        assert.isTrue(Option.isNone(yield* Effect.option(kernel.operation(notifyReconcile.id))))
      }),
    ),
  )

  it.live('a writer may call notify from a plugin with no receiver at all', () => {
    const writer = definePlugin({
      id: 'writer',
      version: '1',
      setup: Effect.succeed([]),
    })
    return withKernel([writer], NotificationKinds.publish(approvalInput)).pipe(
      Effect.map(receipt => {
        assert.deepStrictEqual(receipt, { _tag: 'NoAdapter' })
      }),
    )
  })
})

describe('notification contract: resolve and action input', () => {
  it.live('resolve answers NoAdapter with no receiver, and a receiver without notify.resolve impl is Failed, not Accepted', () =>
    Effect.gen(function* () {
      const input = { kind: runApprovalKind, dedupeKey: 'run:r1', resolution: 'resolved' as const, resolvedAt: 2_000 }
      assert.deepStrictEqual(yield* withKernel([bare], NotificationKinds.resolve(input)), { _tag: 'NoAdapter' })
      const receipt = yield* withKernel([recordingReceiver(freshSeen())], NotificationKinds.resolve(input))
      assert.strictEqual(receipt._tag, 'Failed')
    }),
  )

  it('an action input carries the subject id and only the declared editable fields', () => {
    const action = { id: 'approve', label: 'Approve', operation: 'runs.approve', fields: ['note', 'id', '__proto__'], style: 'primary' as const }
    const input = NotificationKinds.actionInput({
      subject: { kind: 'run', id: 'r1' },
      action,
      values: { note: 'ok', id: 'someone-else', runId: 'r2', ['__proto__']: { polluted: true } },
    })
    assert.deepStrictEqual(input, { note: 'ok', id: 'r1' }, 'a click cannot retarget the subject or add undeclared keys')
    assert.isFalse('polluted' in {}, 'the prototype stays clean')
  })
})
