import type { ReplayMarker } from '@notrecode/threads/contracts'
import { Scrub, type ScrubFilter, type ZoomWindow } from './scrub.ts'

/**
 * The replay rail's arithmetic, kept pure so the rail and the keys agree on it: where a marker sits on the rail, which
 * gaps collapse into idle bands (rrweb's skip-inactive, drawn as a band rather than silently skipped), which marker a
 * point on the rail lands on (the last shown one at or before it), and how a zoom keeps the point under the cursor still
 * (Perfetto, Figma).
 */

/** A gap longer than this with nothing running collapses into a band, drawn as wide as this in the rail's time. */
const idleMillis = 2 * 60_000
/** A zoom never shows less than this share of the rail. */
const minimumWidth = 0.01

/** A span that has not ended yet runs to the end of the replay: no gap after its start is idle. */
const spanKinds: ReadonlySet<ReplayMarker['kind']> = new Set(['tool', 'edit', 'approval'])

interface Segment {
  readonly realStart: number
  readonly realEnd: number
  readonly virtualStart: number
  readonly virtualEnd: number
}

interface IdleBand {
  /** Where the band starts and ends on the rail, from 0 to 1. */
  readonly from: number
  readonly to: number
  /** How long nothing happened, in real time: what the band says. */
  readonly realMillis: number
}

interface Rail {
  /** A time on the rail, from 0 to 1. */
  readonly position: (at: number) => number
  readonly bands: ReadonlyArray<IdleBand>
  readonly startAt: number
  readonly endAt: number
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)

const coverOf = (marker: ReplayMarker): number => (marker.endAt !== null ? marker.endAt : spanKinds.has(marker.kind) ? Number.POSITIVE_INFINITY : marker.at)

const rail = (input: { readonly markers: ReadonlyArray<ReplayMarker>; readonly skipIdle: boolean }): Rail => {
  const sorted = input.markers.toSorted((left, right) => left.at - right.at)
  const first = sorted[0]
  if (first === undefined) return { position: () => 0, bands: [], startAt: 0, endAt: 0 }
  const segments: Array<Segment> = []
  const idle: Array<{ readonly virtualStart: number; readonly virtualEnd: number; readonly realMillis: number }> = []
  let virtual = 0
  let covered = coverOf(first)
  sorted.forEach((marker, index) => {
    const next = sorted[index + 1]
    covered = Math.max(covered, coverOf(marker))
    if (next === undefined) return
    const busyUntil = clamp(covered, marker.at, next.at)
    const quiet = next.at - busyUntil
    if (input.skipIdle && quiet > idleMillis) {
      segments.push({ realStart: marker.at, realEnd: busyUntil, virtualStart: virtual, virtualEnd: virtual + (busyUntil - marker.at) })
      virtual += busyUntil - marker.at
      segments.push({ realStart: busyUntil, realEnd: next.at, virtualStart: virtual, virtualEnd: virtual + idleMillis })
      idle.push({ virtualStart: virtual, virtualEnd: virtual + idleMillis, realMillis: quiet })
      virtual += idleMillis
      return
    }
    segments.push({ realStart: marker.at, realEnd: next.at, virtualStart: virtual, virtualEnd: virtual + (next.at - marker.at) })
    virtual += next.at - marker.at
  })
  const last = sorted.at(-1)?.at ?? first.at
  const position = (at: number): number => {
    if (virtual === 0) return 0
    const segment = segments.find(candidate => at <= candidate.realEnd) ?? segments.at(-1)
    if (segment === undefined) return 0
    const span = segment.realEnd - segment.realStart
    const inside = span === 0 ? 0 : clamp((at - segment.realStart) / span, 0, 1)
    return clamp((segment.virtualStart + inside * (segment.virtualEnd - segment.virtualStart)) / virtual, 0, 1)
  }
  return {
    position,
    bands: idle.map(band => ({ from: band.virtualStart / virtual, to: band.virtualEnd / virtual, realMillis: band.realMillis })),
    startAt: first.at,
    endAt: last,
  }
}

/** The last shown marker at or before a point of the rail; the first shown one when none is before it. */
const seek = (input: { readonly markers: ReadonlyArray<ReplayMarker>; readonly rail: Rail; readonly fraction: number; readonly filter: ScrubFilter }) => {
  const shown = input.markers.filter(Scrub.shows(input.filter))
  return shown.findLast(marker => input.rail.position(marker.at) <= input.fraction + 1e-9) ?? shown[0]
}

const actors = (markers: ReadonlyArray<ReplayMarker>): ReadonlyArray<string> => [...new Set(markers.map(marker => marker.actor))].toSorted()

const files = (markers: ReadonlyArray<ReplayMarker>): ReadonlyArray<string> => [...new Set(markers.flatMap(marker => marker.files))].toSorted()

/** Zooms by `factor` (below 1 zooms in) keeping the rail point `around` where it is on screen, inside the rail. */
const zoom = (input: { readonly window: ZoomWindow; readonly factor: number; readonly around: number }): ZoomWindow => {
  const width = input.window.to - input.window.from
  const next = clamp(width * input.factor, minimumWidth, 1)
  if (next >= 1) return Scrub.fit
  const from = clamp(input.around - (input.around - input.window.from) * (next / width), 0, 1 - next)
  return { from, to: from + next }
}

/** A rail point as a share of the zoomed window (what a tick's left edge is); outside 0–1 when off screen. */
const within = (window: ZoomWindow, fraction: number) => (fraction - window.from) / (window.to - window.from)

/** A share of the zoomed window as a rail point (where a press on the window lands). */
const outside = (window: ZoomWindow, share: number) => window.from + share * (window.to - window.from)

export const ScrubRail = { rail, seek, actors, files, zoom, within, outside } as const
