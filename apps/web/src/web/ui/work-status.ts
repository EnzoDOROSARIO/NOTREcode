import type { RunState } from '@notrecode/runs/contracts'
import { css } from '@notrecode/design/css'

/**
 * One status vocabulary for the surfaces that show what work is doing (plans, WW5): the thread header and the sidebar
 * row read the same facts and get the same word, the same ink and the same glyph. Presentation only — the run's state
 * comes from `runs` (`RunState`), a turn's end from `agent.events` (`TurnFinished.stopReason`), and the list's live
 * reduction of that stream; nothing here decides that a turn failed, and a tool's error alone is never an input. Health,
 * unread counts and selection stay separate inputs: a kit renderer keeps those, and this lookup never sees them.
 *
 * `null` means "no fact observed", which draws no glyph at all. There is deliberately no Idle: a row nobody has heard
 * about must not wear the word of a row that finished.
 */

/**
 * What a surface can show: work in flight, a person needed, a failure, an unseen result, a read result, the two neutral
 * parks, and work that stopped before it finished. `Failed`, `Ready` and `Done` are the three ends a run can reach.
 */
export const workStatuses = ['working', 'needs-you', 'failed', 'ready', 'done', 'waiting', 'paused', 'stopped'] as const
export type WorkStatus = (typeof workStatuses)[number]

/** How a turn ended, from `agent.events`: the typed `stopReason` of its `TurnFinished`. */
type TurnStopReason = 'stop' | 'max-steps' | 'interrupted' | 'rejected'

/**
 * The typed facts a surface already holds, any of which may be absent. `state` is the run's lifecycle (`runs`), `turn`
 * the list's reduction of `agent.events` (a turn in progress, or one parked on an approval), `stopReason` how the last
 * turn ended, and `seen` whether the person has opened the result since it arrived — absent when the surface cannot know,
 * which never becomes `Ready`.
 */
export interface WorkFacts {
  readonly state?: RunState | undefined
  readonly turn?: 'running' | 'waiting' | undefined
  readonly stopReason?: TurnStopReason | undefined
  readonly seen?: boolean | undefined
}

/**
 * The status these facts wear, or `null` when no surface has observed anything. Two rules decide the order: a person's
 * decision outranks the run's own liveness report (a run that still reads `running` while a turn waits on an approval is
 * `needs-you`, never `working`), and a result is `Ready` only while it is unseen *and* the surface knows it is unseen.
 */
export const workStatusOf = (facts: WorkFacts): WorkStatus | null => {
  // A parked approval is the one state a person must act on, so it wins over a run that has not caught up yet.
  if (facts.turn === 'waiting' || facts.state === 'waitingApproval') return 'needs-you'
  if (facts.turn === 'running' || facts.state === 'queued' || facts.state === 'running') return 'working'
  // A failure is a failure whether or not the person came back to it: it survives a read.
  if (facts.state === 'failed') return 'failed'
  if (facts.state === 'completed') return facts.seen === false ? 'ready' : 'done'
  // Parked without a human decision, and work that stopped before it finished.
  if (facts.state === 'waiting') return 'waiting'
  if (facts.state === 'paused') return 'paused'
  if (facts.state === 'cancelled') return 'stopped'
  // The stream's own end, for a surface that tracks turns instead of runs (the threads plugin's `ui/thread-list.ts`).
  if (facts.stopReason === 'stop') return facts.seen === false ? 'ready' : 'done'
  // A turn out of steps, interrupted or rejected did not finish its work: never a result to read.
  if (facts.stopReason === 'max-steps' || facts.stopReason === 'interrupted' || facts.stopReason === 'rejected') return 'stopped'
  return null
}

/** The word a row shows beside the glyph; the glyph is decoration, so this is also the status' accessible name. */
export const workStatusWords = {
  working: 'Working',
  'needs-you': 'Needs you',
  failed: 'Failed',
  ready: 'Ready',
  done: 'Done',
  waiting: 'Waiting',
  paused: 'Paused',
  stopped: 'Stopped',
} satisfies Record<WorkStatus, string>

const glyphBase = { display: 'inline-block', flex: 'none', width: '8px', height: '8px', boxSizing: 'border-box' } as const

/** One ink stroke per bar of the cross a failure draws, and of the check a read result draws. */
const strokeBar = { content: '""', position: 'absolute', backgroundColor: 'danger' } as const
const checkStroke = { content: '""', position: 'absolute', borderColor: 'fg-subtle', borderStyle: 'solid' } as const

/**
 * The glyph each status draws, as classes: an ink ring while a turn works (the one shape that moves), the accent diamond
 * for a person's decision, the danger cross for a failure, the success dot for an unseen result, the muted check for a
 * read one, and quiet marks for the parks and for work that stopped.
 */
export const workStatusGlyph = {
  working: css.class(glyphBase, {
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: 'fg',
    borderRadius: 'round',
    animation: 'pulse 1.4s ease-in-out infinite',
  }),
  'needs-you': css.class(glyphBase, { width: '7px', height: '7px', borderRadius: 'px', backgroundColor: 'accent', transform: 'rotate(45deg)' }),
  failed: css.class(glyphBase, {
    position: 'relative',
    '&::before': { ...strokeBar, top: 0, left: '3.25px', width: '1.5px', height: '8px', transform: 'rotate(45deg)' },
    '&::after': { ...strokeBar, top: 0, left: '3.25px', width: '1.5px', height: '8px', transform: 'rotate(-45deg)' },
  }),
  ready: css.class(glyphBase, { borderRadius: 'round', backgroundColor: 'success' }),
  done: css.class(glyphBase, {
    position: 'relative',
    '&::after': { ...checkStroke, top: '3.5px', left: '1px', width: '5px', height: '2.5px', borderWidth: '0 0 1.5px 1.5px', transform: 'rotate(-45deg)' },
  }),
  waiting: css.class(glyphBase, { borderRadius: 'round', backgroundColor: 'fg-subtle' }),
  paused: css.class(glyphBase, { borderWidth: '1px', borderStyle: 'solid', borderColor: 'fg-subtle', borderRadius: 'round' }),
  stopped: css.class(glyphBase, { borderRadius: 'px', backgroundColor: 'border-strong' }),
} satisfies Record<WorkStatus, string>

/**
 * The ink a row's word wears, matching its glyph, so a status reads the same in colour and in words. `needs-you` is the
 * accent (the one colour that asks for action); `ready` and `failed` are the result colours; everything quiet stays muted.
 */
export const workStatusInk = {
  working: css.class({ color: 'fg' }),
  'needs-you': css.class({ color: 'accent-ink' }),
  failed: css.class({ color: 'danger-ink' }),
  ready: css.class({ color: 'success-ink' }),
  done: css.class({ color: 'fg-muted' }),
  waiting: css.class({ color: 'fg-muted' }),
  paused: css.class({ color: 'fg-muted' }),
  stopped: css.class({ color: 'fg-subtle' }),
} satisfies Record<WorkStatus, string>
