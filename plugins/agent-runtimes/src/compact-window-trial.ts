import type { CompactWindowTrial } from '@notrecode/agent-runtime-contracts/runtime-options'
import { Effect, Random } from 'effect'
import { sameModel } from './model-names.ts'

/** The window for a session about to open on `model`: one of the trial's, each as likely, or none outside the trial. */
const draw = (trial: CompactWindowTrial | undefined, model: string | null | undefined) =>
  trial === undefined || model === null || model === undefined || !sameModel(model, trial.model) ? Effect.succeed(undefined) : Random.choice(trial.windows)

export const CompactWindowTrials = { draw }
