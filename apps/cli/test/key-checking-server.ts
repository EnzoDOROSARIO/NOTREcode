import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Effect, Layer } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'

/**
 * A model server that lists its model only to a caller with `key`. `models list` alone calls an account ready without
 * reading its key; `--read` asks this server with the key, so the listed model says whether the command could resolve it.
 */
export const keyCheckingServer = Effect.fn('key checking server')(function* (key: string) {
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.map(HttpServerRequest.HttpServerRequest, request =>
        request.headers['authorization'] === `Bearer ${key}`
          ? HttpServerResponse.jsonUnsafe({ object: 'list', data: [{ id: 'for-the-key', object: 'model' }] })
          : HttpServerResponse.empty({ status: 401 }),
      ),
    )

    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  return {
    accounts: JSON.stringify([{ id: 'handed', provider: 'house', apiKey: 'secret:HANDED', baseUrl, models: ['kept'] }]),
    list: ['models', 'list', '--provider', 'house', '--read'],
    /** The row only the key opens, and the one every caller sees. */
    opened: 'house/for-the-key',
    kept: 'house/kept',
  }
})
