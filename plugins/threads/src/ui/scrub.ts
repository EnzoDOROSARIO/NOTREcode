import { UiSchema } from '@effect/ui'
import type { ReplayMarker } from '@notrecode/threads/contracts'
import { Schema } from 'effect'

/**
 * How the replay playhead steps under a filter, and what the scrubber asks for: what a page needs before a replay opens.
 * The rail's own arithmetic loads with the scrubber (`scrub-rail.ts`).
 */

/** What a person narrowed the markers to: `''` keeps everyone, every file. */
export interface ScrubFilter {
  readonly actor: string
  readonly file: string
}

/** The part of the rail on screen, from 0 to 1. */
export interface ZoomWindow {
  readonly from: number
  readonly to: number
}

const noFilter: ScrubFilter = { actor: '', file: '' }
const fit: ZoomWindow = { from: 0, to: 1 }

const shows = (filter: ScrubFilter) => (marker: ReplayMarker) =>
  (filter.actor === '' || marker.actor === filter.actor) && (filter.file === '' || marker.files.includes(filter.file))

/** The next (`by: 1`) or previous (`by: -1`) shown marker from `at`; undefined past either end. */
const step = (input: { readonly markers: ReadonlyArray<ReplayMarker>; readonly at: string; readonly by: number; readonly filter: ScrubFilter }) => {
  const index = input.markers.findIndex(marker => marker.id === input.at)
  const visible = shows(input.filter)
  if (input.by > 0) return input.markers.slice(index + 1).find(visible)
  return index <= 0 ? undefined : input.markers.slice(0, index).findLast(visible)
}

export const Scrub = { step, shows, noFilter, fit } as const

/** What a person asks of the scrubber: the thread's Replay mode and the `.notrereplay` page each turn these into their own moves. */
export const ScrubberEvents = UiSchema.TaggedEnum({
  Sought: { at: Schema.String },
  Stepped: { by: Schema.Int },
  Played: { playing: Schema.Boolean },
  Sped: { speed: Schema.Number },
  Zoomed: { from: Schema.Number, to: Schema.Number },
  Filtered: { actor: Schema.String, file: Schema.String },
  SkippedIdle: { on: Schema.Boolean },
  Rejoined: {},
  Closed: {},
})
