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

export interface DecisionLogShape {
  readonly record: (decision: Decision) => void
  /** When it answers true, `Allow` verdicts are recorded too (a sink that samples admissions); otherwise only the rest. */
  readonly recordsAllowed?: () => boolean
  /** The most recent decisions, oldest first, when the sink keeps them in memory. */
  readonly recent?: () => ReadonlyArray<Decision>
}

/** Keeps the last `capacity` decisions in memory; older ones are overwritten. */
export const makeDecisionRing = (capacity: number): Required<DecisionLogShape> => {
  const size = Math.max(1, Math.floor(capacity))
  const ring: Array<Decision> = []
  let next = 0
  return {
    record: decision => {
      ring[next % size] = decision
      next++
    },
    recordsAllowed: () => false,
    recent: () => (next <= size ? ring.slice(0, next) : [...ring.slice(next % size), ...ring.slice(0, next % size)]),
  }
}

/** Default number of guard decisions the process keeps when no plugin provides a durable sink. */
const defaultDecisionRing = 256

/**
 * Runtime decision records (guard verdicts). The default keeps the last 256 in a process-wide ring (`recent`), so a
 * denial is inspectable without a plugin; a plugin (observability) or a test provides a durable sink.
 */
export const DecisionLog = Context.Reference<DecisionLogShape>('maocode/DecisionLog', {
  defaultValue: () => makeDecisionRing(defaultDecisionRing),
})

export const hashString = (value: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
