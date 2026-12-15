import { Kernel } from '@notrecode/kernel/kernel-service'
import { modelsList, modelsPayers, providerOf } from '@notrecode/models'
import { modelsFallbacksGet } from '@notrecode/models/picker-contracts'
import { Effect, Option } from 'effect'
import type { RouteLoss, ThreadModelRoute } from './contracts.ts'

/**
 * Why a remembered route can no longer run here: the account it names is not among its provider's payers any more, or
 * its keyed provider lists models and not this one. Only evidence refuses: a read that fails (no models plugin, a provider
 * that lists nothing) leaves the route usable, and its call fails or answers as it would have.
 */
export const routeLoss = Effect.fn('route loss')(function* (route: ThreadModelRoute) {
  const kernel = yield* Kernel
  const provider = providerOf(route.model)
  if (route.account !== null) {
    const payers = yield* Effect.option(kernel.invoke(modelsPayers, { provider }))
    if (Option.isSome(payers) && !payers.value.some(payer => payer.id === route.account)) return Option.some<RouteLoss>('account-removed')
  }
  // A provider that needs no key (a local server, the scripted one) serves names it never lists, so only a keyed one's
  // own list, as the picker reads it, says a model is gone.
  const listed = yield* Effect.option(kernel.invoke(modelsList, { provider, read: true }))
  const keyed = Option.getOrElse(listed, () => []).filter(model => model.keyVariable !== undefined)
  if (keyed.length > 0 && !keyed.some(model => model.id === route.model)) return Option.some<RouteLoss>('model-retired')

  return Option.none<RouteLoss>()
})

/** Whether a configured fallback chain (`models.fallbacks`) starts with `model`: then the chain decides, not the refusal. */
export const fallbackCovers = Effect.fn('fallback covers')(function* (model: string) {
  const kernel = yield* Kernel
  const chains = yield* kernel.invoke(modelsFallbacksGet, {}).pipe(Effect.orElseSucceed((): ReadonlyArray<ReadonlyArray<string>> => []))

  return chains.some(chain => chain[0] === model)
})
