import { modelsList } from '@maocode/models/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** Prices are micro-dollars per million tokens (`Price`), so one million tokens cost `micros` micro-dollars. */
const priceLabel = (price: { readonly inputPerMillion: number; readonly outputPerMillion: number; readonly cachedInputPerMillion?: number } | null) => {
  if (price === null) return 'price unknown'
  const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`
  const cached = price.cachedInputPerMillion === undefined ? '' : ` · cached ${dollars(price.cachedInputPerMillion)}`
  return `${dollars(price.inputPerMillion)}/M in · ${dollars(price.outputPerMillion)}/M out${cached}`
}

const list = (options: { readonly provider: string | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const models = yield* kernel
          .invoke(modelsList, options.provider === undefined ? {} : { provider: options.provider })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          models,
          models.length === 0
            ? out.line(
                options.provider === undefined
                  ? 'no models; configure plugins.builtin.models.config.accounts, or set MAOCODE_SCRIPTED_MODEL for a scripted model.'
                  : `no model from provider ${options.provider}; \`mao models list\` shows every provider.`,
              )
            : Effect.forEach(
                models,
                model => out.line(`${model.available ? 'ready' : 'no account'}\t${model.id}\t${model.provider}\t${priceLabel(model.price)}`),
                { discard: true },
              ),
        )
      }),
    { capabilities: ['models'] },
  )

/** The model commands, grouped so the module has one export. */
export const models = { list }
