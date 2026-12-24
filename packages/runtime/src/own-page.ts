import { makeNodeListener } from '@notrecode/transport'
import type { MountedApp } from '@notrecode/transport/http-mount'
import { Duration, Effect, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpServer } from 'effect/http'

class PageUnanswered extends Schema.TaggedError<PageUnanswered>()('PageUnanswered', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * Asks `app` for its page as a browser would, over a loopback address of its own that closes right after. What the page
 * costs its first reader is paid here, by a server nobody waits on yet.
 */
export const answersPage = Effect.fn('runtime server own page')(function* (options: { readonly app: MountedApp; readonly within: Duration.Duration }) {
  yield* Effect.gen(function* () {
    const { server } = yield* makeNodeListener({ port: 0, host: '127.0.0.1' })
    yield* server.serve(options.app)
    const client = yield* HttpClient.HttpClient
    const response = yield* client.get(HttpServer.formatAddress(server.address), { headers: { accept: 'text/html', connection: 'close' } })
    yield* response.arrayBuffer
  }).pipe(
    Effect.scoped,
    Effect.provide(FetchHttpClient.layer),
    Effect.timeoutOrElse({
      duration: options.within,
      orElse: () =>
        Effect.fail(
          new PageUnanswered({
            message: `this server did not answer its own page within ${Duration.format(options.within)}, so it leaves the port to the one that serves`,
            hint: 'Run `notre serve --restart` once the machine is less busy.',
          }),
        ),
    }),
  )
})
