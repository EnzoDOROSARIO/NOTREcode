import { contribute, type Decision, DecisionLog, definePlugin } from '@maocode/kernel'
import { Clock, Context, Effect, Layer } from 'effect'
import { type DecisionEntry, decisionsRecent } from './contracts.ts'

export interface DecisionRingShape {
  readonly record: (decision: Decision) => void
  /** Oldest first; at most `limit` of the newest entries. */
  readonly recent: (limit?: number) => ReadonlyArray<DecisionEntry>
  /** Verdicts any process recorded (`sqlDecisionRing`), oldest first; absent for the in-memory ring. */
  readonly persisted?: (limit?: number) => Effect.Effect<ReadonlyArray<DecisionEntry>>
}

export class DecisionRing extends Context.Service<DecisionRing, DecisionRingShape>()('maocode/observability/DecisionRing') {}

export const makeRing = (capacity: number) =>
  Effect.map(Clock.Clock, (clock): DecisionRingShape => {
    const slots: Array<DecisionEntry> = []
    let sequence = 0
    return {
      record: decision => {
        slots[sequence % capacity] = {
          sequence,
          at: clock.currentTimeMillisUnsafe(),
          operationId: decision.operationId,
          contribution: decision.contribution,
          verdict: decision.verdict,
          correlationId: decision.correlationId,
          ...(decision.approvedBy === undefined ? {} : { approvedBy: decision.approvedBy }),
        }
        sequence++
      },
      recent: (limit = capacity) => {
        const count = Math.min(limit, capacity, sequence)
        return Array.from({ length: count }, (_, index) => slots[(sequence - count + index) % capacity]).filter(entry => entry !== undefined)
      },
    }
  })

/**
 * Keeps the last `capacity` guard verdicts and installs itself as the kernel's `DecisionLog`. Provide it where callers
 * run (the entry point), because the kernel reads `DecisionLog` from the invoking fiber.
 */
export const decisionRing = (options: { readonly capacity?: number } = {}): Layer.Layer<DecisionRing> => {
  const ring = Layer.effect(DecisionRing, makeRing(Math.max(1, options.capacity ?? 256)))
  return Layer.provideMerge(
    Layer.effect(
      DecisionLog,
      Effect.map(DecisionRing, entries => ({ record: entries.record })),
    ),
    ring,
  )
}

export const decisionsPlugin = definePlugin({
  id: 'decisions',
  version: '1.0.0',
  operations: [decisionsRecent],
  setup: Effect.gen(function* () {
    const ring = yield* DecisionRing
    const persisted = ring.persisted
    return [
      contribute(decisionsRecent).impl({
        name: 'ring',
        run: input =>
          persisted === undefined ? Effect.sync(() => ({ entries: ring.recent(input.limit) })) : Effect.map(persisted(input.limit), entries => ({ entries })),
      }),
    ]
  }),
})
