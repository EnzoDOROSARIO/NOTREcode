import { Kernel } from '@notrecode/kernel/kernel-service'
import { modelsList, providerOf } from '@notrecode/models/contracts'
import { Effect, Option, Schema } from 'effect'
import type { RouteLoss, ThreadModelRoute } from './contracts.ts'

/** What this check reads of `models.payers` and `models.fallbacks.get`, by id: the models plugin's runtime stays its own. */
const PayerIds = Schema.Array(Schema.Struct({ id: Schema.String }))
const FallbackChains = Schema.Array(Schema.Array(Schema.String))

/**
 * Why a remembered route can no longer run here: the account it names is not among its provider's payers any more, or
 * its provider's complete list does not name this one. Only evidence refuses: a read that fails (no models plugin, a provider
 * that lists nothing) leaves the route usable, and its call fails or answers as it would have.
 */
export const routeLoss = Effect.fn('route loss')(function* (route: ThreadModelRoute) {
  const kernel = yield* Kernel
  const provider = providerOf(route.model)
  if (route.account !== null) {
    const payers = yield* Effect.option(kernel.invokeEncoded('models.payers', { provider }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PayerIds))))
    if (Option.isSome(payers) && !payers.value.some(payer => payer.id === route.account)) return Option.some<RouteLoss>('account-removed')
  }
  // Only a list its provider marks complete says a model is gone: an aggregator, a local or OpenAI-compatible server and
  // the scripted provider serve names they never list, so their remembered route runs and their own error comes back.
  const listed = yield* Effect.option(kernel.invoke(modelsList, { provider, read: true }))
  const complete = Option.getOrElse(listed, () => []).filter(model => model.completeList === true)
  if (complete.length > 0 && !complete.some(model => model.id === route.model)) return Option.some<RouteLoss>('model-retired')

  return Option.none<RouteLoss>()
})

/** Whether a configured fallback chain (`models.fallbacks`) starts with `model`: then the chain decides, not the refusal. */
export const fallbackCovers = Effect.fn('fallback covers')(function* (model: string) {
  const kernel = yield* Kernel
  const chains = yield* kernel.invokeEncoded('models.fallbacks.get', {}).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(FallbackChains)),
    Effect.orElseSucceed((): ReadonlyArray<ReadonlyArray<string>> => []),
  )

  return chains.some(chain => chain[0] === model)
})
