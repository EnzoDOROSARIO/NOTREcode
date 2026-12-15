import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { idempotencyKeyField } from '@notrecode/kernel/idempotency-key'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Exit, Fiber, Ref, Schedule, Schema, Scope, Stream } from 'effect'
import { connect } from '../src/client.ts'
import { type Authenticated, layerStaticTokens, serve } from '../src/index.ts'

/**
 * Owner item 6: one dropped connection drew a wall of "could not be read" rows, one per island whose read was in flight.
 * A read, or a write its contract declares idempotent, rides out the drop: it waits for the next connection and is sent
 * again, so the view keeps its last good data under the one reconnect bar. A write carrying an idempotency key rides it
 * out too, the kernel answering the repeat; any other write still fails: it may have run.
 */

const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: { project: 'p1' } }
const tokens = new Map([['alice-token', alice]])

const read = defineOperation({ id: 'test.reconnect.read', kind: 'query', input: Schema.Struct({}), output: Schema.Number })
const write = defineOperation({ id: 'test.reconnect.write', kind: 'mutation', input: Schema.Struct({}), output: Schema.Number })
const set = defineOperation({ id: 'test.reconnect.set', kind: 'mutation', idempotent: true, input: Schema.Struct({}), output: Schema.Number })
const keyed = defineOperation({
  id: 'test.reconnect.keyed',
  kind: 'mutation',
  input: Schema.Struct({ idempotencyKey: idempotencyKeyField }),
  output: Schema.Number,
  idempotencyKey: input => input.idempotencyKey,
})

/** Each operation's first call hangs (so the drop catches it in flight) and signals; every later one answers its count. */
const makePlugin = Effect.gen(function* () {
  const calls = yield* Ref.make(0)
  const inFlight = yield* Deferred.make<void>()

  const answer = Ref.updateAndGet(calls, count => count + 1).pipe(
    Effect.flatMap(count => (count === 1 ? Deferred.succeed(inFlight, undefined).pipe(Effect.andThen(Effect.never)) : Effect.succeed(count))),
  )
  const plugin = definePlugin({
    id: 'reconnect-fixtures',
    version: '1.0.0',
    operations: [read, write, set, keyed],
    setup: Effect.succeed([
      contribute(read).impl({ name: 'impl', run: () => answer }),
      contribute(write).impl({ name: 'impl', run: () => answer }),
      contribute(set).impl({ name: 'impl', run: () => answer }),
      contribute(keyed).impl({ name: 'impl', run: () => answer }),
    ]),
  })
  return { plugin, inFlight }
})

const serveKernel = (options: { readonly kernel: KernelShape; readonly port?: number }) =>
  serve({ expose: [read.id, write.id, set.id, keyed.id], port: options.port }).pipe(
    Effect.provideService(Kernel, options.kernel),
    Effect.provide(layerStaticTokens(tokens)),
  )

const dropAndCall = (call: 'query' | 'idempotent' | 'keyed' | 'write') =>
  Effect.gen(function* () {
    const fixtures = yield* makePlugin
    const kernel = yield* makeKernel([fixtures.plugin])
    const firstScope = yield* Scope.make()
    const first = yield* serveKernel({ kernel }).pipe(Scope.provide(firstScope))
    const port = Number(new URL(first.url).port)
    const client = yield* connect(first.wsUrl, { token: 'alice-token', reconnect: Schedule.spaced('1 hour') })

    const running = yield* (
      call === 'query'
        ? client.invoke(read, {})
        : call === 'idempotent'
          ? client.invoke(set, {})
          : call === 'keyed'
            ? client.invoke(keyed, { idempotencyKey: 'k1' })
            : client.invoke(write, {})
    ).pipe(Effect.exit, Effect.forkScoped)
    yield* Deferred.await(fixtures.inFlight)
    yield* Scope.close(firstScope, Exit.void)
    yield* client.status.pipe(
      Stream.filter(status => status === 'reconnecting'),
      Stream.take(1),
      Stream.runDrain,
    )
    // The keyed write's first call never settled: the server that answers the repeat is another one, as after a restart.
    const next = call === 'keyed' ? yield* makeKernel([fixtures.plugin]) : kernel
    yield* serveKernel({ kernel: next, port })
    yield* client.retryNow
    return yield* Fiber.join(running)
  })

describe('calls across a reconnect', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('a read the drop cut is sent again on the next connection and answers there', () =>
      Effect.gen(function* () {
        const exit = yield* dropAndCall('query')
        assert.deepStrictEqual(exit, Exit.succeed(2), 'the second server answered the read the first one never did')
      }),
    )

    it.effect('a write its contract declares idempotent is sent again too', () =>
      Effect.gen(function* () {
        const exit = yield* dropAndCall('idempotent')
        assert.deepStrictEqual(exit, Exit.succeed(2))
      }),
    )

    it.effect('a write carrying an idempotency key is sent again too', () =>
      Effect.gen(function* () {
        const exit = yield* dropAndCall('keyed')
        assert.deepStrictEqual(exit, Exit.succeed(2), 'sent again on the next connection instead of failing as maybe-run')
      }),
    )

    it.effect('any other write still fails with Disconnected: it may have run', () =>
      Effect.gen(function* () {
        const exit = yield* dropAndCall('write')
        assert.isTrue(Exit.isFailure(exit))
        assert.include(JSON.stringify(exit), 'Disconnected')
      }),
    )
  })
})
