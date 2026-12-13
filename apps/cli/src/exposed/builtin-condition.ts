import { Effect, type Schema } from 'effect'

/**
 * Whether a built-in with an `enabledWhen` loads under the config this installation records for it, decided by the
 * runtime's own catalogue. The pre-boot guard reads `builtinPlacements` for everything else; only this case runs code
 * the catalogue carries (budgets once one is defined, backlog and external hooks once they have sources), so only this
 * module loads `@notrecode/runtime`, and only when such a config exists.
 */
export const enabledUnderConfig = Effect.fn('builtin condition evaluate')(function* (options: { readonly id: string; readonly config: Schema.Json }) {
  const runtime = yield* Effect.promise(() => import('@notrecode/runtime'))

  const entry = (yield* runtime.distributionBuiltins()).find(each => each.id === options.id)
  if (entry === undefined) return undefined

  return runtime.isBuiltinEnabled(entry, { plugins: { builtin: { [options.id]: { config: options.config } } } })
})
