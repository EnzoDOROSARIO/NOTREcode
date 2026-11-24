import { describe, expect, it } from '@effect/vitest'
import { FetchHttpClient } from 'effect/http'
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
})
