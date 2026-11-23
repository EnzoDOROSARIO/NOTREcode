import { Context } from 'effect'
import type { Band, Phase, Verdict } from './contribution.ts'

export interface PlanStep {
  readonly contribution: string
  readonly plugin: string
  readonly phase: Phase
  readonly scope: string
  readonly band?: Band
  /** Why the step sits where it does: its band, the constraints that applied, and the tie-break. */
  readonly placedBy: ReadonlyArray<string>
}

export interface PlanExplanation {
  readonly operationId: string
  readonly generation: number
  readonly planHash: string
  /** True when the plan is the implementation itself, with no wrapper. */
  readonly direct: boolean
  readonly steps: ReadonlyArray<PlanStep>
  readonly impl: {
    readonly winner: string
    readonly previous?: string
    readonly shadowed: ReadonlyArray<{ readonly contribution: string; readonly lostBecause: string }>
  }
  readonly skipped: ReadonlyArray<{ readonly contribution: string; readonly why: string }>
}

export interface Decision {
  readonly operationId: string
  readonly contribution: string
  readonly verdict: Verdict
  readonly correlationId: string
  /** Set when an `Ask` was admitted because a human approved this exact call. */
  readonly approvedBy?: string
}

/** Runtime decision records (guard verdicts). The default discards them; a plugin or test provides a sink. */
export const DecisionLog = Context.Reference<{ readonly record: (decision: Decision) => void }>('maocode/DecisionLog', {
  defaultValue: () => ({ record: () => undefined }),
})

export const hashString = (value: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
