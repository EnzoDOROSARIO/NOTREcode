import { contribute, definePlugin, Kernel, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { modelsInvoke, modelsRecommend } from '@maocode/models'
import { Context, Effect, Layer, Schema, Stream } from 'effect'
import { FetchHttpClient, type HttpClient } from 'effect/http'
import { JevConfig } from './config.ts'
import { DecideNotConfigured, DecideRefused, decideAsk, type DecideOutcome, operations } from './contracts.ts'
import { decideExposures } from './exposures.ts'
import { makeJevClassifier, type JevClassifier, type ResolveSecret } from './jev.ts'
import { judgePrompt, judgeSystem, readVerdict } from './rules.ts'

/** The decision plugin's settings (`plugins.builtin.decide.config`); every field is optional. */
export interface DecideOptions {
  /** The model the default judge uses; defaults to the cheapest model this installation can call. */
  readonly model?: string
  /** Output tokens one verdict may spend. Default 1_000: a verdict is a JSON line, not an essay. */
  readonly maxOutputTokens?: number
  /** TypeSafe's Jev classifier as a second opinion before the judge turn; off unless `enabled`. */
  readonly jev?: JevConfig | undefined
  /** Resolves the Jev key's `secret:ALIAS` server-side; the runtime passes its Secrets service. */
  readonly resolveSecret?: ResolveSecret | undefined
  /** HTTP for the Jev endpoint. Default: the platform `fetch`. */
  readonly http?: Layer.Layer<HttpClient.HttpClient> | undefined
}

const defaultMaxOutputTokens = 1_000

/** No secret store was wired: a Jev call abstains with the hint instead of reading a key from nowhere. */
const noSecretStore: ResolveSecret = ref =>
  Effect.fail({
    message: `${ref} cannot be resolved: this installation wired no secret store for the decide plugin`,
    hint: 'Export MAOCODE_SECRET_DSH_JEV_MEMORY in the server environment, or turn `decide.jev.enabled` off.',
  })

/**
 * The Jev adapter, as an `around` on the seam: a classified verdict when it answers, and the judge turn it wraps when it
 * abstains (no key, a timeout, a refused status, an unreadable answer, a spent budget). Either way the caller gets the
 * same `DecideOutcome`, and `decidedBy` names which of the two answered.
 */
const jevContribution = (classifier: JevClassifier, context: Context.Context<HttpClient.HttpClient>) =>
  contribute(decideAsk).around({
    name: 'jev',
    band: 'default',
    wrap: next => input =>
      classifier.ask(input).pipe(
        Effect.provideContext(context),
        Effect.flatMap(attempt =>
          attempt._tag === 'Classified'
            ? Effect.succeed({
                verdict: attempt.verdict,
                reason: attempt.reason,
                decidedBy: 'decide/jev',
                model: null,
                costMicros: 0,
              } satisfies DecideOutcome)
            : next(input),
        ),
      ),
  })

/** What this plugin contributes: the default judge implementation and the seam's exposure. */
const decideEntriesOf = (options: DecideOptions) => {
  /** A model to judge with: the caller's, the configured one, else the cheapest this installation can call. */
  const modelFor = (requested: string | undefined) =>
    Effect.gen(function* () {
      if (requested !== undefined) return requested
      if (options.model !== undefined) return options.model
      const kernel = yield* Kernel
      const recommendation = yield* kernel.invoke(modelsRecommend, {})
      if (!recommendation.usable || recommendation.recommended === null)
        return yield* new DecideNotConfigured({
          message: 'no model can answer a judge question on this installation',
          hint: `Set one up with \`mao models list\` and \`plugins.builtin.decide.config.model\`, or set a model on the call. ${recommendation.reason}`,
        })
      return recommendation.recommended
    })

  const ask = (input: typeof decideAsk.input.Type) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const model = yield* modelFor(input.model)
      const parts = yield* kernel
        .stream(modelsInvoke, {
          model,
          system: judgeSystem,
          messages: [{ role: 'user', content: judgePrompt(input) }],
          maxOutputTokens: options.maxOutputTokens ?? defaultMaxOutputTokens,
        })
        .pipe(Stream.runCollect)
      const finish = parts.find(part => part._tag === 'Finish')
      if (finish === undefined)
        return yield* new DecideRefused({
          answer: '',
          reason: 'empty',
          message: `the judge model ${model} answered nothing: its stream ended without a Finish part`,
          hint: 'Retry once; if it happens again, pick another model with plugins.builtin.decide.config.model.',
        })
      const answer = parts.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join('')
      const read = readVerdict(answer)
      if (read._tag === 'Empty')
        return yield* new DecideRefused({
          answer: '',
          reason: 'empty',
          message: `the judge ${model} answered nothing`,
          hint: 'Retry; a judge that answers nothing decides nothing. A cheaper adapter can replace this one with an impl contribution.',
        })
      if (read._tag === 'Unreadable')
        return yield* new DecideRefused({
          answer: read.answer,
          reason: 'unreadable',
          message: `the judge ${model} answered without a JSON verdict: ${read.answer.slice(0, 200)}`,
          hint: 'Retry, or set plugins.builtin.decide.config.model to a model that follows the JSON answer; a plugin can also replace the judge with an adapter that always answers.',
        })
      if (read._tag === 'Unknown')
        return yield* new DecideRefused({
          answer: read.answer,
          reason: 'unknown-verdict',
          message: `the judge ${model} answered ${read.verdict}, which is neither pass nor fail`,
          hint: 'Retry; a verdict nobody can act on is not a pass.',
        })
      const reason =
        read.reason === '' ? (read.verdict === 'pass' ? 'the evidence meets every criterion' : 'the evidence does not meet the criteria') : read.reason
      return {
        verdict: read.verdict,
        reason,
        decidedBy: 'decide/judge-turn',
        model: finish.model,
        costMicros: finish.costMicros,
      } satisfies DecideOutcome
    }).pipe(Effect.withSpan('decide ask'))

  return [
    contribute(decideAsk).impl({ name: 'judge-turn', strength: 'default', run: ask }),
    ...[exposeTools({ name: 'decide', entries: decideExposures })].map(whenLoaded),
  ]
}

/**
 * The decision seam (`decide.ask`) with its default implementation, a separate model turn.
 *
 * The judge reads only the question, the criteria and the evidence the caller passes: no thread, no workspace, no
 * tools. That is what keeps the agent that did the work from grading itself. A plugin replaces this implementation
 * with a cheaper or stricter adapter by contributing an `impl` that names `decide/judge-turn` in `overrides`; the
 * operation, its callers and its refusals stay the same.
 */
export const decidePlugin = (options: DecideOptions = {}) =>
  definePlugin({
    id: 'decide',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const entries = decideEntriesOf(options)
      // The seam stays bare unless the owner turned the classifier on: no around, no HTTP layer, no cache.
      if (options.jev?.enabled !== true) return entries
      const config = yield* Schema.decodeUnknownEffect(JevConfig)(options.jev)
      const context = yield* Layer.build(options.http ?? FetchHttpClient.layer)
      const classifier = yield* makeJevClassifier({ config, resolveSecret: options.resolveSecret ?? noSecretStore })
      return [...entries, jevContribution(classifier, context)]
    }),
  })
