import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Exit, Layer, Option, Queue, Ref, Schema, Stream } from 'effect'
import { connect } from '../src/client.ts'
import { type Authenticated, type Exposure, layerStaticTokens, serve, Unauthenticated } from '../src/index.ts'

const testFeed = defineOperation({
  id: 'test.feed',
  kind: 'subscription',
  input: Schema.Struct({}),
  output: Schema.Number,
})

/** The one operation both cases read: whatever the test offers its queue, in order, for as long as it subscribes. */
const feedPlugin = (feed: Queue.Queue<number>) =>
  definePlugin({
    id: 'stream-revoke-fixtures',
    version: '1.0.0',
    operations: [testFeed],
    setup: Effect.succeed([
      contribute(testFeed).impl({
        name: 'impl',
        run: () => Stream.fromQueue(feed),
      }),
    ]),
  })

const open: Exposure = ['test.feed']

const refused = (reason: string) => new Unauthenticated({ reason })

describe('a stream whose credential stops holding', () => {
  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor), { excludeTestServices: true })(it => {
    it.effect('an open stream ends once its credential stops holding', () =>
      Effect.gen(function* () {
        const feed = yield* Queue.unbounded<number>()
        const checks = yield* Ref.make(0)
        const revoked = yield* Ref.make(false)
        // Resolved once the stream has rechecked its credential three times: a live stream re-runs it on its own clock.
        const rechecked = yield* Deferred.make<void>()

        const rotating: Authenticated = {
          participant: { id: 'rotating', kind: 'human' },
          scope: {},
          recheck: Effect.gen(function* () {
            const passed = yield* Ref.updateAndGet(checks, count => count + 1)
            if (passed >= 3) yield* Deferred.succeed(rechecked, void 0)
            if (yield* Ref.get(revoked)) return yield* Effect.fail(refused('this browser session was revoked or expired; sign in again'))
          }),
        }
        // The same server, a credential with no recheck: nothing ever re-runs, so nothing ever cuts its stream.
        const staticToken: Authenticated = { participant: { id: 'static', kind: 'human' }, scope: {} }
        const tokens = new Map([
          ['rotating-token', rotating],
          ['static-token', staticToken],
        ])

        const kernel = yield* makeKernel([feedPlugin(feed)])
        const server = yield* serve({ expose: open, credentialRecheck: '20 millis' }).pipe(
          Effect.provideService(Kernel, kernel),
          Effect.provide(layerStaticTokens(tokens)),
        )

        const revokedClient = yield* connect(server.wsUrl, { token: 'rotating-token' })
        const received = yield* Queue.unbounded<number>()
        const ended = yield* Deferred.make<Exit.Exit<void, OperationDenied | Error>>()
        yield* revokedClient.stream(testFeed, {}).pipe(
          Stream.runForEach(element => Queue.offer(received, element)),
          Effect.exit,
          Effect.flatMap(exit => Deferred.succeed(ended, exit).pipe(Effect.asVoid)),
          Effect.forkScoped,
        )

        yield* Queue.offer(feed, 1)
        assert.strictEqual(yield* Queue.take(received), 1)

        // Three rechecks pass while the stream is open: the same credential a call would accept keeps its elements.
        yield* Deferred.await(rechecked)
        yield* Queue.offer(feed, 2)
        assert.strictEqual(yield* Queue.take(received), 2)

        yield* Ref.set(revoked, true)
        const exit = yield* Deferred.await(ended)
        assert.isTrue(Exit.isFailure(exit))
        const refusal = Option.getOrThrow(Exit.findErrorOption(exit))
        if (!(refusal instanceof OperationDenied)) return yield* Effect.die(new Error(`the stream ended on something else: ${String(refusal)}`))
        assert.strictEqual(refusal.by, 'credential')
        assert.include(refusal.reason, 'revoked or expired')

        // A credential with no recheck shares the server and keeps its connection: only the revoked subscriber was cut.
        const staticClient = yield* connect(server.wsUrl, { token: 'static-token' })
        const staticReceived = yield* Queue.unbounded<number>()
        yield* staticClient.stream(testFeed, {}).pipe(
          Stream.runForEach(element => Queue.offer(staticReceived, element)),
          Effect.forkScoped,
        )
        yield* Queue.offer(feed, 3)
        assert.strictEqual(yield* Queue.take(staticReceived), 3)
      }),
    )
  })
})
