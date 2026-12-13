import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ModelError } from '../src/contracts.ts'
import { deepseekProvider } from '../src/deepseek.ts'
import { ask, collect, modelsKernel } from './harness.ts'

/**
 * The one string a gateway page and only a gateway page carries: a failure that reaches a person or a log must not
 * repeat it. Cloudflare and friends answer an upstream failure with a branded HTML page, several kilobytes of it.
 */
const sentinel = 'SENTINEL-2f7c8a1b-gateway'
const gatewayPage = [
  '<!DOCTYPE html>',
  '<html><head><title>502 Bad Gateway</title></head>',
  `<body><h1>Bad gateway</h1><p>Ray ID ${sentinel}</p><p>cloudflare</p></body></html>`,
].join('')

const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ DEEPSEEK_TEST_KEY: 'sk-deepseek-test' }))

/** A real HTTP server answering every request with one status and body: what a gateway in front of a provider does. */
const gateway = (status: number, headers: Readonly<Record<string, string>>, body: string = gatewayPage) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          yield* HttpServerRequest.HttpServerRequest

          return HttpServerResponse.text(body, { status, headers: { 'content-type': 'text/html', ...headers } })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return baseUrl
  })

/** One OpenAI-compatible call against that server, with the plugin's retry wrapper off: the mapping, not a retry. */
const failure = (status: number, headers: Readonly<Record<string, string>> = {}, body?: string) =>
  Effect.gen(function* () {
    const baseUrl = yield* gateway(status, headers, body)
    const kernel = yield* modelsKernel([deepseekProvider()], {
      accounts: [{ id: 'work', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_TEST_KEY', baseUrl }],
    })
    return yield* Effect.flip(collect(kernel, ask('deepseek/deepseek-chat', 'hi')))
  }).pipe(Effect.provide(environment))

/** Everything the failure would put on the wire: a message, a hint, a log line, a stored run event. */
const encoded = (error: ModelError) => JSON.stringify(Schema.encodeSync(ModelError)(error))

describe('a gateway failure behind a provider', () => {
  it.effect('a 502 HTML page keeps its status and the wait it asked for, and never pastes the page', () =>
    Effect.gen(function* () {
      const error = yield* failure(502, { 'retry-after': '3' })
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.status, 502)
      assert.strictEqual(error.reason, 'server')
      assert.strictEqual(error.retryAfterMillis, 3_000, 'the retry-after the gateway sent, in millis')
      assert.include(error.message, 'deepseek')
      assert.include(error.message, 'temporary server failure')
      const wire = encoded(error)
      assert.notInclude(wire, sentinel)
      assert.notInclude(wire, 'cloudflare')
      assert.notInclude(wire, '<html')
      assert.notInclude(wire, 'Bad gateway')
    }),
  )

  it.effect('500 and 504 are server failures with no wait when the header is absent', () =>
    Effect.gen(function* () {
      const internal = yield* failure(500)
      assert(internal._tag === 'ModelError')
      assert.strictEqual(internal.status, 500)
      assert.strictEqual(internal.reason, 'server')
      assert.isUndefined(internal.retryAfterMillis)
      assert.notInclude(encoded(internal), sentinel)

      const timeout = yield* failure(504)
      assert(timeout._tag === 'ModelError')
      assert.strictEqual(timeout.status, 504)
      assert.strictEqual(timeout.reason, 'server')
      assert.notInclude(encoded(timeout), sentinel)
    }),
  )

  it.effect('a malformed retry-after is ignored rather than becoming an infinite wait', () =>
    Effect.gen(function* () {
      const error = yield* failure(503, { 'retry-after': 'soon' })
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.status, 503)
      assert.strictEqual(error.reason, 'overloaded')
      assert.isUndefined(error.retryAfterMillis)
      assert.include(error.message, 'deepseek')
      assert.include(error.message, 'overloaded')
      assert.notInclude(encoded(error), sentinel)
    }),
  )

  it.effect('the retry-after date form becomes a delay measured from the failure', () =>
    Effect.gen(function* () {
      // The plugin measures the date against the failure instant it reads from `Clock`, which @effect/vitest pins at the
      // epoch: a date three seconds later is a three-second wait.
      const error = yield* failure(502, { 'retry-after': new Date(3_000).toUTCString() })
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.retryAfterMillis, 3_000, 'the date form is a wait, not an absence')
    }),
  )

  it.effect('a rejected credential and a rejected request keep their own classification', () =>
    Effect.gen(function* () {
      const unauthorized = yield* failure(
        401,
        { 'content-type': 'application/json' },
        JSON.stringify({ error: { message: 'invalid api key', type: 'invalid_request_error' } }),
      )
      assert(unauthorized._tag === 'ModelError')
      assert.strictEqual(unauthorized.reason, 'auth')
      assert.notStrictEqual(unauthorized.reason, 'server')
      assert.isUndefined(unauthorized.retryAfterMillis)

      const rejected = yield* failure(
        400,
        { 'content-type': 'application/json', 'retry-after': '3' },
        JSON.stringify({ error: { message: 'bad model', type: 'invalid_request_error' } }),
      )
      assert(rejected._tag === 'ModelError')
      assert.strictEqual(rejected.reason, 'invalid-request')
      assert.isFalse(rejected.retryable)
      assert.isUndefined(rejected.retryAfterMillis, 'a client error the provider will not fix on a retry carries no wait')
    }),
  )
})
