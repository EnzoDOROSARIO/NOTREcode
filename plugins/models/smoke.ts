/**
 * Opt-in smoke test against a real provider. Never run by `pnpm test`.
 *
 *   ANTHROPIC_API_KEY=… node plugins/models/smoke.ts
 *   SMOKE_MODEL=deepseek/deepseek-chat DEEPSEEK_API_KEY=… node plugins/models/smoke.ts
 *
 * Streams one answer that should call the offered tool, prints every part and the recorded usage.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { makeKernel } from '@maocode/kernel'
import { memoryUsageStore, usagePlugin, usageReport } from '@maocode/observability'
import { Config, Console, Effect, Layer, Option, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import {
  anthropicProvider,
  deepseekProvider,
  envSecrets,
  modelsConfig,
  modelsInvoke,
  modelsPlugin,
  openAiProvider,
  openRouterProvider,
  providerOf,
} from './src/index.ts'

const candidates = [
  { provider: 'anthropic', env: 'ANTHROPIC_API_KEY', model: 'anthropic/claude-haiku-4-5' },
  { provider: 'openai', env: 'OPENAI_API_KEY', model: 'openai/gpt-5-mini' },
  { provider: 'deepseek', env: 'DEEPSEEK_API_KEY', model: 'deepseek/deepseek-chat' },
  { provider: 'openrouter', env: 'OPENROUTER_API_KEY', model: 'openrouter/qwen/qwen3-coder' },
] as const

const program = Effect.gen(function* () {
  const requested = yield* Config.option(Config.String('SMOKE_MODEL'))
  const available = yield* Effect.filter(candidates, candidate => Effect.map(Config.option(Config.String(candidate.env)), Option.isSome))
  const chosen = Option.match(requested, {
    onNone: () => available[0],
    onSome: model => {
      const account = available.find(candidate => candidate.provider === providerOf(model))
      return account && { ...account, model }
    },
  })
  if (!chosen) {
    yield* Console.log(
      `No provider key set. Export one of ${candidates.map(candidate => candidate.env).join(', ')} (and optionally SMOKE_MODEL=provider/model).`,
    )
    return
  }
  const settings = { accounts: [{ id: 'smoke', provider: chosen.provider, apiKey: `secret:${chosen.env}` }] }
  const kernel = yield* makeKernel([usagePlugin, modelsPlugin(), anthropicProvider(), openAiProvider(), deepseekProvider(), openRouterProvider()]).pipe(
    Effect.provide(Layer.mergeAll(memoryUsageStore, modelsConfig(settings), envSecrets, FetchHttpClient.layer)),
  )
  yield* Console.log(`→ ${chosen.model}`)
  yield* kernel
    .stream(modelsInvoke, {
      model: chosen.model,
      system: 'You are terse.',
      maxOutputTokens: 512,
      messages: [{ role: 'user', content: 'Say hello in five words, then call get_time with timezone "Europe/Paris".' }],
      tools: [
        {
          name: 'get_time',
          description: 'Current time in a timezone',
          parameters: { type: 'object', properties: { timezone: { type: 'string' } }, required: ['timezone'] },
        },
      ],
    })
    .pipe(Stream.runForEach(part => Console.log(JSON.stringify(part))))
  const report = yield* kernel.invoke(usageReport, { groupBy: 'model' })
  yield* Console.log(`usage: ${JSON.stringify(report.groups)}`)
}).pipe(Effect.scoped)

NodeRuntime.runMain(program)
