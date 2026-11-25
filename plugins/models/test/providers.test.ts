import { describe, expect, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { memoryUsageStore, usagePlugin } from '@maocode/observability'
import { Effect } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { modelsList } from '../src/contracts.ts'
import { knownProviderIds, modelProviderPlugins, modelsPlugins } from '../src/providers.ts'

const account = (provider: string, id: string) => ({ id, provider, apiKey: 'secret:TEST_KEY' })

describe('model providers from settings', () => {
  it('knows the first-party providers, opencode-go included', () => {
    expect([...knownProviderIds].sort()).toEqual(['anthropic', 'deepseek', 'openai', 'opencode-go', 'openrouter'])
  })

  it('serves a custom provider once even when several accounts name it', () => {
    const ids = modelProviderPlugins(
      { accounts: [account('opencode-go', 'alex'), account('anthropic', 'work'), account('acme', 'one'), account('acme', 'two')] },
      FetchHttpClient.layer,
    ).map(plugin => plugin.id)
    expect(ids.filter(id => id === 'models-acme')).toHaveLength(1)
    expect(ids).toContain('models-opencode-go')
    expect(new Set(ids).size, 'no provider is registered twice').toBe(ids.length)
  })

  it('bundles the models plugin with its providers', () => {
    const ids = modelsPlugins({ accounts: [account('opencode-go', 'alex')] }, FetchHttpClient.layer).map(plugin => plugin.id)
    expect(ids[0]).toBe('models')
    expect(ids).toContain('models-opencode-go')
  })

  // The providers read `currentSettings` in their own setup: without ModelsConfig there, every model is unavailable and
  // `mao models list` answers "no account" for an account that a turn then uses (the CLI wires providers through here).
  it.effect('a configured account marks its models available through the plugins this function wires', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        usagePlugin,
        ...modelsPlugins(
          {
            accounts: [
              account('opencode-go', 'alex'),
              account('anthropic', 'work'),
            ],
          },
          FetchHttpClient.layer,
        ),
      ]).pipe(Effect.provide(memoryUsageStore))
      const listed = yield* kernel.invoke(modelsList, {})
      const available = new Map(listed.map(model => [model.id, model.available]))
      expect(available.get('opencode-go/deepseek-v4.1-flash')).toBe(true)
      expect(available.get('anthropic/claude-haiku-4-5')).toBe(true)
      expect(available.get('deepseek/deepseek-chat')).toBe(false)
    }),
  )
})
