import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { Clock, Effect, Exit, Schedule, Scope, Stream } from 'effect'
import { connect } from '../src/client.ts'
import { type Authenticated, layerStaticTokens, serve } from '../src/index.ts'
import { logAppend, makeFixtures } from './fixtures.ts'

/**
 * The page's reconnect bar (owner round 12): after a drop the client says which attempt waits and when it dials, and
 * Retry now dials at once instead of waiting out the delay.
 */

const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: { project: 'p1' } }
const tokens = new Map([['alice-token', alice]])

const serveKernel = (options: { readonly kernel: KernelShape; readonly port?: number }) =>
  serve({ expose: ['log.append'], port: options.port }).pipe(Effect.provideService(Kernel, options.kernel), Effect.provide(layerStaticTokens(tokens)))

describe('retry now', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('publishes the waiting attempt and dials at once when asked, not after the delay', () =>
      Effect.gen(function* () {
        const fixtures = yield* makeFixtures
        const kernel = yield* makeKernel([fixtures.plugin])
        const firstScope = yield* Scope.make()
        const first = yield* serveKernel({ kernel }).pipe(Scope.provide(firstScope))
        const port = Number(new URL(first.url).port)
        // An hour between attempts: only Retry now can bring the client back inside the test's timeout.
        const client = yield* connect(first.wsUrl, { token: 'alice-token', reconnect: Schedule.spaced('1 hour') })

        const before = yield* Clock.currentTimeMillis
        yield* Scope.close(firstScope, Exit.void)
        const waiting = yield* client.nextAttempt.pipe(
          Stream.filter(next => next !== undefined),
          Stream.runHead,
        )
        const next = waiting._tag === 'Some' ? waiting.value : undefined
        assert.strictEqual(next?.attempt, 1, 'the first retry is attempt 1')
        assert.isAtLeast((next?.at ?? 0) - before, 3_500_000, 'it dials after the schedule’s delay')

        yield* serveKernel({ kernel, port })
        yield* client.retryNow
        yield* client.status.pipe(
          Stream.filter(status => status === 'connected'),
          Stream.take(1),
          Stream.runDrain,
        )
        const cleared = yield* client.nextAttempt.pipe(Stream.runHead)
        assert.isUndefined(cleared._tag === 'Some' ? cleared.value : 'none', 'nothing waits once connected')
        assert.strictEqual((yield* client.invoke(logAppend, { text: 'back' })).cursor, '1', 'calls run again')
      }),
    )
  })
})
