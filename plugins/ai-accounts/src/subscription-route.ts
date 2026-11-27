import { contribute, Kernel, whenLoaded } from '@maocode/kernel'
import { type ModelRecommendation, modelsRecommend } from '@maocode/models'
import { Effect, Option, Schema } from 'effect'
import type { AccountKind, AccountView, AuthState } from './contracts.ts'

const DefaultAgent = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Json })) })

/** The configured `agent-loop.defaultAgent`; `default` (the native loop) when the config plugin is not loaded. */
const defaultAgent = Effect.gen(function* () {
  const kernel = yield* Kernel
  const read = yield* Effect.option(kernel.invokeEncoded('config.get', { key: 'agent-loop.defaultAgent' }))
  const value = Option.flatMap(read, Schema.decodeUnknownOption(DefaultAgent)).pipe(Option.flatMap(decoded => Option.fromNullishOr(decoded.settings[0]?.value)))
  return Option.isSome(value) && typeof value.value === 'string' ? value.value : 'default'
})

/** The agent is loaded when `agents.get` answers for it (agent-runtimes registers `codex` and `claude-code`). */
const isLoaded = (agent: string) => Effect.flatMap(Effect.service(Kernel), kernel => Effect.isSuccess(kernel.invokeEncoded('agents.get', { id: agent })))

/**
 * A replayed script (`MAOCODE_SCRIPTED_MODEL`) answers every call itself: offering a signed-in subscription instead sent
 * a scripted demo, a recording or a test to the real CLI, which spent a real turn and ignored the script. When a
 * non-offline provider beyond the scripted one can answer, the choice is the user's again.
 */
const scriptedOnly = Effect.flatMap(Effect.service(Kernel), kernel =>
  Effect.map(Effect.option(kernel.invokeEncoded('models.list', {})), read => {
    const models = Option.flatMap(read, Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ provider: Schema.String, available: Schema.Boolean })))).pipe(
      Option.getOrElse(() => []),
    )
    const providers = new Set(models.filter(model => model.available).map(model => model.provider))
    return providers.has('scripted') && ![...providers].some(provider => provider !== 'scripted' && provider !== 'offline')
  }),
)

/**
 * Dogfooding F7: `mao setup --yes` adopted the Codex and OpenCode logins and still picked `offline/default`, because a
 * subscription is not a model route: its turns run through the official CLI as an external agent. `models.recommend`
 * now names those agents (`agents`) while one is usable (an enabled account its CLI reports signed in, its runtime
 * loaded) and is not already the default agent, and says why in `reason`; the setup step then makes it the default
 * agent. A signed-in subscription whose runtime is not loaded is named in `runtimesMissing`, so setup can turn the
 * runtimes on first. A login never checked (just adopted) is checked once through its CLI's own status command.
 */
export const subscriptionRoute = (options: {
  readonly agents: Readonly<Record<string, Exclude<AccountKind, 'api'>>>
  readonly list: Effect.Effect<ReadonlyArray<AccountView>, unknown>
  readonly status: (account: string) => Effect.Effect<{ readonly state: AuthState }, unknown, Kernel>
}) =>
  whenLoaded(
    contribute(modelsRecommend).finalize({
      name: 'subscriptions',
      map: (recommendation): Effect.Effect<ModelRecommendation, never, Kernel> =>
        Effect.gen(function* () {
          const kinds = new Set<AccountKind>(Object.values(options.agents))
          const enabled = (yield* Effect.orElseSucceed(options.list, () => [])).filter(view => view.account.enabled && kinds.has(view.account.kind))
          const signedIn = yield* Effect.filter(enabled, view =>
            view.auth !== null
              ? Effect.succeed(view.auth.state === 'authenticated')
              : Effect.map(Effect.option(options.status(view.account.id)), checked => Option.isSome(checked) && checked.value.state === 'authenticated'),
          )
          const current = yield* defaultAgent
          // A scripted replay is the whole point of the run: a subscription would answer instead of it.
          if (yield* scriptedOnly) return { ...recommendation, agents: [], runtimesMissing: [] }
          const candidates = Object.entries(options.agents).flatMap(([agent, kind]) => {
            const account = signedIn.find(view => view.account.kind === kind)
            return account === undefined ? [] : [{ agent, kind, priority: account.account.priority }]
          })
          const loaded = yield* Effect.filter(candidates, candidate => isLoaded(candidate.agent))
          const runtimesMissing = candidates.filter(candidate => !loaded.includes(candidate)).map(candidate => candidate.agent)
          const ordered = loaded.toSorted((left, right) => left.priority - right.priority)
          const first = ordered[0]
          const missing = candidates.find(candidate => !loaded.includes(candidate))
          const why =
            first !== undefined
              ? `your ${first.kind} subscription runs turns through its official CLI as agent ${first.agent}, at no cost per call: \`mao config set agent-loop.defaultAgent ${first.agent}\` makes it the default`
              : missing !== undefined
                ? `your ${missing.kind} subscription is not a model: it runs turns through its official CLI as agent ${missing.agent} once \`mao plugins enable agent-runtimes\` loads it`
                : undefined
          if (why === undefined || loaded.some(candidate => candidate.agent === current))
            return { ...recommendation, usable: recommendation.usable || loaded.length > 0, agents: [], runtimesMissing: [] }
          return {
            ...recommendation,
            usable: recommendation.usable || loaded.length > 0,
            agents: ordered.map(candidate => candidate.agent),
            runtimesMissing,
            reason: recommendation.fallback ? `${recommendation.reason}; or ${why}` : `${recommendation.reason}; ${why}`,
          }
        }),
    }),
  )
