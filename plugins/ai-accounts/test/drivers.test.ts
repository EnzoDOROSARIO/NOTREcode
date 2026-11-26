import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import type { Account, Candidate } from '../src/contracts.ts'
import { drivers, profileEnvironment, ShellCommands } from '../src/drivers.ts'
import { rankBy } from '../src/strategies.ts'

const output = (stdout: ReadonlyArray<string>, exitCode = 0, stderr: ReadonlyArray<string> = []) => ({ exitCode, stdout, stderr })

describe('profile environment', () => {
  it('selects each CLI profile by its own variable and removes inherited credentials that would win over it', () => {
    assert.deepStrictEqual(profileEnvironment('claude', '/p/a'), {
      CLAUDE_CONFIG_DIR: '/p/a',
      ANTHROPIC_API_KEY: null,
      ANTHROPIC_AUTH_TOKEN: null,
      CLAUDE_CODE_OAUTH_TOKEN: null,
    })
    assert.deepStrictEqual(profileEnvironment('codex', '/p/b'), { CODEX_HOME: '/p/b' })
    assert.deepStrictEqual(profileEnvironment('opencode', '/p/c'), {
      XDG_CONFIG_HOME: '/p/c/config',
      XDG_DATA_HOME: '/p/c/data',
      XDG_STATE_HOME: '/p/c/state',
      XDG_CACHE_HOME: '/p/c/cache',
    })
    assert.deepStrictEqual(profileEnvironment('copilot', '/p/d'), { COPILOT_HOME: '/p/d', COPILOT_GITHUB_TOKEN: null, GH_TOKEN: null, GITHUB_TOKEN: null })
    assert.deepStrictEqual(profileEnvironment('vibe', '/p/e'), { VIBE_HOME: '/p/e', MISTRAL_API_KEY: null })
  })

  it('renders one copyable shell line that unsets credentials and quotes paths', () => {
    assert.strictEqual(
      ShellCommands.line({ environment: profileEnvironment('claude', "/home/me/it's here"), command: ['claude', 'auth', 'login'] }),
      `env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR='/home/me/it'\\''s here' claude auth login`,
    )
    assert.strictEqual(ShellCommands.line({ environment: profileEnvironment('codex', '/p/b'), command: ['codex', 'login'] }), 'CODEX_HOME=/p/b codex login')
  })

  it('renders the fleet.run script with shell builtins only, so the worker starts just the CLI', () => {
    assert.strictEqual(
      ShellCommands.script({ environment: profileEnvironment('claude', "/home/me/it's here"), command: ['claude', 'auth', 'status'] }),
      `(unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN; CLAUDE_CONFIG_DIR='/home/me/it'\\''s here' exec claude auth status)`,
    )
    assert.strictEqual(
      ShellCommands.script({ environment: profileEnvironment('codex', '/p/b'), command: ['codex', 'login', 'status'] }),
      '(CODEX_HOME=/p/b exec codex login status)',
    )
  })
})

describe('auth status parsing', () => {
  const claude = drivers.claude.status
  const codex = drivers.codex.status
  const opencode = drivers.opencode.status

  it('claude auth status --json', () => {
    assert(claude !== null)
    // The shape claude 2.1.314 prints for a profile without a login.
    const signedOut = claude.parse(output([JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty', configDirectory: '/p/a' })]))
    assert.strictEqual(signedOut.state, 'unauthenticated')
    assert.deepInclude(claude.parse(output([JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })])), { state: 'authenticated', method: 'claude.ai' })
    assert.strictEqual(claude.parse(output(['Error: something else'], 1)).state, 'unknown')
  })

  it('codex login status prints on stderr and exits 1 when signed out', () => {
    assert(codex !== null)
    assert.deepInclude(codex.parse(output([], 0, ['Logged in using ChatGPT'])), { state: 'authenticated', method: 'chatgpt' })
    assert.deepInclude(codex.parse(output(['Logged in using an API key - sk-…'])), { state: 'authenticated', method: 'api-key' })
    assert.strictEqual(codex.parse(output([], 1, ['Not logged in'])).state, 'unauthenticated')
  })

  it('opencode auth list', () => {
    assert(opencode !== null)
    assert.strictEqual(opencode.parse(output(['No authenticated integrations'])).state, 'unauthenticated')
    assert.strictEqual(opencode.parse(output(['● OpenCode Go api'])).state, 'authenticated')
    assert.strictEqual(opencode.parse(output([], 3)).state, 'unknown')
  })

  it('copilot has no status command: the driver says so with a recovery path', () => {
    assert.isNull(drivers.copilot.status)
    assert.match(drivers.copilot.statusUnknown, /accounts\.login/)
  })
})

describe('quota parsing', () => {
  it("Claude Code's get_usage reply: plan windows, model-scoped windows and extra usage", () => {
    const probe = drivers.claude.quota
    assert(probe !== null)
    const reply = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'maocode-usage',
        response: {
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 42, resets_at: '2026-11-24T12:00:00.000Z', limit_dollars: null },
            seven_day: { utilization: 100, resets_at: '2026-11-27T00:00:00.000Z' },
            seven_day_opus: null,
            seven_day_sonnet: { utilization: 10, resets_at: null },
            extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, utilization: 24.68, currency: 'USD', decimal_places: 2 },
            model_scoped: [{ display_name: 'Fable', utilization: 7, resets_at: '2026-11-27T00:00:00.000Z' }],
          },
        },
      },
    })
    assert.isTrue(probe.done(reply))
    assert.isFalse(probe.done(JSON.stringify({ type: 'system', subtype: 'init' })))
    const reading = Option.getOrThrow(probe.parse(['{"type":"system"}', reply]))
    assert.deepStrictEqual(
      reading.windows.map(window => [window.id, window.kind, window.usedPercent, window.resetsAt]),
      [
        ['five_hour', 'session', 42, Date.parse('2026-11-24T12:00:00.000Z')],
        ['seven_day', 'weekly', 100, Date.parse('2026-11-27T00:00:00.000Z')],
        ['seven_day_sonnet', 'model', 10, null],
        ['model:fable', 'model', 7, Date.parse('2026-11-27T00:00:00.000Z')],
      ],
    )
    assert.deepStrictEqual(reading.extraUsage, { enabled: true, usedPercent: 24.68, used: 12.34, monthlyLimit: 50, currency: 'USD' })
    assert.isNull(reading.unavailable)
  })

  it('a refused or plan-less Claude reply is unknown with the reason, not zero', () => {
    const probe = drivers.claude.quota
    assert(probe !== null)
    const refused = Option.getOrThrow(
      probe.parse([JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: 'maocode-usage', error: 'Not logged in' } })]),
    )
    assert.match(refused.unavailable ?? '', /Not logged in/)
    const planLess = Option.getOrThrow(
      probe.parse([
        JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'maocode-usage', response: { rate_limits_available: false } } }),
      ]),
    )
    assert.match(planLess.unavailable ?? '', /no plan usage/)
    assert.isTrue(Option.isNone(probe.parse(['not json'])))
  })

  it("Codex app-server's account/rateLimits/read reply: primary and secondary by duration", () => {
    const probe = drivers.codex.quota
    assert(probe !== null)
    const reply = JSON.stringify({
      id: 2,
      result: {
        rateLimits: {
          limitId: 'codex',
          planType: 'pro',
          primary: { usedPercent: 12.5, resetsAt: 1_764_000_000, windowDurationMins: 300 },
          secondary: { usedPercent: 60, resetsAt: null, windowDurationMins: 10080 },
        },
      },
    })
    assert.isFalse(probe.done(JSON.stringify({ id: 1, result: { userAgent: 'codex' } })))
    assert.isTrue(probe.done(reply))
    const reading = Option.getOrThrow(probe.parse([reply]))
    assert.deepStrictEqual(reading.windows, [
      { id: 'primary', label: 'Session', kind: 'session', usedPercent: 12.5, resetsAt: 1_764_000_000_000, windowMinutes: 300 },
      { id: 'secondary', label: 'Weekly', kind: 'weekly', usedPercent: 60, resetsAt: null, windowMinutes: 10080 },
    ])
    const go = Option.getOrThrow(probe.parse([JSON.stringify({ id: 2, result: { rateLimits: { planType: 'go', primary: { usedPercent: 3 } } } })]))
    assert.strictEqual(go.windows[0]?.kind, 'monthly')
    const refused = Option.getOrThrow(probe.parse([JSON.stringify({ id: 2, error: { message: 'not signed in' } })]))
    assert.match(refused.unavailable ?? '', /not signed in/)
  })

  it('OpenCode and Copilot have no sanctioned quota source and say so', () => {
    assert.isNull(drivers.opencode.quota)
    assert.isNull(drivers.copilot.quota)
    assert.match(drivers.opencode.quotaUnknown, /unknown/)
  })
})

const account = (id: string, priority: number, createdAt = 0): Account => ({
  id,
  kind: 'claude',
  displayName: id,
  host: 'local',
  profileDir: `/p/${id}`,
  secret: null,
  provider: null,
  enabled: true,
  priority,
  labels: [],
  allowExtraUsage: false,
  createdAt,
})

const candidate = (id: string, priority: number, remainingPercent: number | null, lastUsedAt: number | null): Candidate => ({
  account: account(id, priority),
  remainingPercent,
  lastUsedAt,
})

describe('strategies', () => {
  const candidates = [candidate('a', 2, 80, 30), candidate('b', 0, null, null), candidate('c', 1, 95, 10), candidate('d', 1, 20, 20)]

  it('priority: lowest first, ties by creation then id', () => {
    assert.deepStrictEqual(rankBy.priority(candidates), ['b', 'c', 'd', 'a'])
  })

  it('most-remaining: most quota left first, unknown quota last', () => {
    assert.deepStrictEqual(rankBy.mostRemaining(candidates), ['c', 'a', 'd', 'b'])
  })

  it('round-robin: never used first, then least recently used', () => {
    assert.deepStrictEqual(rankBy.roundRobin(candidates), ['b', 'c', 'd', 'a'])
  })

  it("sticky: the thread's account first while usable, else priority", () => {
    assert.deepStrictEqual(rankBy.sticky(candidates, 'a'), ['a', 'b', 'c', 'd'])
    assert.deepStrictEqual(rankBy.sticky(candidates, 'gone'), ['b', 'c', 'd', 'a'])
    assert.deepStrictEqual(rankBy.sticky(candidates, null), ['b', 'c', 'd', 'a'])
  })
})
