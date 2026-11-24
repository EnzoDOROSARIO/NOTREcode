import type { PlanItem, PlanStatus } from './contracts.ts'

/**
 * Ported verbatim (logic) from `@dshfiles/agent-plan` 0.1.0 `src/plan-progress.ts` (MIT): the pure model of a plan over
 * time. Delta: items arrive decoded by the operation's Schema, so the untrusted-argument parser is gone, and absent
 * times are `null` (JSON) instead of `undefined`.
 */

/** One stored `todos.write`: the whole list, and when. */
export interface PlanWrite {
  readonly time: number
  readonly todos: ReadonlyArray<PlanItem>
}

export interface Step {
  readonly content: string
  readonly status: PlanStatus
  readonly startedAt: number | null
  readonly completedAt: number | null
}

export interface Progress {
  readonly steps: ReadonlyArray<Step>
  readonly total: number
  readonly completed: number
  readonly current: number | null
  readonly done: boolean
}

const rank = { pending: 0, in_progress: 1, completed: 2 } satisfies Readonly<Record<PlanStatus, number>>

/**
 * The writes that led to `writes[index]`, oldest first: walk back while each earlier write shares a step with the one
 * after it and no shared step moves backwards (done or in progress, then pending again). A plan rewritten across turns
 * keeps its timing; a new plan, or the same plan started over, starts fresh.
 */
const lineage = (writes: ReadonlyArray<PlanWrite>, index: number): ReadonlyArray<PlanWrite> => {
  const own = writes[index]
  if (own === undefined) return []
  const chain = [own]
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const earlier = writes[cursor]
    const later = chain[0]
    if (earlier === undefined || later === undefined) break
    const laterStatus = new Map(later.todos.map(todo => [todo.content, rank[todo.status]]))
    const shared = earlier.todos.filter(todo => laterStatus.has(todo.content))
    if (shared.length === 0 || shared.some(todo => rank[todo.status] > (laterStatus.get(todo.content) ?? 0))) break
    chain.unshift(earlier)
  }
  return chain
}

/** Fold successive writes into steps with timing: `items` is the list shown, `history` says when each step started and finished. */
const progress = (items: ReadonlyArray<PlanItem>, history: ReadonlyArray<PlanWrite>): Progress => {
  const statusByWrite = history.map(write => {
    const statuses = new Map<string, PlanStatus>()
    for (const todo of write.todos) if (!statuses.has(todo.content)) statuses.set(todo.content, todo.status)
    return { time: write.time, statuses }
  })
  const steps = items.map((item): Step => {
    let startedAt: number | null = null
    let completedAt: number | null = null
    let previousTime: number | null = null
    for (const write of statusByWrite) {
      const status = write.statuses.get(item.content)
      if (status === 'in_progress' && startedAt === null) startedAt = write.time
      if (status === 'completed' && completedAt === null) {
        completedAt = write.time
        startedAt ??= previousTime
      }
      previousTime = write.time
    }
    return {
      content: item.content,
      status: item.status,
      startedAt: item.status === 'pending' ? null : startedAt,
      completedAt: item.status === 'completed' ? completedAt : null,
    }
  })
  const completed = steps.filter(step => step.status === 'completed').length
  const activeIndex = steps.findIndex(step => step.status === 'in_progress')
  const nextIndex = activeIndex >= 0 ? activeIndex : steps.findIndex(step => step.status === 'pending')
  return { steps, total: steps.length, completed, current: nextIndex >= 0 ? nextIndex + 1 : null, done: steps.length > 0 && completed === steps.length }
}

/** How long a step took, or has been running at `now`; null when it never started. */
const elapsed = (step: Step, now: number): number | null => {
  if (step.startedAt === null) return null
  return (step.completedAt ?? (step.status === 'in_progress' ? now : step.startedAt)) - step.startedAt
}

/** "Step 2 of 5", or "5 of 5 done". */
const label = (plan: Progress): string => {
  if (plan.total === 0) return 'No plan'
  if (plan.done) return `${String(plan.total)} of ${String(plan.total)} done`
  return `Step ${String(plan.current ?? plan.completed + 1)} of ${String(plan.total)}`
}

/** The pure plan model: lineage, progress, elapsed time and label. */
export class PlanProgress {
  static readonly lineage = lineage
  static readonly progress = progress
  static readonly elapsed = elapsed
  static readonly label = label
}
