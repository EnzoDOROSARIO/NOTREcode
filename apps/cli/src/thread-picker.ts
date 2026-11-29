import type { RunState } from '@maocode/runs/contracts'
import type { Message, Thread } from '@maocode/threads/contracts'
import type { EditorKey } from './line-editor.ts'

/**
 * `mao -r` with no id on a terminal: the recent threads of this project, picked with the arrow keys or a digit.
 * Pure, like `line-editor.ts`: `repl-loop.ts` reads the keys and prints the lines, so a test drives the picker without a
 * terminal. A row whose run still goes (running, queued, waiting, parked for approval) leads the list and words its
 * state, because resuming that thread continues work in flight; the rest follow by recency.
 */

/** How many recent threads the picker offers: what fits on one screen at the usual terminal height. */
export const pickerLimit = 10

const titleMax = 60
const previewMax = 72

/** One row: the thread, and the last text it holds (null when it holds no text yet). */
export interface PickerRow {
  readonly thread: Thread
  /** The last message's text on one line, cut; null when the thread has no text message. */
  readonly preview: string | null
  /**
   * The state of the thread's latest run, when the caller read one (`runs.list` by thread id). Absent means the caller
   * read no runs, so the picker sorts by recency alone.
   */
  readonly run?: RunState | null
}

/** The run states a person resumes: a run there is still going, so its thread leads the list. */
const liveStates: ReadonlyArray<RunState> = ['queued', 'running', 'waiting', 'waitingApproval', 'paused']

/** How a row words its run: the state itself, except the approval wait, which `/approve` releases in one word. */
const runWord = (state: RunState): string => (state === 'waitingApproval' ? 'approval' : state)

/** The thread's run still going (what a resume continues), or null when it settled or the caller read no run. */
const liveRun = (row: PickerRow): RunState | null => (row.run === undefined || row.run === null || !liveStates.includes(row.run) ? null : row.run)

interface PickerState {
  readonly rows: ReadonlyArray<PickerRow>
  readonly selected: number
}

/** What one key press means: redraw with a new selection, open a thread, leave, or nothing the picker uses. */
type PickerStep =
  | { readonly _tag: 'Redraw'; readonly state: PickerState }
  | { readonly _tag: 'Pick'; readonly thread: Thread }
  | { readonly _tag: 'Cancel' }
  | { readonly _tag: 'None' }

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** The last message as one short line, the way a list row reads it. */
export const pickerPreview = (message: Message | undefined): string | null => {
  if (message === undefined) return null
  const text = message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join(' ')
  return text.trim().length === 0 ? null : clip(text, previewMax)
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** How old a thread reads in the picker: `now`, `5m`, `3h`, `2d`, then the date. */
export const pickerAge = (options: { readonly now: number; readonly at: number }): string => {
  const seconds = Math.max(0, Math.floor((options.now - options.at) / 1000))
  if (seconds < 60) return 'now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  const date = new Date(options.at)
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}`
}

/**
 * Live work first — a thread whose run still goes is what resuming continues — then the rest by recency, ties by id, so
 * two opens of the same project read the same list.
 */
const order = (rows: ReadonlyArray<PickerRow>): ReadonlyArray<PickerRow> =>
  [...rows].sort((left, right) => {
    const lead = Number(liveRun(right) !== null) - Number(liveRun(left) !== null)
    if (lead !== 0) return lead
    if (left.thread.updatedAt !== right.thread.updatedAt) return right.thread.updatedAt - left.thread.updatedAt
    return left.thread.id < right.thread.id ? -1 : 1
  })

const start = (rows: ReadonlyArray<PickerRow>): PickerState => ({ rows: order(rows), selected: 0 })

const lineAt = (state: PickerState, index: number) => state.rows[index]

/** One key press: the next state, or the thread it opened. Arrows wrap; a digit moves the highlight; Esc and Ctrl-C leave. */
const step = (state: PickerState, key: EditorKey): PickerStep => {
  if (key.ctrl && (key.name === 'c' || key.name === 'd')) return { _tag: 'Cancel' }
  if (key.name === 'escape') return { _tag: 'Cancel' }
  if (state.rows.length === 0) return { _tag: 'Cancel' }
  if (key.name === 'up' || key.name === 'down') {
    const delta = key.name === 'up' ? -1 : 1
    return { _tag: 'Redraw', state: { ...state, selected: (state.selected + delta + state.rows.length) % state.rows.length } }
  }
  if (key.name === 'return' || key.name === 'enter') {
    const row = lineAt(state, state.selected)
    return row === undefined ? { _tag: 'Cancel' } : { _tag: 'Pick', thread: row.thread }
  }
  const digit = /^([1-9])$/u.exec(key.input ?? '')
  if (digit === null) return { _tag: 'None' }
  const index = Number(digit[1]) - 1
  return index < state.rows.length ? { _tag: 'Redraw', state: { ...state, selected: index } } : { _tag: 'None' }
}

/** The lines the picker prints, one row then its preview; the selected row starts with `>`, a live run states its own word. */
const lines = (options: { readonly state: PickerState; readonly now: number; readonly project: string }): ReadonlyArray<string> => [
  `resume a thread in ${options.project}`,
  ...options.state.rows.flatMap((row, index) => {
    const run = liveRun(row)
    const age = pickerAge({ now: options.now, at: row.thread.updatedAt }).padEnd(5)
    return [
      `${index === options.state.selected ? '>' : ' '} ${index + 1}. ${age} ${run === null ? '' : `${runWord(run)} · `}${clip(row.thread.title, titleMax)}`,
      `     ${row.preview ?? '(no messages)'}`,
    ]
  }),
  `up/down or 1-${options.state.rows.length} pick · Enter resumes · Esc cancels`,
]

export const threadPicker = { start, step, lines }
