import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Ref, Schema, Scope, Stream } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { Socket } from 'effect/socket'
import { type Authenticated, layerStaticTokens, makeTransportApp, serveSocket } from '../../../src/server-entry.ts'

/**
 * The transport's platform-neutral app, with one operation and two streams, booted the same way on Bun and in workerd:
 * `makeTransportApp` answers `POST /invoke/<id>`, and the runtime's own WebSocket upgrade feeds `serveSocket`, because a
 * web-standard handler has no upgrade of its own (`HttpServerRequest.fromWeb` builds a request that refuses to upgrade).
 */

/** The token each runtime authenticates with: a static table, so the app is the same object on both. */
export const token = 'runtimes-token'

const participant: Authenticated['participant'] = { id: 'runtimes-test', kind: 'human' }

const tokens = new Map<string, Authenticated>([[token, { participant, scope: {} }]])

/** Elements one client may hold unconsumed: the credit the server gets, so a slow reader stops it. */
export const streamWindow = 4

/** Elements the app reads ahead of a consumer: the connection's buffer, and the hub's queue for a fanout read. */
const streamBuffer = 4

/**
 * The elements the server may have pulled while its only consumer is stalled on a read it serves itself: the credit the
 * client gave, the credit it returned for the one element it took, and the connection's buffer. Measured at 9 on both
 * runtimes; a buffer that ignores its window runs straight past it.
 */
export const pendingCeiling = streamWindow + 1 + streamBuffer

/**
 * The same for a read through the shared hub, which reads ahead of the connection's buffer too: measured at 41 on both
 * runtimes. A hundred is still an order of magnitude under the 2000 elements the source offers, so an unbounded queue
 * shows up at once, and the hub's exact read-ahead is not this test's subject.
 */
export const hubCeiling = 100

const Echo = Schema.Struct({ text: Schema.String })
const Echoed = Schema.Struct({ text: Schema.String, runtime: Schema.String })
const FeedInput = Schema.Struct({ total: Schema.Int })
const Seq = Schema.Struct({ seq: Schema.Int })
const PendingInput = Schema.Struct({ feed: Schema.Literals(['flood', 'shared']) })
const Pending = Schema.Struct({ pulled: Schema.Int, ended: Schema.Int })

/** The runtime answers with its own name: a script that ran on the other side of the wire, not in this process. */
export const echo = defineOperation({ id: 'runtimes.echo', kind: 'query', input: Echo, output: Echoed })

/** A finite fast feed with no cursor: it cannot resume, so a slow consumer must backpressure it. */
export const flood = defineOperation({ id: 'runtimes.flood', kind: 'subscription', input: FeedInput, output: Seq })

/** The same feed through the transport's shared stream hub: one run fanned out to every subscriber of the key. */
export const shared = defineOperation({ id: 'runtimes.shared', kind: 'subscription', input: FeedInput, output: Seq, fanout: true })

/** What the source of one feed has pulled, and how many of its runs ended: the server's own pending count. */
export const pending = defineOperation({ id: 'runtimes.pending', kind: 'query', input: PendingInput, output: Pending })

const expose = [echo.id, flood.id, shared.id, pending.id]

/** What a fixture entry point needs: the web-standard handler, and the frame protocol over a socket it upgraded. */
export interface RuntimeApp {
  readonly handler: (request: Request) => Promise<Response>
  readonly serve: (options: { readonly socket: Socket.Socket; readonly connectionId: string }) => Promise<void>
}

interface FeedCounts {
  readonly pulled: Ref.Ref<number>
  readonly ended: Ref.Ref<number>
}

/** One run of a feed: numbered from 1, counted as the source pulls it, and counted again when the run ends. */
const feedOf = (total: number, of: FeedCounts) =>
  Stream.range(1, total).pipe(
    Stream.rechunk(1),
    Stream.map(seq => ({ seq })),
    Stream.tap(() => Ref.update(of.pulled, pulled => pulled + 1)),
    Stream.ensuring(Ref.update(of.ended, ended => ended + 1)),
  )

/** A query that reads its own feed's counters: the fixture's only view of what the server pulled. */
const pendingOf = (input: { readonly feed: 'flood' | 'shared' }, feeds: { readonly flood: FeedCounts; readonly shared: FeedCounts }) =>
  Effect.gen(function* () {
    const of = input.feed === 'flood' ? feeds.flood : feeds.shared
    return { pulled: yield* Ref.get(of.pulled), ended: yield* Ref.get(of.ended) }
  })

/**
 * The app as this runtime serves it. `runtime` is the name `runtimes.echo` answers with, so a test tells which process
 * answered. One kernel generation, one token table and one scope serve every request of this runtime process.
 */
export const makeRuntimeApp = (options: { readonly runtime: string }) =>
  Effect.gen(function* () {
    // The lifetime of the process: the hub's pumps and every connection outlive the effect that built them, and a
    // connection forks into it when its request runs.
    const lifetime = Scope.makeUnsafe()
    const of = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provideService(Scope.Scope, lifetime))
    const counts = Effect.all({ pulled: Ref.make(0), ended: Ref.make(0) })
    const feeds = { flood: yield* counts, shared: yield* counts }
    const plugin = definePlugin({
      id: 'runtimes-fixtures',
      version: '1.0.0',
      operations: [echo, flood, shared, pending],
      setup: Effect.succeed([
        contribute(echo).impl({ name: 'impl', run: input => Effect.succeed({ text: input.text, runtime: options.runtime }) }),
        contribute(flood).impl({ name: 'impl', run: input => feedOf(input.total, feeds.flood) }),
        contribute(shared).impl({ name: 'impl', run: input => feedOf(input.total, feeds.shared) }),
        contribute(pending).impl({ name: 'impl', run: input => pendingOf(input, feeds) }),
      ]),
    })
    const kernel = yield* of(makeKernel([plugin]))
    // The token table is a `Layer.succeed`: `Effect.provide` builds it per call and costs one map lookup per request.
    const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      of(effect).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokens)))
    const app = yield* provided(makeTransportApp({ expose, streamBuffer, health: true }))

    const running: RuntimeApp = {
      // `makeTransportApp` answers with the platform's own `HttpServerResponse`; the runtime wants the web one.
      handler: (request: Request) =>
        Effect.runPromise(
          provided(app).pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
            Effect.map(response => HttpServerResponse.toWeb(response)),
          ),
        ),
      serve: ({ socket, connectionId }) =>
        Effect.runPromise(
          provided(serveSocket({ socket, connectionId, expose, streamBuffer })).pipe(
            // A closed socket is how a connection ends; anything else is reported, never swallowed silently.
            Effect.catchTag('SocketError', error =>
              error.reason._tag === 'SocketCloseError' ? Effect.void : Effect.logWarning('runtime connection failed', error.reason),
            ),
          ),
        ),
    }
    return running
  })
