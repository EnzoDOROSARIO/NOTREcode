import { DecisionGate, JevConfig } from '@notrecode/decide/config'
import { definePlugin } from '@notrecode/kernel/plugin'
import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { Secrets } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** A `provider/model` id (`models.list` names them): a settings form draws the model picker for it. */
const ModelId = Schema.String.check(Schema.isNonEmpty()).annotate({ [settingKindKey]: 'model' })

const DecideConfig = Schema.Struct({
  /** The model the default judge uses; the cheapest available model when unset. */
  model: Schema.optionalKey(ModelId).annotate({ description: 'The model `decide.ask` judges with when its input names none.' }),
  /** Output tokens one verdict may spend. Default 1000: a verdict is a JSON line, not an essay. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_000 }))).annotate({
    description: 'Output tokens one verdict may spend. Default 1000.',
  }),
  /** Judges in front of operations, declared here instead of in a plugin: one `admit` guard per entry. */
  gates: Schema.optionalKey(Schema.Array(DecisionGate)).annotate({
    description:
      'A judge in front of an operation: before each call, `decide.ask` reads the question and criteria against the call’s input, and a fail refuses the call with the reason. None by default; each gated call spends one judge call.',
  }),
  /** TypeSafe's Jev classifier before the judge turn: off by default, abstains on every failure. */
  jev: Schema.optionalKey(JevConfig).annotate({
    description:
      'Ask TypeSafe’s Jev classifier before the default judge turn: an opt-in second opinion that abstains (the judge turn decides) on a missing key, a timeout, an error or a spent budget. Off by default; it spends one API call per uncached verdict.',
  }),
})

/**
 * The decision seam (`decide.ask`), with the default judge as a separate model turn. On by default because it costs
 * nothing until something asks: a plan step's `Judge` condition is what calls it, and a plugin can replace the judge
 * with a cheaper adapter instead. Jev, when the config turns it on, resolves its key here, server-side.
 */
export const decideBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'decide',
    description: 'The decision seam: decide.ask returns a pass/fail verdict with a reason, judged by a separate model turn by default.',
    enabledByDefault: true,
    config: DecideConfig,
    manifest: {
      tags: ['agents'],
      area: 'models',
      requires: { plugins: ['models'] },
      capabilities: { operations: ['decide.*'], permissions: ['net', 'secrets'], access: { net: true, secrets: ['JEV_API_KEY'] } },
    },
    load: async config => {
      const { decidePlugin } = await loadPlugin('@notrecode/decide')
      const declared = decidePlugin(config)
      return [
        definePlugin({
          id: 'decide',
          version: '0.1.0',
          operations: declared.operations ?? [],
          setup: Effect.gen(function* () {
            const secrets = yield* Secrets
            return yield* decidePlugin({ ...config, resolveSecret: ref => secrets.resolve(ref) }).setup
          }),
        }),
      ]
    },
  })
