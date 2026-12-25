import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { following } from '@notrecode/kernel/following'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type AnyOperation, defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { connect, type TransportClient } from '@notrecode/transport/client'
import { layerStaticTokens, serve } from '@notrecode/transport'
import { Deferred, Effect, Exit, Fiber, Option, PubSub, Queue, Ref, Schedule, Schema, Scope, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { Connection } from '../src/client.ts'
import { followRead, followReads, heldAnswer } from '../src/followed-reads.ts'

const settingGet = defineOperation({ id: 'config.get', kind: 'query', input: Schema.Struct({ key: Schema.String }), output: Schema.String })
const settingSet = defineOperation({ id: 'config.set', kind: 'mutation', input: Schema.Struct({ key: Schema.String }), output: Schema.String })
const settingChanges = defineOperation({ id: 'config.changes', kind: 'subscription', input: Schema.Struct({}), output: Schema.String })
const layoutSet = defineOperation({ id: 'docklayout.set', kind: 'mutation', input: Schema.Struct({}), output: Schema.String })
const working = defineOperation({ id: 'accounts.working', kind: 'query', input: Schema.Struct({}), output: Schema.Number })
const runEvents = defineOperation({
  id: 'runs.watch',
  kind: 'subscription',
  input: Schema.Struct({ fromNow: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.String,
})

/** A real kernel and server with a setting store's shape: every `config.get` the server runs is counted. */
const start = Effect.fnUntraced(function* (
  options: {
    /** The server begins to follow the changes once this ends. */
    readonly mayFollow?: Effect.Effect<void>
    /** The server has counted a working read, and answers it once this ends. */
    readonly mayAnswer?: Effect.Effect<void>
  } = {},
) {
  const reads = yield* Ref.make(0)
  const workingReads = yield* Ref.make(0)
  const written = yield* PubSub.unbounded<string>()
  const ran = yield* PubSub.unbounded<string>()
  const follows = (operation: AnyOperation, events: PubSub.PubSub<string>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* options.mayFollow ?? Effect.void
        const subscription = yield* PubSub.subscribe(events)
        yield* following(operation)

        return Stream.fromSubscription(subscription)
      }),
    )
  const plugin = definePlugin({
    id: 'config',
    version: '1.0.0',
    operations: [settingGet, settingSet, settingChanges, layoutSet, working, runEvents],
    setup: Effect.succeed([
      contribute(settingGet).impl({
        name: 'impl',
        run: input =>
          Effect.as(
            Ref.update(reads, count => count + 1),
            `value of ${input.key}`,
          ),
      }),
      contribute(settingSet).impl({ name: 'impl', run: input => Effect.succeed(`wrote ${input.key}`) }),
      contribute(settingChanges).impl({ name: 'impl', run: () => follows(settingChanges, written) }),
      contribute(layoutSet).impl({ name: 'impl', run: () => Effect.succeed('saved') }),
      contribute(working).impl({
        name: 'impl',
        run: () =>
          Effect.tap(
            Ref.updateAndGet(workingReads, count => count + 1),
            () => options.mayAnswer ?? Effect.void,
          ),
      }),
      // Without `fromNow` the journal would replay from its start: this one has none, so it sends nothing.
      contribute(runEvents).impl({ name: 'impl', run: input => (input.fromNow === true ? follows(runEvents, ran) : Stream.never) }),
    ]),
  })
  const kernel = yield* makeKernel([plugin])
  const serveOn = (port: number) =>
    serve({ expose: ['config.get', 'config.set', 'config.changes', 'docklayout.set', 'accounts.working', 'runs.watch'], port }).pipe(
      Effect.provideService(Kernel, kernel),
      Effect.provide(layerStaticTokens(new Map([['owner-token', { participant: { id: 'owner', kind: 'human' }, scope: { project: 'p1' } }]]))),
    )
  const firstServer = yield* Scope.make()
  const server = yield* serveOn(0).pipe(Scope.provide(firstServer))
  yield* Effect.addFinalizer(() => Scope.close(firstServer, Exit.void))
  const restart = Scope.close(firstServer, Exit.void).pipe(Effect.andThen(serveOn(Number(new URL(server.url).port))))
  const connected = yield* connect(server.wsUrl, { token: 'owner-token', reconnect: Schedule.spaced('10 millis') })
  const runEventsSeen: Array<string> = []
  const client = yield* followReads(connected)
  // Listens after the page does, so what is noted here has dropped the page's answers already.
  const said: Array<string> = []
  yield* Stream.runForEach(connected.following ?? Stream.empty, each => Effect.sync(() => said.push(each.operation))).pipe(
    Effect.forkScoped({ startImmediately: true }),
  )
  // A plugin island's client wraps the page's, as the shell's refusal report does: a follow it adds holds for every view.
  const island: TransportClient = { ...client, invoke: (operation, input, options) => client.invoke(operation, input, options) }
  yield* followRead({ client: island, follow: { read: 'config.get', changes: 'config.changes', writes: 'config.' } })
  yield* followRead({
    client: island,
    follow: {
      read: 'accounts.working',
      changes: 'runs.watch',
      changesInput: { fromNow: true },
      changedBy: event => {
        runEventsSeen.push(typeof event === 'string' ? event : '')
        return event === 'Lifecycle'
      },
      writes: 'runs.',
    },
  })

  return { client, connected, kernel, plugin, reads, restart, said, workingReads, written, ran, runEventsSeen }
})

/** Ends once the page was told, for the `times`th time, that the server follows `operation`. */
const heard = (t: { readonly said: ReadonlyArray<string> }, operation: AnyOperation, times = 1) =>
  Effect.yieldNow.pipe(Effect.repeat({ until: () => t.said.filter(id => id === operation.id).length >= times }), Effect.asVoid)

/** Reads until the server ran `count` reads: what the client drops in the background lands a few fibers later. */
const readUntil = (client: TransportClient, reads: Ref.Ref<number>, count: number) =>
  client.invoke(settingGet, { key: 'a' }).pipe(Effect.andThen(Ref.get(reads)), Effect.repeat({ until: ran => ran >= count }))

/** Reads the working counts until the server ran `count` reads. */
const workingUntil = (client: TransportClient, count: number) => client.invoke(working, {}).pipe(Effect.repeat({ until: answer => answer >= count }))

describe('a followed read is asked once, then again only when the server says it changed', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    // Opening 3 threads read `config.get` 24 times (17 duplicates): each view asked the server again for what it knew.
    it.effect('every view shares one answer; a write of it, its change event and a new kernel generation drop it', () =>
      Effect.gen(function* () {
        const t = yield* start()
        yield* heard(t, settingChanges)
        yield* t.client.invoke(settingGet, { key: 'a' })
        yield* t.client.invokeById('config.get', { key: 'a' })
        yield* t.client.invokeById('config.get', { key: 'a' }, { readOnly: true })
        assert.strictEqual(yield* Ref.get(t.reads), 1, 'three views, one by id without vouching it is a read, asked the server once')

        yield* t.client.invoke(layoutSet, {})
        yield* t.client.invoke(settingGet, { key: 'a' })
        assert.strictEqual(yield* Ref.get(t.reads), 1, 'a write of something else keeps the answer')

        yield* t.client.invoke(settingSet, { key: 'a' })
        yield* t.client.invoke(settingGet, { key: 'a' })
        assert.strictEqual(yield* Ref.get(t.reads), 2, 'a write of a setting reads it again')
        yield* t.client.invokeById('config.set', { key: 'a' })
        yield* t.client.invokeById('config.get', { key: 'a' })
        assert.strictEqual(yield* Ref.get(t.reads), 3, 'a setting written by id reads it again')

        const view = yield* t.client.stream(settingChanges, {}).pipe(Stream.take(1), Stream.runDrain, Effect.forkScoped)
        yield* PubSub.publish(t.written, 'a')
        yield* Fiber.join(view)
        yield* t.client.invoke(settingGet, { key: 'a' })
        assert.strictEqual(yield* Ref.get(t.reads), 4, 'a view following the changes reads the changed setting again at once')

        yield* PubSub.publish(t.written, 'a')
        assert.strictEqual(yield* readUntil(t.client, t.reads, 5), 5, 'a change nobody on the page follows still drops it')

        yield* t.kernel.reload([t.plugin])
        assert.strictEqual(yield* readUntil(t.client, t.reads, 6), 6, 'a new kernel generation (a plugin and its defaults) drops it')
        yield* t.client.invoke(settingGet, { key: 'a' })
        assert.strictEqual(yield* Ref.get(t.reads), 6)
      }),
    )

    // Owner 2026-12-24: a panel stayed empty for over a minute while another view of the page held the same answer.
    it.effect('a view draws the answer another view got, a stale one included, without asking the server', () =>
      Effect.gen(function* () {
        const t = yield* start()
        assert.deepStrictEqual(heldAnswer(t.client, settingGet, { key: 'a' }), Option.none(), 'nothing read yet, nothing held')
        yield* t.client.invoke(settingGet, { key: 'a' })
        yield* t.client.invoke(settingSet, { key: 'a' })
        assert.deepStrictEqual(heldAnswer(t.client, settingGet, { key: 'a' }), Option.some('value of a'), 'a write makes it stale, not gone')
        assert.deepStrictEqual(heldAnswer(t.client, settingGet, { key: 'b' }), Option.none(), 'another input is another read')
        assert.strictEqual(yield* Ref.get(t.reads), 1, 'looking at it asks nothing')
      }),
    )

    // Idle for 5 min, the account chips read `accounts.working` every minute while no run started or ended.
    it.effect('a read whose change events take an input is followed with that input', () =>
      Effect.gen(function* () {
        const t = yield* start()
        yield* heard(t, runEvents)
        for (const _tick of [1, 2, 3]) yield* t.client.invoke(working, {})
        assert.strictEqual(yield* Ref.get(t.workingReads), 1, 'three minutes without a run read the working counts once')

        yield* PubSub.publish(t.ran, 'Lifecycle')
        assert.strictEqual(yield* workingUntil(t.client, 2), 2, 'a run event read them again')
      }),
    )

    // The server answered a read 0.3 to 2.5 ms before it heard the changes (2026-12-25): one made in between reached nobody.
    it.effect('a change made after the first read and before the server follows is seen by the next read, once', () =>
      Effect.gen(function* () {
        const mayFollow = yield* Deferred.make<void>()
        const t = yield* start({ mayFollow: Deferred.await(mayFollow) })
        yield* t.client.invoke(working, {})
        yield* PubSub.publish(t.ran, 'Lifecycle')
        yield* t.client.invoke(working, {})
        assert.strictEqual(yield* Ref.get(t.workingReads), 1, 'until the server follows, the views share the first answer')

        yield* Deferred.succeed(mayFollow, undefined)
        assert.strictEqual(yield* workingUntil(t.client, 2), 2, 'the change nobody was told of is read')
        // A second view of the same changes shares the page's subscription: it makes no answer old.
        yield* t.client.stream(runEvents, { fromNow: true }).pipe(Stream.runDrain, Effect.forkScoped)
        yield* t.client.invoke(layoutSet, {})
        yield* t.client.invoke(working, {})
        assert.strictEqual(yield* Ref.get(t.workingReads), 2, 'an answer read after the server followed is kept')
      }),
    )

    it.effect('a server that follows a minute late still loses no change', () =>
      Effect.gen(function* () {
        const mayFollow = yield* Deferred.make<void>()
        const t = yield* start({ mayFollow: Deferred.await(mayFollow) })
        yield* t.client.invoke(working, {})
        yield* TestClock.adjust('1 minute')
        yield* PubSub.publish(t.ran, 'Lifecycle')
        yield* t.client.invoke(layoutSet, {})
        yield* t.client.invoke(working, {})
        assert.strictEqual(yield* Ref.get(t.workingReads), 1, 'no clock makes the answer old')

        yield* Deferred.succeed(mayFollow, undefined)
        yield* heard(t, runEvents)
        assert.strictEqual(yield* workingUntil(t.client, 2), 2)
        yield* t.client.invoke(layoutSet, {})
        yield* t.client.invoke(working, {})
        assert.strictEqual(yield* Ref.get(t.workingReads), 2)
      }).pipe(Effect.provide(TestClock.layer())),
    )

    it.effect('a read under way when the server follows answers its view and is asked again by the next', () =>
      Effect.gen(function* () {
        const mayFollow = yield* Deferred.make<void>()
        const mayAnswer = yield* Deferred.make<void>()
        const t = yield* start({ mayFollow: Deferred.await(mayFollow), mayAnswer: Deferred.await(mayAnswer) })
        const first = yield* t.client.invoke(working, {}).pipe(Effect.forkScoped)
        yield* Ref.get(t.workingReads).pipe(Effect.repeat({ until: count => count === 1 }))
        yield* PubSub.publish(t.ran, 'Lifecycle')
        yield* Deferred.succeed(mayFollow, undefined)
        yield* heard(t, runEvents)
        yield* Deferred.succeed(mayAnswer, undefined)
        assert.strictEqual(yield* Fiber.join(first), 1)

        assert.strictEqual(yield* t.client.invoke(working, {}), 2, 'the server had read the first before the change')
        assert.strictEqual(yield* t.client.invoke(working, {}), 2)
      }),
    )

    it.effect('after a reconnect the server says it again: a change in that gap is read, and a later answer is kept', () =>
      Effect.gen(function* () {
        const gates = yield* Queue.unbounded<void>()
        yield* Queue.offerAll(gates, [undefined, undefined])
        const t = yield* start({ mayFollow: Queue.take(gates) })
        yield* heard(t, runEvents)
        yield* t.client.invoke(working, {})

        const back = yield* Connection.returns(t.connected).pipe(Stream.take(1), Stream.runDrain, Effect.forkScoped({ startImmediately: true }))
        yield* t.restart
        yield* Fiber.join(back)
        const afterReturn = yield* workingUntil(t.client, 2)
        yield* PubSub.publish(t.ran, 'Lifecycle')
        yield* Queue.offerAll(gates, [undefined, undefined])
        yield* heard(t, runEvents, 2)
        const read = yield* workingUntil(t.client, afterReturn + 1)
        yield* t.client.invoke(layoutSet, {})
        assert.strictEqual(yield* t.client.invoke(working, {}), read, 'an answer read after the server followed again is kept')
      }),
    )

    // Live, with agents running, `runs.watch` sent 669 events in 5 min: a run's tool calls and progress change no count.
    it.effect('a read drops only on the change events it is changed by', () =>
      Effect.gen(function* () {
        const t = yield* start()
        yield* heard(t, runEvents)
        yield* t.client.invoke(working, {})
        const view = yield* t.client.stream(runEvents, { fromNow: true }).pipe(Stream.take(2), Stream.runDrain, Effect.forkScoped)
        yield* PubSub.publish(t.ran, 'Activity')
        yield* PubSub.publish(t.ran, 'Progress')
        yield* Fiber.join(view)
        // The follow handles its events in order: once it saw the second, it is done with the first.
        yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => t.runEventsSeen.includes('Progress') }))
        yield* t.client.invoke(working, {})
        assert.strictEqual(yield* Ref.get(t.workingReads), 1, 'a running tool left the working counts as they were')
      }),
    )
  })
})
