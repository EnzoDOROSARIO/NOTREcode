import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { adoptTurnsRuntimesOn } from '../src/adopt-runtimes.ts'
import { type Account, accountsAdopt } from '../src/contracts.ts'

const agentsGet = defineOperation({
  id: 'agents.get',
  kind: 'query',
  description: 'One agent.',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String }),
  error: Schema.Struct({ _tag: Schema.Literal('AgentNotFound') }),
})

const pluginsEnable = defineOperation({
  id: 'plugins.enable',
  kind: 'mutation',
  description: 'Turns a plugin on.',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String }),
})

const adopted = (id: string, kind: 'claude' | 'codex'): Account => ({
  id,
  kind,
  displayName: id,
  host: 'local',
  profileDir: `/profiles/${id}`,
  secret: null,
  provider: null,
  enabled: true,
  priority: 0,
  labels: [],
  allowExtraUsage: false,
  createdAt: 0,
})

/** An adopt that creates `accounts`, the agents `loaded` answer agents.get, and plugins.enable records what it turned on. */
const kernelWith = (options: { readonly accounts: ReadonlyArray<Account>; readonly loaded: Array<string>; readonly enabled: Array<string> }) =>
  makeKernel([
    definePlugin({
      id: 'harness',
      version: '1.0.0',
      operations: [accountsAdopt, agentsGet, pluginsEnable],
      setup: Effect.succeed([
        contribute(accountsAdopt).impl({ name: 'store', run: () => Effect.succeed({ adopted: [...options.accounts], skipped: [], runtimesEnabled: false }) }),
        contribute(agentsGet).impl({
          name: 'runtimes',
          run: input => (options.loaded.includes(input.id) ? Effect.succeed({ id: input.id }) : Effect.fail({ _tag: 'AgentNotFound' as const })),
        }),
        contribute(pluginsEnable).impl({
          name: 'manager',
          run: input =>
            Effect.sync(() => {
              options.enabled.push(input.id)
              options.loaded.push('claude-code', 'codex')
              return { id: input.id }
            }),
        }),
        adoptTurnsRuntimesOn({ 'claude-code': 'claude', codex: 'codex' }),
      ]),
    }),
  ])

describe('adopting a login turns its runtime on (daily-drive P3)', () => {
  it.effect('a Claude or Codex login whose agent is not loaded turns agent-runtimes on in the same call', () =>
    Effect.gen(function* () {
      const enabled: Array<string> = []
      const kernel = yield* kernelWith({ accounts: [adopted('claude-default', 'claude')], loaded: [], enabled })
      const result = yield* kernel.invoke(accountsAdopt, {})
      assert.deepStrictEqual(enabled, ['agent-runtimes'])
      assert.isTrue(result.runtimesEnabled)
    }),
  )

  it.effect('nothing adopted, or the runtime already loaded, leaves the plugins as they are', () =>
    Effect.gen(function* () {
      const enabled: Array<string> = []
      const none = yield* kernelWith({ accounts: [], loaded: [], enabled })
      assert.isFalse((yield* none.invoke(accountsAdopt, {})).runtimesEnabled)
      const loaded = yield* kernelWith({ accounts: [adopted('codex-default', 'codex')], loaded: ['codex'], enabled })
      assert.isFalse((yield* loaded.invoke(accountsAdopt, {})).runtimesEnabled)
      assert.deepStrictEqual(enabled, [])
    }),
  )
})
