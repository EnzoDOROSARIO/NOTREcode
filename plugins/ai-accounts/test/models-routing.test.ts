import { assert, describe, it } from '@effect/vitest'
import { defineProvider, modelsInvoke, modelsList, modelsPlugin } from '@maocode/models'
import { Effect, Redacted, Stream, Tracer } from 'effect'
import { AiError, LanguageModel, type Response } from 'effect/ai'
import { accountsAdd, accountsList } from '../src/contracts.ts'
import { aiAccountsModelsPlugin } from '../src/models-routing.ts'
import { accountsKernel, recordingTracer, sentinel, withEnv } from './harness.ts'

const exhaustedKey = `${sentinel}-exhausted`

/** A provider that refuses one key for quota and answers with the alias of every other one: who paid is visible. */
const keyedProvider = defineProvider({
  id: 'keyed',
  version: '1.0.0',
  needsAccount: true,
  catalog: [{ name: 'm' }],
  languageModel: call =>
    LanguageModel.make({
      generateText: () =>
        Effect.fail(AiError.make({ module: 'Keyed', method: 'generateText', reason: new AiError.InvalidUserInputError({ description: 'stream only' }) })),
      streamText: () => {
        const key = call.apiKey === undefined ? '' : Redacted.value(call.apiKey)
        if (key === exhaustedKey)
          return Stream.fail(AiError.make({ module: 'Keyed', method: 'streamText', reason: new AiError.QuotaExhaustedError({ metadata: { key } }) }))
        const parts: Array<Response.StreamPartEncoded> = [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: `paid by ${call.account?.id ?? 'nobody'}` },
          { type: 'text-end', id: 't' },
          { type: 'finish', reason: 'stop', usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } },
        ]
        return Stream.fromIterable(parts)
      },
    }),
})

const env = { KEY_A: exhaustedKey, KEY_B: `${sentinel}-ok` }

describe('models.invoke through API-key accounts', () => {
  it.effect('a quota refusal before any output falls back to the next account and records the exhaustion', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const { kernel } = yield* accountsKernel({ plugins: [modelsPlugin({ usage: false }), keyedProvider, aiAccountsModelsPlugin()] })
      yield* kernel.invoke(accountsAdd, { id: 'key-a', kind: 'api', provider: 'keyed', secret: 'secret:KEY_A', priority: 0 })
      yield* kernel.invoke(accountsAdd, { id: 'key-b', kind: 'api', provider: 'keyed', secret: 'secret:KEY_B', priority: 1 })
      const parts = Array.from(
        yield* Stream.runCollect(kernel.stream(modelsInvoke, { model: 'keyed/m', messages: [{ role: 'user', content: 'hi' }] })).pipe(
          withEnv(env),
          Effect.provideService(Tracer.Tracer, tracer),
        ),
      )
      const text = parts.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join('')
      assert.strictEqual(text, 'paid by key-b')
      const finish = parts.at(-1)
      assert(finish?._tag === 'Finish')
      assert.strictEqual(finish.account, 'key-b')
      const views = yield* kernel.invoke(accountsList, { kind: 'api' })
      assert.isTrue(views.find(view => view.account.id === 'key-a')?.quota?.exhausted)
      const route = spans.find(span => span.name === 'models account route')
      assert.strictEqual(route?.attributes.get('account.fallback.from'), 'key-a')
      // Neither the provider's message (which echoes the key) nor any span leaks a key.
      const everything = JSON.stringify([views, spans.map(span => ({ name: span.name, attributes: [...span.attributes.entries()], events: span.events }))])
      assert.notInclude(everything, sentinel)

      // The next call skips the exhausted key without trying it.
      const again = Array.from(
        yield* Stream.runCollect(kernel.stream(modelsInvoke, { model: 'keyed/m', messages: [{ role: 'user', content: 'again' }] })).pipe(withEnv(env)),
      )
      assert.strictEqual(again.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join(''), 'paid by key-b')
    }),
  )

  it.effect('every account refused: one models error naming each account and the way out, never a key', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ plugins: [modelsPlugin({ usage: false }), keyedProvider, aiAccountsModelsPlugin()] })
      yield* kernel.invoke(accountsAdd, { id: 'key-a', kind: 'api', provider: 'keyed', secret: 'secret:KEY_A' })
      const error = yield* Effect.flip(
        Stream.runCollect(kernel.stream(modelsInvoke, { model: 'keyed/m', messages: [{ role: 'user', content: 'hi' }] })).pipe(withEnv(env)),
      )
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'quota')
      assert.match(error.message, /key-a \(already tried for this request\)\. .*wait for a reset/)
      assert.notInclude(error.message, sentinel)
    }),
  )

  // `mao setup` boots ['sessions', 'ai-accounts'] with no models plugin: the routing contributions must skip, not fail the generation.
  it.effect('loads beside ai-accounts alone, contributing nothing when models is off', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ plugins: [aiAccountsModelsPlugin()] })
      assert.deepStrictEqual(yield* kernel.invoke(accountsList, {}), [])
    }),
  )

  it.effect('models.list marks a provider available once it has an enabled API-key account; a pinned account bypasses routing', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ plugins: [modelsPlugin({ usage: false }), keyedProvider, aiAccountsModelsPlugin()] })
      assert.isFalse((yield* kernel.invoke(modelsList, {}))[0]?.available)
      yield* kernel.invoke(accountsAdd, { id: 'key-a', kind: 'api', provider: 'keyed', secret: 'secret:KEY_A' })
      yield* kernel.invoke(accountsAdd, { id: 'key-b', kind: 'api', provider: 'keyed', secret: 'secret:KEY_B', priority: 5 })
      assert.isTrue((yield* kernel.invoke(modelsList, {}))[0]?.available)
      const pinned = Array.from(
        yield* Stream.runCollect(kernel.stream(modelsInvoke, { model: 'keyed/m', account: 'key-b', messages: [{ role: 'user', content: 'hi' }] })).pipe(
          withEnv(env),
        ),
      )
      assert.strictEqual(pinned.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join(''), 'paid by key-b')
    }),
  )
})
