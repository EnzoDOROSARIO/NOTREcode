import { type WireError } from '@notrecode/kernel/errors'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Schema } from 'effect'
import {
  ProviderSearchOutput,
  type SearchInput,
  type SearchProvider,
  type SearchResult,
  WebSearchFailed,
  webProviders,
  WebSearchUnavailable,
} from './contracts.ts'

const configKey = 'plugins.builtin.web-tools.config.search.providers'

const decodeOutput = Schema.decodeUnknownEffect(ProviderSearchOutput)
const decodeFailure = Schema.decodeUnknownOption(WebSearchFailed)

/** A provider's own `WebSearchFailed` keeps its message; a kernel refusal (denied, needs approval, …) says what it is. */
const wireMessage = (error: WireError) => {
  if (error._tag === 'OperationFailed') {
    const own = decodeFailure(error.error)
    return own._tag === 'Some' ? own.value.message : `${error.operationId} failed`
  }
  return error.message
}

/**
 * The registry order: configured providers first, built-ins in the order the configuration lists them, then the rest by
 * built-in position and id. Applied as the outermost finalize, so it never depends on plugin load order.
 */
export const orderProviders =
  (options: { readonly order: ReadonlyArray<string>; readonly builtins: ReadonlyArray<string> }) => (providers: ReadonlyArray<SearchProvider>) => {
    const rank = (provider: SearchProvider) => {
      const configured = options.order.indexOf(provider.id)
      if (provider.configured) return configured === -1 ? options.order.length : configured
      const builtin = options.builtins.indexOf(provider.id)
      return options.order.length + 1 + (builtin === -1 ? options.builtins.length : builtin)
    }
    return providers.toSorted((left, right) => rank(left) - rank(right) || left.id.localeCompare(right.id))
  }

const setupHint = (providers: ReadonlyArray<SearchProvider>) =>
  `No web search provider is configured. \`notre web providers\` lists what each needs (${providers.map(provider => `${provider.id}: ${provider.setup}`).join('; ')}); add one under web-tools.search with \`notre config edit\`.`

/** `web.search`: tries the configured providers in order, falling back on failure; `provider` pins one. */
export const makeSearch = (options: { readonly defaultLimit: number }) => (input: SearchInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const registered = yield* kernel.invoke(webProviders, {})
    const limit = input.limit ?? options.defaultLimit
    const candidates = input.provider === undefined ? registered : registered.filter(provider => provider.id === input.provider)
    if (input.provider !== undefined && candidates.length === 0)
      return yield* new WebSearchUnavailable({
        message: `no web search provider "${input.provider}"`,
        hint: `Use one of ${registered.map(provider => provider.id).join(', ')}, or omit provider.`,
      })
    const usable = candidates.filter(provider => provider.configured)
    if (usable.length === 0)
      return yield* new WebSearchUnavailable({
        message: input.provider === undefined ? 'no web search provider is configured' : `the ${input.provider} provider is not configured`,
        hint: setupHint(input.provider === undefined ? registered : candidates),
      })
    const skipped: Array<{ provider: string; error: string }> = []
    // Sequential on purpose: the next provider is asked only when the previous one failed.
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
    for (const provider of usable) {
      const answered = yield* kernel.invokeEncoded(provider.operation, { query: input.query, limit }).pipe(
        Effect.flatMap(output => decodeOutput(output).pipe(Effect.mapError(() => `${provider.id} returned results web.search cannot read`))),
        Effect.mapError(error => (typeof error === 'string' ? error : wireMessage(error))),
        Effect.result,
      )
      if (answered._tag === 'Failure') {
        skipped.push({ provider: provider.id, error: answered.failure })
        continue
      }
      yield* Effect.annotateCurrentSpan({ provider: provider.id, results: answered.success.results.length, skipped: skipped.length })
      const result: SearchResult = { query: input.query, provider: provider.id, results: answered.success.results.slice(0, limit), skipped, untrusted: true }
      return result
    }
    const last = skipped.at(-1)
    return yield* new WebSearchFailed({
      provider: last?.provider ?? 'none',
      message: `every configured provider failed: ${skipped.map(each => `${each.provider}: ${each.error}`).join('; ')}`,
      hint: `Fix the provider named first, or add another to ${configKey}. \`notre web providers\` shows what is configured.`,
    })
  }).pipe(Effect.withSpan('web search'))
