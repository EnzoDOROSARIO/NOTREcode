import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { layerStaticTokens, serve } from '../src/index.ts'

/**
 * A browser-facing Node listener offers `permessage-deflate`; the browser always asks for it on the upgrade, so the
 * handshake response carries it and large JSON frames travel compressed with no client change. Node's global WebSocket
 * (undici) offers the extension too, so the test observes the same response a browser would.
 */
describe('Node WebSocket compression', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('negotiates permessage-deflate on the transport listener', () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([])
        const server = yield* serve({ expose: [] }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(new Map())))
        yield* Effect.acquireRelease(
          Effect.sync(() => new WebSocket(server.wsUrl)),
          socket => Effect.sync(() => socket.close()),
        ).pipe(
          Effect.flatMap(socket =>
            Effect.callback<void>(resume => {
              socket.addEventListener('open', () => resume(Effect.void))
              socket.addEventListener('error', () => resume(Effect.die(new Error('WebSocket failed to open'))))
            }).pipe(Effect.andThen(Effect.sync(() => socket.extensions))),
          ),
          Effect.tap(extensions => Effect.sync(() => assert.match(extensions, /permessage-deflate/u))),
          Effect.scoped,
        )
      }),
    )
  })
})
