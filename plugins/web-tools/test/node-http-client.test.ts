import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { HostHttpClient } from '@notrecode/runtime-contracts/host-http-client'
import { layerEnvSecrets } from '@notrecode/runtime-contracts/secrets'
import { ConfigProvider, Effect, Layer, Ref, type Scope } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { webFetch } from '../src/contracts.ts'
import { nodeWebToolsPlugin } from '../src/node.ts'
import { site } from './fixtures/site.ts'

const secrets = layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))))

const plugin = Effect.promise(() => nodeWebToolsPlugin({ fetch: { allowHosts: ['127.0.0.1'] } }))

const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope>) => it.live(name, () => Effect.scoped(body()))

describe('web-tools on a Node host uses the host HTTP client service', () => {
  live('an ordinary HttpClient in the surrounding context is not called: the plugin dials with its own client', () =>
    Effect.gen(function* () {
      const server = yield* site
      const calls = yield* Ref.make<ReadonlyArray<string>>([])
      const ordinary = HttpClient.make(request =>
        Ref.update(calls, seen => [...seen, request.url]).pipe(
          Effect.andThen(
            Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response('the ordinary client answered', { status: 200, headers: { 'content-type': 'text/html' } })),
            ),
          ),
        ),
      )
      const kernel = yield* makeKernel([yield* plugin]).pipe(Effect.provide(Layer.mergeAll(secrets, Layer.succeed(HttpClient.HttpClient, ordinary))))
      const page = yield* kernel.invoke(webFetch, { url: `${server.baseUrl}/article` })
      assert.lengthOf(yield* Ref.get(calls), 0, 'the ordinary HttpClient is not called')
      assert.include(page.content, 'Every value has **one** owner', 'the plugin’s own client fetched the page')
      assert.lengthOf(server.hits('/article'), 1)
    }),
  )

  live('calls the client from HostHttpClient', () =>
    Effect.gen(function* () {
      const server = yield* site
      const calls = yield* Ref.make<ReadonlyArray<string>>([])
      const hostClient = HttpClient.make(request =>
        Ref.update(calls, seen => [...seen, request.url]).pipe(
          Effect.andThen(
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response('<html><body><main><p>Host service answered.</p></main></body></html>', {
                  status: 200,
                  headers: { 'content-type': 'text/html' },
                }),
              ),
            ),
          ),
        ),
      )
      const kernel = yield* makeKernel([yield* plugin]).pipe(Effect.provide(Layer.mergeAll(secrets, Layer.succeed(HostHttpClient, hostClient))))
      const page = yield* kernel.invoke(webFetch, { url: `${server.baseUrl}/article` })
      assert.deepStrictEqual(yield* Ref.get(calls), [`${server.baseUrl}/article`])
      assert.include(page.content, 'Host service answered.')
      assert.lengthOf(server.requests, 0, 'the local server is not dialled')
    }),
  )
})
