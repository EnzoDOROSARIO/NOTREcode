import { type WireError } from '@notrecode/kernel/errors'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Effect, Schema } from 'effect'
import {
  ProviderSearchOutput,
  type SearchInput,
  type SearchKind,
  type SearchPause,
  type SearchProvider,
  type SearchResult,
  WebSearchFailed,
  webProviders,
  WebSearchUnavailable,
} from './contracts.ts'
import { type LimitStore, SearchLimits } from './search-limits.ts'

const configKey = 'plugins.builtin.web-tools.config.search.providers'
const allKinds: ReadonlyArray<SearchKind> = ['web', 'papers', 'code', 'models']

const decodeOutput = Schema.decodeUnknownEffect(ProviderSearchOutput)
const decodeFailure = Schema.decodeUnknownOption(WebSearchFailed)

const ownFailure = (error: WireError) => {
  if (error._tag !== 'OperationFailed') return undefined
  const own = decodeFailure(error.error)
  return own._tag === 'Some' ? own.value : undefined
}

/** A provider's own `WebSearchFailed` keeps its message; a kernel refusal (denied, needs approval, …) says what it is. */
const wireMessage = (error: WireError) => {
  const own = ownFailure(error)
  if (own !== undefined) return own.message
  if (error._tag === 'OperationFailed') return `${error.operationId} failed`
  return error.message
}

/**
 * The registry order: configured keyed providers in the order the configuration lists them, other plugins' providers
 * next, unconfigured keyed built-ins, then free indexes in their built-in order. Applied as the outermost finalize, so
 * it never depends on plugin load order.
 */
export class ProviderOrder {
  static readonly of =
    (options: { readonly order: ReadonlyArray<string>; readonly builtins: ReadonlyArray<string>; readonly free: ReadonlyArray<string> }) =>
    (providers: ReadonlyArray<SearchProvider>) => {
      const rank = (provider: SearchProvider) => {
        if (provider.free === true) {
          const index = options.free.indexOf(provider.id)
          return 3_000_000 + (index === -1 ? options.free.length : index)
        }
        if (provider.configured) {
          const configured = options.order.indexOf(provider.id)
          return configured === -1 ? 1_000_000 : configured
        }
        const builtin = options.builtins.indexOf(provider.id)
        return 2_000_000 + (builtin === -1 ? options.builtins.length : builtin)
      }
      return providers.toSorted((left, right) => rank(left) - rank(right) || left.id.localeCompare(right.id))
    }

  /** Annotates providers paused or with their window full now, for the `web.providers` output. */
  static readonly annotatePaused =
    (store: LimitStore) =>
    (providers: ReadonlyArray<SearchProvider>): Effect.Effect<ReadonlyArray<SearchProvider>> =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const rows = yield* store.read()

        return providers.map(provider => {
          const paused = SearchLimits.pausedNow(rows.get(provider.id), provider.limits, now)
          return paused === undefined ? provider : { ...provider, paused }
        })
      })
}

const setupHint = (providers: ReadonlyArray<SearchProvider>) =>
  `Every free index is switched off: turn one back on under web-tools.freeIndexes, or add a provider under web-tools.search with \`notre config edit\` (${providers
    .filter(provider => provider.free !== true)
    .map(provider => `${provider.id}: ${provider.setup}`)
    .join('; ')}). \`notre web providers\` lists them.`

const namedSetupHint = (provider: SearchProvider) =>
  `The ${provider.id} provider is not configured: ${provider.setup}. Set it up under web-tools.search with \`notre config edit\`; \`notre web providers\` lists all providers.`

const kindsHint = (about: SearchKind, otherKinds: ReadonlyArray<SearchKind>) =>
  `No web search provider for ${about} is configured. Free indexes for it are set under web-tools.freeIndexes (each on by default); pass about with another kind (${otherKinds.join(', ')}), or add a keyed provider under web-tools.search. \`notre web providers\` lists what each needs.`

const keyedSetup = (providers: ReadonlyArray<SearchProvider>) =>
  providers
    .filter(provider => provider.free !== true)
    .map(provider => `${provider.id}: ${provider.setup}`)
    .join('; ')

const NOTE_PREFIX = 'Only small free web indexes were searched'

/** `web.search`: tries the configured providers in order, falling back on failure; `provider` pins one. */
export const makeSearch = (options: { readonly defaultLimit: number; readonly limits: LimitStore }) => (input: SearchInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const registered = yield* kernel.invoke(webProviders, {})
    const limit = input.limit ?? options.defaultLimit
    const about = input.about ?? 'web'
    const candidates =
      input.provider === undefined
        ? registered.filter(provider => provider.kinds === undefined || provider.kinds.includes(about))
        : registered.filter(provider => provider.id === input.provider)
    if (input.provider !== undefined && candidates.length === 0)
      return yield* new WebSearchUnavailable({
        message: `no web search provider "${input.provider}"`,
        hint: `Use one of ${registered.map(provider => provider.id).join(', ')}, or omit provider.`,
      })
    const usable = candidates.filter(provider => provider.configured)
    if (usable.length === 0) {
      if (input.provider !== undefined) {
        const only = candidates[0]
        if (only !== undefined)
          return yield* new WebSearchUnavailable({
            message: `the ${input.provider} provider is not configured`,
            hint: namedSetupHint(only),
          })
      }
      const anyConfigured = registered.some(provider => provider.configured)
      if (!anyConfigured)
        return yield* new WebSearchUnavailable({
          message: 'no web search provider is configured',
          hint: setupHint(registered),
        })
      return yield* new WebSearchUnavailable({
        message: `no ${about} web search provider is configured`,
        hint: kindsHint(
          about,
          allKinds.filter(kind => kind !== about),
        ),
      })
    }
    const skipped: Array<{ provider: string; error: string }> = []
    const paused: Array<SearchPause> = []
    const answered: Array<SearchProvider> = []
    let firstEmpty: SearchProvider | undefined
    const resultOf = (provider: SearchProvider, results: SearchResult['results']): SearchResult => {
      const onlyFreeWeb =
        about === 'web' && answered.length > 0 && answered.every(each => each.free === true)
          ? `${NOTE_PREFIX} (${answered.map(each => each.name).join(', ')}): finding nothing here does not mean it does not exist.`
          : undefined
      return {
        query: input.query,
        provider: provider.id,
        results,
        skipped,
        paused,
        ...(onlyFreeWeb === undefined ? {} : { note: onlyFreeWeb }),
        untrusted: true,
      }
    }
    // Sequential on purpose: the next provider is asked only when the previous one failed.
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
    for (const provider of usable) {
      const reservation = yield* options.limits.reserve(provider.id, provider.limits)
      if (!reservation.allowed) {
        paused.push({ provider: provider.id, until: reservation.until, reason: reservation.reason })
        continue
      }
      const release = options.limits.finish(provider.id, provider.limits).pipe(Effect.uninterruptible)
      const answeredCall = yield* kernel.invokeEncoded(provider.operation, { query: input.query, limit }).pipe(
        Effect.flatMap(output => decodeOutput(output).pipe(Effect.mapError(() => `${provider.id} returned results web.search cannot read`))),
        Effect.onExit(() => release),
        Effect.result,
      )
      if (answeredCall._tag === 'Failure') {
        const failure = answeredCall.failure
        if (typeof failure === 'string') {
          skipped.push({ provider: provider.id, error: failure })
          continue
        }
        const message = wireMessage(failure)
        const retryAt = ownFailure(failure)?.retryAt
        if (retryAt !== undefined) {
          const until = yield* options.limits.pause(provider.id, retryAt, message).pipe(Effect.uninterruptible)
          paused.push({ provider: provider.id, until, reason: message })
          continue
        }
        skipped.push({ provider: provider.id, error: message })
        continue
      }
      const output = answeredCall.success
      answered.push(provider)
      if (output.pausedUntil !== undefined) {
        const reason = 'reached its request limit'
        const until = yield* options.limits.pause(provider.id, output.pausedUntil, reason).pipe(Effect.uninterruptible)
        paused.push({ provider: provider.id, until, reason })
      }
      if (provider.free === true && output.results.length === 0) {
        skipped.push({ provider: provider.id, error: 'no results' })
        firstEmpty ??= provider
        continue
      }
      yield* Effect.annotateCurrentSpan({
        provider: provider.id,
        results: output.results.length,
        skipped: skipped.length,
        paused: paused.length,
      })
      return resultOf(provider, output.results.slice(0, limit))
    }
    if (firstEmpty !== undefined) return resultOf(firstEmpty, [])
    const now = yield* Clock.currentTimeMillis
    if (paused.length > 0) {
      const first = paused.toSorted((left, right) => left.until - right.until)[0]
      const soonest = first ?? { provider: 'none', until: now + 1_000, reason: 'paused' }
      const seconds = Math.max(1, Math.ceil((soonest.until - now) / 1_000))
      const when = `${new Date(soonest.until).toISOString()} (in ${seconds} s)`
      if (input.provider !== undefined) {
        return yield* new WebSearchUnavailable({
          message: `${soonest.provider} is paused: ${soonest.reason}; free again at ${when}`,
          nextFreeAt: soonest.until,
          hint: 'Leave out `provider` to let the other indexes answer.',
        })
      }
      const failures = skipped.length === 0 ? '' : `; ${skipped.map(each => `${each.provider}: ${each.error}`).join('; ')}`
      return yield* new WebSearchUnavailable({
        message: `every index for ${about} is paused or failed; ${soonest.provider} is free again first, at ${when}${failures}`,
        nextFreeAt: soonest.until,
        hint: `Try another kind with about (${allKinds.filter(kind => kind !== about).join(', ')}), or add a keyed provider: ${keyedSetup(registered)}. \`notre web providers\` shows each provider and when a paused one is free again.`,
      })
    }
    const last = skipped.at(-1)
    return yield* new WebSearchFailed({
      provider: last?.provider ?? 'none',
      message: `every configured provider failed: ${skipped.map(each => `${each.provider}: ${each.error}`).join('; ')}`,
      hint: `Fix the provider named first, or add another to ${configKey}. \`notre web providers\` shows what is configured.`,
    })
  }).pipe(Effect.withSpan('web search'))
