import { css } from '@notrecode/design/css'
import type { RunSummary } from '../contracts.ts'

/**
 * A run state's mark and colour: Temporal's words, GitHub Actions' glyphs. One map for the Runs panel's rows and the
 * run chip an answer draws, so a state reads the same everywhere.
 */
export const runStateMarks = {
  queued: { glyph: '○', word: 'In line', tone: css.class({ color: 'fg-subtle' }) },
  running: { glyph: '●', word: 'Running', tone: css.class({ color: 'accent' }) },
  waitingApproval: { glyph: '◐', word: 'Waiting for approval', tone: css.class({ color: 'warning' }) },
  waiting: { glyph: '◐', word: 'Waiting', tone: css.class({ color: 'warning' }) },
  paused: { glyph: '‖', word: 'Paused', tone: css.class({ color: 'warning' }) },
  completed: { glyph: '✓', word: 'Completed', tone: css.class({ color: 'success' }) },
  failed: { glyph: '✕', word: 'Failed', tone: css.class({ color: 'danger' }) },
  cancelled: { glyph: '⊘', word: 'Cancelled', tone: css.class({ color: 'fg-subtle' }) },
} satisfies Record<RunSummary['state'], { readonly glyph: string; readonly word: string; readonly tone: string }>

const failedReason = css.class({ color: 'danger-ink' })
const quietReason = css.class({ color: 'fg-muted' })

/** The colour of a run's reason: red is a failure's alone; a place in line, a pause or a stop reads as quiet text. */
export const runReasonTone = (state: RunSummary['state']): string => (state === 'failed' ? failedReason : quietReason)

/** The id's first 8 hex digits (a UUID's head, wherever it sits), else its last segment: what a person can compare. */
export const runShortId = (runId: string): string => /[0-9a-f]{8}/u.exec(runId)?.[0] ?? (runId.split(':').at(-1) ?? runId).slice(0, 12)
