import { presentation, type StatusRole } from '@notrecode/cli-plugin/presentation'
import type { RunState } from './contracts.ts'

/** What each run state means to a reader, so the CLI and the TUI draw a run with the same icon. */
const roles = {
  queued: 'pending',
  running: 'running',
  waitingApproval: 'waiting',
  waiting: 'waiting',
  paused: 'waiting',
  completed: 'ok',
  failed: 'error',
  cancelled: 'cancelled',
} satisfies Record<RunState, StatusRole>

/** A run state's role, icon and label from the shared status vocabulary: `● running`, `◐ waiting`, `✓ completed`. */
export class RunStateIcons {
  static readonly role = (state: RunState): StatusRole => roles[state]
  static readonly icon = (state: RunState): string => presentation.statusGlyph(roles[state])
  static readonly label = (state: RunState): string => presentation.statusLabel(roles[state], { word: state })
}
