import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Effect, Layer, Queue, Redacted } from 'effect'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeDiscordRest } from '../src/rest.ts'

export interface Call {
  readonly method: string
  readonly path: string
  readonly authorization: string | undefined
  readonly body: unknown
}

/**
 * Discord's REST API on a loopback socket: it records each call and answers from a script (a status and a body per call,
 * then 200 with a fresh id). Nothing leaves the machine.
 */
export const fakeDiscord = (script: ReadonlyArray<{ readonly status: number; readonly body: object }>) =>
  Effect.gen(function* () {
    const calls: Array<Call> = []
    const pending: Array<{ readonly status: number; readonly body: object }> = []
    const arrived = yield* Queue.unbounded<Call>()
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const url = new URL(request.url, 'http://fixture')
          const call = {
            method: request.method,
            path: `${url.pathname}${url.search}`,
            authorization: request.headers.authorization,
            body: yield* request.json,
          }
          calls.push(call)
          yield* Queue.offer(arrived, call)
          const answer = pending.shift() ?? script[calls.length - 1] ?? { status: 200, body: { id: `id-${calls.length}` } }
          return HttpServerResponse.setHeader(HttpServerResponse.jsonUnsafe(answer.body, { status: answer.status }), 'connection', 'close')
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
    const rest = yield* makeDiscordRest({ token: Redacted.make('test-bot-token'), baseUrl }).pipe(Effect.provide(FetchHttpClient.layer))
    return {
      rest,
      calls,
      baseUrl,
      /** The answer to the next call, whatever the script says. */
      respondNext: (answer: { readonly status: number; readonly body: object }) => pending.push(answer),
      nextCall: Queue.take(arrived).pipe(Effect.timeout('4 seconds')),
    }
  })
