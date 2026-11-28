import type { Model, Msg } from '../app/model.ts'
import type { Theme } from '../app/theme.ts'
import type { Next } from '../app/update.ts'
import type { Frame, Hit } from '../app/view.ts'
import { carriedModel } from './durable.ts'

/** One message through a module set's update, resolved against the hits of the frame the person saw. */
type Step = (model: Model, msg: Msg, hits: ReadonlyArray<Hit>) => Next

/** A model drawn into a frame. A throw means this module set cannot serve this model. */
type Draw = (model: Model, theme: Theme) => Frame

/** The code the loop serves: swapped as a whole, never half of it. */
interface Modules {
  readonly step: Step
  readonly view: Draw
}

/**
 * One more version of a screen module set, offered while the running one keeps serving. `label` names what changed (the
 * file a person saved) so a refusal or a revert says where to look.
 */
export interface HotCandidate extends Modules {
  readonly label: string
  /** The model shape this code reads: `MODEL_VERSION` unchanged means it reads the running model as it is. */
  readonly modelVersion: number
  /** Reads the running model as its own; without it, another version gets the durable slice carried instead. */
  readonly migrate?: (model: Model) => Model
}

/** The module set serving the loop now. */
export interface Running extends Modules {
  readonly label: string
  readonly modelVersion: number
  readonly migrate?: (model: Model) => Model
}

/**
 * What offering a candidate did: `Swapped` when it drew a frame off-screen without throwing (make-before-break, the old
 * code still served until this returned); `Kept` when it did not, so the running code and model keep serving.
 */
export type Swap =
  | {
      readonly _tag: 'Swapped'
      readonly running: Running
      readonly model: Model
      /** The candidate reads a model version the running code cannot hand over: the loop must reconnect. */
      readonly carried: boolean
    }
  | { readonly _tag: 'Kept'; readonly banner: string }

/** The message of a thrown value, for a banner: what to fix, never a stack trace. */
// What a module threw is not input to parse: any value can arrive, and only its message is read.
// oxlint-disable-next-line antislop/no-unknown-parameters
export const reasonOf = (failure: unknown): string => (failure instanceof Error ? failure.message : String(failure))

/**
 * Validates a candidate against the model it would serve, then swaps. The candidate is imported and drawn while the old
 * code still serves, so a module that throws never replaces what works: its error goes to the banner with the file to
 * fix. Nothing here mutates the loop's state, so a `Kept` outcome leaves it exactly as it was.
 */
export const attemptSwap = (options: { readonly candidate: HotCandidate; readonly running: Running; readonly model: Model; readonly theme: Theme }): Swap => {
  const carried = options.candidate.modelVersion !== options.running.modelVersion
  try {
    const next =
      carried === false ? options.model : options.candidate.migrate === undefined ? carriedModel(options.model) : options.candidate.migrate(options.model)
    options.candidate.view(next, options.theme)
    return { _tag: 'Swapped', running: options.candidate, model: next, carried }
  } catch (failure) {
    return { _tag: 'Kept', banner: `kept the running TUI code: ${reasonOf(failure)}; fix ${options.candidate.label} and save again` }
  }
}
