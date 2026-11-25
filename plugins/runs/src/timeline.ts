import type { RunSummary, RunTimeline, TimelineEntry } from './contracts.ts'
import type { EventRow, SignalHistoryRow, WaitHistoryRow } from './journal.ts'

/** `350ms`, `4.2s`, `3m05s`, `2h10m`: short enough for a column. */
const formatMillis = (millis: number): string => {
  const ms = Math.max(0, Math.round(millis))
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const seconds = Math.floor(ms / 1000)
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(seconds / 3600)}h${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}m`
}

const settled = (state: RunSummary['state']) => state === 'completed' || state === 'failed' || state === 'cancelled'

/** Journal names that are bookkeeping of another entry: a wait's deadline and outcome, an approval's decision, a child's result. */
const bookkeeping = (name: string) => name.endsWith(':until') || name.startsWith('approval:') || name.startsWith('wait:') || name.startsWith('child:')

type Draft = Omit<TimelineEntry, 'offset' | 'duration' | 'durationMillis'>

/** An approval wait ends in the state the run moved to: back to running means it was answered. */
const approvalStatus = (next: RunSummary['state'] | undefined) => {
  if (next === undefined) return 'waiting'
  return next === 'running' ? 'answered' : next
}

const describeWait = (wait: WaitHistoryRow) =>
  wait.kind === 'timer'
    ? `timer until ${new Date(wait.due_at ?? 0).toISOString()}`
    : wait.kind === 'child'
      ? `child ${(wait.event ?? '').replace(/^run\.child:/, '')}`
      : `event ${wait.event ?? ''}${wait.due_at === null ? '' : ` (timeout ${new Date(wait.due_at).toISOString()})`}`

/**
 * The inspector's view of one run, from its journal alone: lifecycle states, approvals, activities grouped by name
 * (attempts, skips, failures), the saga, waits, signals and child runs, sorted by start.
 */
export const buildTimeline = (input: {
  readonly run: RunSummary
  readonly events: ReadonlyArray<EventRow>
  readonly waits: ReadonlyArray<WaitHistoryRow>
  readonly signals: ReadonlyArray<SignalHistoryRow>
  readonly children: ReadonlyArray<RunSummary>
  readonly now: number
}): RunTimeline => {
  const drafts: Array<Draft> = []
  const lifecycle = input.events.flatMap(row => (row.body._tag === 'Lifecycle' ? [{ at: row.at, body: row.body }] : []))
  lifecycle.forEach((entry, index) => {
    const next = lifecycle[index + 1]
    const approval = entry.body.state === 'waitingApproval' ? entry.body.pendingApproval : null
    drafts.push({
      kind: approval === null ? 'state' : 'approval',
      name: approval === null ? entry.body.state : approval.key,
      status: approval === null ? entry.body.state : approvalStatus(next?.body.state),
      startedAt: entry.at,
      endedAt: next?.at ?? null,
      attempts: 1,
      detail: approval?.reason ?? entry.body.reason,
      childRunId: null,
    })
  })

  const activities = new Map<string, Array<{ readonly at: number; readonly status: string; readonly error: string | null }>>()
  for (const row of input.events) {
    if (row.body._tag !== 'Activity' || bookkeeping(row.body.name)) continue
    const steps = activities.get(row.body.name) ?? []
    steps.push({ at: row.at, status: row.body.status, error: row.body.error })
    activities.set(row.body.name, steps)
  }
  for (const [name, steps] of activities) {
    const first = steps[0]
    const last = steps.at(-1)
    if (first === undefined || last === undefined) continue
    const running = last.status === 'started'
    drafts.push({
      kind: name.startsWith('compensate:') ? 'compensation' : 'activity',
      name,
      status: running ? 'running' : last.status,
      startedAt: first.at,
      endedAt: running ? null : last.at,
      attempts: Math.max(1, steps.filter(step => step.status === 'started').length),
      detail: last.error,
      childRunId: null,
    })
  }

  const saga = input.events.flatMap(row => (row.body._tag === 'Compensation' ? [{ at: row.at, body: row.body }] : []))
  const sagaFirst = saga[0]
  const sagaLast = saga.at(-1)
  if (sagaFirst !== undefined && sagaLast !== undefined) {
    const over = sagaLast.body.state === 'done' || sagaLast.body.state === 'failed'
    drafts.push({
      kind: 'compensation',
      name: 'saga',
      status: sagaLast.body.state,
      startedAt: sagaFirst.at,
      endedAt: over ? sagaLast.at : null,
      attempts: saga.filter(entry => entry.body.state === 'running').length,
      detail: sagaLast.body.error ?? `${sagaLast.body.steps} step${sagaLast.body.steps === 1 ? '' : 's'}`,
      childRunId: null,
    })
  }

  for (const wait of input.waits)
    drafts.push({
      kind: 'wait',
      name: wait.key,
      status: wait.settled_at === null ? 'open' : 'settled',
      startedAt: wait.created_at,
      endedAt: wait.settled_at,
      attempts: 1,
      detail: describeWait(wait),
      childRunId: wait.kind === 'child' ? (wait.event ?? '').replace(/^run\.child:/, '') : null,
    })

  for (const signal of input.signals)
    drafts.push({
      kind: 'signal',
      name: signal.kind,
      status: signal.consumed_at === null ? 'pending' : 'applied',
      startedAt: signal.received_at,
      endedAt: signal.consumed_at,
      attempts: 1,
      detail: `by ${signal.payload.by}${signal.payload.key === null ? '' : ` on ${signal.payload.key}`}${signal.payload.reason === undefined ? '' : `: ${signal.payload.reason}`}`,
      childRunId: null,
    })

  for (const child of input.children)
    drafts.push({
      kind: 'child',
      name: child.kind,
      status: child.state,
      startedAt: child.createdAt,
      endedAt: settled(child.state) ? child.updatedAt : null,
      attempts: 1,
      detail: child.reason,
      childRunId: child.runId,
    })

  const base = input.run.createdAt
  const entries = drafts
    .map((draft, index) => ({ draft, index }))
    .sort((a, b) => a.draft.startedAt - b.draft.startedAt || a.index - b.index)
    .map(({ draft }): TimelineEntry => {
      const durationMillis = draft.endedAt === null ? null : draft.endedAt - draft.startedAt
      return {
        ...draft,
        offset: `+${formatMillis(draft.startedAt - base)}`,
        durationMillis,
        duration: durationMillis === null ? null : formatMillis(durationMillis),
      }
    })
  const end = settled(input.run.state) ? input.run.updatedAt : input.now
  return { run: input.run, duration: formatMillis(end - base), entries }
}
