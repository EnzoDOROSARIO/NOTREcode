import { Schema } from 'effect'
import { deviceStore } from './device-store.ts'

/** The strips above the composer a person opens and closes. */
export type FoldedStrip = 'subagents' | 'working' | 'goal' | 'automations' | 'queue'

/** The presses this browser keeps across a reload, the oldest dropped first. */
const keptPresses = 200
const pressed = deviceStore('notrecode.strip-folds', Schema.Record(Schema.String, Schema.Boolean), {})

/** The places this page remembers drawing. */
const keptDrawn = 500
const drawn = new Map<string, boolean>()

/** The rows a person opened inside a strip, by the same places: for the page's life, as what the page drew. */
const opened = new Map<string, ReadonlyArray<string>>()

/** Where a strip sits: the panel (tab) that draws it, its thread, and its turn for a list each turn draws its own copy of. */
export interface StripPlace {
  readonly panel: string
  readonly thread: string
  readonly turn?: string
}

const keyOf = (strip: FoldedStrip, place: StripPlace) => [strip, place.panel, place.thread, place.turn ?? ''].join('\u0000')

const keep = <Value>(kept: Map<string, Value>, key: string, value: Value) => {
  kept.delete(key)
  kept.set(key, value)
  const oldest = kept.keys().next()
  if (kept.size > keptDrawn && oldest.done !== true) kept.delete(oldest.value)
}

/**
 * Whether a strip above the composer is open, by panel and thread (owner 2026-12-23: "the subagents panel
 * keeps re-opening/closing"), so two tabs on one thread fold apart (AGENTS.md, Writing plugins 7). A strip is an island the page mounts again at each turn, tab switch and reload, so a fold kept in
 * its model is lost there: this keeps it for the page, and a person's press for the next load too. Only a press changes
 * it. `places` are the names one strip goes by, the widest first; the first one known answers.
 */
export class StripFold {
  /** The state this page last drew, else the person's last press from an earlier load; `undefined` when neither is known. */
  static readonly read = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>): boolean | undefined => {
    const keys = places.map(place => keyOf(strip, place))
    const stored = pressed.read()
    for (const key of keys) {
      const open = drawn.get(key) ?? stored[key]
      if (open !== undefined) return open
    }
    return undefined
  }

  /** The state a strip mounts with: the known one, else `open`, which every later mount on this page then keeps. */
  static readonly mount = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, open: boolean): boolean => {
    const state = StripFold.read(strip, places) ?? open
    for (const place of places) keep(drawn, keyOf(strip, place), state)
    return state
  }

  /** The person opened or closed the strip. */
  static readonly press = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, open: boolean): void => {
    const keys = places.map(place => keyOf(strip, place))
    for (const key of keys) keep(drawn, key, open)
    const others = Object.entries(pressed.read()).filter(([key]) => !keys.includes(key))
    pressed.write(Object.fromEntries([...others, ...keys.map(key => [key, open] as const)].slice(-keptPresses)))
  }

  /** The rows the person left open in the strip, for the next mount of it on this page. */
  static readonly openRows = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>): ReadonlyArray<string> => {
    for (const place of places) {
      const rows = opened.get(keyOf(strip, place))
      if (rows !== undefined) return rows
    }
    return []
  }

  /** The person opened or closed a row: `rows` are the ones open now, by a name that outlives the strip and its reads. */
  static readonly keepRows = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, rows: ReadonlyArray<string>): void => {
    for (const place of places) keep(opened, keyOf(strip, place), rows)
  }

  /** What a reload forgets: the page's memory, never the person's presses. */
  static readonly forgetPage = (): void => {
    drawn.clear()
    opened.clear()
  }
}
