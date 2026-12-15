import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Array, Effect, Schema } from 'effect'
import { modelsReadiness, modelsRecommend, type ModelRecommendation } from './contracts.ts'

/** What a turn can reach: the recommendation's id, whether anything answers it, and the subscriptions that do. */
type ModelState = Pick<ModelRecommendation, 'usable' | 'fallback'> & {
  /** `null`: no account and no test fallback, so no model is named at all. */
  readonly id: string | null
  readonly answering: ReadonlyArray<string>
}

/**
 * The model a turn would use, and what answers: a test fallback (the offline demo a harness loads) is a real answer, and
 * with no account and no fallback there is no model at all. A subscription is not a model: `recommended` stays `null`
 * while Codex answers through its CLI, so the row names the subscription instead (QA 2026-12-09, finding 3).
 */
const modelText = (model: ModelState) => {
  if (model.id !== null) return model.usable ? model.id : model.fallback ? `${model.id} — the offline demo answers` : `${model.id} — nothing answers yet`
  return Array.isReadonlyArrayNonEmpty(model.answering) ? model.answering.join('; ') : 'none — nothing answers yet'
}

/**
 * The one line a person reads first when a turn cannot answer, with the single command that changes it; `null` once one
 * can. An unusable model means two things: with a required setup step still waiting, setup is owed; once none is, the
 * model has no account, and `notre setup` would only offer to pick another one. `blocking` is `null` when onboarding is
 * not readable here. A fallback is a real answer, so what is missing once setup is done is the account (QA 2026-12-01).
 */
const verdictText = (options: { readonly model: ModelState; readonly blocking: number | null }) => {
  const model = options.model
  if (model.usable) return null
  if (model.id === null) return 'needs an account — nothing answers yet: run notre accounts adopt, or notre setup to add one'
  if (options.blocking === 0)
    return model.fallback
      ? 'needs an account — the offline demo answers; run notre accounts adopt to add one, or notre setup to pick another'
      : `needs an account — the model ${model.id} has no account: run notre accounts adopt, or notre setup to pick another`
  return 'needs setup — run notre setup to pick a model'
}

/** `onboarding.status` in the one fact the verdict reads: the required steps still `todo`. Read by id: another plugin's. */
const OnboardingSteps = Schema.Struct({ steps: Schema.Array(Schema.Struct({ status: Schema.String, optional: Schema.Boolean })) })

export const ReadinessText = { model: modelText, verdict: verdictText } as const

/** `models.readiness`: `models.recommend` and the onboarding steps, in the words `notre status` prints. */
export const readinessImpl = contribute(modelsReadiness).impl({
  name: 'recommend',
  run: () =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const recommendation = yield* kernel.invoke(modelsRecommend, {})
      // Required steps only: the verdict counts nothing else, and an optional step's check can scan the plugin catalog.
      const onboarding = yield* kernel.invokeEncoded('onboarding.status', { required: true }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(OnboardingSteps)),
        Effect.orElseSucceed(() => null),
      )
      const blocking = onboarding === null ? null : onboarding.steps.filter(step => !step.optional && step.status === 'todo').length
      const model: ModelState = {
        id: recommendation.recommended,
        usable: recommendation.usable,
        fallback: recommendation.fallback,
        answering: recommendation.answering ?? [],
      }

      return { model: modelText(model), verdict: verdictText({ model, blocking }) }
    }),
})
