import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { type Backlog, connect, type StreamLag } from '@notrecode/transport/client'
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Queue, Ref, Schema, Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from '../src/channel.ts'
import { type DeviceCredentials, pairDevice, RelaySocket } from '../src/client.ts'
import { devicesPair, relayServe } from '../src/contracts.ts'
import { PairingLinks } from '../src/link.ts'
import { serveRelay } from '../src/node.ts'
import { relayPlugin } from '../src/plugin.ts'

/**
 * The transport's flow control holds across the relay, not only on a Node loopback socket
 * (`packages/transport/test/flow.system.test.ts`): a stalled device reads a fast subscription through the relay's
 * per-device mailbox, and the installation's transport never sends past the device's credit. The credit is what keeps
 * every buffer between the two bounded — the transport's read-ahead, the relay's mailbox (256 frames), the relay's
 * outbox — so a slow phone pauses the producer instead of making the relay hold the stream. Disabling the credit window
 * (`packages/transport/src/server.ts`, `const flow = version >= flowControlVersion`) makes the installation overrun
 * the device instead: the lag cursor lands past the device's window, which the first test refuses.
 */

/** Elements one stream may hold unconsumed: the credit the transport server is given. */
const window = 8

/** Elements the transport server reads ahead of that credit: `streamBuffer`'s default, which no relay option changes. */
const streamBuffer = 256

/** Everything the installation is allowed to read ahead is its credit plus its buffer, plus the element that overflows them. */
const readAhead = window + streamBuffer + 1

const SeqItem = Schema.Struct({ seq: Schema.Number, text: Schema.String })
const SeqInput = Schema.Struct({ cursor: Schema.optionalKey(Schema.Number) })

/** An endless numbered feed that resumes after a `seq` cursor: a fast producer the transport can lag and resume. */
const flood = defineOperation({
  id: 'test.flood',
  kind: 'subscription',
  input: SeqInput,
  output: SeqItem,
  resume: {
    cursor: output => String(output.seq),
    from: (input, cursor) => ({ ...input, cursor: Number(cursor) }),
  },
})

/** A finite fast stream with no cursor at all: it cannot resume, so a slow consumer must backpressure it. */
const burst = defineOperation({ id: 'test.burst', kind: 'stream', input: Schema.Struct({ count: Schema.Int }), output: SeqItem })

const seqs = (count: number) => Array.from({ length: count }, (_, index) => index + 1)

/** `@default` reads threads; the fixture operations are granted by id. The runtime passes its real `exposureOf`. */
const expandExposure = (options: { readonly expose: ReadonlyArray<string> }) =>
  options.expose.flatMap(entry => (entry === '@default' ? ['threads.list', 'threads.get', 'devices.self'] : [entry]))

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R extends Layer.Success<typeof environment> | Scope.Scope>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(environment))

/**
 * A relay on loopback, an installation kernel holding the outbound link, and the two sources a device reads. `pulled`
 * counts what the installation's transport produced: the read-ahead that must stay bounded while a device is stalled.
 */
const installation = Effect.gen(function* () {
  const relay = yield* serveRelay({})
  const pulled = yield* Ref.make(0)
  /** One entry when the installation's flood source ends: it was lagged or cancelled rather than read further ahead. */
  // audit-justified unbounded-queue: test signal, one entry per ended subscription
  const floodEnded = yield* Queue.unbounded<void>()
  const sources = definePlugin({
    id: 'relay-flow-sources',
    version: '1.0.0',
    operations: [flood, burst],
    setup: Effect.succeed([
      contribute(flood).impl({
        name: 'impl',
        run: input =>
          Stream.iterate((input.cursor ?? 0) + 1, seq => seq + 1).pipe(
            Stream.map(seq => ({ seq, text: `f${seq}` })),
            Stream.tap(() => Ref.update(pulled, count => count + 1)),
            Stream.ensuring(Queue.offer(floodEnded, undefined)),
          ),
      }),
      contribute(burst).impl({
        name: 'impl',
        run: input =>
          Stream.range(1, input.count).pipe(
            Stream.map(seq => ({ seq, text: `b${seq}` })),
            Stream.rechunk(1),
            Stream.tap(() => Ref.update(pulled, count => count + 1)),
          ),
      }),
    ]),
  })
  const kernel = yield* makeKernelWithBus([threadsPlugin, sources, relayPlugin({ url: relay.wsUrl, appUrl: 'https://app.notrecode.test/', expandExposure })])
  const connected = yield* Deferred.make<void>()
  yield* kernel.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)

  /** A device paired with the two fixture operations, through a one-time link on this relay. */
  const pair = () =>
    Effect.gen(function* () {
      const pairing = yield* kernel.invoke(devicesPair, { expose: [flood.id, burst.id] })
      const link = PairingLinks.parse(pairing.link)
      if (Option.isNone(link)) throw new Error(`unparseable pairing link ${pairing.link}`)
      return yield* pairDevice({ link: link.value, name: 'phone' })
    })
  return { relay, pulled, floodEnded, pair }
})

/** The device as the transport sees it: one socket over the relay, with the window this test hands the server. */
const clientOf = (credentials: DeviceCredentials) =>
  connect(RelaySocket.url(credentials), { token: credentials.token, streamWindow: window }).pipe(Effect.provide(RelaySocket.layer(credentials)))

/**
 * Consumes `total` elements, stalling after the third until `release` opens, and records each element, the largest
 * backlog the device held and every lag it was told about.
 */
const slowConsumer = (options: {
  readonly items: Stream.Stream<{ readonly seq: number }, unknown>
  readonly backlog: Effect.Effect<Backlog>
  readonly total: number
  readonly stalled: Deferred.Deferred<void>
  readonly release: Deferred.Deferred<void>
}) =>
  Effect.gen(function* () {
    const seen: Array<number> = []
    const largest = yield* Ref.make(0)
    const fiber = yield* options.items.pipe(
      Stream.tap(item =>
        Effect.gen(function* () {
          seen.push(item.seq)
          const held = (yield* options.backlog).queued
          yield* Ref.update(largest, current => Math.max(current, held))
          if (seen.length === 3) {
            yield* Deferred.succeed(options.stalled, undefined)
            yield* Deferred.await(options.release)
          }
        }),
      ),
      Stream.take(options.total),
      Stream.runDrain,
      Effect.forkScoped,
    )

    return { seen, largest, fiber }
  })

describe('transport flow control through a relay channel', () => {
  it.live(
    'a stalled device stops the fast producer at its credit: the installation lags instead of reading further ahead, then the device resumes in order',
    () =>
      provided(
        Effect.gen(function* () {
          const { pulled, floodEnded, pair } = yield* installation
          const client = yield* clientOf(yield* pair())
          const lags = yield* Queue.unbounded<StreamLag>()
          const stalled = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()
          const consumer = yield* slowConsumer({
            items: client.stream(flood, {}, { onLagged: lag => Queue.offer(lags, lag) }),
            backlog: client.backlog,
            total: 60,
            stalled,
            release,
          })

          // The device is stalled: the installation ends the flood instead of reading further ahead of it.
          yield* Deferred.await(stalled)
          yield* Queue.take(floodEnded)
          assert.isAtMost(yield* Ref.get(pulled), readAhead, 'the installation read at most the credit, its buffer, and the element that overflowed it')
          assert.isAtMost((yield* client.backlog).queued, window + 1, 'the device holds at most its window, and one slot for the lag marker')

          yield* Deferred.succeed(release, undefined)
          yield* Fiber.join(consumer.fiber)
          assert.deepStrictEqual(consumer.seen, seqs(60), 'every element once, in order, across the relay and the lag')
          const first = yield* Queue.take(lags)
          assert.isAtLeast(Number(first.cursor), 3)
          assert.isAtMost(Number(first.cursor), window, 'the lag cursor is inside the first credit')
          assert.isAtMost(yield* Ref.get(consumer.largest), window + 1)
        }),
      ),
    15_000,
  )

  it.live(
    'a cursorless stream through the relay pauses the writer at its bound: the device gets every element once, in order, and never overruns',
    () =>
      provided(
        Effect.gen(function* () {
          const { pulled, pair } = yield* installation
          const client = yield* clientOf(yield* pair())
          const lags = yield* Ref.make(0)
          const stalled = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()
          const consumer = yield* slowConsumer({
            items: client.stream(burst, { count: readAhead + 20 }, { onLagged: () => Ref.update(lags, count => count + 1) }),
            backlog: client.backlog,
            total: readAhead + 20,
            stalled,
            release,
          })

          // A stream with no cursor cannot lag: the installation's buffer fills and its source waits there, producing no more.
          yield* Deferred.await(stalled)
          assert.isAtMost(yield* Ref.get(pulled), readAhead, 'the writer is paused at the buffer the credit leaves it, not at the end of the stream')

          yield* Deferred.succeed(release, undefined)
          yield* Fiber.join(consumer.fiber)
          assert.deepStrictEqual(consumer.seen, seqs(readAhead + 20), 'every element once, in order, through the relay')
          assert.strictEqual(yield* Ref.get(lags), 0, 'a flow-controlled server never lags a consumer it can backpressure')
          assert.isAtMost(yield* Ref.get(consumer.largest), window + 1)
        }),
      ),
    15_000,
  )
})
