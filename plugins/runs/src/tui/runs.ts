import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { RunTimeline } from '@maocode/runs/contracts'
import { Schema } from 'effect'

/**
 * The Runs screen (V20, the TUI half of the web's Runs panel): every run `runs.list` holds, newest first, what each one
 * waits on, and Enter on a row reading `runs.timeline` — the journaled steps oldest first, with the reason a failure
 * carries.
 *
 * A screen reads once and re-reads after each action: the TUI's screen contract has no subscription seam, so the live
 * `runs.watch` stays where a view can follow it and this screen shows the state `runs.list` answered when it last loaded.
 * The wording is the CLI's own (`mao runs list`, `mao runs timeline`), so a person reads the same sentences on both.
 */

/** The fields a row reads: `runs.list` answers the whole run, and this screen shows the ones a list is read for. */
const Run = Schema.Struct({
  runId: Schema.String,
  kind: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  state: Schema.Literals(['queued', 'running', 'waitingApproval', 'waiting', 'paused', 'completed', 'failed', 'cancelled']),
  reason: Schema.NullOr(Schema.String),
  pendingApproval: Schema.NullOr(Schema.Struct({ key: Schema.String, reason: Schema.String })),
  pendingWait: Schema.NullOr(
    Schema.Struct({
      key: Schema.String,
      kind: Schema.Literals(['timer', 'event', 'child']),
      until: Schema.NullOr(Schema.Number),
      event: Schema.NullOr(Schema.String),
    }),
  ),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})

/** What a row's keys read: which run it is, and the state the row already answered with. */
const RowKey = Schema.Struct({ runId: Schema.String, state: Schema.String })

/** Each state's one glyph, so a monochrome terminal reads where a run stands from the row itself. */
const glyphs = { queued: '○', running: '●', waitingApproval: '◐', waiting: '◐', paused: '◐', completed: '✓', failed: '✗', cancelled: '✗' } as const

/** The row a fresh installation lists instead of an empty screen names no run, so no key can act on it. */
const NOTHING_RECORDED = 'nothing has run here yet: a message in a thread starts a turn, and that turn opens a run (runs.list prints the same rows)'

/** The same minute-precision stamp every screen prints, in UTC so a frame is the same on every machine. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** The first line of a reason: a row has one line, and the timeline below shows the rest. */
const firstLine = (text: string): string => text.split('\n')[0] ?? text

const short = (id: string) => id.slice(0, 8)

const keyOf = (row: ScreenRow) => {
  if (row.key === 'nothing-recorded') throw new Error(NOTHING_RECORDED)
  return ScreenSpecs.decode(RowKey, row.data)
}

/**
 * What a waiting or parked run waits for, in the panel's own words: the approval a person answers on the card, the timer
 * whose deadline is journaled, the event someone signals, or the child run that wakes its parent.
 */
const waitingFor = (run: Schema.Schema.Type<typeof Run>): string | undefined => {
  if (run.pendingApproval !== null) return `Waiting for approval: ${firstLine(run.pendingApproval.reason)}`
  if (run.pendingWait === null) return undefined
  const { kind, until, event } = run.pendingWait
  if (kind === 'child') return `Waiting for child run ${event ?? ''}`
  if (kind === 'event') return `Waiting for event ${event ?? ''}${until === null ? '' : ` until ${moment(until)}`}`
  return `Waiting for timer until ${moment(until ?? run.updatedAt)}`
}

/** What the run is doing instead of finishing, or why it stopped: the one sentence a row leads with. */
const doing = (run: Schema.Schema.Type<typeof Run>): string => waitingFor(run) ?? (run.reason === null ? '' : firstLine(run.reason))

/** The ids and the stamp a person copies out of the row, after the sentence that says what the run is doing. */
const facts = (run: Schema.Schema.Type<typeof Run>): string =>
  [short(run.runId), run.threadId === null ? 'no thread' : `thread ${short(run.threadId)}`, `since ${moment(run.createdAt)}`].join(' · ')

/** One row per run, in the order `runs.list` answered (most recently updated first), or the row that names a first run. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const runs = ScreenSpecs.decode(Schema.Array(Run), output)
  if (runs.length === 0) return [{ key: 'nothing-recorded', label: '○ no runs recorded', detail: NOTHING_RECORDED, data: { runId: '', state: '' } }]
  return runs.map(run => {
    const sentence = doing(run)
    return {
      key: run.runId,
      label: `${glyphs[run.state]} ${run.kind} · ${run.state}`,
      detail: sentence === '' ? facts(run) : `${sentence} · ${facts(run)}`,
      data: { runId: run.runId, state: run.state },
    }
  })
}

/**
 * One run's timeline as `runs.timeline` answers it: the run's own state and duration, then every journaled step oldest
 * first with the offset it started at, and the failures apart — each run of consecutive failures of one step for one
 * reason, with the reason a person needs to fix it.
 */
const timelineText = (output: Schema.Json): string => {
  const timeline = ScreenSpecs.decode(RunTimeline, output)
  const { run } = timeline
  const head = `run ${run.runId} · ${run.kind} · ${run.state}${run.reason === null ? '' : `: ${firstLine(run.reason)}`} · ${timeline.duration}`
  const entries = timeline.entries.map(entry => {
    const duration = entry.duration === null ? '' : ` · ${entry.duration}`
    const attempts = entry.attempts > 1 ? ` · ×${entry.attempts}` : ''
    const detail = entry.detail === null ? '' : ` · ${firstLine(entry.detail)}`
    const child = entry.childRunId === null ? '' : ` · → ${entry.childRunId}`
    return `${entry.offset.padStart(8)}  ${entry.kind} ${entry.name} · ${entry.status}${duration}${attempts}${detail}${child}`
  })
  const failures =
    timeline.failures.length === 0
      ? []
      : ['', ...timeline.failures.map(group => `✗ ${group.tool} failed ${group.count}× (${group.kind})${group.reason === null ? '' : `: ${group.reason}`}`)]
  return [head, ...(entries.length === 0 ? ['nothing journaled yet.'] : entries), ...failures].join('\n')
}

/** Every run of this installation: Enter reads the timeline of the row under the cursor. */
const runsScreen: ScreenSpec = {
  id: 'runs',
  title: 'Runs',
  slash: 'runs',
  load: { operation: 'runs.list', input: () => ({ limit: 50 }) },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === 'runs.list'),
  rows,
  actions: [
    {
      key: 'return',
      label: 'Timeline',
      operation: 'runs.timeline',
      input: row => ({ runId: keyOf(row).runId }),
      confirm: false,
      after: 'result',
      format: timelineText,
    },
  ],
}

export default runsScreen
