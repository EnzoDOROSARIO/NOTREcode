import { contribute, definePlugin, invoke, type InvokeError, Kernel } from '@maocode/kernel'
import { usageRecord } from '@maocode/observability'
import { Context, Effect, ExecutionPlan, Stream } from 'effect'
import { currentSettings } from './config.ts'
import { ModelError, type ModelPart, type ModelRequest, modelsAccount, modelsInvoke, modelsList } from './contracts.ts'

/** Set on the nested calls a fallback chain makes, so a later model's own chain does not expand again. */
const InsideFallback = Context.Reference<boolean>('maocode/models/InsideFallback', { defaultValue: () => false })

const isRetryable = (error: unknown): boolean => error instanceof ModelError && error.retryable

const record = (part: ModelPart) =>
  part._tag === 'Finish'
    ? invoke(usageRecord, {
        provider: part.provider,
        model: part.model,
        inputTokens: part.usage.inputTokens,
        outputTokens: part.usage.outputTokens,
        cachedTokens: part.usage.cachedTokens,
        costMicros: part.costMicros,
        measured: part.measured,
      }).pipe(
        // The tokens are spent either way; a broken meter must not discard the answer. Budgets see the gap as missing usage.
        Effect.catch(error => Effect.logWarning('usage.record failed; this call is not counted against budgets', { model: part.model, error: String(error) })),
      )
    : Effect.void

/**
 * Owns the `models.*` contracts. Providers are separate plugins (`anthropicProvider`, `scriptedModels`, …) that
 * contribute the `models.invoke` impl for their prefix and their catalog to `models.list`.
 *
 * Contributions: `usage` records each Finish through `usage.record` (on by default, `usage: false` turns it off);
 * `fallback` runs the configured chains, contributed only when `models.fallbacks` has one.
 */
export const modelsPlugin = (options: { readonly usage?: boolean } = {}) =>
  definePlugin({
    id: 'models',
    version: '1.0.0',
    operations: [modelsList, modelsInvoke, modelsAccount],
    setup: Effect.gen(function* () {
      const settings = yield* currentSettings
      const chains = new Map((settings.fallbacks ?? []).map(chain => [chain[0], chain]))
      const attempts = settings.attemptsPerModel ?? 1

      const fallback = contribute(modelsInvoke).around({
        name: 'fallback',
        band: 'resilience',
        wrap: next => request => {
          const chain = chains.get(request.model)
          if (!chain) return next(request)
          return Stream.unwrap(
            Effect.gen(function* () {
              if (yield* InsideFallback) return next(request)
              const kernel = yield* Kernel
              let failure: { readonly model: string; readonly reason: string } | undefined
              const attempt = (model: string): Stream.Stream<ModelPart, ModelError | InvokeError, Kernel> => {
                const input: ModelRequest = { ...request, model }
                const parts = model === request.model ? next(input) : kernel.stream(modelsInvoke, input).pipe(Stream.provideService(InsideFallback, true))
                return parts.pipe(
                  Stream.tapError(error =>
                    Effect.sync(() => {
                      failure = { model, reason: error instanceof ModelError ? error.reason : String(error) }
                    }),
                  ),
                )
              }
              const step = { provide: Context.empty(), attempts, while: isRetryable }
              const plan = ExecutionPlan.make(step, ...chain.slice(1).map(() => step))
              const attempted = Stream.unwrap(
                Effect.gen(function* () {
                  const metadata = yield* ExecutionPlan.CurrentMetadata
                  const model = chain[metadata.stepIndex] ?? request.model
                  if (failure) yield* Effect.annotateCurrentSpan({ 'fallback.from': failure.model, 'fallback.reason': failure.reason })
                  yield* Effect.annotateCurrentSpan({ 'model.id': model })
                  return attempt(model)
                }),
              )
              return attempted.pipe(
                Stream.withExecutionPlan(plan, { preventFallbackOnPartialStream: true }),
                Stream.tap(part =>
                  part._tag === 'Finish' ? Effect.annotateCurrentSpan({ 'model.provider': part.provider, 'model.id': part.model }) : Effect.void,
                ),
              )
            }),
          ).pipe(Stream.withSpan('models fallback', { attributes: { 'model.requested': request.model, 'fallback.chain': chain.join(',') } }))
        },
      })

      const usage = contribute(modelsInvoke).around({
        name: 'usage',
        band: 'innermost',
        wrap: next => request => next(request).pipe(Stream.tap(record)),
      })

      return [
        contribute(modelsList).impl({ name: 'catalog', strength: 'default', run: () => Effect.succeed([]) }),
        contribute(modelsAccount).impl({
          name: 'settings',
          strength: 'default',
          run: input =>
            Effect.succeed(
              (settings.accounts ?? []).find(account =>
                input.account === undefined ? account.provider === input.provider : account.id === input.account && account.provider === input.provider,
              ) ?? null,
            ),
        }),
        ...(options.usage === false ? [] : [usage]),
        ...(chains.size > 0 ? [fallback] : []),
      ]
    }),
  })
