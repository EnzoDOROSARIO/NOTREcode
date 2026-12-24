import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Exit, Fiber, Option, Schedule, Scope } from 'effect'
import { FetchHttpClient, HttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeNodeHttpServer, makeNodeListener } from '../src/node-server.ts'

/**
 * Node's `close` ends only the connections idle when it is called and waits on every other one until its client drops
 * it. An interrupted `notre status --server` left both kinds behind -- connections undici had dialed but never sent a
 * request on, and the keep-alive connection of an answer still in flight -- and an in-process `notre serve` took the 4 s
 * undici idles a socket to stop, past a 2 s hook. A stopping server waits on the requests it answers, never on a client.
 */
describe('a Node server stopping with a request in flight', () => {
  it.live('answers that request with Connection: close, so its connection does not hold the stop', () =>
    Effect.gen(function* () {
      const arrived = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const scope = yield* Scope.make()
      const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' }).pipe(Scope.provide(scope))
      const app = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (request.url === '/held') {
          yield* Deferred.succeed(arrived, undefined)
          yield* Deferred.await(release)
        }

        return HttpServerResponse.text('answered')
      })
      yield* server.serve(app).pipe(Scope.provide(scope))
      const url = HttpServer.formatAddress(server.address)
      const client = yield* HttpClient.HttpClient

      const held = yield* Effect.forkChild(client.get(`${url}/held`))
      yield* Deferred.await(arrived)
      const stopping = yield* Effect.forkChild(Scope.close(scope, Exit.void))
      // A refused request is the signal the listener closed: the stop began while `/held` was still in flight.
      yield* client.get(`${url}/probe`).pipe(Effect.repeat({ schedule: Schedule.spaced('10 millis') }), Effect.flip)
      yield* Deferred.succeed(release, undefined)

      const response = yield* Fiber.join(held)
      assert.strictEqual(yield* response.text, 'answered', 'the request in flight still gets its answer')
      assert.strictEqual(response.headers['connection'], 'close', 'and its connection ends with it instead of idling')
      yield* Fiber.join(stopping)
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )

  it.live('drops a connection that never sent a request instead of waiting for its client to close it', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' }).pipe(Scope.provide(scope))
      yield* server.serve(Effect.succeed(HttpServerResponse.text('answered'))).pipe(Scope.provide(scope))
      const url = HttpServer.formatAddress(server.address)
      const silent = yield* NodeSocket.makeNet({ host: '127.0.0.1', port: Number(new URL(url).port) })
      const reader = yield* silent.reader
      // An answered request on a later connection: the server accepted the silent one before it.
      const client = yield* HttpClient.HttpClient
      assert.strictEqual(yield* (yield* client.get(`${url}/ready`)).text, 'answered')

      // The client keeps its silent connection open: the stop completes only if the server drops it.
      yield* Scope.close(scope, Exit.void)
      const read = yield* Effect.exit(reader.pull)
      assert.isTrue(Exit.isFailure(read), 'the stopped server closed the connection nobody had sent a request on')
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  )
})

/**
 * A server that hands its port to the next one (`notre serve --restart`): the next one takes every new connection, and a
 * client that still holds one to this server may have a request on its way. Reset, that request is a page that failed.
 */
describe('a Node server handing its port over', () => {
  /** A listener that answers, handed over, with its scope closing: it accepts nothing more by the time this returns. */
  const handingOver = Effect.fn(function* (before: (url: string) => Effect.Effect<void, unknown, HttpClient.HttpClient | Scope.Scope>) {
    const scope = yield* Scope.make()
    const listener = yield* makeNodeListener({ port: 0, host: '127.0.0.1' }).pipe(Scope.provide(scope))
    yield* listener.server.serve(Effect.succeed(HttpServerResponse.text('answered'))).pipe(Scope.provide(scope))
    const url = HttpServer.formatAddress(listener.server.address)
    assert.isTrue(Option.isSome(yield* listener.descriptor), 'the next server needs the descriptor of the listening socket')
    yield* before(url)
    yield* listener.handOver
    const stopping = yield* Effect.forkChild(Scope.close(scope, Exit.void))
    yield* listener.descriptor.pipe(Effect.repeat({ until: Option.isNone, schedule: Schedule.spaced('1 millis') }))

    return { url, stopping }
  })

  it.live('answers a request sent on a connection it had accepted, and ends that connection with the answer', () =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const { url, stopping } = yield* handingOver(url => Effect.flatMap(client.get(url), response => Effect.asVoid(response.text)))
      const late = yield* client.get(url)
      assert.strictEqual(yield* late.text, 'answered', 'the port takes no new connection, so this went over the one kept open')
      assert.strictEqual(late.headers['connection'], 'close', 'the next request goes to the next server')
      yield* Fiber.join(stopping)
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  )

  it.live('drops the connections nobody asks on, so none of them holds its stop', () =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const pulled = yield* Deferred.make<Exit.Exit<unknown, unknown>>()
      const { stopping } = yield* handingOver(url =>
        Effect.gen(function* () {
          const silent = yield* NodeSocket.makeNet({ host: '127.0.0.1', port: Number(new URL(url).port) })
          const reader = yield* silent.reader
          yield* Effect.forkScoped(Effect.flatMap(Effect.exit(reader.pull), read => Deferred.succeed(pulled, read)))
          // Answered on a later connection, kept open and idle from here: the server accepted the silent one before it.
          yield* Effect.flatMap(client.get(url), response => response.text)
        }),
      )
      yield* Fiber.join(stopping)
      assert.isTrue(Exit.isFailure(yield* Deferred.await(pulled)), 'the silent connection was closed by the server')
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  )
})
