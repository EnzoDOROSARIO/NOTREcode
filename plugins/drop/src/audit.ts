import type { DropEvent, DropEventKind } from './contracts.ts'

/**
 * Drop's side of the activity timeline (D7): each audit row becomes one entry, so "who opened what I sent" is a line in
 * `activity.list` as well as `notre drop audit`. The entries are metadata only — the transition, its time and the kind of
 * target it went to; the text, the filename, the note, the envelope and where it went never reach a row, because the
 * timeline is a read every channel shows while the payload is the one-time reveal.
 *
 * The kind is contributed to the internal `activity.scan` seam without depending on `@notrecode/activity`: this module
 * restates the input and the entry, and the plugin selects that seam by operation id.
 */

/** The kind this plugin owns in `activity.scan` and `activity.list`. */
export const dropActivityKind = 'drop'

/** The seam's input, as the owner reads it: the kind it is answering for, the window and the bound. */
export interface ScanInput {
  readonly kind: string
  readonly since: number | null
  readonly limit: number
}

/** One timeline entry, shaped like the seam's output; the kernel re-checks it against `activity.scan`'s own schema. */
export interface ScanEntry {
  readonly id: string
  readonly kind: string
  readonly at: number
  readonly level: 'info' | 'warn' | 'error'
  readonly title: string
  readonly detail: string | null
  readonly thread: string | null
  readonly project: string | null
  readonly inspect: string | null
}

const titles = {
  sent: 'a drop was sent',
  delivered: 'a drop was delivered',
  opened: 'a drop was opened',
  accepted: 'a drop was accepted',
  declined: 'a drop was declined',
  revoked: 'a drop was revoked',
  expired: 'a drop expired unopened',
  refused: 'a drop was refused',
} satisfies Record<DropEventKind, string>

/** A drop that ended without being used, or was turned away at the door, is the loud case; the rest is progress. */
const levelOf = (event: DropEventKind): ScanEntry['level'] =>
  event === 'declined' || event === 'revoked' || event === 'expired' || event === 'refused' ? 'warn' : 'info'

/** The newest audit rows as timeline entries, narrowed to the window and the bound the caller asked for. */
export const dropActivity = (input: ScanInput, events: ReadonlyArray<DropEvent>): ReadonlyArray<ScanEntry> =>
  events
    .filter(event => input.since === null || event.at >= input.since)
    .slice(0, input.limit)
    .map(event => ({
      id: `${dropActivityKind}:${event.id}`,
      kind: dropActivityKind,
      at: event.at,
      level: levelOf(event.event),
      title: titles[event.event],
      // The target kind, never the target: a person's id or an installation's address is not timeline material.
      detail: `via a ${event.targetKind} target`,
      thread: null,
      project: null,
      inspect: `notre drop audit --drop ${event.drop}`,
    }))
