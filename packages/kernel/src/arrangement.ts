import { Context, Effect } from 'effect'
import type { Band, Contribution, Phase, Strength } from './contribution.ts'
import { erase } from './erase.ts'
import type { ScopeRef } from './invocation.ts'

/** Names one registered contribution, as a composition sees it. */
export interface ContributionRef {
  /** `pluginId/name`. */
  readonly id: string
  readonly pluginId: string
  readonly operationId: string
  readonly phase: Phase
}

/**
 * What a composition changes about one contribution. Every field is optional; `by` is the provenance the explanation
 * shows (`composition default@3`). Fields that do not apply to the phase (a band on an `impl`) are ignored.
 */
export interface Rearrangement {
  readonly by: string
  /** Set: the contribution is not registered; `explain` lists it as skipped with this reason. */
  readonly disabled?: string
  readonly band?: Band
  readonly before?: ReadonlyArray<string>
  readonly after?: ReadonlyArray<string>
  readonly strength?: Strength
  readonly overrides?: ReadonlyArray<string>
  /** `null` makes a scoped contribution installation-wide. */
  readonly scope?: ScopeRef | null
}

/** A whole composition as the kernel applies it: a content identity (part of the pin identity) and the per-contribution lookup. */
export interface ArrangementSpec {
  readonly identity: string
  readonly rearrange: (ref: ContributionRef) => Rearrangement | undefined
}

interface ArrangementSlot {
  readonly offer: (spec: ArrangementSpec) => boolean
}

/** Set by the kernel in the setup of each plugin its composition root names in `arrangers`. Not exported from the package. */
export const ArrangementSlotRef = Context.Reference<ArrangementSlot>('notrecode/ArrangementSlot', { defaultValue: () => ({ offer: () => false }) })

/**
 * Rearranges the generation being built: disable, reorder (band, before, after), re-scope or change the strength of other
 * plugins' contributions. Only the setups of the plugins named in `KernelOptions.arrangers` may; everywhere else it
 * returns `false` and changes nothing. The kernel applies it after every setup ran, validates the result like any
 * generation (a cycle or a conflict rejects it, keeping the previous one) and reports it in `explain`.
 */
export const arrangeContributions = (spec: ArrangementSpec): Effect.Effect<boolean> => Effect.map(Effect.service(ArrangementSlotRef), slot => slot.offer(spec))

/** Applies a rearrangement to a registered spec, keeping fields the phase does not have untouched. */
export const rearrangeSpec = (spec: Contribution['spec'], change: Rearrangement): Contribution['spec'] => {
  const ordered = spec.phase === 'prepare' || spec.phase === 'around' || spec.phase === 'finalize'
  const impl = spec.phase === 'impl'
  const { scope: _dropped, ...unscoped } = spec
  const base = change.scope === null ? unscoped : change.scope === undefined ? spec : { ...spec, scope: change.scope }
  // The registry stores every phase as one erased spec; the fields added below only exist on the phases they are checked for.
  return erase({
    ...base,
    ...(ordered && change.band !== undefined ? { band: change.band } : {}),
    ...(ordered && change.before !== undefined ? { before: change.before } : {}),
    ...(ordered && change.after !== undefined ? { after: change.after } : {}),
    ...(impl && change.strength !== undefined ? { strength: change.strength } : {}),
    ...(impl && change.overrides !== undefined ? { overrides: change.overrides } : {}),
  })
}
