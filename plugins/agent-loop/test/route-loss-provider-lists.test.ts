import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import {
  deepseekProvider,
  envSecrets,
  modelsConfig,
  modelsPlugin,
  type ModelsSettings,
  openAiCompatibleProvider,
  opencodeGoProvider,
  openRouterProvider,
} from '@notrecode/models'
import { ConfigProvider, Effect, Layer, Option, Schema } from 'effect'
import { FetchHttpClient, HttpServer, HttpServerResponse } from 'effect/http'
import { ThreadModelRoute } from '../src/contracts.ts'
import { routeLoss } from '../src/route-loss.ts'

/**
 * Which real providers retire a remembered model: only one whose full list NOTREcode reads from the provider's own API
 * (DeepSeek's `GET /models`). An aggregator, a plan gateway, a custom OpenAI-compatible server or a kept catalog standing in
 * for a failed read may leave models out, so a model they do not list still runs and the provider answers for it.
 */

/** A `GET /models` server answering every request with `status` and `body`. */
const modelListServer = (answer: { readonly status: number; readonly body: unknown }) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    return yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(Effect.succeed(HttpServerResponse.jsonUnsafe(answer.body, { status: answer.status })))
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
  })

const listed = { object: 'list', data: [{ id: 'current', object: 'model', type: 'chat' }] }

const accountsAt = (baseUrl: string): ModelsSettings => ({
  accounts: ['deepseek', 'openrouter', 'opencode-go', 'local'].map(provider => ({ id: provider, provider, apiKey: 'secret:ROUTE_LOSS_TEST_KEY', baseUrl })),
})

const lossOf = (settings: ModelsSettings) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([
      modelsPlugin(),
      deepseekProvider(),
      openRouterProvider(),
      opencodeGoProvider(),
      openAiCompatibleProvider({ id: 'local', baseUrl: 'http://127.0.0.1:1/v1', catalog: [{ name: 'current' }] }),
    ]).pipe(Effect.provide(Layer.mergeAll(modelsConfig(settings), envSecrets, FetchHttpClient.layer)))

    return (model: string) =>
      Effect.gen(function* () {
        const route = yield* Schema.decodeUnknownEffect(ThreadModelRoute)({ model, account: null, effort: null })

        return Option.getOrNull(yield* routeLoss(route).pipe(Effect.provideService(Kernel, kernel)))
      })
  })

/** The key the accounts reference, read whenever a provider resolves it (at its list read, not at boot). */
const withKey = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ ROUTE_LOSS_TEST_KEY: 'sk-route-loss-test' }))))

describe('a remembered model its real provider no longer lists', () => {
  it.live('is retired on a provider whose own API lists every model, and runs on one whose list may leave it out', () =>
    withKey(
      Effect.gen(function* () {
        const loss = yield* lossOf(accountsAt(yield* modelListServer({ status: 200, body: listed })))
        assert.strictEqual(yield* loss('deepseek/retired'), 'model-retired')
        assert.isNull(yield* loss('deepseek/current'))
        assert.isNull(yield* loss('openrouter/vendor/retired'), 'an aggregator keeps a short curated list')
        assert.isNull(yield* loss('opencode-go/retired'), 'a plan gateway keeps a curated row')
        assert.isNull(yield* loss('local/retired'), 'a custom OpenAI-compatible server may serve names it never lists')
      }),
    ),
  )

  it.live('runs when the read fails: the kept catalog that answers instead is curated, not complete', () =>
    withKey(
      Effect.gen(function* () {
        const loss = yield* lossOf(accountsAt(yield* modelListServer({ status: 503, body: { error: { message: 'unavailable' } } })))
        assert.isNull(yield* loss('deepseek/retired'))
      }),
    ),
  )
})
