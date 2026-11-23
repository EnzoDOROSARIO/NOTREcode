import { contribute, CurrentInvocation, defineOperation, definePlugin, Verdict } from '@maocode/kernel'
import { Effect, Schema } from 'effect'

export class ProviderUnavailable extends Schema.TaggedError<ProviderUnavailable>()('ProviderUnavailable', {
  provider: Schema.String,
  reason: Schema.String,
}) {}

const Usage = Schema.Struct({ inputTokens: Schema.Number, outputTokens: Schema.Number, costMicros: Schema.Number })

export const modelsInvoke = defineOperation({
  id: 'models.invoke',
  kind: 'mutation',
  description: 'Call a language model. Runs only when the user or an agent turn asked for it.',
  input: Schema.Struct({ model: Schema.String, prompt: Schema.String }),
  output: Schema.Struct({ text: Schema.String, provider: Schema.String, usage: Usage }),
  error: ProviderUnavailable,
})

export const usageReport = defineOperation({
  id: 'usage.report',
  kind: 'query',
  input: Schema.Struct({ participant: Schema.String }),
  output: Schema.Struct({ calls: Schema.Number, inputTokens: Schema.Number, outputTokens: Schema.Number, costMicros: Schema.Number }),
})

const pricePerMillion: Record<string, { readonly input: number; readonly output: number }> = {
  'deepseek-v4': { input: 270_000, output: 1_100_000 },
  'claude-opus': { input: 15_000_000, output: 75_000_000 },
}

const countTokens = (text: string) => Math.ceil(text.length / 4)

/** Deterministic stand-in for a provider: the PoC is about attribution, not inference. */
const provider = (name: string, unavailable: ReadonlySet<string>) => (input: { readonly model: string; readonly prompt: string }) =>
  Effect.gen(function* () {
    if (unavailable.has(name)) return yield* new ProviderUnavailable({ provider: name, reason: 'rate limited' })
    const text = `answer to: ${input.prompt}`
    const price = pricePerMillion[input.model] ?? { input: 0, output: 0 }
    const inputTokens = countTokens(input.prompt)
    const outputTokens = countTokens(text)
    return {
      text,
      provider: name,
      usage: { inputTokens, outputTokens, costMicros: Math.round((inputTokens * price.input + outputTokens * price.output) / 1_000_000) },
    }
  })

interface Totals {
  calls: number
  inputTokens: number
  outputTokens: number
  costMicros: number
}

export const modelsPlugin = (options: { readonly unavailable: ReadonlySet<string>; readonly budgetMicros: number }) =>
  definePlugin({
    id: 'models',
    version: '1.0.0',
    operations: [modelsInvoke, usageReport],
    setup: Effect.sync(() => {
      const totals = new Map<string, Totals>()
      const totalsOf = (participant: string): Totals => {
        const existing = totals.get(participant)
        if (existing) return existing
        const created = { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 }
        totals.set(participant, created)
        return created
      }
      return [
        contribute(modelsInvoke).impl({
          name: 'primary-with-fallback',
          run: input =>
            provider(
              'primary',
              options.unavailable,
            )(input).pipe(
              Effect.catchTag('ProviderUnavailable', error =>
                Effect.annotateCurrentSpan({ 'fallback.from': error.provider, 'fallback.reason': error.reason }).pipe(
                  Effect.andThen(provider('fallback', options.unavailable)(input)),
                ),
              ),
              Effect.tap(result => Effect.annotateCurrentSpan({ 'model.provider': result.provider, 'usage.cost_micros': result.usage.costMicros })),
            ),
        }),
        contribute(modelsInvoke).admit({
          name: 'budget',
          guard: () =>
            Effect.map(Effect.service(CurrentInvocation), invocation =>
              totalsOf(invocation.participant.id).costMicros >= options.budgetMicros
                ? Verdict.deny(`budget of ${options.budgetMicros}µ$ spent`)
                : Verdict.allow,
            ),
        }),
        contribute(modelsInvoke).finalize({
          name: 'meter',
          band: 'outermost',
          map: output =>
            Effect.map(Effect.service(CurrentInvocation), invocation => {
              const entry = totalsOf(invocation.participant.id)
              entry.calls++
              entry.inputTokens += output.usage.inputTokens
              entry.outputTokens += output.usage.outputTokens
              entry.costMicros += output.usage.costMicros
              return output
            }),
        }),
        contribute(usageReport).impl({ name: 'totals', run: input => Effect.sync(() => ({ ...totalsOf(input.participant) })) }),
      ]
    }),
  })
