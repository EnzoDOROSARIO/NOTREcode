import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { modelsPlugin, modelsRecommend, scriptedModels } from '@maocode/models'
import { Effect, Schema } from 'effect'
import type { AccountView, AuthState } from '../src/contracts.ts'
import { subscriptionRoute } from '../src/subscription-route.ts'

const agentsGet = defineOperation({
  id: 'agents.get',
  kind: 'query',
  description: 'One agent.',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String }),
  error: Schema.Struct({ _tag: Schema.Literal('AgentNotFound') }),
})

const configGet = defineOperation({
  id: 'config.get',
  kind: 'query',
  description: 'One setting.',
  input: Schema.Struct({ key: Schema.String }),
  output: Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Json })) }),
})

/** The agent runtimes that are loaded (`codex` only: OpenCode has none), and the configured default agent. */
const harness = (options: { readonly defaultAgent?: string }) =>
  definePlugin({
    id: 'harness',
    version: '1.0.0',
    operations: [agentsGet, configGet],
    setup: Effect.succeed([
      contribute(agentsGet).impl({
        name: 'runtimes',
        run: input => (input.id === 'codex' ? Effect.succeed({ id: input.id }) : Effect.fail({ _tag: 'AgentNotFound' as const })),
      }),
      contribute(configGet).impl({ name: 'config', run: () => Effect.succeed({ settings: [{ value: options.defaultAgent ?? 'default' }] }) }),
    ]),
  })

const view = (id: string, kind: 'codex' | 'opencode' | 'claude', auth: AuthState | null): AccountView => ({
  account: {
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
  },
  auth: auth === null ? null : { account: id, state: auth, method: null, detail: '', checkedAt: 0 },
  quota: null,
})

const kernelWith = (options: {
  readonly accounts: ReadonlyArray<AccountView>
  readonly defaultAgent?: string
  readonly checked?: Array<string>
  /** A replayed script (`MAOCODE_SCRIPTED_MODEL`), loaded beside the providers as the CLI loads it. */
  readonly scripted?: boolean
}) =>
  makeKernel([
    modelsPlugin({ usage: false }),
    ...(options.scripted === true ? [scriptedModels({ turns: [{ text: ['scripted answer'] }] })] : []),
    harness(options),
    definePlugin({
      id: 'route',
      version: '1.0.0',
      setup: Effect.succeed([
        subscriptionRoute({
          agents: { 'claude-code': 'claude', codex: 'codex' },
          list: Effect.succeed(options.accounts),
          // The CLI's own status command, as `accounts.status` runs it: the adopted Codex login is signed in.
          status: account => Effect.sync(() => (options.checked?.push(account), { state: account.startsWith('codex') ? 'authenticated' : 'unknown' })),
        }),
      ]),
    }),
  ])

describe('models.recommend with adopted subscriptions (dogfooding F7)', () => {
  it.effect('names the signed-in subscription agent as the cheapest usable route, checking a just-adopted login once', () =>
    Effect.gen(function* () {
      const checked: Array<string> = []
      // What `mao setup --yes` adopted in the dogfooding walk: Codex and OpenCode, never checked; OpenCode has no runtime.
      const kernel = yield* kernelWith({ accounts: [view('codex-default', 'codex', null), view('opencode-default', 'opencode', null)], checked })
      const recommended = yield* kernel.invoke(modelsRecommend, {})
      assert.deepStrictEqual(recommended.agents, ['codex'])
      assert.isTrue(recommended.usable, 'an adopted, signed-in subscription answers, so setup may call itself complete')
      assert.strictEqual(recommended.recommended, 'offline/default')
      assert.include(recommended.reason, 'your codex subscription runs turns through its official CLI as agent codex')
      assert.include(recommended.reason, '`mao config set agent-loop.defaultAgent codex`')
      assert.deepStrictEqual(checked, ['codex-default'], 'only kinds with a runtime are checked')
    }),
  )

  it.effect('offers nothing once it is the default agent, or when the login is signed out or has no runtime', () =>
    Effect.gen(function* () {
      const already = yield* kernelWith({ accounts: [view('codex-default', 'codex', 'authenticated')], defaultAgent: 'codex' })
      assert.deepStrictEqual((yield* already.invoke(modelsRecommend, {})).agents, [])
      const signedOut = yield* kernelWith({ accounts: [view('codex-default', 'codex', 'unauthenticated')] })
      assert.deepStrictEqual((yield* signedOut.invoke(modelsRecommend, {})).agents, [])
      const plain = yield* (yield* kernelWith({ accounts: [view('opencode-default', 'opencode', 'authenticated')] })).invoke(modelsRecommend, {})
      assert.deepStrictEqual([plain.agents, plain.runtimesMissing], [[], []], 'OpenCode has no agent runtime at all')
      assert.notInclude(plain.reason, 'subscription')
    }),
  )

  it.effect('a replayed script keeps the turn: no subscription is offered over it', () =>
    Effect.gen(function* () {
      // A demo, a recording or an acceptance test replays a script; offering Codex there sent the turn to the real CLI,
      // which spent a real subscription turn and ignored the script (the day-in-the-life run on a machine with a login).
      const kernel = yield* kernelWith({ accounts: [view('codex-default', 'codex', 'authenticated')], scripted: true })
      const recommended = yield* kernel.invoke(modelsRecommend, {})
      assert.deepStrictEqual([recommended.agents, recommended.runtimesMissing], [[], []])
      assert.notInclude(recommended.reason, 'subscription')
      assert.strictEqual(recommended.recommended, 'scripted/default')
    }),
  )

  it.effect('names a signed-in subscription whose runtime is not loaded, so setup turns the runtimes on first', () =>
    Effect.gen(function* () {
      // `claude-code` has no runtime in this harness, like the CLI before `mao plugins enable agent-runtimes`.
      const kernel = yield* kernelWith({ accounts: [view('claude-default', 'claude', 'authenticated')] })
      const recommended = yield* kernel.invoke(modelsRecommend, {})
      assert.deepStrictEqual([recommended.agents, recommended.runtimesMissing], [[], ['claude-code']])
      assert.isFalse(recommended.usable, 'a login whose runtime is off cannot answer yet')
      assert.include(recommended.reason, 'your claude subscription is not a model')
      assert.include(recommended.reason, '`mao plugins enable agent-runtimes`')
    }),
  )
})
