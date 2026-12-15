import type { RunSummary, RunTimeline, TimelineEntry, ToolFailureKind } from './contracts.ts'
import { describeFailure, type FailureRow, summarizeFailures } from './failures.ts'
import type { EventRow, SignalHistoryRow, WaitHistoryRow } from './journal.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { RunStates } from './contracts.ts'

/** `350ms`, `4.2s`, `3m05s`, `2h10m`: short enough for a column. */
const formatMillis = (millis: number): string => {
  const ms = Math.max(0, Math.round(millis))
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const seconds = Math.floor(ms / 1000)
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(seconds / 3600)}h${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}m`
}

/** Journal names that are bookkeeping of another entry: a wait's deadline and outcome, an approval's decision, a child's result. */
const bookkeeping = (name: string) => name.endsWith(':until') || name.startsWith('approval:') || name.startsWith('wait:') || name.startsWith('child:')

type Draft = Omit<TimelineEntry, 'offset' | 'duration' | 'durationMillis'>

/**
 * A draft and the journal row it came from. Events written in the same millisecond (a recording's frozen clock) keep the
 * journal's order; `order` is that row's sequence, and a wait, a signal or a child follows the event rows it belongs to.
 */
interface Placed {
  readonly draft: Draft
  readonly order: number
}

/** Rows that are not journal events (a wait, a signal, a child run) sort after an event written at the same instant. */
const afterEvents = Number.MAX_SAFE_INTEGER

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
 *
 * A step that failed the same way again and again is one line with its count rather than N identical ones, and the
 * failures `failures` tells apart by kind get a line each, so an exit code and a denial of the same step never read as
 * one failure.
 */
export const buildTimeline = (input: {
  readonly run: RunSummary
  readonly events: ReadonlyArray<EventRow>
  readonly waits: ReadonlyArray<WaitHistoryRow>
  readonly signals: ReadonlyArray<SignalHistoryRow>
  readonly children: ReadonlyArray<RunSummary>
  readonly now: number
}): RunTimeline => {
  const drafts: Array<Placed> = []
  const lifecycle = input.events.flatMap(row => (row.body._tag === 'Lifecycle' ? [{ at: row.at, seq: row.seq, body: row.body }] : []))
  lifecycle.forEach((entry, index) => {
    const next = lifecycle[index + 1]
    const approval = entry.body.state === 'waitingApproval' ? entry.body.pendingApproval : null
    drafts.push({
      draft: {
        kind: approval === null ? 'state' : 'approval',
        name: approval === null ? entry.body.state : approval.key,
        status: approval === null ? entry.body.state : approvalStatus(next?.body.state),
        startedAt: entry.at,
        endedAt: next?.at ?? null,
        attempts: 1,
        detail: approval?.reason ?? entry.body.reason,
        childRunId: null,
      },
      order: entry.seq,
    })
  })

  const activities = new Map<string, Array<{ readonly at: number; readonly status: string; readonly error: string | null; readonly seq: number }>>()
  const failureRows: Array<FailureRow> = []
  for (const row of input.events) {
    if (row.body._tag !== 'Activity' || bookkeeping(row.body.name)) continue
    failureRows.push({ seq: row.seq, at: row.at, name: row.body.name, status: row.body.status, error: row.body.error })
    const steps = activities.get(row.body.name) ?? []
    steps.push({ at: row.at, status: row.body.status, error: row.body.error, seq: row.seq })
    activities.set(row.body.name, steps)
  }
  const failures = summarizeFailures(failureRows)
  const kindsByTool = new Map<string, Set<ToolFailureKind>>()
  for (const group of failures) {
    const kinds = kindsByTool.get(group.tool) ?? new Set<ToolFailureKind>()
    kinds.add(group.kind)
    kindsByTool.set(group.tool, kinds)
  }
  /**
   * The groups that get a line of their own: a repeated failure (it is one line with a count instead of N), a failure
   * that recorded nothing (the line would otherwise show no message at all), and every failure of a step whose failures
   * are of different kinds (an exit code and a denial of the same step must not hide each other behind the last one).
   */
  const shown = failures.filter(group => group.count > 1 || group.kind === 'missing-telemetry' || (kindsByTool.get(group.tool)?.size ?? 0) > 1)
  /** The rows those lines speak for: the step view leaves them out. */
  const repeated = new Set(shown.flatMap(group => group.seqs))
  for (const [name, all] of activities) {
    const steps = all.filter(step => !repeated.has(step.seq))
    if (steps.length === 0) continue
    const first = steps[0]
    const last = steps.at(-1)
    if (first === undefined || last === undefined) continue
    const running = last.status === 'started'
    drafts.push({
      draft: {
        kind: name.startsWith('compensate:') ? 'compensation' : 'activity',
        name,
        status: running ? 'running' : last.status,
        startedAt: first.at,
        endedAt: running ? null : last.at,
        attempts: Math.max(1, all.filter(step => step.status === 'started').length),
        detail: last.error,
        childRunId: null,
      },
      order: first.seq,
    })
  }

  for (const group of shown) {
    drafts.push({
      draft: {
        kind: 'activity',
        name: group.tool,
        status: 'failed',
        startedAt: group.firstAt,
        endedAt: group.lastAt,
        attempts: group.count,
        detail: describeFailure(group),
        childRunId: null,
      },
      order: group.seqs[0] ?? afterEvents,
    })
  }

  const saga = input.events.flatMap(row => (row.body._tag === 'Compensation' ? [{ at: row.at, seq: row.seq, body: row.body }] : []))
  const sagaFirst = saga[0]
  const sagaLast = saga.at(-1)
  if (sagaFirst !== undefined && sagaLast !== undefined) {
    const over = sagaLast.body.state === 'done' || sagaLast.body.state === 'failed'
    drafts.push({
      draft: {
        kind: 'compensation',
        name: 'saga',
        status: sagaLast.body.state,
        startedAt: sagaFirst.at,
        endedAt: over ? sagaLast.at : null,
        attempts: saga.filter(entry => entry.body.state === 'running').length,
        detail: sagaLast.body.error ?? TextKit.plural({ count: sagaLast.body.steps, one: 'step' }),
        childRunId: null,
      },
      order: sagaFirst.seq,
    })
  }

  for (const wait of input.waits)
    drafts.push({
      draft: {
        kind: 'wait',
        name: wait.key,
        status: wait.settled_at === null ? 'open' : 'settled',
        startedAt: wait.created_at,
        endedAt: wait.settled_at,
        attempts: 1,
        detail: describeWait(wait),
        childRunId: wait.kind === 'child' ? (wait.event ?? '').replace(/^run\.child:/, '') : null,
      },
      order: afterEvents,
    })

  for (const signal of input.signals)
    drafts.push({
      draft: {
        kind: 'signal',
        name: signal.kind,
        status: signal.consumed_at === null ? 'pending' : 'applied',
        startedAt: signal.received_at,
        endedAt: signal.consumed_at,
        attempts: 1,
        detail: `by ${signal.payload.by}${signal.payload.key === null ? '' : ` on ${signal.payload.key}`}${signal.payload.reason === undefined ? '' : `: ${signal.payload.reason}`}`,
        childRunId: null,
      },
      order: afterEvents,
    })

  for (const child of input.children)
    drafts.push({
      draft: {
        kind: 'child',
        name: child.kind,
        status: child.state,
        startedAt: child.createdAt,
        endedAt: RunStates.isTerminal(child.state) ? child.updatedAt : null,
        attempts: 1,
        detail: child.reason,
        childRunId: child.runId,
      },
      order: afterEvents,
    })

  const base = input.run.createdAt
  const entries = drafts
    .map((placed, index) => ({ placed, index }))
    .sort((left, right) => left.placed.draft.startedAt - right.placed.draft.startedAt || left.placed.order - right.placed.order || left.index - right.index)
    .map(({ placed }): TimelineEntry => {
      const draft = placed.draft
      const durationMillis = draft.endedAt === null ? null : draft.endedAt - draft.startedAt
      return {
        ...draft,
        offset: `+${formatMillis(draft.startedAt - base)}`,
        durationMillis,
        duration: durationMillis === null ? null : formatMillis(durationMillis),
      }
    })
  const end = RunStates.isTerminal(input.run.state) ? input.run.updatedAt : input.now
  const total = Math.max(0, end - base)
  // Parking events: the lifecycle states no driver walks in, and approval waits (whose state entry is the approval itself).
  const waitingMs = Math.min(
    total,
    entries.reduce((sum, entry) => {
      const parked =
        entry.kind === 'approval' ||
        (entry.kind === 'state' && (entry.name === 'queued' || entry.name === 'waiting' || entry.name === 'waitingApproval' || entry.name === 'paused'))
      return parked ? sum + Math.max(0, (entry.endedAt ?? end) - entry.startedAt) : sum
    }, 0),
  )
  return {
    run: input.run,
    duration: formatMillis(end - base),
    activeMs: total - waitingMs,
    waitingMs,
    entries,
    failures: failures.map(group => ({
      kind: group.kind,
      tool: group.tool,
      exitCode: group.exitCode,
      reason: group.reason,
      count: group.count,
      firstAt: group.firstAt,
      lastAt: group.lastAt,
    })),
  }
}
