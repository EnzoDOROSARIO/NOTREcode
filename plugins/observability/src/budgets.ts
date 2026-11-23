import { contributeEach, CurrentInvocation, definePlugin, invoke, Verdict } from '@maocode/kernel'
import { Clock, Effect } from 'effect'
import { type UsageQuery, usageRecord, usageReport } from './contracts.ts'

export interface Budget {
  readonly subject: 'participant' | 'thread'
  /** Omitted: every participant (or thread) gets this limit on its own. */
  readonly id?: string
  readonly limitMicros: number
  /** Only spend recorded in the last `windowMillis` counts. Omitted: all recorded spend. */
  readonly windowMillis?: number
}

export interface BudgetsOptions {
  /** Operation ids the guard admits, e.g. `models.invoke`. The usage operations themselves are never guarded. */
  readonly operations: ReadonlyArray<string>
  readonly budgets: ReadonlyArray<Budget>
}

const unguarded = new Set([usageRecord.id, usageReport.id])

const spentBy = (budget: Budget, subjectId: string) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const subject: UsageQuery = budget.subject === 'participant' ? { groupBy: 'participant', participant: subjectId } : { groupBy: 'thread', thread: subjectId }
    const report = yield* invoke(usageReport, budget.windowMillis === undefined ? subject : { ...subject, from: now - budget.windowMillis })
    return report.groups.reduce((total, group) => total + group.costMicros, 0)
  })

const verdictFor = (budget: Budget, subjectId: string) =>
  spentBy(budget, subjectId).pipe(
    Effect.map(spent =>
      spent < budget.limitMicros
        ? Verdict.allow
        : Verdict.deny(
            `${budget.subject} ${subjectId} spent ${spent}µ$ of its ${budget.limitMicros}µ$ budget` +
              (budget.windowMillis === undefined
                ? '. Raise the limit in budgetsPlugin.'
                : `; wait for the ${budget.windowMillis} ms window to roll or raise the limit in budgetsPlugin.`),
          ),
    ),
    // Fail closed: an unknown spend must not let a paid call through.
    Effect.catch(error =>
      Effect.succeed(Verdict.deny(`budget check failed (${error._tag}); load usagePlugin with a working UsageStore, or remove the budget.`)),
    ),
  )

/**
 * Denies configured operations once a participant's or thread's recorded spend reaches its budget. The kernel
 * records every non-allow verdict in the `DecisionLog` with this contribution's id (`budgets/spend`).
 */
export const budgetsPlugin = (options: BudgetsOptions) => {
  const guarded = new Set(options.operations.filter(id => !unguarded.has(id)))
  return definePlugin({
    id: 'budgets',
    version: '1.0.0',
    setup: Effect.succeed([
      contributeEach({
        select: operation => guarded.has(operation.id),
        build: () => ({
          phase: 'admit',
          name: 'spend',
          guard: () =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              for (const budget of options.budgets) {
                const subjectId = budget.subject === 'participant' ? invocation.participant.id : invocation.scope.thread
                if (subjectId === undefined || (budget.id !== undefined && budget.id !== subjectId)) continue
                const verdict = yield* verdictFor(budget, subjectId)
                if (verdict._tag === 'Deny') return verdict
              }
              return Verdict.allow
            }),
        }),
      }),
    ]),
  })
}
