import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { CredentialKind, credentialOf, provisionPolicy, provisionRule } from '../src/provision-policy.ts'

describe('fleet credential policy', () => {
  it('classifies existing CLI logins as rotating login state', () => {
    assert.deepStrictEqual(
      credentialOf({
        id: 'one',
        kind: 'claude',
        displayName: 'one',
        host: 'local',
        profileDir: null,
        secret: null,
        provider: null,
        enabled: true,
        priority: 0,
        labels: [],
        allowExtraUsage: false,
        createdAt: 0,
      }),
      { provider: 'claude', credentialKind: 'cli-oauth-login' },
    )
  })

  it('distinguishes per-device tokens from rotating logins and denies unspecified pairs', () => {
    const kind = Schema.decodeUnknownSync(CredentialKind)('cli-long-lived-token')
    const decisions = new Map([
      ['claude:cli-long-lived-token', 'copy'],
      ['copilot:cli-long-lived-token', 'copy'],
      ...['claude', 'codex', 'opencode', 'copilot', 'vibe'].map(provider => [`${provider}:cli-oauth-login`, 'relay'] as const),
      ...['anthropic', 'openai', 'deepseek', 'openrouter', 'opencode-go', 'opencode-zen', 'mistral'].map(provider => [`${provider}:api-key`, 'copy'] as const),
    ])
    for (const provider of [
      'claude',
      'copilot',
      'codex',
      'opencode',
      'vibe',
      'anthropic',
      'openai',
      'deepseek',
      'openrouter',
      'opencode-go',
      'opencode-zen',
      'mistral',
      'unknown',
    ]) {
      for (const credentialKind of ['api-key', 'cli-oauth-login', kind] as const) {
        assert.strictEqual(
          provisionRule(provisionPolicy, provider, credentialKind).decision,
          decisions.get(`${provider}:${credentialKind}`) ?? 'refuse',
          `${provider}:${credentialKind}`,
        )
      }
    }
  })
})
