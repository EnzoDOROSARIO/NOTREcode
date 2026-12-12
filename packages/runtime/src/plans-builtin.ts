import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const PlansConfig = Schema.Struct({
  /** Step rounds a plan gets when a step's `loop` names none. Default 20, capped at 256 like a goal. */
  defaultStepRounds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 256 }))).annotate({
    description: 'Step rounds a plan gets when a step’s `loop` names none. Default 20.',
  }),
  /** Consecutive rounds a step may produce nothing new before it parks as stalled. Default 3. */
  stallRounds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 50 }))).annotate({
    description: 'Consecutive rounds a step may produce nothing new before it parks. Default 3.',
  }),
})

/**
 * Plans (`plans.*`): ordered steps, each an instruction plus a win condition the kernel can check, run as one durable
 * `plan.run`. On by default because it costs nothing until a plan exists: no table is read and no step runs before
 * `plans.start`. A goal is the degenerate plan of one judged step; `goals` stays its own plugin, and a profile enables
 * whichever it wants.
 */
export const plansBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'plans',
    description: 'Plans: ordered steps with a condition each (checks, a judge, a person, an event), a durable run, rounds and a budget.',
    enabledByDefault: true,
    config: PlansConfig,
    manifest: { tags: ['agents'], area: 'models', requires: { plugins: ['threads', 'runs', 'decide'] }, capabilities: { operations: ['plans.*'] } },
    load: async () => [(await loadPlugin('@notrecode/plans')).plansPlugin()],
  })
